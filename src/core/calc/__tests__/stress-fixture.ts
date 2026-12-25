/** 시나리오 10: 15명, 5차수, 지출 25건 + 회비 10건 + 미리 보낸 돈 5건. 엔진과 Worker 시험이 함께 쓴다. */
import type { Expense, Member, MemberId, Payer, Share, Split, Transfer } from '../index';

export interface StressExpense extends Expense {
  /** 회비에서 낸 지출. 엔진에는 넘기지 않는 표시다(RULES.md DD-11). */
  readonly fromPool?: true;
}

const id = (n: number): MemberId => `m${String(n).padStart(2, '0')}`;
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);
const ALL = range(1, 15);

type Pairs = Readonly<Record<number, number>>;
const amounts = (pairs: Pairs): Share[] =>
  Object.entries(pairs).map(([n, amountKrw]) => ({ memberId: id(Number(n)), amountKrw }));

const equal = (among: readonly number[], solo?: Pairs): Split => ({
  method: 'equal',
  memberIds: among.map(id),
  ...(solo && { deductions: amounts(solo) }),
});
const weight = (weights: Pairs, solo?: Pairs): Split => ({
  method: 'weight',
  weights: Object.entries(weights).map(([n, value]) => ({
    memberId: id(Number(n)),
    weight: value,
  })),
  ...(solo && { deductions: amounts(solo) }),
});
const exact = (shares: Pairs): Split => ({ method: 'exact', shares: amounts(shares) });

const paid = (payer: number, amountKrw: number, split: Split): StressExpense => ({
  payerId: id(payer),
  amountKrw,
  split,
});
const pool = (amountKrw: number, split: Split): StressExpense => ({
  ...paid(1, amountKrw, split),
  fromPool: true,
});
/** 여러 명이 나눠 낸 지출. 맨 앞이 대표 결제자다. */
const shared = (first: number, by: Pairs, split: Split): StressExpense => {
  const payers: Payer[] = amounts(by).sort(
    (a, b) => Number(b.memberId === id(first)) - Number(a.memberId === id(first)),
  );
  return {
    payerId: id(first),
    payers,
    amountKrw: payers.reduce((sum, payer) => sum + payer.amountKrw, 0),
    split,
  };
};

export const MEMBERS: readonly Member[] = ALL.map((n) => ({ memberId: id(n), isHost: n === 1 }));

export const EXPENSES: readonly StressExpense[] = [
  // 1차
  pool(412_345, equal(ALL)),
  paid(2, 187_650, equal(range(1, 11), { 3: 12_000, 7: 8_500 })),
  shared(4, { 4: 100_000, 5: 63_330 }, equal(range(2, 14))),
  paid(6, 88_001, weight({ 1: 10, 2: 20, 6: 15, 9: 5, 12: 0 }, { 12: 7_000 })),
  paid(15, 45_678, exact({ 15: 0, 3: 20_000, 8: 25_678 })),
  // 2차
  pool(153_331, equal(range(1, 13))),
  paid(8, 99_999, weight({ 4: 10, 5: 10, 8: 10, 10: 15, 11: 5, 13: 20, 14: 10 })),
  shared(9, { 9: 50_001, 1: 25_000, 3: 25_000 }, weight({ 1: 10, 3: 15, 9: 20, 15: 10 })),
  paid(2, -21_111, equal(range(1, 11))),
  paid(10, 64_000, equal(range(8, 15), { 14: 9_999 })),
  // 3차
  pool(77_770, weight({ 1: 10, 2: 10, 3: 5, 4: 10, 5: 15, 6: 10, 7: 20 })),
  paid(11, 132_457, equal([1, 3, 5, 7, 9, 11, 13, 15])),
  paid(12, 18_900, exact({ 12: 6_300, 13: 6_300, 14: 6_300 })),
  shared(5, { 5: -10_000, 4: -23_333 }, equal(range(2, 14))),
  paid(13, 240_000, weight({ 2: 10, 4: 10, 6: 10, 8: 10, 10: 10, 12: 10, 14: 10 }, { 2: 30_001 })),
  // 4차
  paid(14, 53_500, equal([1, 2, 14])),
  paid(7, 71_239, equal(range(5, 15), { 5: 1, 6: 2, 7: 3 })),
  pool(-12_345, equal(ALL)),
  shared(3, { 3: 33_333, 12: 33_333, 15: 33_334 }, exact({ 3: 40_000, 12: 35_000, 15: 25_000 })),
  paid(1, 10_007, weight({ 1: 333, 2: 667 })),
  // 5차
  paid(4, 29_800, equal([4, 9, 14], { 9: 29_800 })),
  paid(13, -30_000, weight({ 2: 10, 4: 10, 6: 10, 8: 10, 10: 10, 12: 10, 14: 10 }, { 2: -4_001 })),
  paid(6, 1, equal(ALL)),
  shared(10, { 10: 60_000, 11: 60_000, 2: 1 }, equal([15, 1, 10, 6, 11, 2, 7])),
  paid(15, 58_585, weight({ 1: 10, 5: 15, 10: 20, 15: 25 }, { 1: 585, 15: 8_000 })),
];

const deposit = (from: number, amountKrw: number): Transfer => ({
  type: 'pool_deposit',
  status: 'active',
  fromId: id(from),
  toId: id(1),
  amountKrw,
});
const advance = (from: number, to: number, amountKrw: number): Transfer => ({
  type: 'advance',
  status: 'active',
  fromId: id(from),
  toId: id(to),
  amountKrw,
});

/** 총무 본인 회비. 엔진은 자기 이체를 거부하므로(TRANSFER_SELF) Worker 에만 적는다. */
export const HOST_DEPOSIT: Transfer = deposit(1, 50_000);
export const TRANSFERS: readonly Transfer[] = [
  ...range(2, 9).map((n) => deposit(n, 50_000)),
  deposit(10, 33_333),
  advance(12, 13, 20_000),
  advance(14, 2, 15_555),
  advance(3, 15, 7_001),
  advance(9, 1, 40_000),
  advance(1, 8, 12_340),
];
