import { calculateSettlement } from '../core/calc';
import type { SettlementResult } from '../core/calc';
import { RULES_VERSION } from './limits';
import type { TransferRow } from './rows';
import type { RoomState } from './state';

export interface BalanceView {
  member_id: string;
  paid_krw: number;
  share_krw: number;
  sent_krw: number;
  received_krw: number;
  /** 반올림 전 순잔액. */
  raw_net_krw: number;
  /** 반올림 후 순잔액. 송금 계획의 근거다. */
  net_krw: number;
}

export interface PlanLine {
  from_member_id: string;
  to_member_id: string;
  amount_krw: number;
}

export interface PlanLineView extends PlanLine {
  confirmed_krw: number;
  pending_krw: number;
  /** 아직 기록되지 않은 금액 = 계획 - 확인 - 확인 대기. */
  remaining_krw: number;
}

export interface SettlementView {
  /** live: 매번 계산한 추천안. snapshot: 확정 시점에 고정한 계획. */
  basis: 'live' | 'snapshot';
  snapshot_id: string | null;
  settled_at: number | null;
  rules_version: string;
  algorithm: string;
  applied_unit: number;
  fallback_applied: boolean;
  balances: BalanceView[];
  transfers: PlanLineView[];
}

/**
 * DB 상태를 엔진 입력으로 바꿔 계산한다.
 *
 * - approved 지출만 넘긴다. 총무의 승인을 기다리는 지출(pending)은 정산에 들어가지 않는다.
 * - confirmed 이체만 active 로 넘긴다. pending 과 cancelled 는 제외한다(RULES.md DD-3).
 * - 방장 본인 회비(from = to 인 pool_deposit)는 순잔액에 영향이 없고 엔진이 거부하므로 제외한다.
 * - 분담액은 저장된 값이 사실이므로 split_type 과 무관하게 exact 로 넘긴다. 선차감·인분·환불·환율은
 *   저장할 때 이미 분담액에 반영했다. 회비 지출 표시(paid_from_pool)는 계산에 쓰지 않는다(DD-11).
 */
export function calculateLive({
  room,
  members,
  expenses,
  shares,
  payers,
  transfers,
}: RoomState): SettlementResult {
  const sharesByExpense = new Map<string, { memberId: string; amountKrw: number }[]>();
  for (const share of shares) {
    const entry = { memberId: share.member_id, amountKrw: share.amount_krw };
    const list = sharesByExpense.get(share.expense_id);
    if (list) list.push(entry);
    else sharesByExpense.set(share.expense_id, [entry]);
  }
  const payersByExpense = Map.groupBy(payers, (payer) => payer.expense_id);
  return calculateSettlement({
    members: members.map((member) => ({
      memberId: member.member_id,
      isHost: member.is_host === 1,
    })),
    expenses: expenses
      .filter((expense) => expense.approval_status === 'approved')
      .map((expense) => {
        const paid = payersByExpense.get(expense.expense_id);
        return {
          payerId: expense.payer_id,
          ...(paid && {
            payers: paid.map((payer) => ({
              memberId: payer.member_id,
              amountKrw: payer.amount_krw,
            })),
          }),
          amountKrw: expense.amount_krw,
          split: { method: 'exact', shares: sharesByExpense.get(expense.expense_id) ?? [] },
        };
      }),
    transfers: transfers
      .filter(
        (transfer) =>
          transfer.status === 'confirmed' && transfer.from_member_id !== transfer.to_member_id,
      )
      .map((transfer) => ({
        type: transfer.transfer_type,
        status: 'active',
        fromId: transfer.from_member_id,
        toId: transfer.to_member_id,
        amountKrw: transfer.amount_krw,
      })),
    rounding: { unit: room.rounding_unit, mode: room.rounding_mode },
    planMode: room.transfer_mode,
  });
}

export function toBalanceViews({ rawBalances, rounding }: SettlementResult): BalanceView[] {
  const rounded = new Map(rounding.balances.map(({ memberId, net }) => [memberId, net]));
  return rawBalances.map(({ memberId, paid, share, sent, received, net }) => ({
    member_id: memberId,
    paid_krw: paid,
    share_krw: share,
    sent_krw: sent,
    received_krw: received,
    raw_net_krw: net,
    net_krw: rounded.get(memberId) ?? net,
  }));
}

export function toPlanLines({ plan }: SettlementResult): PlanLine[] {
  return plan.transfers.map(({ fromId, toId, amountKrw }) => ({
    from_member_id: fromId,
    to_member_id: toId,
    amount_krw: amountKrw,
  }));
}

/** 계획의 각 줄에 기록된 송금을 대응시킨다. 계획에는 같은 (보내는 사람, 받는 사람) 쌍이 한 번만 나온다. */
function withProgress(
  lines: readonly PlanLine[],
  recorded: readonly TransferRow[],
): PlanLineView[] {
  const sum = (line: PlanLine, status: TransferRow['status']): number =>
    recorded.reduce(
      (total, transfer) =>
        transfer.status === status &&
        transfer.from_member_id === line.from_member_id &&
        transfer.to_member_id === line.to_member_id
          ? total + transfer.amount_krw
          : total,
      0,
    );
  return lines.map((line) => {
    const confirmed = sum(line, 'confirmed');
    const pending = sum(line, 'pending');
    return {
      ...line,
      confirmed_krw: confirmed,
      pending_krw: pending,
      remaining_krw: Math.max(0, line.amount_krw - confirmed - pending),
    };
  });
}

/**
 * 확정한 뒤 확인된 송금을 스냅샷 순잔액에 더한다. 저장한 스냅샷은 그대로이고 응답만 달라진다.
 * 계획과 반올림은 다시 계산하지 않으므로, 계획대로 다 보내면 정확히 0 이 된다.
 */
function withConfirmed(
  balances: readonly BalanceView[],
  recorded: readonly TransferRow[],
): BalanceView[] {
  const sent = new Map<string, number>();
  const received = new Map<string, number>();
  const add = (map: Map<string, number>, id: string, amount: number): void => {
    map.set(id, (map.get(id) ?? 0) + amount);
  };
  for (const { status, from_member_id: from, to_member_id: to, amount_krw } of recorded) {
    if (status !== 'confirmed' || from === to) continue;
    add(sent, from, amount_krw);
    add(received, to, amount_krw);
  }
  return balances.map((row) => {
    const out = sent.get(row.member_id) ?? 0;
    const into = received.get(row.member_id) ?? 0;
    return {
      ...row,
      sent_krw: row.sent_krw + out,
      received_krw: row.received_krw + into,
      raw_net_krw: row.raw_net_krw + out - into,
      net_krw: row.net_krw + out - into,
    };
  });
}

/** 확정된 방은 스냅샷을, 열린 방은 지금 계산한 결과를 보여 준다. */
export function buildSettlement(state: RoomState): SettlementView {
  const { room, snapshot, transfers } = state;
  if (room.is_locked === 1) {
    if (!snapshot) throw new Error('locked room without snapshot');
    const recorded = transfers.filter((transfer) => transfer.snapshot_id === snapshot.snapshot_id);
    return {
      basis: 'snapshot',
      snapshot_id: snapshot.snapshot_id,
      settled_at: snapshot.created_at,
      rules_version: snapshot.rules_version,
      algorithm: snapshot.algorithm,
      applied_unit: snapshot.applied_unit,
      fallback_applied: snapshot.fallback_applied === 1,
      balances: withConfirmed(JSON.parse(snapshot.balances_json) as BalanceView[], recorded),
      transfers: withProgress(JSON.parse(snapshot.plan_json) as PlanLine[], recorded),
    };
  }
  const result = calculateLive(state);
  return {
    basis: 'live',
    snapshot_id: null,
    settled_at: null,
    rules_version: RULES_VERSION,
    algorithm: result.plan.algorithm,
    applied_unit: result.rounding.appliedUnit,
    fallback_applied: result.rounding.fallbackApplied,
    balances: toBalanceViews(result),
    // confirmed 는 순잔액에 이미 반영됐으므로 확인 대기 금액만 대응시킨다.
    transfers: withProgress(
      toPlanLines(result),
      transfers.filter((transfer) => transfer.status === 'pending'),
    ),
  };
}
