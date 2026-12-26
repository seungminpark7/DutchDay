import { CalcError } from './errors';
import type { Member, MemberId, NetBalance } from './types';

/**
 * 한 방의 지출 + 유효 이체 총액 상한.
 * Number.MAX_SAFE_INTEGER 보다 약 7조 원 작아서, 합산·반올림 중간값도 항상 정확한 정수로 남는다.
 */
export const MAX_TOTAL_KRW = 9_000_000_000_000_000;

/** member_id 오름차순. 로케일에 따라 달라지는 localeCompare 는 쓰지 않는다. */
export function compareId(a: MemberId, b: MemberId): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

export function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

export function assertAmountKrw(value: unknown): asserts value is number {
  if (!isPositiveInteger(value)) {
    throw new CalcError('AMOUNT_INVALID', `금액은 양의 정수(원)여야 합니다: ${String(value)}`);
  }
}

/** 지출액. 음수는 환불이다. */
export function assertExpenseAmount(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || value === 0) {
    throw new CalcError(
      'AMOUNT_INVALID',
      `지출액은 0이 아닌 정수(원)여야 합니다: ${String(value)}`,
    );
  }
}

export function assertMember(ids: { has(id: MemberId): boolean }, id: MemberId): void {
  if (!ids.has(id)) {
    throw new CalcError('MEMBER_NOT_FOUND', `방에 없는 member_id 입니다: ${String(id)}`);
  }
}

/** 타입이 지켜지지 않은 입력(JSON 등)도 거부한다. */
export function assertMemberId(id: unknown): asserts id is MemberId {
  if (typeof id !== 'string' || id === '') {
    throw new CalcError('MEMBER_ID_INVALID', 'member_id 는 빈 값이 아닌 문자열이어야 합니다.');
  }
}

/** 멤버 목록을 검증하고 방장 ID 를 돌려준다. */
export function requireHost(members: readonly Member[]): MemberId {
  const seen = new Set<MemberId>();
  let hostId: MemberId | undefined;
  let hostCount = 0;
  for (const { memberId, isHost } of members) {
    assertMemberId(memberId);
    if (seen.has(memberId)) {
      throw new CalcError('MEMBER_DUPLICATED', `member_id 가 중복되었습니다: ${memberId}`);
    }
    seen.add(memberId);
    if (isHost === true) {
      hostId = memberId;
      hostCount += 1;
    }
  }
  if (hostId === undefined) throw new CalcError('HOST_MISSING', '방장이 없습니다.');
  if (hostCount > 1) throw new CalcError('HOST_DUPLICATED', `방장이 ${hostCount}명입니다.`);
  return hostId;
}

/** 잔액 목록이 정수이고 ID 가 고유하며 합계가 0 이고 총액 상한 안인지 확인한다. */
export function assertBalances(balances: readonly NetBalance[]): void {
  const seen = new Set<MemberId>();
  let sum = 0n;
  let credit = 0n;
  for (const { memberId, net } of balances) {
    assertMemberId(memberId);
    if (seen.has(memberId)) {
      throw new CalcError('MEMBER_DUPLICATED', `member_id 가 중복되었습니다: ${memberId}`);
    }
    seen.add(memberId);
    if (!Number.isSafeInteger(net)) {
      throw new CalcError('BALANCE_INVALID', `잔액은 정수여야 합니다: ${String(net)}`);
    }
    sum += BigInt(net);
    if (net > 0) credit += BigInt(net);
  }
  if (sum !== 0n) throw new CalcError('BALANCE_NOT_ZERO_SUM', `잔액 합계가 ${sum}원입니다.`);
  if (credit > BigInt(MAX_TOTAL_KRW)) {
    throw new CalcError('TOTAL_OVERFLOW', `잔액 합계가 상한 ${MAX_TOTAL_KRW}원을 넘었습니다.`);
  }
}
