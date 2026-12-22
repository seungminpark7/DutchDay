import { computeBalances } from './balance';
import { applyRounding } from './rounding';
import { createTransferPlan } from './transfers';
import type { SettlementInput, SettlementResult } from './types';
import { requireHost } from './validate';

/** 잔액 계산 → 반올림 1회 → 송금 계획. 입력을 바꾸지 않는 순수 함수다. */
export function calculateSettlement({
  members,
  expenses,
  transfers,
  rounding: { unit, mode, absorberId: requestedAbsorberId } = { unit: 1, mode: 'nearest' },
  planMode = 'hub',
}: SettlementInput): SettlementResult {
  const hostId = requireHost(members);
  const absorberId = requestedAbsorberId ?? hostId;
  const rawBalances = computeBalances(members, expenses, transfers);
  const rounding = applyRounding(rawBalances, { unit, mode, absorberId });
  const plan = createTransferPlan(rounding.balances, hostId, planMode);
  return { hostId, absorberId, rawBalances, rounding, plan };
}
