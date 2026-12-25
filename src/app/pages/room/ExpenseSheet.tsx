import { ChevronDown, ChevronUp } from 'lucide-react';
import { useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ApiError } from '../../../lib/api';
import type { ReceiptDraft, RoomExpense, RoomView } from '../../../lib/api-types';
import {
  amountOf,
  appliedOptions,
  buildExpenseBody,
  createExpenseDrafts,
  emptySheetForm,
  formFromExpense,
  markSent,
  NEW_EXPENSE,
  newDraft,
  participantsOf,
  previewShares,
  resumeDraft,
  selectableMembers,
  splitPayBlocked,
} from '../../../lib/expense-form';
import type { ExpenseDraft, SheetForm } from '../../../lib/expense-form';
import { formatForeign, parseForeign } from '../../../lib/currency';
import { localDate } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { isSubmitEnter } from '../../../lib/ime';
import { NO_PAYERS } from '../../../lib/payers';
import { perPersonLabel } from '../../../lib/per-person';
import { fillFromReceipt, RECEIPT_NOTICE } from '../../../lib/receipt-draft';
import { activeMembers, canEditExpense, hostId, isPending, poolOf } from '../../../lib/room-view';
import { TITLE_MAX } from '../../../lib/text';
import { fillSheetFromVoice, VOICE_NOTICE } from '../../../lib/voice-draft';
import type { VoiceDraft } from '../../../lib/voice-draft';
import { AmountInput } from '../../components/AmountInput';
import { ConfirmButton } from '../../components/Confirm';
import { PayerPicker } from '../../components/PayerPicker';
import { Sheet } from '../../components/Sheet';
import { Button, Chip, ErrorText, TextInput, Won } from '../../components/ui';
import { useAutoFill } from '../../hooks';
import { api, ownGeminiKey, storage } from '../../services';
import { AutoFill, FilledBanner } from './AutoFill';
import type { FilledNotice } from './AutoFill';
import { ExpenseOptions } from './ExpenseOptions';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

/** 외화 지출의 금액 칸. 바로 아래에 원화로 얼마인지 보여 준다. */
function ForeignAmount({
  form,
  change,
  onMinus,
  onKeyDown,
}: {
  form: SheetForm;
  change: (patch: Partial<SheetForm>) => void;
  onMinus: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const { currency } = form;
  const krw = amountOf(form);
  if (currency === '') return null;
  return (
    <>
      <TextInput
        label={`현지 금액 (${currency})`}
        inputMode="decimal"
        placeholder="0"
        maxLength={20}
        className="min-h-14 text-right text-2xl! font-bold!"
        value={form.foreign}
        onChange={(event) => {
          const { value } = event.target;
          change({ foreign: value.replace(/[^\d.,]/g, '') });
          if (value.includes('-')) onMinus();
        }}
        onBlur={() => {
          const minor = parseForeign(form.foreign, currency);
          if (minor !== null) change({ foreign: formatForeign(minor, currency) });
        }}
        onKeyDown={onKeyDown}
      />
      <p role="status" className="text-right font-semibold">
        {krw === null ? (
          '환율을 적으면 원화로 바꿔 드려요.'
        ) : (
          <>
            {form.billed === '' ? '환산 금액' : '카드 청구액'} <Won amount={krw} />
          </>
        )}
      </p>
    </>
  );
}

/** target 은 NEW_EXPENSE 또는 고치는 지출의 ID. */
export function ExpenseSheet({
  session: { roomId, view, keys, isHost, me, refresh },
  target,
  onClose,
  onNotice,
}: {
  session: RoomSession;
  target: string;
  onClose: () => void;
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
  const { form } = draft;
  const participants = participantsOf(form, members);
  const applied = more ? [] : appliedOptions(form, members);
  const hostMemberId = hostId(view.members);
  const hostName = view.members.find((member) => member.member_id === hostMemberId)?.name ?? '?';
  const shares = form.splitType === 'equal' ? previewShares(form, members) : null;
  const perPerson = shares && perPersonLabel([...shares.values()]);
  const locked = view.room.is_locked;
  /** 열어 둔 사이에 총무가 승인했으면 참여자는 더 고칠 수 없다. */
  const editable = expense ? canEditExpense(view.room, isHost, expense) : !locked;
  /** 내가 저장하면 총무의 승인을 기다리는 지출이 된다. */
  const needsApproval = !isHost && view.room.require_expense_approval;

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
        people: members.map((member) => ({ id: member.member_id, name: member.name })),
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
        setError('다른 사람이 먼저 고쳤어요. 최신 내용으로 바꿨으니 확인하고 다시 저장해 주세요.');
      } else if (latest) {
        drafts.close(target, false);
        onNotice('다른 사람이 이 지출을 지웠어요. 최신 내용을 불러왔어요.', true);
        onClose();
      } else {
        setError(writeMessage(caught));
      }
    } else if (code === 'ID_TAKEN' && isNew) {
      await refresh();
      drafts.close(target, false);
      onNotice('이미 저장된 지출이에요. 목록에서 확인해 주세요.', true);
      onClose();
    } else {
      if (code === 'ROOM_LOCKED' || code === 'EXPENSE_NOT_EDITABLE') await refresh();
      setError(writeMessage(caught));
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

  const submit = (): void => {
    if (running.current || !editable) return;
    const built = buildExpenseBody(form, members);
    if (!built.ok) return setError(built.message);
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

  const submitOnEnter = (event: KeyboardEvent): void => {
    if (isSubmitEnter(event.nativeEvent)) submit();
  };

  return (
    <Sheet
      title={isNew ? '지출 추가' : '지출 수정'}
      onClose={close}
      footer={
        <>
          <ErrorText>{error}</ErrorText>
          <Button variant="primary" disabled={busy || !editable} onClick={submit}>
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
        </>
      }
    >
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
        />
      )}
      {filled && <FilledBanner {...filled} />}
      {form.currency === '' ? (
        <AmountInput
          large
          autoFocus={isNew}
          label="금액"
          value={form.amount}
          onChange={(amount) => change({ amount, amountFromPayers: false })}
          onEnter={submit}
          onMinus={askRefund}
        />
      ) : (
        <ForeignAmount form={form} change={change} onMinus={askRefund} onKeyDown={submitOnEnter} />
      )}
      {minus && (
        <p role="status" className="text-sm font-semibold text-accent">
          환불은 아래 ‘환불·취소된 돈’ 스위치를 켜 주세요.
        </p>
      )}
      <TextInput
        label="내용"
        placeholder="저녁, 택시…"
        maxLength={TITLE_MAX}
        value={form.title}
        enterKeyHint="done"
        onChange={(event) => change({ title: event.target.value })}
        onKeyDown={submitOnEnter}
      />
      <PayerPicker
        form={form}
        people={members.map((member) => ({ id: member.member_id, name: member.name }))}
        payerId={form.payerId}
        refund={form.refund}
        blocked={splitPayBlocked(form)}
        {...((form.fromPool || poolOf(view).deposited > 0) && {
          pool: {
            selected: form.fromPool,
            note: `${form.refund ? '회비로 돌려받아요' : '회비에서 냈어요'}. 결제자는 총무(${hostName})로 기록돼요.`,
            // 회비는 총무가 맡고 있으므로 결제자를 총무로 둔다.
            onSelect: () => change({ fromPool: true, payerId: hostMemberId, ...NO_PAYERS }),
          },
        })}
        // 사람을 고르면 총무라도 회비에서 낸 것이 아니다.
        onSingle={(payerId) => change({ payerId, fromPool: false, ...NO_PAYERS })}
        onChange={change}
        onEnter={submit}
      />
      <div role="group" aria-label="함께한 사람" className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-sub">
          함께한 사람 {participants.length}명 · 빠진 사람만 눌러 주세요
        </span>
        <div className="flex flex-wrap gap-2">
          {members.map((member) => {
            const excluded = form.excludedIds.includes(member.member_id);
            return (
              <Chip
                key={member.member_id}
                selected={!excluded}
                onClick={() =>
                  change({
                    excludedIds: excluded
                      ? form.excludedIds.filter((id) => id !== member.member_id)
                      : [...form.excludedIds, member.member_id],
                  })
                }
              >
                {member.name}
              </Chip>
            );
          })}
        </div>
        {perPerson && (
          <p role="status" aria-label="1인당 금액" className="font-bold text-accent">
            {perPerson}
          </p>
        )}
      </div>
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
    </Sheet>
  );
}
