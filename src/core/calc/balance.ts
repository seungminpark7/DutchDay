import { CalcError } from './errors';
import { resolvePayers } from './payers';
import { splitExpense } from './split';
import type { Expense, Member, MemberBalance, Transfer } from './types';
import { assertAmountKrw, assertMember, compareId, MAX_TOTAL_KRW, requireHost } from './validate';

const TRANSFER_TYPES: readonly string[] = ['settlement', 'pool_deposit', 'advance'];
const TRANSFER_STATUSES: readonly string[] = ['active', 'cancelled'];

interface Tally {
  paid: number;
  share: number;
  sent: number;
  received: number;
}

function assertTransfer(transfer: Transfer): void {
  if (!TRANSFER_TYPES.includes(transfer.type)) {
    throw new CalcError(
      'TRANSFER_TYPE_INVALID',
      `알 수 없는 transfer_type 입니다: ${String(transfer.type)}`,
    );
  }
  if (!TRANSFER_STATUSES.includes(transfer.status)) {
    throw new CalcError(
      'TRANSFER_STATUS_INVALID',
      `알 수 없는 이체 상태입니다: ${String(transfer.status)}`,
    );
  }
  assertAmountKrw(transfer.amountKrw);
}

/**
 * 순잔액 = 결제액 - 분담액 + 보낸 이체 - 받은 이체
 *
 * cancelled 이체만 제외하며 transfer_type 은 계산에 영향을 주지 않는다.
 * 결과는 member_id 오름차순이고 net 합계는 항상 0 이다.
 */
export function computeBalances(
  members: readonly Member[],
  expenses: readonly Expense[],
  transfers: readonly Transfer[],
): MemberBalance[] {
  requireHost(members);
  const tallies = new Map<string, Tally>(
    members.map(({ memberId }) => [memberId, { paid: 0, share: 0, sent: 0, received: 0 }]),
  );
  const tallyOf = (memberId: string): Tally => {
    assertMember(tallies, memberId);
    return tallies.get(memberId) as Tally;
  };

  let total = 0;
  const addToTotal = (amountKrw: number): void => {
    total += amountKrw;
    if (total > MAX_TOTAL_KRW) {
      throw new CalcError('TOTAL_OVERFLOW', `총액이 상한 ${MAX_TOTAL_KRW}원을 넘었습니다.`);
    }
  };

  for (const { payerId, payers, amountKrw, split } of expenses) {
    const shares = splitExpense(amountKrw, split);
    const paid = resolvePayers(amountKrw, payerId, payers);
    addToTotal(Math.abs(amountKrw));
    for (const payer of paid) tallyOf(payer.memberId).paid += payer.amountKrw;
    for (const share of shares) tallyOf(share.memberId).share += share.amountKrw;
  }

  for (const transfer of transfers) {
    assertTransfer(transfer);
    const from = tallyOf(transfer.fromId);
    const to = tallyOf(transfer.toId);
    if (from === to) {
      throw new CalcError('TRANSFER_SELF', `자기 자신에게 이체할 수 없습니다: ${transfer.fromId}`);
    }
    if (transfer.status === 'cancelled') continue;
    addToTotal(transfer.amountKrw);
    from.sent += transfer.amountKrw;
    to.received += transfer.amountKrw;
  }

  return [...tallies]
    .map(([memberId, tally]) => ({
      memberId,
      ...tally,
      net: tally.paid - tally.share + tally.sent - tally.received,
    }))
    .sort((a, b) => compareId(a.memberId, b.memberId));
}
