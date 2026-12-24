/** 방 조회 응답을 화면에 보일 모양으로 바꾸는 순수 함수. */
import type { PlanLineView, RoomExpense, RoomMember, RoomTransfer, RoomView } from './api-types';
import { foreignLabel } from './currency';

export const expenseLabel = (expense: Pick<RoomExpense, 'round_label' | 'title'>): string =>
  [expense.round_label, expense.title].filter(Boolean).join(' ') || '지출';

/** 목록에서 보통 지출과 다른 점. 외화는 현지 금액을 보여 준다. */
export function expenseTags(expense: RoomExpense): string[] {
  const foreign = foreignLabel(expense);
  return [
    expense.paid_from_pool && '회비에서',
    foreign !== null && foreign,
    foreign !== null && expense.billed_krw_amount !== null && '청구액 반영',
    expense.split_type === 'exact' && '직접 지정',
    expense.split_type === 'weight' &&
      new Set(expense.shares.map((share) => share.weight)).size > 1 &&
      '인분',
    expense.shares.some((share) => share.deducted_amount !== 0) && '혼자 먹은 것',
  ].filter((tag) => tag !== false);
}

export const memberName = (members: readonly RoomMember[], id: string): string =>
  members.find((member) => member.member_id === id)?.name ?? '?';

/** 송금 기록의 '누가 → 누구'. 총무가 자기 회비를 맡긴 기록은 보내고 받는 사람이 같다. */
export const transferLabel = (
  members: readonly RoomMember[],
  { from_member_id: from, to_member_id: to }: Pick<RoomTransfer, 'from_member_id' | 'to_member_id'>,
): string =>
  from === to
    ? `${memberName(members, from)} · 회비 입금`
    : `${memberName(members, from)} → ${memberName(members, to)}`;

/** 삭제하지 않은 멤버를 넣은 순서로. */
export const activeMembers = (members: readonly RoomMember[]): RoomMember[] =>
  members.filter((member) => member.deleted_at === null);

export const hostId = (members: readonly RoomMember[]): string =>
  members.find((member) => member.is_host)?.member_id ?? '';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** YYYY-MM-DD → '12월 22일 (화)'. 시간대의 영향을 받지 않는다. */
export function dateLabel(date: string): string {
  const [year = 0, month = 0, day = 0] = date.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()] ?? '';
  return `${month}월 ${day}일 (${weekday})`;
}

export const isPending = (expense: RoomExpense): boolean => expense.approval_status === 'pending';

/**
 * 고치거나 지울 수 있는 지출인지. 승인 방의 참여자는 이 기기에서 올린 승인 대기 지출만 바꿀 수 있다.
 * 서버(src/worker/routes/expenses.ts)도 같은 규칙으로 막는다.
 */
export const canEditExpense = (
  { require_expense_approval, is_locked }: RoomView['room'],
  isHost: boolean,
  expense: RoomExpense,
): boolean =>
  !is_locked && (isHost || !require_expense_approval || (isPending(expense) && expense.is_mine));

/** 정산에 들어간 지출. 총무의 승인을 기다리는 지출은 합계, 메시지, 엑셀에서 뺀다. */
export const approvedOf = (expenses: readonly RoomExpense[]): RoomExpense[] =>
  expenses.filter((expense) => !isPending(expense));

/** 승인된 지출의 합. */
export const totalOf = (expenses: readonly RoomExpense[]): number =>
  approvedOf(expenses).reduce((sum, expense) => sum + expense.amount_krw, 0);

/** 모아둔 회비. 확인된 회비에서 회비로 낸 지출을 뺀다. 표시용이며 정산 계산에는 쓰지 않는다. */
export function poolOf({ transfers, expenses }: Pick<RoomView, 'transfers' | 'expenses'>) {
  const deposited = transfers
    .filter((item) => item.transfer_type === 'pool_deposit' && item.status === 'confirmed')
    .reduce((sum, item) => sum + item.amount_krw, 0);
  const spent = totalOf(expenses.filter((expense) => expense.paid_from_pool));
  return { deposited, spent, left: deposited - spent };
}

export interface RoundGroup {
  readonly round: string | null;
  readonly expenses: readonly RoomExpense[];
}

export interface DateGroup {
  readonly date: string;
  readonly total: number;
  readonly rounds: readonly RoundGroup[];
}

/** 날짜별, 그 안에서 차수별. 서버가 준 순서(날짜, 만든 시각)를 지킨다. */
export function groupExpenses(expenses: readonly RoomExpense[]): DateGroup[] {
  return [...Map.groupBy(expenses, (expense) => expense.expense_date)]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, items]) => ({
      date,
      total: totalOf(items),
      rounds: [...Map.groupBy(items, (expense) => expense.round_label)].map(([round, grouped]) => ({
        round,
        expenses: grouped,
      })),
    }));
}

/** 확인된 금액을 뺀, 아직 오가야 하는 금액. */
export const unpaidOf = (line: PlanLineView): number => line.amount_krw - line.confirmed_krw;

/** 그 사람이 보냈거나 받을 송금 중 총무의 확인을 기다리는 금액. 송금 목록과 같은 줄에서 센다. */
export const pendingOf = (lines: readonly PlanLineView[], memberId: string): number =>
  lines
    .filter((line) => line.from_member_id === memberId || line.to_member_id === memberId)
    .reduce((sum, line) => sum + line.pending_krw, 0);

/** 계획한 금액이 모두 확인된 줄. */
export const isPaid = (line: PlanLineView): boolean => line.amount_krw > 0 && unpaidOf(line) <= 0;

/** 그 사람의 송금이 모두 확인됐는지. 주고받을 것이 없던 사람은 false. */
export function isSettled(lines: readonly PlanLineView[], memberId: string): boolean {
  const mine = lines.filter(
    (line) => line.from_member_id === memberId || line.to_member_id === memberId,
  );
  return mine.length > 0 && mine.every(isPaid);
}

export function progressTotals(lines: readonly PlanLineView[]) {
  return lines.reduce(
    (total, line) => ({
      confirmed: total.confirmed + line.confirmed_krw,
      pending: total.pending + line.pending_krw,
      remaining: total.remaining + line.remaining_krw,
    }),
    { confirmed: 0, pending: 0, remaining: 0 },
  );
}

/**
 * 송금한 뒤 내용이 바뀌어 더 주고받아야 하는 금액. 없으면 0.
 *
 * 이미 송금이 확인된 사람(총무 제외)에게 남아 있는 순잔액을 센다. 아직 보내지 않은 사람의 금액은
 * 원래 남은 금액이므로 세지 않는다. 회비와 미리 보낸 돈은 정산 전에 오간 돈이라 보지 않는다.
 */
export function transferGap({ room, members, expenses, transfers, settlement }: RoomView): number {
  const host = hostId(members);
  const confirmed = transfers.filter(
    ({ status, transfer_type }) => status === 'confirmed' && transfer_type === 'settlement',
  );
  const net = new Map(settlement.balances.map((row) => [row.member_id, row.net_krw]));
  const settled = new Map<string, { at: number; sent: boolean; received: boolean }>();
  for (const transfer of confirmed) {
    const { from_member_id: from, to_member_id: to } = transfer;
    // 확정한 계획을 이행한 송금이다. 순잔액에는 서버가 이미 반영했고 '이전 송금'으로 보지 않는다.
    if (settlement.basis === 'snapshot' && transfer.snapshot_id === settlement.snapshot_id) {
      continue;
    }
    for (const [id, direction] of [
      [from, 'sent'],
      [to, 'received'],
    ] as const) {
      const entry = settled.get(id) ?? { at: transfer.created_at, sent: false, received: false };
      entry.at = Math.min(entry.at, transfer.created_at);
      entry[direction] = true;
      settled.set(id, entry);
    }
  }
  let gap = 0;
  for (const [id, { at, sent, received }] of settled) {
    const value = net.get(id) ?? 0;
    if (id === host || value === 0) continue;
    // 이체 줄이기에서는 한 사람이 여러 번에 나눠 보낼 수 있다. 되돌려 받아야 하거나, 송금 뒤에
    // 지출이 바뀐 경우만 차액이다.
    const partial =
      room.transfer_mode === 'min' &&
      settlement.basis === 'live' &&
      !(sent && value > 0) &&
      !(received && value < 0) &&
      !approvedOf(expenses).some((expense) => expense.updated_at > at);
    if (!partial) gap += Math.abs(value);
  }
  return gap;
}

export interface BreakdownItem {
  readonly expense: RoomExpense;
  /** 내가 분담한 금액. 분담자가 아니면 null. */
  readonly shareKrw: number | null;
  /** 내가 결제한 금액(환불은 음수). 결제하지 않았으면 null. */
  readonly paidKrw: number | null;
}

/** 그 사람이 결제한 금액. 결제하지 않았으면 null. */
export function paidBy(expense: RoomExpense, memberId: string): number | null {
  if (expense.payers) {
    return expense.payers.find((payer) => payer.member_id === memberId)?.amount_krw ?? null;
  }
  return expense.payer_id === memberId ? expense.amount_krw : null;
}

/** 항목별 산출 근거: 내가 결제했거나 분담한 지출. */
export function breakdownOf(expenses: readonly RoomExpense[], memberId: string): BreakdownItem[] {
  return approvedOf(expenses).flatMap((expense) => {
    const share = expense.shares.find((item) => item.member_id === memberId);
    const paidKrw = paidBy(expense, memberId);
    return share || paidKrw !== null
      ? [{ expense, shareKrw: share?.amount_krw ?? null, paidKrw }]
      : [];
  });
}

/** 이체 줄의 버튼 글. 내가 보낼 돈, 내가 받을 돈, 총무가 여는 친구끼리의 줄을 가른다. */
export function transferAction(me: string, fromId: string, toId: string): string {
  if (me !== '' && fromId === me) return '송금하기';
  if (me !== '' && toId === me) return '받기 · QR';
  return '송금 안내 · 기록';
}
