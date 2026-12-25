import type { KeyboardEvent } from 'react';
import { formatForeign, parseForeign } from '../../../lib/currency';
import { amountOf } from '../../../lib/expense-form';
import type { SheetForm } from '../../../lib/expense-form';
import { TextInput, Won } from '../../components/ui';

/** 외화 지출의 금액 칸. 바로 아래에 원화로 얼마인지 보여 준다. */
export function ForeignAmount({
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
