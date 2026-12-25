/** 영수증 인식 결과를 지출 시트의 입력값으로 옮긴다. 저장하지 않으며 사용자가 확인하고 고친다. */
import { formatDigits, MAX_AMOUNT_KRW } from './amount';
import type { ReceiptDraft, RoomExpense } from './api-types';
import { formatForeign, isFxCurrency, lastRate, parseForeign } from './currency';
import { MEMO_MAX } from './expense-form';
import type { SheetForm } from './expense-form';
import type { ExpenseForm } from './quick';
import { cleanTitle, neutralizeFormula } from './import-rows';
import { redactAccountNumbers } from './text';

export const RECEIPT_NOTICE = '자동 인식 결과입니다. 금액을 꼭 확인해 주세요';

const UNCERTAIN = '글자가 흐리거나 잘려 금액이 다를 수 있어요. 영수증과 비교해 주세요.';

export interface FilledReceipt {
  /** 읽은 항목만 담는다. 읽지 못한 칸은 사용자가 적은 값이 남는다. */
  readonly patch: Partial<SheetForm>;
  /** 안내에 덧붙일 말. */
  readonly warnings: readonly string[];
}

/** 원화 금액. '12000.00' 처럼 1원 미만이 0 인 것만 받는다. parseAmount 는 소수점을 지워 버려 쓰지 않는다. */
function parseWon(text: string): number | null {
  const digits = /^(\d+)(?:\.0+)?$/.exec(text)?.[1];
  const amount = Number(digits);
  return digits && amount > 0 && amount <= MAX_AMOUNT_KRW ? amount : null;
}

const itemsMemo = (items: ReceiptDraft['items']): string =>
  items
    .map(({ name, price }) => {
      if (price === null) return name;
      const [whole = '', fraction] = price.split('.');
      const amount = formatDigits(whole);
      return `${name} ${fraction && Number(fraction) > 0 ? `${amount}.${fraction}` : amount}`;
    })
    .join(' · ');

/** 인식한 글자를 메모 칸에 넣을 수 있게 다듬는다. */
export const toMemo = (text: string): string =>
  [...neutralizeFormula(redactAccountNumbers(text))].slice(0, MEMO_MAX).join('').trim();

export function fillFromReceipt(
  form: SheetForm,
  draft: ReceiptDraft,
  { expenses, today }: { expenses: readonly RoomExpense[]; today: string },
): FilledReceipt {
  const patch: { -readonly [K in keyof SheetForm]?: SheetForm[K] } = {};
  const warnings: string[] = [];
  const { total, currency, merchant, date, uncertain, items } = draft;
  let unsupported = '';

  if (currency === null || currency === 'KRW') {
    const won = total === null ? null : parseWon(total);
    if (won !== null) {
      Object.assign(patch, {
        amount: formatDigits(String(won)),
        currency: '',
        foreign: '',
        rate: '',
        billed: '',
      });
    } else {
      warnings.push('금액은 읽지 못했어요. 직접 적어 주세요.');
    }
  } else if (isFxCurrency(currency)) {
    const minor = total === null ? null : parseForeign(total, currency);
    const rate = form.currency === currency && form.rate ? form.rate : lastRate(expenses, currency);
    Object.assign(patch, {
      currency,
      foreign: minor === null ? '' : formatForeign(minor, currency),
      rate,
      amount: '',
      billed: '',
    });
    if (minor === null) warnings.push('금액은 읽지 못했어요. 직접 적어 주세요.');
    warnings.push(rate ? `${currency} 환율을 확인해 주세요.` : `${currency} 환율을 적어 주세요.`);
  } else {
    unsupported = total === null ? currency : `${total} ${currency}`;
    warnings.push(`${currency}는 지원하지 않는 통화예요. 원화로 낸 금액을 적어 주세요.`);
  }

  if (uncertain && total !== null) warnings.push(UNCERTAIN);

  const title = merchant === null ? '' : cleanTitle(merchant);
  if (title) patch.title = title;
  // 앞날의 날짜는 잘못 읽은 것이다.
  if (date !== null && date <= today) patch.date = date;
  const memo = toMemo([unsupported, itemsMemo(items)].filter(Boolean).join(' · '));
  if (memo) patch.memo = memo;
  return { patch, warnings };
}

/**
 * 빠른 정산에는 내용과 원화 금액만 채운다. 외화 칸이 없으므로 외화 영수증은 금액을 비워 두고 알린다.
 * 원화 입력과 마찬가지로 읽지 못한 칸은 사용자가 적은 값이 남는다.
 */
export function fillQuickFromReceipt({ total, currency, merchant, uncertain }: ReceiptDraft): {
  readonly patch: Partial<Pick<ExpenseForm, 'amount' | 'title'>>;
  readonly warnings: readonly string[];
} {
  const patch: { amount?: string; title?: string } = {};
  const warnings: string[] = [];
  if (currency !== null && currency !== 'KRW') {
    const read = total === null ? currency : `${total} ${currency}`;
    warnings.push(`${read} 영수증이에요. 원화로 낸 금액을 적어 주세요.`);
  } else {
    const won = total === null ? null : parseWon(total);
    if (won !== null) patch.amount = formatDigits(String(won));
    else warnings.push('금액은 읽지 못했어요. 직접 적어 주세요.');
  }
  if (uncertain && total !== null) warnings.push(UNCERTAIN);
  const title = merchant === null ? '' : cleanTitle(merchant);
  if (title) patch.title = title;
  return { patch, warnings };
}
