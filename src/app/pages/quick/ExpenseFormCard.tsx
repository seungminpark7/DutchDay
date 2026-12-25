import { useEffect, useRef, useState } from 'react';
import { splitExpense } from '../../../core/calc';
import { parseAmount } from '../../../lib/amount';
import type { ReceiptDraft } from '../../../lib/api-types';
import type { AutoBatch } from '../../../lib/expense-batch';
import { localDate } from '../../../lib/format';
import { isSubmitEnter } from '../../../lib/ime';
import { NO_PAYERS } from '../../../lib/payers';
import { perPersonLabel } from '../../../lib/per-person';
import { fillQuickFromReceipt, RECEIPT_NOTICE } from '../../../lib/receipt-draft';
import { emptyForm, exactRemainder, nextRoundLabel, submitExpense } from '../../../lib/quick';
import type { ExpenseForm } from '../../../lib/quick';
import { ROUND_LABEL_MAX, TITLE_MAX } from '../../../lib/text';
import { fillQuickFromVoice, VOICE_NOTICE } from '../../../lib/voice-draft';
import type { VoiceDraft } from '../../../lib/voice-draft';
import { AmountInput } from '../../components/AmountInput';
import { PayerPicker } from '../../components/PayerPicker';
import { Button, Card, Chip, ErrorText, TextInput } from '../../components/ui';
import { useAutoFill } from '../../hooks';
import { api, ownGeminiKey } from '../../services';
import { useQuickStore } from '../../stores/useQuickStore';
import { AutoFill, FilledBanner } from '../room/AutoFill';
import type { FilledNotice } from '../room/AutoFill';
import { QuickBatchSheet } from './QuickBatchSheet';
import { SplitFields } from './SplitFields';
import { useOcrStatus } from './useOcrStatus';

export function ExpenseFormCard() {
  const draft = useQuickStore(({ draft }) => draft);
  const update = useQuickStore(({ update }) => update);
  const attempt = useQuickStore(({ attempt }) => attempt);
  const [error, setError] = useState<string | null>(null);
  const autoFill = useAutoFill(useOcrStatus());
  /** 영수증이나 말한 내용으로 채웠으면 그 안내. */
  const [filled, setFilled] = useState<FilledNotice | null>(null);
  /** 지출을 넣을 때마다 커진다. 그 전에 시작한 인식 결과가 다음 지출 칸을 채우지 않게 한다. */
  const [entry, setEntry] = useState(0);
  /** 사진 여러 장을 읽는 중. 지출을 넣으면 읽던 것을 버리게 되므로 그동안 막는다. */
  const [scanning, setScanning] = useState(false);
  const [batch, setBatch] = useState<AutoBatch | null>(null);
  const { form, members } = draft;
  const payerId = form.payerId || (members[0]?.id ?? '');
  const participants = members.filter((member) => !form.excludedIds.includes(member.id));
  const remainder = exactRemainder(draft);
  const amount = parseAmount(form.amount) ?? 0;
  const perPerson =
    form.splitType === 'equal' && amount > 0 && participants.length > 0
      ? perPersonLabel(
          splitExpense(amount, {
            method: 'equal',
            memberIds: participants.map((member) => member.id),
          }).map((share) => share.amountKrw),
        )
      : null;

  // 지출 목록의 '수정'은 화면 밖 위쪽의 입력 칸을 채우므로 그곳으로 데려간다.
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (form.editingId) card.current?.scrollIntoView?.({ block: 'start' });
  }, [form.editingId]);

  const change = (patch: Partial<ExpenseForm>): void => {
    setError(null);
    update((current) => ({ ...current, form: { ...current.form, ...patch } }));
  };
  const submit = (): void => {
    if (scanning) return;
    const problem = attempt((current) => submitExpense(current, localDate(new Date())));
    setError(problem);
    if (problem !== null) return;
    setFilled(null);
    setEntry(entry + 1);
  };
  /** 읽은 항목만 입력 칸에 덮는다. 저장은 사용자가 확인하고 '지출 추가'를 누를 때 한다. */
  const applyReceipt = (receipt: ReceiptDraft): void => {
    const { patch, warnings } = fillQuickFromReceipt(receipt);
    // 읽은 총액을 결제 금액의 합으로 덮지 않는다.
    change({ ...patch, ...(patch.amount && { amountFromPayers: false }) });
    setFilled({ message: RECEIPT_NOTICE, warnings });
  };
  /** 말한 항목만 덮는다. 첫 번째 사람이 나(총무)다. */
  const applyVoice = (voice: VoiceDraft): void => {
    const { patch, warnings } = fillQuickFromVoice(voice, {
      people: members,
      meId: members[0]?.id ?? '',
    });
    change(patch);
    setFilled({ message: VOICE_NOTICE, warnings });
  };
  const submitOnEnter = (event: React.KeyboardEvent): void => {
    if (isSubmitEnter(event.nativeEvent)) submit();
  };

  return (
    <Card ref={card} title={form.editingId ? '지출 수정' : '지출 입력'}>
      {!form.editingId && autoFill.enabled && (
        <AutoFill
          key={entry}
          scan={(image, code) => api.scanQuickReceipt(image, code, ownGeminiKey())}
          requiresCode={autoFill.requiresCode}
          // 입력하던 값은 이미 이 기기에 저장돼 있어, 카메라에서 돌아와 화면이 새로 열려도 남는다.
          onStart={() => {}}
          voice={autoFill.voice}
          names={members.map((member) => member.name)}
          onReceipt={applyReceipt}
          onVoice={applyVoice}
          onScanning={setScanning}
          onBatch={setBatch}
        />
      )}
      {!form.editingId && filled && <FilledBanner {...filled} />}
      {batch && <QuickBatchSheet batch={batch} onClose={() => setBatch(null)} />}
      <div className="flex gap-2">
        <div className="w-24 shrink-0">
          <TextInput
            label="차수"
            placeholder={nextRoundLabel(draft)}
            maxLength={ROUND_LABEL_MAX}
            value={form.roundLabel}
            onChange={(event) => change({ roundLabel: event.target.value })}
            onKeyDown={submitOnEnter}
          />
        </div>
        <TextInput
          label="내용"
          placeholder="저녁, 택시…"
          maxLength={TITLE_MAX}
          value={form.title}
          onChange={(event) => change({ title: event.target.value })}
          onKeyDown={submitOnEnter}
        />
      </div>
      <AmountInput
        large
        label="금액"
        value={form.amount}
        onChange={(amount) => change({ amount, amountFromPayers: false })}
        onEnter={submit}
      />
      <PayerPicker
        form={form}
        people={members}
        payerId={payerId}
        onSingle={(id) => change({ payerId: id, ...NO_PAYERS })}
        onChange={change}
        onEnter={submit}
      />
      <div role="group" aria-label="함께한 사람" className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-sub">
          함께한 사람 {participants.length}명 · 빠진 사람만 눌러 주세요
        </span>
        <div className="flex flex-wrap gap-2">
          {members.map((member) => (
            <Chip
              key={member.id}
              selected={!form.excludedIds.includes(member.id)}
              onClick={() =>
                change({
                  excludedIds: form.excludedIds.includes(member.id)
                    ? form.excludedIds.filter((id) => id !== member.id)
                    : [...form.excludedIds, member.id],
                })
              }
            >
              {member.name}
            </Chip>
          ))}
        </div>
        {perPerson && (
          <p role="status" aria-label="1인당 금액" className="font-bold text-accent">
            {perPerson}
          </p>
        )}
      </div>
      <SplitFields
        form={form}
        participants={participants}
        remainder={remainder}
        change={change}
        onEnter={submit}
      />
      <ErrorText>{error}</ErrorText>
      <Button variant="primary" disabled={scanning} onClick={submit}>
        {form.editingId ? '수정 완료' : '지출 추가'}
      </Button>
      {form.editingId && (
        <Button variant="plain" onClick={() => change(emptyForm())}>
          수정 취소
        </Button>
      )}
    </Card>
  );
}
