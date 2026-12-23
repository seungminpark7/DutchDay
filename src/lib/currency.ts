/** 외화 입력. 금액과 환율은 글자를 그대로 정수로 읽어 부동소수점 오차가 끼지 않게 한다. */
import { convertToKrw, formatFxRate, FX_MINOR_DIGITS } from '../core/calc';
import type { FxCurrency } from '../core/calc';
import { formatDigits, MAX_AMOUNT_KRW } from './amount';
import type { RoomExpense } from './api-types';

export type { FxCurrency };

/** src/worker/limits.ts 와 같다. 외화 1단위당 100만 원. */
export const MAX_FX_RATE_SCALED = 1_000_000_000_000;

/** 자주 가는 여행지 순서. */
export const CURRENCIES: readonly { readonly code: FxCurrency; readonly name: string }[] = [
  { code: 'JPY', name: '일본 엔' },
  { code: 'USD', name: '미국 달러' },
  { code: 'EUR', name: '유로' },
  { code: 'VND', name: '베트남 동' },
  { code: 'THB', name: '태국 바트' },
  { code: 'CNY', name: '중국 위안' },
  { code: 'TWD', name: '대만 달러' },
  { code: 'HKD', name: '홍콩 달러' },
  { code: 'SGD', name: '싱가포르 달러' },
  { code: 'PHP', name: '필리핀 페소' },
  { code: 'GBP', name: '영국 파운드' },
  { code: 'AUD', name: '호주 달러' },
];

export const isFxCurrency = (value: unknown): value is FxCurrency =>
  typeof value === 'string' && Object.hasOwn(FX_MINOR_DIGITS, value);

/** 은행이 100 단위로 고시하는 통화는 100 의 자릿수(2), 나머지는 0. */
const quoteDigits = (currency: FxCurrency): number =>
  currency === 'JPY' || currency === 'VND' ? 2 : 0;

/** '100 JPY', '1 USD'. 환율 칸의 기준. */
export const quoteLabel = (currency: FxCurrency): string =>
  `${10 ** quoteDigits(currency)} ${currency}`;

/** 100 단위 통화를 1 단위 환율로 적었다고 볼 만큼 낮은 값(원)과 그때의 안내. */
const RATE_HINTS: Partial<Record<FxCurrency, { readonly below: number; readonly text: string }>> = {
  JPY: { below: 100, text: '100엔 기준 환율이에요. 예: 925' },
  // 100동은 5~6원이라 엔과 같은 기준을 쓰면 맞는 환율에도 안내가 뜬다.
  VND: { below: 1, text: '100동 기준 환율이에요. 예: 5.5' },
};

/** 환율이 비정상으로 낮으면 안내 문구, 아니면 null. 저장을 막지는 않는다. */
export function rateHint(text: string, currency: FxCurrency): string | null {
  const hint = RATE_HINTS[currency];
  const scaled = parseRate(text, currency);
  if (!hint || scaled === null) return null;
  return scaled < hint.below * 10 ** (6 - quoteDigits(currency)) ? hint.text : null;
}

/** '1,234.5' 를 소수 digits 자리 정수로 읽는다. 읽을 수 없거나 0 이면 null. */
function parseDecimal(text: string, digits: number): number | null {
  const match = /^(\d{1,15})(?:\.(\d*))?$/.exec(text.trim().replaceAll(',', ''));
  const fraction = match?.[2] ?? '';
  if (!match || fraction.length > digits) return null;
  const value = Number(`${match[1]}${fraction.padEnd(digits, '0')}`);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** parseDecimal 의 역. */
function formatDecimal(value: number, digits: number): string {
  const text = String(value).padStart(digits + 1, '0');
  const whole = formatDigits(text.slice(0, text.length - digits));
  return digits === 0 ? whole : `${whole}.${text.slice(-digits)}`;
}

/** 현지 금액 → 통화 최소 단위 정수(USD 12.34 → 1234). */
export function parseForeign(text: string, currency: FxCurrency): number | null {
  const minor = parseDecimal(text, FX_MINOR_DIGITS[currency]);
  return minor !== null && minor <= MAX_AMOUNT_KRW ? minor : null;
}

export const formatForeign = (minor: number, currency: FxCurrency): string =>
  formatDecimal(minor, FX_MINOR_DIGITS[currency]);

/** 고시 단위(엔·동은 100, 나머지는 1)당 원화 → 외화 1단위당 원화 × 1,000,000 정수. */
export function parseRate(text: string, currency: FxCurrency): number | null {
  const scaled = parseDecimal(text, 6 - quoteDigits(currency));
  return scaled !== null && scaled <= MAX_FX_RATE_SCALED ? scaled : null;
}

export const formatRate = (scaled: number, currency: FxCurrency): string =>
  formatDecimal(scaled, 6 - quoteDigits(currency)).replace(/\.?0+$/, '');

/** 엔진과 서버가 쓰는 것과 같은 계산. 원화 1원 미만이거나 상한을 넘으면 null. */
export function foreignToKrw(minor: number, currency: FxCurrency, scaled: number): number | null {
  try {
    const krw = convertToKrw({
      amountMinor: minor,
      minorDigits: FX_MINOR_DIGITS[currency],
      fxRate: formatFxRate(scaled),
    });
    return krw <= MAX_AMOUNT_KRW ? krw : null;
  } catch {
    return null;
  }
}

/** 이 방에서 그 통화에 마지막으로 쓴 환율. 다시 찾아 적지 않게 한다. */
export function lastRate(expenses: readonly RoomExpense[], currency: FxCurrency): string {
  const last = expenses
    .filter((expense) => expense.currency === currency)
    .reduce<RoomExpense | null>(
      (latest, expense) => (latest && latest.created_at >= expense.created_at ? latest : expense),
      null,
    );
  return last?.fx_rate_snapshot == null ? '' : formatRate(last.fx_rate_snapshot, currency);
}

/** '1,000 JPY', '12.34 USD'. 환불이면 부호를 뺀다. */
export function foreignLabel(expense: RoomExpense): string | null {
  const { currency, original_amount } = expense;
  if (currency === null || original_amount === null) return null;
  return `${formatForeign(Math.abs(original_amount), currency)} ${currency}`;
}
