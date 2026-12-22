import { CalcError } from './errors';
import { isPositiveInteger } from './validate';

/** 환율은 소수 6자리까지를 정수로 바꿔 다룬다. */
export const FX_RATE_SCALE = 1_000_000n;

const FX_RATE_PATTERN = /^(\d{1,15})(?:\.(\d{1,6}))?$/;

/** 환율을 `fx_rate * 1,000,000` 정수로 바꾼다. 부동소수점 곱셈을 쓰지 않고 10진 표기를 그대로 읽는다. */
export function scaleFxRate(fxRate: string | number): bigint {
  const match = FX_RATE_PATTERN.exec(String(fxRate));
  const scaled = match
    ? BigInt(match[1] ?? '') * FX_RATE_SCALE + BigInt((match[2] ?? '').padEnd(6, '0'))
    : 0n;
  if (scaled <= 0n) {
    throw new CalcError(
      'FX_RATE_INVALID',
      `환율은 소수 6자리 이하의 양수여야 합니다: ${String(fxRate)}`,
    );
  }
  return scaled;
}

/** 저장한 환율 정수를 10진 표기로 되돌린다. scaleFxRate 의 역이다. */
export function formatFxRate(scaled: number): string {
  if (!isPositiveInteger(scaled)) {
    throw new CalcError('FX_RATE_INVALID', `환율 정수가 올바르지 않습니다: ${String(scaled)}`);
  }
  const value = BigInt(scaled);
  const fraction = String(value % FX_RATE_SCALE)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return `${value / FX_RATE_SCALE}${fraction === '' ? '' : `.${fraction}`}`;
}

/** 지원하는 외화와 소수 자릿수(ISO 4217). KRW 는 외화가 아니다. */
export const FX_MINOR_DIGITS = {
  JPY: 0,
  USD: 2,
  EUR: 2,
  VND: 0,
  THB: 2,
  CNY: 2,
  TWD: 2,
  HKD: 2,
  SGD: 2,
  PHP: 2,
  GBP: 2,
  AUD: 2,
} as const;

export type FxCurrency = keyof typeof FX_MINOR_DIGITS;

export interface FxInput {
  /** 외화 최소 단위 정수. 예: USD 12.34 → 1234, JPY 1000 → 1000 */
  readonly amountMinor: number;
  /** 통화의 소수 자릿수. 예: USD 2, JPY 0 */
  readonly minorDigits: number;
  /** 외화 1단위(1 USD, 1 JPY)당 원화 */
  readonly fxRate: string | number;
}

/** 외화를 원화 정수로 환산한다. 1원 미만은 반올림하며 정확히 0.5원이면 올린다. */
export function convertToKrw({ amountMinor, minorDigits, fxRate }: FxInput): number {
  if (!isPositiveInteger(amountMinor)) {
    throw new CalcError(
      'FX_AMOUNT_INVALID',
      `외화 금액은 최소 단위의 양의 정수여야 합니다: ${String(amountMinor)}`,
    );
  }
  if (!Number.isInteger(minorDigits) || minorDigits < 0 || minorDigits > 4) {
    throw new CalcError(
      'FX_MINOR_DIGITS_INVALID',
      `통화 소수 자릿수는 0~4 정수여야 합니다: ${String(minorDigits)}`,
    );
  }
  const numerator = BigInt(amountMinor) * scaleFxRate(fxRate);
  const denominator = 10n ** BigInt(minorDigits) * FX_RATE_SCALE;
  const krw = (2n * numerator + denominator) / (2n * denominator);
  if (krw < 1n || krw > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CalcError(
      'FX_RESULT_OUT_OF_RANGE',
      `환산 결과를 지출액으로 쓸 수 없습니다: ${krw}원`,
    );
  }
  return Number(krw);
}
