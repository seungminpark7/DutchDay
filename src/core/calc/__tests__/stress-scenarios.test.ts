/**
 * 복합 결제 스트레스 시나리오 10개의 엔진 시험.
 * 기대값은 구현을 돌려 얻은 것이 아니라 docs/RULES.md 로 따로 계산한 상수다.
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { applyRounding, calculateSettlement, convertToKrw, splitExpense } from '../index';
import type { Expense, SettlementInput, SettlementResult, Share, Split, Transfer } from '../index';
import { expectCode, membersOf, settle, toLines, toRecord } from './helpers';
import { EXPENSES, HOST_DEPOSIT, MEMBERS, TRANSFERS } from './stress-fixture';

const equal = (ids: string, deductions?: Share[]): Split => ({
  method: 'equal',
  memberIds: [...ids],
  ...(deductions && { deductions }),
});
const paid = (payerId: string, amountKrw: number, split: Split): Expense => ({
  payerId,
  amountKrw,
  split,
});
const deposit = (fromId: string, amountKrw: number): Transfer => ({
  type: 'pool_deposit',
  status: 'active',
  fromId,
  toId: 'A',
  amountKrw,
});
const byId = (shares: readonly Share[]): Record<string, number> =>
  Object.fromEntries(shares.map(({ memberId, amountKrw }) => [memberId, amountKrw]));

/** 모든 시나리오에 공통인 불변식: 반올림 전후 합계 0, 계획대로 보내면 전원 0, 폴백 규칙, 부호 보존. */
function assertInvariants(result: SettlementResult): void {
  const { rawBalances, rounding, plan, absorberId } = result;
  const sum = (nets: readonly { net: number }[]): number => nets.reduce((a, b) => a + b.net, 0);
  expect(sum(rawBalances)).toBe(0);
  expect(sum(rounding.balances)).toBe(0);
  expect(settle(rounding.balances, plan.transfers).every((left) => left === 0)).toBe(true);
  for (const { fromId, toId, amountKrw } of plan.transfers) {
    expect(fromId).not.toBe(toId);
    expect(Number.isSafeInteger(amountKrw) && amountKrw > 0).toBe(true);
  }
  const rounded = toRecord(rounding.balances);
  for (const { memberId, net } of rawBalances) {
    expect(net * (rounded[memberId] as number)).toBeGreaterThanOrEqual(0);
    if (memberId !== absorberId) {
      expect(Math.abs((rounded[memberId] as number) - net)).toBeLessThan(rounding.appliedUnit);
      expect(Math.abs(rounded[memberId] as number) % rounding.appliedUnit).toBe(0);
    }
  }
}

/** hub 와 min 을 모두 계산하고 불변식을 확인한다. */
function solve(input: SettlementInput) {
  const hub = calculateSettlement({ ...input, planMode: 'hub' });
  const min = calculateSettlement({ ...input, planMode: 'min' });
  assertInvariants(hub);
  assertInvariants(min);
  expect(min.rawBalances).toEqual(hub.rawBalances);
  expect(min.rounding).toEqual(hub.rounding);
  expect(min.plan.transfers.length).toBeLessThanOrEqual(hub.plan.transfers.length);
  const column = (key: 'paid' | 'share' | 'net') =>
    Object.fromEntries(hub.rawBalances.map((row) => [row.memberId, row[key]]));
  return {
    paid: column('paid'),
    share: column('share'),
    raw: column('net'),
    net: toRecord(hub.rounding.balances),
    rounding: hub.rounding,
    hub: toLines(hub.plan.transfers),
    min: toLines(min.plan.transfers),
    algorithm: min.plan.algorithm,
  };
}

it('1. 회비 + 중도 불참 + 개인 카드 + 100원 반올림', () => {
  const result = solve({
    members: membersOf('A', 'B', 'C', 'D'),
    expenses: [
      paid('A', 120_000, equal('ABCD')),
      paid('A', 40_000, equal('ABC')),
      paid('B', 10_000, equal('ABCD')),
    ],
    transfers: ['B', 'C', 'D'].map((id) => deposit(id, 50_000)),
    rounding: { unit: 100, mode: 'nearest' },
  });
  expect(result.paid).toEqual({ A: 160_000, B: 10_000, C: 0, D: 0 });
  expect(result.share).toEqual({ A: 45_834, B: 45_833, C: 45_833, D: 32_500 });
  expect(result.raw).toEqual({ A: -35_834, B: 14_167, C: 4_167, D: 17_500 });
  expect(result.net).toEqual({ A: -35_900, B: 14_200, C: 4_200, D: 17_500 });
  expect(result.rounding).toMatchObject({ appliedUnit: 100, fallbackApplied: false });
  expect(result.hub).toEqual(['A>B 14200', 'A>C 4200', 'A>D 17500']);
  expect(result.min).toEqual(result.hub);
});

it('2. 마이너스 회비: 확인된 회비만 넣으면 총무가 먼저 낸 돈을 정확히 돌려받는다', () => {
  const base = {
    members: membersOf('A', 'B', 'C'),
    expenses: [paid('A', 100_000, equal('ABC'))],
  };
  const before = solve({ ...base, transfers: [deposit('B', 30_000)] });
  expect(before.share).toEqual({ A: 33_334, B: 33_333, C: 33_333 });
  expect(before.raw).toEqual({ A: 36_666, B: -3_333, C: -33_333 });
  expect(before.hub).toEqual(['B>A 3333', 'C>A 33333']);
  // 회비가 모자란 40,000원 = 총무 본인의 부족분 3,334 + 받을 돈 36,666.
  expect(33_334 - 30_000 + (before.raw.A as number)).toBe(40_000);

  const after = solve({ ...base, transfers: [deposit('B', 30_000), deposit('C', 30_000)] });
  expect(after.raw).toEqual({ A: 6_666, B: -3_333, C: -3_333 });
  // 확인 대기와 총무 본인 회비는 호출하는 쪽이 걸러야 한다.
  expectCode(() => solve({ ...base, transfers: [deposit('A', 30_000)] }), 'TRANSFER_SELF');
});

describe('3. 분할 결제 + 일부 불참 + 분할 환불', () => {
  const run = (dinnerA: number, refundA: number) =>
    solve({
      members: membersOf('A', 'B', 'C', 'D'),
      expenses: [
        {
          ...paid('A', dinnerA + 50_000, equal('ABCD')),
          payers: [
            { memberId: 'A', amountKrw: dinnerA },
            { memberId: 'B', amountKrw: 50_000 },
          ],
        },
        {
          ...paid('A', refundA - 10_000, equal('DBA')),
          payers: [
            { memberId: 'B', amountKrw: -10_000 },
            { memberId: 'A', amountKrw: refundA },
          ],
        },
      ],
      transfers: [],
    });

  it('결제와 환불이 사람별로 상계된다', () => {
    const result = run(80_000, -20_000);
    expect(result.paid).toEqual({ A: 60_000, B: 40_000, C: 0, D: 0 });
    expect(result.share).toEqual({ A: 22_500, B: 22_500, C: 32_500, D: 22_500 });
    expect(result.raw).toEqual({ A: 37_500, B: 17_500, C: -32_500, D: -22_500 });
    expect(result.hub).toEqual(['C>A 32500', 'D>A 22500', 'A>B 17500']);
    expect(result.min).toEqual(['C>A 32500', 'D>A 5000', 'D>B 17500']);
  });

  it('나누어떨어지지 않아도 1원 나머지는 결제·환불 모두 앞사람 몫이다', () => {
    const result = run(80_003, -20_002);
    expect(result.share).toEqual({ A: 22_500, B: 22_500, C: 32_501, D: 22_500 });
    expect(result.raw).toEqual({ A: 37_501, B: 17_500, C: -32_501, D: -22_500 });
  });
});

it('4. 인분 + 선차감 + 0인분', () => {
  const split: Split = {
    method: 'weight',
    weights: [
      { memberId: 'D', weight: 0 },
      { memberId: 'C', weight: 15 },
      { memberId: 'A', weight: 10 },
      { memberId: 'B', weight: 20 },
    ],
    deductions: [
      { memberId: 'D', amountKrw: 5_000 },
      { memberId: 'B', amountKrw: 15_000 },
    ],
  };
  // 80,000 × 10/45 = 17,777…35, 20/45 = 35,555…25, 15/45 = 26,666…30 → 남은 2원은 A, C.
  expect(byId(splitExpense(100_000, split))).toEqual({ A: 17_778, B: 50_555, C: 26_667, D: 5_000 });
  const result = solve({
    members: membersOf('A', 'B', 'C', 'D'),
    expenses: [paid('A', 100_000, split)],
    transfers: [],
  });
  expect(result.raw).toEqual({ A: 82_222, B: -50_555, C: -26_667, D: -5_000 });
  expect(result.hub).toEqual(['B>A 50555', 'C>A 26667', 'D>A 5000']);
  expect(result.min).toEqual(result.hub);
});

it('5. 다중 외화 + 청구액 우선 + 외화 환불', () => {
  const krw = (amountMinor: number, minorDigits: number, fxRate: string): number =>
    convertToKrw({ amountMinor, minorDigits, fxRate });
  // 138,517.5 와 27,703.5 는 둘 다 정확히 0.5원이라 올린다.
  expect(krw(15_000, 0, '9.2345')).toBe(138_518);
  expect(krw(3_000, 0, '9.2345')).toBe(27_704);
  expect(krw(4_250, 2, '1380')).toBe(58_650);
  // 100동 = 5.47원, 1,234,567동 = 67,530.8149원
  expect(krw(1_234_567, 0, '0.0547')).toBe(67_531);

  const expenses = [
    paid('A', 138_518, equal('ABC')),
    paid('B', 60_120, equal('ABC')),
    paid('A', -27_704, equal('ABC')),
  ];
  const members = membersOf('A', 'B', 'C');
  const result = solve({ members, expenses, transfers: [] });
  expect(result.share).toEqual({ A: 56_978, B: 56_978, C: 56_978 });
  expect(result.raw).toEqual({ A: 53_836, B: 3_142, C: -56_978 });
  expect(result.hub).toEqual(['C>A 56978', 'A>B 3142']);
  expect(result.min).toEqual(['C>A 53836', 'C>B 3142']);

  const withVnd = solve({
    members,
    expenses: [...expenses, paid('C', 67_531, equal('ABC'))],
    transfers: [],
  });
  expect(withVnd.raw).toEqual({ A: 31_325, B: -19_368, C: -11_957 });
});

describe('6. 1,000원 반올림 폴백 경계', () => {
  const run = (mode: 'floor' | 'ceil' | 'nearest', ...amounts: number[]) => {
    const ids = ['A', 'B', 'C', 'D'].slice(0, amounts.length);
    return solve({
      members: membersOf(...ids),
      expenses: amounts.map((amount, index) =>
        paid(ids[index] as string, amount, equal(ids.join(''))),
      ),
      transfers: [],
      rounding: { unit: 1000, mode },
    });
  };

  it('총무가 소액 채권자: 올림이면 A 가 -1,000 이 되므로 폴백', () => {
    const result = run('ceil', 10_100, 10_400, 9_500);
    expect(result.rounding).toMatchObject({ appliedUnit: 1, fallbackApplied: true });
    expect(result.net).toEqual({ A: 99, B: 399, C: -498 });
    expect(result.hub).toEqual(['C>A 498', 'A>B 399']);
    expect(result.min).toEqual(['C>A 99', 'C>B 399']);
  });

  it('총무가 소액 채무자: 내림이면 A 가 +1,000 이 되므로 폴백', () => {
    const result = run('floor', 9_900, 10_500, 9_600);
    expect(result.rounding).toMatchObject({ appliedUnit: 1, fallbackApplied: true });
    expect(result.net).toEqual({ A: -100, B: 500, C: -400 });
  });

  it('nearest 는 4명부터 폴백이 나온다', () => {
    const result = run('nearest', 10_100, 10_500, 10_500, 8_900);
    expect(result.rounding).toMatchObject({ appliedUnit: 1, fallbackApplied: true });
    expect(result.net).toEqual({ A: 100, B: 500, C: 500, D: -1_100 });
  });

  it('부호가 그대로면 폴백하지 않는다: 총무의 100원 빚이 1,000원이 된다', () => {
    const result = run('nearest', 9_900, 10_500, 9_600);
    expect(result.rounding).toMatchObject({ appliedUnit: 1000, fallbackApplied: false });
    expect(result.net).toEqual({ A: -1_000, B: 1_000, C: 0 });
  });

  it('nearest 3명은 어떤 잔액에서도 폴백하지 않는다', () => {
    // 두 사람의 반올림 오차 합은 최대 1,000 이라 0 이 아닌 총무의 부호를 뒤집을 수 없다.
    for (let b = -1_000; b <= 1_000; b += 1) {
      for (const c of [-1_501, -1_500, -1_499, -501, -500, -499, -1, 0, 1, 499, 500, 501, 1_500]) {
        const { fallbackApplied } = applyRounding(
          [
            { memberId: 'A', net: 0 - b - c },
            { memberId: 'B', net: b },
            { memberId: 'C', net: c },
          ],
          { unit: 1000, mode: 'nearest', absorberId: 'A' },
        );
        if (fallbackApplied) throw new Error(`폴백: B ${b}, C ${c}`);
      }
    }
  });
});

it('7. 승인된 지출만 계산한다', () => {
  const members = membersOf('A', 'B', 'C');
  const own = paid('A', 30_000, equal('ABC'));
  expect(solve({ members, expenses: [own], transfers: [] }).raw).toEqual({
    A: 20_000,
    B: -10_000,
    C: -10_000,
  });
  const result = solve({
    members,
    expenses: [own, paid('B', 15_000, equal('ABC'))],
    transfers: [],
  });
  expect(result.raw).toEqual({ A: 15_000, B: 0, C: -15_000 });
  expect(result.hub).toEqual(['C>A 15000']);
});

it('8. 최소 송금 계획과 취소된 송금', () => {
  const input = {
    members: membersOf('A', 'B', 'C', 'D'),
    expenses: [
      paid('A', 100_000, equal('ABCD')),
      paid('C', 40_000, equal('ABCD')),
      paid('B', 12_000, equal('ABC')),
    ],
    transfers: [] as Transfer[],
  };
  const result = solve(input);
  expect(result.raw).toEqual({ A: 61_000, B: -27_000, C: 1_000, D: -35_000 });
  expect(result.min).toEqual(['B>A 26000', 'B>C 1000', 'D>A 35000']);

  const sent = (status: 'active' | 'cancelled') =>
    solve({
      ...input,
      transfers: [{ type: 'settlement', status, fromId: 'B', toId: 'A', amountKrw: 16_000 }],
    });
  expect(sent('active').raw).toEqual({ A: 45_000, B: -11_000, C: 1_000, D: -35_000 });
  expect(sent('cancelled')).toEqual(result);
});

it('9. 회비를 뺀 복사본은 분담과 1원 순서가 같다', () => {
  const input = {
    members: membersOf('A', 'B', 'C', 'D'),
    expenses: [
      paid('A', 40_003, equal('ABCD')),
      paid('D', 20_002, equal('BCD')),
      paid('A', 30_001, equal('ABCD')),
    ],
  };
  const original = solve({
    ...input,
    transfers: ['B', 'C', 'D'].map((id) => deposit(id, 10_000)),
  });
  expect(original.share).toEqual({ A: 17_502, B: 24_169, C: 24_168, D: 24_167 });
  expect(original.raw).toEqual({ A: 22_502, B: -14_169, C: -14_168, D: 5_835 });
  const copied = solve({ ...input, transfers: [] });
  expect(copied.share).toEqual(original.share);
  expect(copied.raw).toEqual({ A: 52_502, B: -24_169, C: -24_168, D: -4_165 });
});

describe('10. 15명 · 지출 25건 · 회비 10건 · 미리 보낸 돈 5건', () => {
  const input: SettlementInput = {
    members: MEMBERS,
    expenses: EXPENSES,
    transfers: TRANSFERS,
    rounding: { unit: 100, mode: 'nearest' },
  };

  it('규모', () => {
    expect([MEMBERS.length, EXPENSES.length]).toEqual([15, 25]);
    const all = [HOST_DEPOSIT, ...TRANSFERS];
    expect(all.filter((item) => item.type === 'pool_deposit')).toHaveLength(10);
    expect(all.filter((item) => item.type === 'advance')).toHaveLength(5);
  });

  it('따로 계산한 값과 같고 최소 송금은 12건, 총무 경유는 14건이다', () => {
    const result = solve(input);
    expect(Object.values(result.paid)).toEqual([
      666_108, 166_540, 58_333, 106_467, 53_330, 88_002, 71_239, 99_999, 50_001, 124_000, 192_457,
      52_233, 210_000, 53_500, 137_597,
    ]);
    expect(Object.values(result.share)).toEqual([
      158_437, 197_795, 182_430, 110_246, 122_569, 145_666, 129_860, 139_429, 165_785, 151_428,
      114_912, 136_272, 109_540, 122_807, 142_630,
    ]);
    expect(Object.values(result.raw)).toEqual([
      46_678, 3_190, -67_096, 46_221, -19_239, -7_664, -8_621, -1_770, -25_784, 5_905, 77_545,
      -64_039, 80_460, -53_752, -12_034,
    ]);
    expect(Object.values(result.net)).toEqual([
      46_700, 3_200, -67_100, 46_200, -19_200, -7_700, -8_600, -1_800, -25_800, 5_900, 77_500,
      -64_000, 80_500, -53_800, -12_000,
    ]);
    expect(result.rounding).toMatchObject({ appliedUnit: 100, fallbackApplied: false });
    expect(result.algorithm).toBe('subset-dp');
    expect([result.min.length, result.hub.length]).toEqual([12, 14]);
  });

  it('멤버·지출·이체와 그 안의 목록 순서를 섞어도 결과가 완전히 같다', async () => {
    const shuffled = <T>(items: readonly T[]) =>
      fc.shuffledSubarray([...items], { minLength: items.length });
    const shuffledSplit = (split: Split): fc.Arbitrary<Split> => {
      if (split.method === 'exact')
        return shuffled(split.shares).map((shares) => ({ ...split, shares }));
      const deductions = shuffled(split.deductions ?? []);
      return split.method === 'equal'
        ? fc.record({
            method: fc.constant('equal'),
            memberIds: shuffled(split.memberIds),
            deductions,
          })
        : fc.record({
            method: fc.constant('weight'),
            weights: shuffled(split.weights),
            deductions,
          });
    };
    const shuffledExpense = (expense: Expense): fc.Arbitrary<Expense> =>
      fc
        .tuple(shuffledSplit(expense.split), shuffled(expense.payers ?? []))
        .map(([split, payers]) => ({ ...expense, split, ...(expense.payers && { payers }) }));

    for (const planMode of ['hub', 'min'] as const) {
      const expected = calculateSettlement({ ...input, planMode });
      await fc.assert(
        fc.property(
          shuffled(MEMBERS),
          fc.tuple(...EXPENSES.map(shuffledExpense)).chain(shuffled),
          shuffled(TRANSFERS),
          (members, expenses, transfers) => {
            const again = calculateSettlement({ ...input, planMode, members, expenses, transfers });
            expect(again).toEqual(expected);
          },
        ),
        { numRuns: planMode === 'hub' ? 300 : 60 },
      );
    }
  });
});
