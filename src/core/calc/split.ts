import { CalcError } from './errors';
import type { MemberId, Share, Split } from './types';
import { assertExpenseAmount, assertMemberId, compareId, isNonNegativeInteger } from './validate';

function assertUniqueMembers(ids: readonly MemberId[]): void {
  if (ids.length === 0) throw new CalcError('SPLIT_EMPTY', '분담자가 없습니다.');
  ids.forEach((id) => assertMemberId(id));
  if (new Set(ids).size !== ids.length) {
    throw new CalcError('SPLIT_MEMBER_DUPLICATED', '분담자가 중복되었습니다.');
  }
}

/** 균등 분할: 나머지 r원은 member_id 오름차순 앞의 r명이 1원씩 더 낸다. */
function splitEqual(amountKrw: number, memberIds: readonly MemberId[]): Share[] {
  assertUniqueMembers(memberIds);
  const remainder = amountKrw % memberIds.length;
  const base = (amountKrw - remainder) / memberIds.length;
  return [...memberIds]
    .sort(compareId)
    .map((memberId, index) => ({ memberId, amountKrw: base + (index < remainder ? 1 : 0) }));
}

/** 직접 금액 지정: 합계가 지출액과 정확히 같아야 한다. */
function splitExact(amountKrw: number, shares: readonly Share[]): Share[] {
  assertUniqueMembers(shares.map((share) => share.memberId));
  let sum = 0n;
  for (const share of shares) {
    if (!isNonNegativeInteger(share.amountKrw)) {
      throw new CalcError(
        'SPLIT_SHARE_INVALID',
        `분담액은 0 이상의 정수여야 합니다: ${String(share.amountKrw)}`,
      );
    }
    sum += BigInt(share.amountKrw);
  }
  if (sum !== BigInt(amountKrw)) {
    throw new CalcError('SPLIT_SUM_MISMATCH', `분담 합계 ${sum}원 ≠ 지출액 ${amountKrw}원`);
  }
  return shares
    .map((share) => ({ memberId: share.memberId, amountKrw: share.amountKrw }))
    .sort((a, b) => compareId(a.memberId, b.memberId));
}

/** 가중치 분할: 내림 후 남은 원은 나머지가 큰 순서(동률이면 member_id 오름차순)로 1원씩 배분한다. */
function splitWeight(
  amountKrw: number,
  weights: readonly { readonly memberId: MemberId; readonly weight: number }[],
): Share[] {
  assertUniqueMembers(weights.map((entry) => entry.memberId));
  let weightSum = 0n;
  for (const { weight } of weights) {
    if (!isNonNegativeInteger(weight)) {
      throw new CalcError(
        'SPLIT_WEIGHT_INVALID',
        `가중치는 0 이상의 정수여야 합니다: ${String(weight)}`,
      );
    }
    weightSum += BigInt(weight);
  }
  if (weightSum === 0n) throw new CalcError('SPLIT_WEIGHT_SUM_ZERO', '가중치 합계가 0입니다.');

  const parts = weights
    .map(({ memberId, weight }) => {
      const product = BigInt(amountKrw) * BigInt(weight);
      return {
        memberId,
        floor: Number(product / weightSum),
        remainder: product % weightSum,
      };
    })
    .sort((a, b) =>
      a.remainder === b.remainder
        ? compareId(a.memberId, b.memberId)
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
  const leftover = amountKrw - parts.reduce((sum, part) => sum + part.floor, 0);
  return parts
    .map(({ memberId, floor }, index) => ({
      memberId,
      amountKrw: floor + (index < leftover ? 1 : 0),
    }))
    .sort((a, b) => compareId(a.memberId, b.memberId));
}

/** 선차감: 혼자 먹은 금액을 먼저 빼고 나머지를 나눈 뒤, 그 사람 몫에 도로 더한다. */
function withDeductions(
  amountKrw: number,
  memberIds: readonly MemberId[],
  deductions: readonly Share[],
  splitRest: (restKrw: number) => Share[],
): Share[] {
  const deducted = new Map<MemberId, number>();
  let sum = 0n;
  for (const { memberId, amountKrw: deduction } of deductions) {
    if (!isNonNegativeInteger(deduction)) {
      throw new CalcError(
        'SPLIT_DEDUCTION_INVALID',
        `선차감액은 0 이상의 정수여야 합니다: ${String(deduction)}`,
      );
    }
    if (deducted.has(memberId) || !memberIds.includes(memberId)) {
      throw new CalcError(
        'SPLIT_DEDUCTION_MEMBER_INVALID',
        `선차감 대상자는 중복 없이 분담자여야 합니다: ${String(memberId)}`,
      );
    }
    deducted.set(memberId, deduction);
    sum += BigInt(deduction);
  }
  if (sum > BigInt(amountKrw)) {
    throw new CalcError('SPLIT_DEDUCTION_EXCEEDED', `선차감 합계 ${sum}원 > 지출액 ${amountKrw}원`);
  }
  return splitRest(amountKrw - Number(sum)).map((share) => ({
    memberId: share.memberId,
    amountKrw: share.amountKrw + (deducted.get(share.memberId) ?? 0),
  }));
}

/** 양수 지출. */
function splitPositive(amountKrw: number, split: Split): Share[] {
  switch (split.method) {
    case 'equal':
      return withDeductions(amountKrw, split.memberIds, split.deductions ?? [], (rest) =>
        splitEqual(rest, split.memberIds),
      );
    case 'exact':
      return splitExact(amountKrw, split.shares);
    case 'weight':
      return withDeductions(
        amountKrw,
        split.weights.map((entry) => entry.memberId),
        split.deductions ?? [],
        (rest) => splitWeight(rest, split.weights),
      );
    default:
      throw new CalcError('SPLIT_METHOD_INVALID', '알 수 없는 분담 방식입니다.');
  }
}

/** 부호를 뒤집는다. -0 을 만들지 않고, 정수가 아닌 값은 뒤의 검증이 거부하도록 그대로 둔다. */
const negate = (shares: readonly Share[]): Share[] =>
  shares.map(({ memberId, amountKrw }) => ({
    memberId,
    amountKrw: Number.isSafeInteger(amountKrw) ? 0 - amountKrw : amountKrw,
  }));

function negateSplit(split: Split): Split {
  if (split.method === 'exact') return { ...split, shares: negate(split.shares) };
  return split.deductions ? { ...split, deductions: negate(split.deductions) } : split;
}

/**
 * 지출 1건을 분담액으로 나눈다. 결과는 member_id 오름차순이고 합계는 항상 amountKrw 와 같다.
 * 환불(음수)은 절댓값으로 나눈 뒤 부호를 뒤집으므로, 같은 조건의 지출과 1원까지 상쇄된다.
 */
export function splitExpense(amountKrw: number, split: Split): Share[] {
  assertExpenseAmount(amountKrw);
  return amountKrw > 0
    ? splitPositive(amountKrw, split)
    : negate(splitPositive(-amountKrw, negateSplit(split)));
}
