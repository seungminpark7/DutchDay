import { formatForeign, parseForeign } from '../../../lib/currency';
import { amountOf } from '../../../lib/expense-form';
import type { SheetForm } from '../../../lib/expense-form';
import { isSubmitEnter } from '../../../lib/ime';
import { TextInput, Won } from '../../components/ui';

/** 외화 지출의 금액 칸. 바로 아래에 원화로 얼마인지 보여 준다. */
export function ForeignAmount({
  form,
  change,
  onMinus,
  onEnter,
  enterKeyHint = onEnter ? 'next' : 'done',
}: {
  form: SheetForm;
  change: (patch: Partial<SheetForm>) => void;
  onMinus: () => void;
  /** 다음 칸으로 옮긴다. 없으면 이 칸을 감싼 쪽(focusNextOnEnter)이 옮긴다. */
  onEnter?: () => void;
  enterKeyHint?: 'done' | 'next';
}) {
  const { currency } = form;
  const krw = amountOf(form);
  if (currency === '') return null;
  return (
    <>
      <TextInput
        label={`현지 금액 (${currency})`}
        data-field="foreign"
        inputMode="decimal"
        placeholder="0"
        maxLength={20}
        className="min-h-14 text-right text-2xl! font-bold!"
        value={form.foreign}
        enterKeyHint={enterKeyHint}
        onChange={(event) => {
          const { value } = event.target;
          change({ foreign: value.replace(/[^\d.,]/g, '') });
          if (value.includes('-')) onMinus();
        }}
        onBlur={() => {
          const minor = parseForeign(form.foreign, currency);
          if (minor !== null) change({ foreign: formatForeign(minor, currency) });
        }}
        onKeyDown={(event) => {
          if (!onEnter || !isSubmitEnter(event.nativeEvent)) return;
          event.preventDefault();
          onEnter();
        }}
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
