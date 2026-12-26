import { CalcError } from './errors';
import type { MemberId, Payer } from './types';
import { assertMemberId } from './validate';

/**
 * 누가 얼마를 냈는지. payers 가 없으면 payerId 가 전액을 냈다(docs/RULES.md §2.2).
 * 결제 금액의 합계는 항상 지출액과 같다.
 */
export function resolvePayers(
  amountKrw: number,
  payerId: MemberId,
  payers?: readonly Payer[],
): readonly Payer[] {
  assertMemberId(payerId);
  if (payers === undefined) return [{ memberId: payerId, amountKrw }];
  if (payers.length < 2) {
    throw new CalcError(
      'PAYERS_TOO_FEW',
      `복수 결제자는 2명 이상이어야 합니다: ${payers.length}명`,
    );
  }
  for (const { memberId } of payers) assertMemberId(memberId);
  const ids = new Set(payers.map((payer) => payer.memberId));
  if (ids.size !== payers.length) {
    throw new CalcError('PAYER_DUPLICATED', '결제자가 중복되었습니다.');
  }
  if (!ids.has(payerId)) {
    throw new CalcError('PAYER_NOT_LISTED', `대표 결제자가 결제자 목록에 없습니다: ${payerId}`);
  }
  let sum = 0n;
  for (const payer of payers) {
    if (
      !Number.isSafeInteger(payer.amountKrw) ||
      payer.amountKrw === 0 ||
      payer.amountKrw < 0 !== amountKrw < 0
    ) {
      throw new CalcError(
        'PAYER_AMOUNT_INVALID',
        `결제 금액은 지출액과 부호가 같은 0이 아닌 정수여야 합니다: ${String(payer.amountKrw)}`,
      );
    }
    sum += BigInt(payer.amountKrw);
  }
  if (sum !== BigInt(amountKrw)) {
    throw new CalcError('PAYERS_SUM_MISMATCH', `결제 합계 ${sum}원 ≠ 지출액 ${amountKrw}원`);
  }
  return payers;
}
