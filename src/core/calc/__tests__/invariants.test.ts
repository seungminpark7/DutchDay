import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyRounding,
  calculateSettlement,
  createTransferPlan,
  MAX_TOTAL_KRW,
  resolvePayers,
  splitExpense,
} from '../index';
import type { NetBalance, RoundingMode, RoundingUnit, Split } from '../index';
import { refundOf, settlementInput, smallBalances } from './arbitraries';
import { expectCode, settle } from './helpers';

const RUNS = { numRuns: 1_000 };

const sumOf = (balances: readonly NetBalance[]): number =>
  balances.reduce((sum, { net }) => sum + net, 0);

const roundingOptions = fc.record({
  unit: fc.constantFrom<RoundingUnit[]>(100, 1000),
  mode: fc.constantFrom<RoundingMode[]>('floor', 'ceil', 'nearest'),
  absorberId: fc.constant('m0'),
});

function expectSameSigns(before: readonly NetBalance[], after: readonly NetBalance[]): void {
  expect(after.map(({ memberId }) => memberId)).toEqual(before.map(({ memberId }) => memberId));
  after.forEach(({ net }, index) => {
    const original = before[index] as NetBalance;
    // 0 이 되는 것은 허용하고, 채권자 ↔ 채무자로 바뀌는 것만 금지한다.
    expect(Math.sign(original.net) * Math.sign(net)).toBeGreaterThanOrEqual(0);
  });
}

/** 독립 검산용: 모든 집합 분할을 직접 열거해 합계 0 그룹의 최대 개수를 찾는다. */
function maxZeroSumGroups(nets: readonly number[]): number {
  const visit = (index: number, groupSums: number[]): number => {
    const net = nets[index];
    if (net === undefined) {
      return groupSums.every((sum) => sum === 0) ? groupSums.length : -1;
    }
    let best = visit(index + 1, [...groupSums, net]);
    groupSums.forEach((_, target) => {
      const next = groupSums.map((sum, group) => (group === target ? sum + net : sum));
      best = Math.max(best, visit(index + 1, next));
    });
    return best;
  };
  return visit(0, []);
}

describe('불변식 1: Zero-Sum 보존', () => {
  it('반올림 전·후 순잔액 합계는 항상 0', async () => {
    await fc.assert(
      fc.property(settlementInput, (input) => {
        const { rawBalances, rounding } = calculateSettlement(input);
        expect(sumOf(rawBalances)).toBe(0);
        expect(sumOf(rounding.balances)).toBe(0);
      }),
      RUNS,
    );
  });
});

describe('불변식 2: 송금 완결성', () => {
  it('두 모드 모두 계획대로 보내면 전원 0, 송금액은 양의 정수, 보내는 사람 ≠ 받는 사람', async () => {
    await fc.assert(
      fc.property(settlementInput, (input) => {
        for (const planMode of ['hub', 'min'] as const) {
          const { rounding, plan } = calculateSettlement({ ...input, planMode });
          for (const { fromId, toId, amountKrw } of plan.transfers) {
            expect(Number.isSafeInteger(amountKrw) && amountKrw > 0).toBe(true);
            expect(fromId).not.toBe(toId);
          }
          expect(settle(rounding.balances, plan.transfers).every((net) => net === 0)).toBe(true);
          const active = rounding.balances.filter(({ net }) => net !== 0).length;
          expect(plan.transfers.length).toBeLessThanOrEqual(Math.max(0, active));
        }
      }),
      RUNS,
    );
  });
});

describe('불변식 3: 결정론 및 부호 보존', () => {
  it('같은 입력이면(목록 순서가 달라도) 같은 결과이고 입력을 바꾸지 않는다', async () => {
    await fc.assert(
      fc.property(settlementInput, (input) => {
        const snapshot = structuredCloneOf(input);
        const expected = calculateSettlement(input);
        expect(calculateSettlement(input)).toEqual(expected);
        expect(input).toEqual(snapshot);
        expect(
          calculateSettlement({
            ...input,
            members: [...input.members].reverse(),
            expenses: [...input.expenses].reverse(),
            transfers: [...input.transfers].reverse(),
          }),
        ).toEqual(expected);
      }),
      RUNS,
    );
  });

  it('반올림·폴백 후에도 채권자와 채무자가 뒤바뀌지 않는다', async () => {
    await fc.assert(
      fc.property(settlementInput, (input) => {
        const { rawBalances, rounding } = calculateSettlement(input);
        expectSameSigns(rawBalances, rounding.balances);
      }),
      RUNS,
    );
  });

  it('폴백이 자주 일어나는 0원 부근 잔액에서도 부호와 합계가 유지된다', async () => {
    let fallbacks = 0;
    await fc.assert(
      fc.property(smallBalances(8, 300), roundingOptions, (balances, options) => {
        const result = applyRounding(balances, options);
        expectSameSigns(balances, result.balances);
        expect(sumOf(result.balances)).toBe(0);
        if (result.fallbackApplied) {
          fallbacks += 1;
          expect(result.balances).toEqual(balances);
        }
      }),
      RUNS,
    );
    // 폴백 경로를 실제로 지났는지 확인한다.
    expect(fallbacks).toBeGreaterThan(20);
  });
});

describe('보조 속성', () => {
  it('Subset DP 건수 = 인원 - 최대 0합 그룹 수 (전수 열거와 비교)', async () => {
    await fc.assert(
      fc.property(smallBalances(7, 5), (balances) => {
        const active = balances.map(({ net }) => net).filter((net) => net !== 0);
        const { transfers } = createTransferPlan(balances, 'm0', 'min');
        expect(transfers).toHaveLength(active.length - maxZeroSumGroups(active));
      }),
      RUNS,
    );
  });

  it('가중치가 모두 같으면 균등 분할과 결과가 같다', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.uniqueArray(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: 1, max: 1_000 }),
        (amount, memberIds, weight) => {
          expect(
            splitExpense(amount, {
              method: 'weight',
              weights: memberIds.map((memberId) => ({ memberId, weight })),
            }),
          ).toEqual(splitExpense(amount, { method: 'equal', memberIds }));
        },
      ),
      RUNS,
    );
  });

  it('모든 지출을 같은 조건으로 환불하면 이체만 남는다', async () => {
    await fc.assert(
      fc.property(settlementInput, (input) => {
        // 이미 환불인 지출은 부호를 다시 뒤집으면 원래 지출이 된다.
        const undone = [...input.expenses, ...input.expenses.map(refundOf)];
        expect(
          calculateSettlement({ ...input, expenses: undone }).rawBalances.map(({ net }) => net),
        ).toEqual(
          calculateSettlement({ ...input, expenses: [] }).rawBalances.map(({ net }) => net),
        );
      }),
      RUNS,
    );
  });

  it('계획대로 모두 송금해 기록하면, 다시 계산해도 추가 송금이 없다', async () => {
    await fc.assert(
      fc.property(settlementInput, (input) => {
        const { plan } = calculateSettlement(input);
        const recorded = plan.transfers.map((transfer) => ({
          ...transfer,
          type: 'settlement' as const,
          status: 'active' as const,
        }));
        const after = calculateSettlement({
          ...input,
          transfers: [...input.transfers, ...recorded],
        });
        expect(after.plan.transfers).toEqual([]);
      }),
      RUNS,
    );
  });
});

describe('공개 함수의 입력 경계', () => {
  /** 받을 돈의 합계가 credit 인 잔액. 채권자를 둘로 나눠 합계로 세는지 본다. */
  const creditOf = (credit: number, first: number): NetBalance[] => [
    { memberId: 'm0', net: first },
    { memberId: 'm1', net: credit - first },
    { memberId: 'm2', net: -credit },
  ];

  it('잔액의 총액 상한은 MAX_TOTAL_KRW 까지 받고 1원만 넘어도 거부한다', async () => {
    const options = { unit: 1, mode: 'nearest', absorberId: 'm0' } as const;
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_TOTAL_KRW }),
        fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER - MAX_TOTAL_KRW }),
        (first, excess) => {
          const atLimit = creditOf(MAX_TOTAL_KRW, first);
          expect(applyRounding(atLimit, options).balances).toEqual(atLimit);
          for (const mode of ['hub', 'min'] as const) {
            const { transfers } = createTransferPlan(atLimit, 'm0', mode);
            expect(settle(atLimit, transfers).every((net) => net === 0)).toBe(true);
            for (const over of [1, excess]) {
              const balances = creditOf(MAX_TOTAL_KRW + over, first);
              expectCode(() => createTransferPlan(balances, 'm0', mode), 'TOTAL_OVERFLOW');
              expectCode(() => applyRounding(balances, options), 'TOTAL_OVERFLOW');
            }
          }
        },
      ),
      RUNS,
    );
  });

  it.each([[''], [null], [undefined], [0], [1], [{}], [['m1']]])(
    'member_id %o 는 어느 공개 함수에서도 MEMBER_ID_INVALID 다',
    (value) => {
      const bad = value as string;
      const balances = [
        { memberId: 'm0', net: 0 },
        { memberId: bad, net: 0 },
      ];
      expectCode(() => createTransferPlan(balances, 'm0', 'hub'), 'MEMBER_ID_INVALID');
      expectCode(
        () => applyRounding(balances, { unit: 1, mode: 'floor', absorberId: 'm0' }),
        'MEMBER_ID_INVALID',
      );

      const splits: Split[] = [
        { method: 'equal', memberIds: ['m0', bad] },
        {
          method: 'exact',
          shares: [
            { memberId: 'm0', amountKrw: 60 },
            { memberId: bad, amountKrw: 40 },
          ],
        },
        {
          method: 'weight',
          weights: [
            { memberId: 'm0', weight: 1 },
            { memberId: bad, weight: 1 },
          ],
        },
      ];
      for (const split of splits) {
        expectCode(() => splitExpense(100, split), 'MEMBER_ID_INVALID');
      }

      const payers = [
        { memberId: 'm0', amountKrw: 60 },
        { memberId: bad, amountKrw: 40 },
      ];
      expectCode(() => resolvePayers(100, bad), 'MEMBER_ID_INVALID');
      expectCode(() => resolvePayers(100, 'm0', payers), 'MEMBER_ID_INVALID');
      expectCode(() => resolvePayers(100, bad, payers), 'MEMBER_ID_INVALID');
    },
  );
});

function structuredCloneOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
