import { describe, expect, it } from 'vitest';
import type { BalanceView, RoomExpense, RoomMember, RoomTransfer, RoomView } from '../api-types';
import {
  breakdownOf,
  canEditExpense,
  dateLabel,
  groupExpenses,
  isSettled,
  pendingOf,
  poolOf,
  progressTotals,
  totalOf,
  transferGap,
  transferAction,
  transferLabel,
} from '../room-view';
import { PLAIN_EXPENSE, token } from './memory';

const host = token('host');
const amy = token('amy');
const bob = token('bob');

const expense = (patch: Partial<RoomExpense>): RoomExpense => ({
  expense_id: token('expense'),
  payer_id: host,
  amount_krw: 3000,
  split_type: 'equal',
  ...PLAIN_EXPENSE,
  memo: null,
  expense_date: '2026-12-22',
  title: null,
  round_label: null,
  version: 1,
  created_at: 1,
  updated_at: 1,
  shares: [],
  ...patch,
});

const transfer = (from: string, to: string, amount: number, patch = {}): RoomTransfer => ({
  transfer_id: token('transfer'),
  from_member_id: from,
  to_member_id: to,
  amount_krw: amount,
  transfer_type: 'settlement',
  status: 'confirmed',
  snapshot_id: null,
  version: 2,
  created_at: 10,
  updated_at: 10,
  ...patch,
});

function view(
  net: Record<string, number>,
  transfers: RoomTransfer[],
  {
    mode = 'hub',
    basis = 'live',
    expenses = [] as RoomExpense[],
  }: { mode?: 'hub' | 'min'; basis?: 'live' | 'snapshot'; expenses?: RoomExpense[] } = {},
): RoomView {
  return {
    room: { transfer_mode: mode } as RoomView['room'],
    members: [host, amy, bob].map((id) => ({
      member_id: id,
      is_host: id === host,
    })) as RoomView['members'],
    expenses,
    transfers,
    settlement: {
      basis,
      snapshot_id: basis === 'snapshot' ? token('snapshot') : null,
      balances: Object.entries(net).map(([member_id, value]) => ({
        member_id,
        net_krw: value,
      })) as BalanceView[],
    } as RoomView['settlement'],
  };
}

describe('송금 뒤 차액', () => {
  it('보낸 사람에게 남은 순잔액만 센다. 아직 안 보낸 사람은 세지 않는다', () => {
    const sent = [transfer(amy, host, 1000)];
    expect(transferGap(view({ [host]: 1000, [amy]: 0, [bob]: -1000 }, sent))).toBe(0);
    // 지출이 늘었다.
    expect(transferGap(view({ [host]: 1500, [amy]: -500, [bob]: -1000 }, sent))).toBe(500);
    // 지출이 지워져 돌려받아야 한다.
    expect(transferGap(view({ [host]: -700, [amy]: 700 }, sent))).toBe(700);
  });

  it('회비와 미리 보낸 돈은 정산 송금이 아니므로 차액으로 보지 않는다', () => {
    for (const transfer_type of ['pool_deposit', 'advance'] as const) {
      const sent = [transfer(amy, host, 1000, { transfer_type })];
      expect(transferGap(view({ [host]: 500, [amy]: -500 }, sent))).toBe(0);
    }
  });

  it('확인 대기·취소 송금은 차액으로 보지 않는다', () => {
    for (const status of ['pending', 'cancelled'] as const) {
      const sent = [transfer(amy, host, 1000, { status })];
      expect(transferGap(view({ [host]: 1000, [amy]: -1000 }, sent))).toBe(0);
    }
  });

  it('확정 뒤의 송금은 서버가 순잔액에 반영해 주므로 다시 더하지 않는다', () => {
    const during = [transfer(amy, host, 1000, { snapshot_id: token('snapshot') })];
    const snapshot = { [host]: 1000, [amy]: 0, [bob]: -1000 };
    expect(transferGap(view(snapshot, during, { basis: 'snapshot' }))).toBe(0);
    // 확정 전에 보낸 뒤 지출이 바뀌어 다시 확정한 경우.
    const before = [transfer(amy, host, 1000)];
    const relocked = { [host]: 800, [amy]: -300, [bob]: -500 };
    expect(transferGap(view(relocked, before, { basis: 'snapshot' }))).toBe(300);
    // 차액까지 보내면 사라진다.
    const paid = [...before, transfer(amy, host, 300, { snapshot_id: token('snapshot') })];
    const settled = { [host]: 500, [amy]: 0, [bob]: -500 };
    expect(transferGap(view(settled, paid, { basis: 'snapshot' }))).toBe(0);
  });

  it('이체 줄이기에서 나눠 보내는 중인 것은 차액이 아니다', () => {
    const half = [transfer(amy, host, 500)];
    const net = { [host]: 500, [amy]: -500 };
    expect(transferGap(view(net, half, { mode: 'min' }))).toBe(0);
    const edited = [expense({ updated_at: 20 })];
    expect(transferGap(view(net, half, { mode: 'min', expenses: edited }))).toBe(500);
  });
});

describe('지출 묶음', () => {
  it('날짜별, 차수별로 묶고 합계를 낸다', () => {
    const groups = groupExpenses([
      expense({ expense_date: '2026-12-22', round_label: '1차' }),
      expense({ expense_date: '2026-12-21' }),
      expense({ expense_date: '2026-12-22', round_label: '2차', amount_krw: 100 }),
      expense({ expense_date: '2026-12-22', round_label: '1차' }),
    ]);
    expect(groups.map((group) => [group.date, group.total])).toEqual([
      ['2026-12-21', 3000],
      ['2026-12-22', 6100],
    ]);
    expect(groups[1]?.rounds.map((round) => [round.round, round.expenses.length])).toEqual([
      ['1차', 2],
      ['2차', 1],
    ]);
    expect(dateLabel('2026-12-22')).toBe('12월 22일 (화)');
  });

  it('산출 근거에는 냈거나 나눠 낸 지출만 담는다', () => {
    const items = breakdownOf(
      [
        expense({ payer_id: amy }),
        expense({ shares: [{ member_id: amy, amount_krw: 10, weight: null, deducted_amount: 0 }] }),
        expense({}),
      ],
      amy,
    );
    expect(items.map(({ shareKrw, paidKrw }) => [shareKrw, paidKrw])).toEqual([
      [null, expense({}).amount_krw],
      [10, null],
    ]);
    // 나눠 낸 지출은 대표 결제자가 아니어도 각자 낸 금액으로 담는다.
    const split = expense({
      amount_krw: 100,
      payers: [
        { member_id: host, amount_krw: 70 },
        { member_id: amy, amount_krw: 30 },
      ],
    });
    expect(breakdownOf([split], amy)[0]?.paidKrw).toBe(30);
    expect(breakdownOf([split], host)[0]?.paidKrw).toBe(70);
  });

  it('송금 현황 합계', () => {
    const line = { from_member_id: amy, to_member_id: host, amount_krw: 10 };
    expect(
      progressTotals([
        { ...line, confirmed_krw: 1, pending_krw: 2, remaining_krw: 7 },
        { ...line, confirmed_krw: 10, pending_krw: 0, remaining_krw: 0 },
      ]),
    ).toEqual({ confirmed: 11, pending: 2, remaining: 7 });
  });
});

it('회비 잔액은 확인된 회비에서 회비로 낸 지출을 뺀다', () => {
  const pool = { transfer_type: 'pool_deposit' };
  const paid = { paid_from_pool: true };
  expect(
    poolOf({
      transfers: [
        transfer(host, host, 5000, pool),
        transfer(amy, host, 5000, pool),
        transfer(bob, host, 5000, { ...pool, status: 'pending' }),
        transfer(bob, host, 700),
      ],
      expenses: [
        expense({ ...paid, amount_krw: 6000 }),
        expense({ ...paid, amount_krw: -500 }),
        expense({ amount_krw: 9999 }),
      ],
    }),
  ).toEqual({ deposited: 10_000, spent: 5500, left: 4500 });
});

it("총무 본인의 회비는 '지영 → 지영' 대신 회비 입금으로 적는다", () => {
  const members = [
    { member_id: host, name: '지영' },
    { member_id: amy, name: '민수' },
  ] as RoomMember[];
  const label = (from: string, to: string): string =>
    transferLabel(members, { from_member_id: from, to_member_id: to });
  expect(label(host, host)).toBe('지영 · 회비 입금');
  expect(label(amy, host)).toBe('민수 → 지영');
});

it('승인 대기 지출은 총액·날짜 합계·회비·산출 근거에서 빠지고 목록에는 남는다', () => {
  const list = [
    expense({ payer_id: amy }),
    expense({ payer_id: amy, amount_krw: 5000, paid_from_pool: true, approval_status: 'pending' }),
  ];
  expect(totalOf(list)).toBe(3000);
  const [group] = groupExpenses(list);
  expect(group?.total).toBe(3000);
  expect(group?.rounds[0]?.expenses).toHaveLength(2);
  expect(poolOf({ transfers: [], expenses: list }).spent).toBe(0);
  expect(breakdownOf(list, amy)).toHaveLength(1);
});

describe('승인 방의 수정 권한', () => {
  const room = (approval: boolean, locked = false) =>
    ({ require_expense_approval: approval, is_locked: locked }) as RoomView['room'];
  const mine = expense({ approval_status: 'pending', is_mine: true });

  it('참여자는 이 기기에서 올린 대기 지출만 고친다', () => {
    expect(canEditExpense(room(true), false, mine)).toBe(true);
    expect(canEditExpense(room(true), false, { ...mine, is_mine: false })).toBe(false);
    expect(canEditExpense(room(true), false, { ...mine, approval_status: 'approved' })).toBe(false);
  });

  it('총무와 승인을 쓰지 않는 방은 모두 고치고, 확정된 방은 아무도 못 고친다', () => {
    const other = expense({});
    expect(canEditExpense(room(true), true, other)).toBe(true);
    expect(canEditExpense(room(false), false, other)).toBe(true);
    expect(canEditExpense(room(false, true), true, other)).toBe(false);
  });
});

describe('송금 줄과 잔액 맞추기', () => {
  const line = (confirmed: number, pending: number) => ({
    from_member_id: amy,
    to_member_id: host,
    amount_krw: 1000,
    confirmed_krw: confirmed,
    pending_krw: pending,
    remaining_krw: 1000 - confirmed - pending,
  });

  it('확인 대기 금액은 보낸 사람과 받을 사람 모두에게 센다', () => {
    const lines = [line(0, 400), line(0, 100)];
    expect(pendingOf(lines, amy)).toBe(500);
    expect(pendingOf(lines, host)).toBe(500);
    expect(pendingOf(lines, bob)).toBe(0);
  });

  it('모두 확인된 사람만 완료이고, 주고받을 것이 없던 사람은 완료가 아니다', () => {
    expect(isSettled([line(1000, 0)], amy)).toBe(true);
    expect(isSettled([line(600, 400)], amy)).toBe(false);
    expect(isSettled([line(1000, 0)], bob)).toBe(false);
  });
});

describe('이체 줄의 버튼 글', () => {
  it('보낼 돈, 받을 돈, 친구끼리를 가른다', () => {
    expect(transferAction('a', 'a', 'b')).toBe('송금하기');
    expect(transferAction('b', 'a', 'b')).toBe('받기 · QR');
    expect(transferAction('c', 'a', 'b')).toBe('송금 안내 · 기록');
    expect(transferAction('', 'a', 'b')).toBe('송금 안내 · 기록');
  });
});
