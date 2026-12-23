import { useEffect, useRef, useState } from 'react';
import { splitExpense } from '../../../core/calc';
import { parseAmount } from '../../../lib/amount';
import type { ReceiptDraft } from '../../../lib/api-types';
import { localDate } from '../../../lib/format';
import { isSubmitEnter } from '../../../lib/ime';
import { perPersonLabel } from '../../../lib/per-person';
import { fillQuickFromReceipt, RECEIPT_NOTICE } from '../../../lib/receipt-draft';
import { emptyForm, exactRemainder, nextRoundLabel, submitExpense } from '../../../lib/quick';
import type { ExpenseForm } from '../../../lib/quick';
import { ROUND_LABEL_MAX, TITLE_MAX } from '../../../lib/text';
import { AmountInput } from '../../components/AmountInput';
import {
  Button,
  Card,
  Chip,
  ErrorText,
  Segmented,
  TextInput,
  Remainder,
} from '../../components/ui';
import { api } from '../../services';
import { useQuickStore } from '../../stores/useQuickStore';
import { ReceiptScan } from '../room/ReceiptScan';
import { useOcrStatus } from './useOcrStatus';

export function ExpenseFormCard() {
  const draft = useQuickStore(({ draft }) => draft);
  const update = useQuickStore(({ update }) => update);
  const attempt = useQuickStore(({ attempt }) => attempt);
  const [error, setError] = useState<string | null>(null);
  const ocr = useOcrStatus();
  /** 영수증에서 채웠으면 덧붙일 안내. null 이면 채운 적이 없다. */
  const [scanned, setScanned] = useState<readonly string[] | null>(null);
  /** 지출을 넣을 때마다 커진다. 그 전에 시작한 인식 결과가 다음 지출 칸을 채우지 않게 한다. */
  const [entry, setEntry] = useState(0);
  const { form, members } = draft;
  const payerId = form.payerId || members[0]?.id;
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
    const problem = attempt((current) => submitExpense(current, localDate(new Date())));
    setError(problem);
    if (problem !== null) return;
    setScanned(null);
    setEntry(entry + 1);
  };
  /** 읽은 항목만 입력 칸에 덮는다. 저장은 사용자가 확인하고 '지출 추가'를 누를 때 한다. */
  const applyReceipt = (receipt: ReceiptDraft): void => {
    const { patch, warnings } = fillQuickFromReceipt(receipt);
    change(patch);
    setScanned(warnings);
  };
  const submitOnEnter = (event: React.KeyboardEvent): void => {
    if (isSubmitEnter(event.nativeEvent)) submit();
  };

  return (
    <Card ref={card} title={form.editingId ? '지출 수정' : '지출 입력'}>
      {!form.editingId && ocr?.ocr_enabled && (
        <ReceiptScan
          key={entry}
          scan={(image, code) => api.scanQuickReceipt(image, code)}
          requiresCode={ocr.ocr_requires_code}
          // 입력하던 값은 이미 이 기기에 저장돼 있어, 카메라에서 돌아와 화면이 새로 열려도 남는다.
          onStart={() => {}}
          onDraft={applyReceipt}
        />
      )}
      {!form.editingId && scanned && (
        <div role="status" className="rounded-xl border border-send p-3 font-semibold text-send">
          {RECEIPT_NOTICE}
          {scanned.map((warning) => (
            <span key={warning} className="block text-sm">
              {warning}
            </span>
          ))}
        </div>
      )}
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
        onChange={(amount) => change({ amount })}
        onEnter={submit}
      />
      <div role="group" aria-label="결제한 사람" className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-sub">결제한 사람</span>
        <div className="flex flex-wrap gap-2">
          {members.map((member) => (
            <Chip
              key={member.id}
              selected={member.id === payerId}
              onClick={() => change({ payerId: member.id })}
            >
              {member.name}
            </Chip>
          ))}
        </div>
      </div>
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
      <Segmented
        label="나누기"
        value={form.splitType}
        options={[
          { value: 'equal', label: '균등' },
          { value: 'exact', label: '직접 지정' },
        ]}
        onChange={(splitType) => change({ splitType })}
      />
      {form.splitType === 'exact' && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          {participants.map((member) => (
            <AmountInput
              key={member.id}
              label={member.name}
              value={form.exact[member.id] ?? ''}
              onChange={(value) => change({ exact: { ...form.exact, [member.id]: value } })}
              onEnter={submit}
            />
          ))}
          <p
            role="status"
            className={`font-semibold ${remainder === 0 ? 'text-sub' : 'text-send'}`}
          >
            <Remainder remainder={remainder} />
          </p>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <Button variant="primary" onClick={submit}>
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
