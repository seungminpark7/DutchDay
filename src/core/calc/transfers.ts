import { CalcError } from './errors';
import type { MemberId, NetBalance, PlanMode, PlannedTransfer, TransferPlan } from './types';
import { assertBalances, assertMember, compareId } from './validate';

/** 잔액이 0 이 아닌 사람이 이 수 이하이면 최소 송금을 Subset DP 로 정확히 구한다. */
export const SUBSET_DP_MAX_MEMBERS = 15;

const byMemberId = (a: NetBalance, b: NetBalance): number => compareId(a.memberId, b.memberId);

/** 방장 경유: 채무자 → 방장을 먼저, 방장 → 채권자를 나중에. 각각 member_id 오름차순. */
function planHub(active: readonly NetBalance[], hostId: MemberId): PlannedTransfer[] {
  const others = active.filter((balance) => balance.memberId !== hostId);
  return [
    ...others
      .filter((balance) => balance.net < 0)
      .map(({ memberId, net }) => ({ fromId: memberId, toId: hostId, amountKrw: -net })),
    ...others
      .filter((balance) => balance.net > 0)
      .map(({ memberId, net }) => ({ fromId: hostId, toId: memberId, amountKrw: net })),
  ];
}

/**
 * 남은 금액이 가장 큰 채무자가 가장 큰 채권자에게 보내기를 반복한다. 동률이면 member_id 오름차순.
 * 한 번 보낼 때마다 적어도 한 명이 0 이 되고 마지막에는 둘 다 0 이 되므로 최대 n-1 건이다.
 */
function planGreedy(active: readonly NetBalance[]): PlannedTransfer[] {
  const remaining = new Map(active.map(({ memberId, net }) => [memberId, net]));
  const transfers: PlannedTransfer[] = [];
  for (;;) {
    let debtor: NetBalance | undefined;
    let creditor: NetBalance | undefined;
    // active 가 member_id 오름차순이므로 엄격한 비교만으로 동률 규칙이 지켜진다.
    for (const [memberId, net] of remaining) {
      if (net < (debtor?.net ?? 0)) debtor = { memberId, net };
      if (net > (creditor?.net ?? 0)) creditor = { memberId, net };
    }
    if (!debtor || !creditor) return transfers;
    const amountKrw = Math.min(-debtor.net, creditor.net);
    transfers.push({ fromId: debtor.memberId, toId: creditor.memberId, amountKrw });
    remaining.set(debtor.memberId, debtor.net + amountKrw);
    remaining.set(creditor.memberId, creditor.net - amountKrw);
  }
}

/**
 * 합계 0 인 그룹이 가장 많아지도록 나눈다. 최소 송금 건수 = 인원 - 그룹 수.
 *
 * best[mask] = mask 를 한 명씩 쌓아 갈 때 누적 합이 0 이 되는 횟수의 최댓값
 */
function partitionZeroSum(active: readonly NetBalance[]): NetBalance[][] {
  const size = 1 << active.length;
  const sums = new Float64Array(size);
  const best = new Uint8Array(size);
  const lastAdded = new Uint8Array(size);
  for (let mask = 1; mask < size; mask += 1) {
    let bestPrevious = -1;
    active.forEach(({ net }, index) => {
      const bit = 1 << index;
      if ((mask & bit) === 0) return;
      const previous = mask ^ bit;
      sums[mask] = (sums[previous] ?? 0) + net;
      const score = best[previous] ?? 0;
      if (score > bestPrevious) {
        bestPrevious = score;
        lastAdded[mask] = index;
      }
    });
    best[mask] = bestPrevious + (sums[mask] === 0 ? 1 : 0);
  }

  const groups: NetBalance[][] = [];
  let group: NetBalance[] = [];
  for (let mask = size - 1; mask > 0;) {
    // 누적 합이 0 인 지점이 그룹 경계다.
    if (sums[mask] === 0) {
      group = [];
      groups.push(group);
    }
    const index = lastAdded[mask] ?? 0;
    const member = active[index];
    if (member) group.push(member);
    mask ^= 1 << index;
  }
  return groups;
}

/** 잔액을 모두 0 으로 만드는 송금 목록을 만든다. */
export function createTransferPlan(
  balances: readonly NetBalance[],
  hostId: MemberId,
  mode: PlanMode,
): TransferPlan {
  if (mode !== 'hub' && mode !== 'min') {
    throw new CalcError('PLAN_MODE_INVALID', `알 수 없는 송금 모드입니다: ${String(mode)}`);
  }
  assertBalances(balances);
  assertMember(new Set(balances.map((balance) => balance.memberId)), hostId);

  const active = balances.filter((balance) => balance.net !== 0).sort(byMemberId);
  if (mode === 'hub') return { algorithm: 'hub', transfers: planHub(active, hostId) };

  const exact = active.length <= SUBSET_DP_MAX_MEMBERS;
  const groups = exact ? partitionZeroSum(active) : [active];
  return {
    algorithm: exact ? 'subset-dp' : 'greedy',
    transfers: groups
      .flatMap((group) => planGreedy(group.sort(byMemberId)))
      .sort((a, b) => compareId(a.fromId, b.fromId) || compareId(a.toId, b.toId)),
  };
}
