import { ChevronDown, ChevronUp } from 'lucide-react';
import { useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { ApiError } from '../../../lib/api';
import type { ReceiptDraft, RoomExpense, RoomView } from '../../../lib/api-types';
import {
  appliedOptions,
  buildExpenseBody,
  createExpenseDrafts,
  emptySheetForm,
  formFromExpense,
  markSent,
  NEW_EXPENSE,
  newDraft,
  previewShares,
  resumeDraft,
  selectableMembers,
  splitPayBlocked,
} from '../../../lib/expense-form';
import type { ExpenseDraft, SheetForm } from '../../../lib/expense-form';
import type { FieldProblem } from '../../../lib/form-field';
import { localDate } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { isSubmitEnter } from '../../../lib/ime';
import type { AutoBatch } from '../../../lib/expense-batch';
import { NO_PAYERS } from '../../../lib/payers';
import { perPersonLabel } from '../../../lib/per-person';
import { fillFromReceipt, RECEIPT_NOTICE } from '../../../lib/receipt-draft';
import { activeMembers, canEditExpense, hostId, isPending } from '../../../lib/room-view';
import { TITLE_MAX } from '../../../lib/text';
import { fillSheetFromVoice, VOICE_NOTICE } from '../../../lib/voice-draft';
import type { VoiceDraft } from '../../../lib/voice-draft';
import { AmountInput } from '../../components/AmountInput';
import { ConfirmButton } from '../../components/Confirm';
import { ParticipantPicker } from '../../components/ParticipantPicker';
import { PayerPicker } from '../../components/PayerPicker';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, TextInput } from '../../components/ui';
import { focusField, focusProblem, problemField } from '../../focus-next';
import { useAutoFill } from '../../hooks';
import { api, ownGeminiKey, storage } from '../../services';
import { AutoFill, FilledBanner } from './AutoFill';
import type { FilledNotice } from './AutoFill';
import { ExpenseOptions } from './ExpenseOptions';
import { ForeignAmount } from './ForeignAmount';
import { poolChoice } from './pool';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

/** target 은 NEW_EXPENSE 또는 고치는 지출의 ID. */
export function ExpenseSheet({
  session: { roomId, view, keys, isHost, me, refresh },
  target,
  onClose,
  onBatch,
  onNotice,
}: {
  session: RoomSession;
  target: string;
  onClose: () => void;
  /** 여러 건을 인식했다. 이 시트를 닫고 한 번에 확인하는 시트를 연다. */
  onBatch: (batch: AutoBatch) => void;
  onNotice: (message: string, sticky?: boolean) => void;
}) {
  const drafts = createExpenseDrafts(storage, roomId);
  const isNew = target === NEW_EXPENSE;
  const autoFill = useAutoFill(view);
  const expense = view.expenses.find((item) => item.expense_id === target);
  const today = localDate(new Date());

  const fresh = (current: RoomView, item?: RoomExpense): ExpenseDraft =>
    newDraft(
      item
        ? formFromExpense(item, current.members)
        : emptySheetForm(today, me || hostId(current.members), activeMembers(current.members)),
      item,
    );

  const [draft, setDraft] = useState(() => {
    const saved = drafts.get(target);
    // 수정 중이던 값은 그 지출이 그대로일 때만 되살린다.
    if (saved && isNew) return resumeDraft(saved, today);
    if (saved && saved.baseVersion === expense?.version) return saved;
    return fresh(view, expense);
  });
  const [more, setMore] = useState(() => {
    const { form } = draft;
    return (
      form.splitType === 'exact' ||
      form.currency !== '' ||
      form.memo !== '' ||
      form.roundLabel !== '' ||
      form.date !== today
    );
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  /** 본문 맨 아래의 오류 글과 버튼. */
  const actions = useRef<HTMLDivElement>(null);
  /** 사진 여러 장을 읽는 중. 저장하면 시트가 닫혀 읽은 것을 잃으므로 그동안 막는다. */
  const [scanning, setScanning] = useState(false);
  /** 금액에 '-' 를 적었다. 환불은 따로 켜야 한다. */
  const [minus, setMinus] = useState(false);
  /** 영수증이나 말한 내용으로 채웠으면 그 안내. */
  const [filled, setFilled] = useState<FilledNotice | null>(null);

  const close = (): void => {
    // 새 지출의 입력값은 남겨 두고, 수정은 취소로 본다.
    drafts.close(target, isNew);
    onClose();
  };

  if (!isNew && !expense) {
    return (
      <Sheet title="지출 수정" onClose={close}>
        <p role="alert">이 지출은 삭제됐어요.</p>
        <Button onClick={close}>확인</Button>
      </Sheet>
    );
  }

  const members = selectableMembers(view.members, expense);
  const people = members.map((member) => ({ id: member.member_id, name: member.name }));
  const { form } = draft;
  const applied = more ? [] : appliedOptions(form, members);
  const pool = poolChoice(view, form, (patch) => change(patch));
  const shares = form.splitType === 'equal' ? previewShares(form, members) : null;
  const perPerson = shares && perPersonLabel([...shares.values()]);
  const locked = view.room.is_locked;
  /** 열어 둔 사이에 총무가 승인했으면 참여자는 더 고칠 수 없다. */
  const editable = expense ? canEditExpense(view.room, isHost, expense) : !locked;
  /** 내가 저장하면 총무의 승인을 기다리는 지출이 된다. */
  const needsApproval = !isHost && view.room.require_expense_approval;

  /** 고칠 칸이 따로 없는 오류. 본문과 함께 스크롤되는 글이라, 위쪽 칸에서 Enter 로 저장했어도 보이게 한다. */
  const showError = (message: string): void => {
    flushSync(() => setError(message));
    actions.current?.scrollIntoView?.({ block: 'nearest' });
  };

  const change = (patch: Partial<SheetForm>): void => {
    setError(null);
    setMinus(false);
    const next = { ...draft, form: { ...form, ...patch } };
    setDraft(next);
    drafts.put(target, next);
  };

  const askRefund = (): void => {
    if (form.refund) return;
    setMinus(true);
    // 안내가 가리키는 스위치가 접혀 있지 않게 한다.
    setMore(true);
  };

  /** 인식을 기다리는 동안 적은 값 위에 읽은 항목만 덮는다. 저장은 사용자가 누를 때 한다. */
  const applyReceipt = (receipt: ReceiptDraft): void => {
    if (running.current) return;
    setError(null);
    setDraft((current) => {
      const { patch, warnings } = fillFromReceipt(current.form, receipt, {
        expenses: view.expenses,
        today,
      });
      const next = {
        ...current,
        form: {
          ...current.form,
          ...patch,
          // 읽은 총액을 결제 금액의 합으로 덮지 않는다.
          ...(patch.amount && { amountFromPayers: false }),
        },
      };
      drafts.put(target, next);
      setFilled({ message: RECEIPT_NOTICE, warnings });
      if (patch.currency || patch.memo || (patch.date && patch.date !== today)) setMore(true);
      return next;
    });
  };

  /** 말한 항목만 덮는다. 이름은 이 방의 참여자와 맞춘다. */
  const applyVoice = (voice: VoiceDraft): void => {
    if (running.current) return;
    setError(null);
    setDraft((current) => {
      const { patch, warnings } = fillSheetFromVoice(voice, {
        people,
        meId: me,
      });
      const next = { ...current, form: { ...current.form, ...patch } };
      drafts.put(target, next);
      setFilled({ message: VOICE_NOTICE, warnings });
      if (patch.splitType === 'exact' || patch.memo || patch.roundLabel) setMore(true);
      return next;
    });
  };

  const fail = async (caught: unknown): Promise<void> => {
    const code = caught instanceof ApiError ? caught.code : '';
    if (code === 'VERSION_CONFLICT' || code === 'EXPENSE_NOT_FOUND') {
      const latest = await refresh();
      const item = latest?.expenses.find((entry) => entry.expense_id === target);
      if (latest && item) {
        const next = fresh(latest, item);
        setDraft(next);
        drafts.put(target, next);
        showError('다른 사람이 먼저 고쳤어요. 최신 내용으로 바꿨으니 확인하고 다시 저장해 주세요.');
      } else if (latest) {
        drafts.close(target, false);
        onNotice('다른 사람이 이 지출을 지웠어요. 최신 내용을 불러왔어요.', true);
        onClose();
      } else {
        showError(writeMessage(caught));
      }
    } else if (code === 'ID_TAKEN' && isNew) {
      await refresh();
      drafts.close(target, false);
      onNotice('이미 저장된 지출이에요. 목록에서 확인해 주세요.', true);
      onClose();
    } else {
      if (code === 'ROOM_LOCKED' || code === 'EXPENSE_NOT_EDITABLE') await refresh();
      showError(writeMessage(caught));
    }
  };

  const perform = async (work: () => Promise<unknown>, saved?: string): Promise<void> => {
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
      drafts.close(target, false);
      await refresh();
      if (saved) onNotice(saved);
      onClose();
    } catch (caught) {
      await fail(caught);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  /** 까닭을 보이고 고칠 칸으로 데려간다. 키보드가 열리도록 누른 그 순간에 초점을 옮긴다. */
  const reject = ({ message, at }: FieldProblem): void => {
    const sheet = titleInput.current?.closest<HTMLElement>('[role=dialog]');
    if (!at) return showError(message);
    // 고칠 칸이 '더 보기' 안에 접혀 있으면 먼저 그린다.
    if (!problemField(sheet, at)) flushSync(() => setMore(true));
    focusProblem(sheet, at);
    // 외화 칸은 초점을 잃을 때 값을 다듬으며 오류를 지운다. 초점을 옮긴 뒤에 적는다.
    setError(message);
  };

  const submit = (): void => {
    if (running.current || !editable || scanning) return;
    const built = buildExpenseBody(form, members);
    if (!built.ok) return reject(built);
    // 보내기 전에 op_id 를 저장한다. 응답을 잃거나 새로고침해도 같은 요청으로 다시 보낸다.
    const sending = markSent(draft, built.value);
    setDraft(sending);
    drafts.put(target, sending);
    void perform(
      () =>
        isNew
          ? api.createExpense(roomId, keys, sending.opId, {
              expense_id: sending.expenseId,
              ...built.value,
            })
          : api.patchExpense(
              roomId,
              target,
              keys,
              { opId: sending.opId, version: sending.baseVersion },
              built.value,
            ),
      needsApproval ? '저장했어요. 총무가 승인하면 정산에 들어가요.' : undefined,
    );
  };

  const remove = (): void => {
    if (running.current || !editable) return;
    void perform(
      () =>
        api.deleteExpense(roomId, target, keys, {
          opId: createToken(),
          version: draft.baseVersion,
        }),
      '지출을 삭제했어요.',
    );
  };

  const focusTitle = (): void => focusField(titleInput.current);
  const submitOnEnter = (event: KeyboardEvent): void => {
    if (!isSubmitEnter(event.nativeEvent)) return;
    event.preventDefault();
    submit();
  };

  return (
    <Sheet title={isNew ? '지출 추가' : '지출 수정'} onClose={close}>
      {locked && (
        <p role="status" className="font-semibold text-accent">
          정산이 확정돼 바꿀 수 없어요.
        </p>
      )}
      {!locked && !editable && (
        <p role="status" className="font-semibold text-accent">
          이 지출은 총무만 고칠 수 있어요. 총무에게 부탁해 주세요.
        </p>
      )}
      {editable && (needsApproval || (expense && isPending(expense))) && (
        <p role="status" className="rounded-xl bg-page p-3 text-sm font-semibold text-accent">
          {needsApproval
            ? '이 방은 총무가 승인한 지출만 정산에 넣어요. 저장하면 승인 대기로 올라가요.'
            : '승인 대기 지출이에요. 내용을 고쳐도 승인은 지출 내역에서 따로 해 주세요.'}
        </p>
      )}
      {isNew && !locked && autoFill.enabled && (
        <AutoFill
          scan={(image, code) => api.scanReceipt(roomId, keys, image, code, ownGeminiKey())}
          requiresCode={autoFill.requiresCode}
          voice={autoFill.voice}
          names={members.map((member) => member.name)}
          onStart={() => drafts.put(target, draft)}
          onReceipt={applyReceipt}
          onVoice={applyVoice}
          onScanning={setScanning}
          onBatch={(batch) => {
            // 저장하는 중이면 한 건을 채울 때처럼 버린다.
            if (running.current) return;
            // 적던 한 건은 남겨 두어 다음에 '지출 추가'를 누르면 이어서 적는다.
            drafts.close(target, true);
            onBatch(batch);
          }}
        />
      )}
      {filled && <FilledBanner {...filled} />}
      {form.currency === '' ? (
        <AmountInput
          large
          label="금액"
          field="amount"
          value={form.amount}
          enterKeyHint="next"
          onChange={(amount) => change({ amount, amountFromPayers: false })}
          onEnter={focusTitle}
          onMinus={askRefund}
        />
      ) : (
        <ForeignAmount form={form} change={change} onMinus={askRefund} onEnter={focusTitle} />
      )}
      {minus && (
        <p role="status" className="text-sm font-semibold text-accent">
          환불은 아래 ‘환불·취소된 돈’ 스위치를 켜 주세요.
        </p>
      )}
      <TextInput
        ref={titleInput}
        label="내용"
        data-field="title"
        placeholder="저녁, 택시…"
        maxLength={TITLE_MAX}
        value={form.title}
        enterKeyHint="done"
        onChange={(event) => change({ title: event.target.value })}
        onKeyDown={submitOnEnter}
      />
      <PayerPicker
        form={form}
        people={people}
        payerId={form.payerId}
        refund={form.refund}
        blocked={splitPayBlocked(form)}
        pool={pool}
        // 사람을 고르면 총무라도 회비에서 낸 것이 아니다.
        onSingle={(payerId) => change({ payerId, fromPool: false, ...NO_PAYERS })}
        onChange={change}
        onEnter={submit}
      />
      <ParticipantPicker
        people={people}
        excludedIds={form.excludedIds}
        onChange={(excludedIds) => change({ excludedIds })}
      >
        {perPerson && (
          <p role="status" aria-label="1인당 금액" className="font-bold text-accent">
            {perPerson}
          </p>
        )}
      </ParticipantPicker>
      <button
        type="button"
        aria-expanded={more}
        className="flex min-h-12 w-full items-center justify-between gap-2 rounded-xl border border-line bg-page px-4 text-left font-semibold text-accent"
        onClick={() => setMore(!more)}
      >
        외화 · 인분 · 환불 · 날짜 {more ? '접기' : '더 보기'}
        {more ? (
          <ChevronUp aria-hidden size={20} className="shrink-0" />
        ) : (
          <ChevronDown aria-hidden size={20} className="shrink-0" />
        )}
      </button>
      {applied.length > 0 && (
        <p role="status" className="text-center text-sm font-semibold text-accent">
          적용 중: {applied.join(' · ')}
        </p>
      )}
      {more && (
        <ExpenseOptions
          form={form}
          members={members}
          expenses={view.expenses}
          change={change}
          onEnter={submit}
        />
      )}
      {/* 시트 아래에 붙이지 않는다. iOS 의 숫자 키패드가 올라오면 붙은 버튼이 '내용' 칸을 가린다. */}
      <div ref={actions} className="flex flex-col gap-2 pt-1 pb-[env(safe-area-inset-bottom)]">
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" disabled={busy || !editable || scanning} onClick={submit}>
          {busy ? '저장 중…' : isNew ? '추가하기' : '저장하기'}
        </Button>
        {!isNew && editable && (
          <ConfirmButton
            variant="danger"
            disabled={busy}
            question="이 지출을 삭제할까요?"
            confirmLabel="삭제하기"
            onConfirm={remove}
          >
            이 지출 삭제
          </ConfirmButton>
        )}
      </div>
    </Sheet>
  );
}
