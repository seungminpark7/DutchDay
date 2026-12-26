import type { BankBody } from '../lib/api-types';
import { BANKS } from '../lib/banks';
import { isKakaoPayLink } from '../lib/kakaopay';
import { badRequest } from './http';
import { MAX_AMOUNT_KRW, MAX_DEFAULT_WEIGHT } from './limits';

export type Fields = Record<string, unknown>;

/** base64url 문자 22자 이상 = 128비트 이상. UUID(하이픈 포함 36자)와 16진수 32자도 통과한다. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,86}$/;
/** 같은 글자를 반복한 값처럼 무작위가 아닌 것이 분명한 키를 거른다. */
const MIN_DISTINCT_CHARS = 8;

const CONTROL_CHARS = /\p{Cc}|\p{Cf}(?<![\u200c\u200d])/u;

export function isToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    TOKEN_PATTERN.test(value) &&
    new Set(value).size >= MIN_DISTINCT_CHARS
  );
}

/** 객체인지, 모르는 필드가 없는지 확인한다. */
export function asFields(value: unknown, name: string, allowed: readonly string[]): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest(`${name}은(는) 객체여야 합니다.`);
  }
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw badRequest(`${name}에 허용하지 않는 필드가 있습니다. 허용: ${allowed.join(', ')}`);
  }
  return value as Fields;
}

export function asArray(value: unknown, name: string, max: number, min = 1): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw badRequest(`${name}은(는) ${min}~${max}개의 배열이어야 합니다.`);
  }
  return value;
}

export function assertUnique(values: readonly unknown[], name: string): void {
  if (new Set(values).size !== values.length) {
    throw badRequest(`${name}에 같은 값이 두 번 들어 있습니다.`);
  }
}

export function asToken(value: unknown, name: string): string {
  if (!isToken(value)) {
    throw badRequest(`${name}은(는) 128비트 이상의 무작위 값(base64url·16진수·UUID)이어야 합니다.`);
  }
  return value;
}

/** 앞뒤 공백과 제어 문자는 고치지 않고 거부한다. 길이는 코드 포인트로 센다. */
export function asText(value: unknown, name: string, max: number): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value !== value.trim() ||
    [...value].length > max ||
    CONTROL_CHARS.test(value)
  ) {
    throw badRequest(`${name}은(는) 앞뒤 공백 없는 1~${max}자여야 합니다.`);
  }
  return value;
}

export function asAmount(value: unknown, name: string, min = 1): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < min ||
    (value as number) > MAX_AMOUNT_KRW
  ) {
    throw badRequest(
      `${name}은(는) ${min}~${MAX_AMOUNT_KRW} 정수(원)여야 합니다.`,
      'AMOUNT_INVALID',
    );
  }
  return value as number;
}

/** 0 이 아닌 금액. 음수는 환불이다. */
export function asSignedAmount(value: unknown, name: string): number {
  const amount = asAmount(value, name, -MAX_AMOUNT_KRW);
  if (amount === 0) throw badRequest(`${name}은(는) 0 이 될 수 없습니다.`, 'AMOUNT_INVALID');
  return amount;
}

export function asInteger(value: unknown, name: string, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw badRequest(`${name}은(는) ${min}~${max} 정수여야 합니다.`);
  }
  return value as number;
}

export const asDefaultWeight = (value: unknown): number =>
  asInteger(value, 'default_weight', 1, MAX_DEFAULT_WEIGHT);

export function asBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw badRequest(`${name}은(는) true 또는 false 여야 합니다.`);
  return value;
}

export function asOneOf<const T extends string | number>(
  value: unknown,
  name: string,
  allowed: readonly T[],
): T {
  if (!allowed.includes(value as T)) {
    throw badRequest(`${name}은(는) ${allowed.join(', ')} 중 하나여야 합니다.`);
  }
  return value as T;
}

/** 실제로 있는 날짜의 YYYY-MM-DD 만 받는다. */
export function asDate(value: unknown, name: string): string {
  const time =
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw badRequest(`${name}은(는) YYYY-MM-DD 날짜여야 합니다.`);
  }
  return value as string;
}

/** 숫자와 하이픈만 받고 숫자는 7~20자리여야 한다. */
export function asBankAccount(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d+(-\d+)*$/.test(value) ||
    !/^\d{7,20}$/.test(value.replaceAll('-', ''))
  ) {
    throw badRequest('account_no 는 숫자 7~20자리(하이픈 허용)여야 합니다.');
  }
  return value;
}

/**
 * 계좌 세 값. 총무의 직접 입력과 참여자의 요청이 함께 쓴다. listed 면 화면의 은행 목록에 있는 이름만
 * 받는다(요청은 총무가 눈으로 확인하므로 은행 이름 자리에 다른 글을 적지 못하게 한다).
 */
export function asBank(value: unknown, { listed = false } = {}): BankBody {
  const bank = asFields(value, 'bank', ['bank_name', 'account_no', 'account_holder']);
  return {
    bank_name: listed
      ? asOneOf(bank.bank_name, 'bank_name', BANKS)
      : asText(bank.bank_name, 'bank_name', 20),
    account_no: asBankAccount(bank.account_no),
    account_holder: asText(bank.account_holder, 'account_holder', 30),
  };
}

/** https://qr.kakaopay.com/ 링크만 받는다. 다른 주소는 고치지 않고 거부한다. */
export function asKakaoPayLink(value: unknown): string {
  if (!isKakaoPayLink(value)) {
    throw badRequest(
      '카카오페이 송금 링크는 https://qr.kakaopay.com/ 주소만 등록할 수 있습니다.',
      'KAKAOPAY_LINK_INVALID',
    );
  }
  return value;
}

/** 원래 길이를 드러내지 않고 끝 4자리만 남긴다. */
export function maskBankAccount(account: string): string {
  return `****${account.replaceAll('-', '').slice(-4)}`;
}
