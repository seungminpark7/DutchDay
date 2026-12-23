import * as fc from 'fast-check';
import type { Expense, SettlementInput, Split, Transfer } from '../index';

/** 1원 나머지가 잘 생기는 작은 금액, 일상 금액, 아주 큰 금액을 섞는다. */
const amountKrw = fc.oneof(
  fc.integer({ min: 1, max: 200 }),
  fc.integer({ min: 1, max: 3_000_000 }),
  fc.integer({ min: 1, max: 1_000_000_000_000 }),
);

/** 분담자 일부의 선차감. 한 사람당 amount / 인원 이하라 합계가 지출액을 넘지 않는다. */
const deductionsOf = (chosen: readonly string[], amount: number) =>
  fc
    .shuffledSubarray([...chosen])
    .chain((picked) =>
      fc.tuple(
        ...picked.map((memberId) =>
          fc
            .integer({ min: 0, max: Math.floor(amount / chosen.length) })
            .map((amountKrw) => ({ memberId, amountKrw })),
        ),
      ),
    );

/** amount 는 양수다. 환불은 expenseOf 가 부호를 뒤집는다. */
function splitOf(ids: readonly string[], amount: number): fc.Arbitrary<Split> {
  const memberIds = fc.shuffledSubarray([...ids], { minLength: 1 });
  return fc.oneof(
    memberIds.map((chosen): Split => ({ method: 'equal', memberIds: chosen })),
    memberIds.chain((chosen) =>
      deductionsOf(chosen, amount).map((deductions): Split => ({
        method: 'equal',
        memberIds: chosen,
        deductions,
      })),
    ),
    memberIds.chain((chosen) =>
      fc
        .array(fc.integer({ min: 0, max: amount }), {
          minLength: chosen.length - 1,
          maxLength: chosen.length - 1,
        })
        .map((cuts): Split => {
          // 0..amount 를 임의 지점에서 잘라 합계가 정확히 amount 인 분담액을 만든다.
          const points = [0, ...cuts.sort((a, b) => a - b), amount];
          return {
            method: 'exact',
            shares: chosen.map((memberId, index) => ({
              memberId,
              amountKrw: (points[index + 1] as number) - (points[index] as number),
            })),
          };
        }),
    ),
    memberIds.chain((chosen) =>
      fc
        .tuple(
          fc.integer({ min: 1, max: 1_000 }),
          fc.array(fc.integer({ min: 0, max: 1_000 }), {
            minLength: chosen.length - 1,
            maxLength: chosen.length - 1,
          }),
        )
        .map(([first, rest]): Split => ({
          method: 'weight',
          weights: chosen.map((memberId, index) => ({
            memberId,
            weight: index === 0 ? first : (rest[index - 1] as number),
          })),
        })),
    ),
  );
}

const negate = <T extends { readonly amountKrw: number }>(items: readonly T[]): T[] =>
  items.map((item) => ({ ...item, amountKrw: 0 - item.amountKrw }));

/** 같은 조건의 환불. */
export function refundOf(expense: Expense): Expense {
  const { split } = expense;
  return {
    ...expense,
    ...(expense.payers && { payers: negate(expense.payers) }),
    amountKrw: -expense.amountKrw,
    split:
      split.method === 'exact'
        ? { ...split, shares: negate(split.shares) }
        : { ...split, ...(split.deductions && { deductions: negate(split.deductions) }) },
  };
}

/** 한 명이 전액, 또는 여러 명이 1원 이상씩 나눠 낸다. */
function payersOf(
  ids: readonly string[],
  amount: number,
): fc.Arbitrary<Pick<Expense, 'payerId' | 'payers'>> {
  const single = fc.constantFrom(...ids).map((payerId) => ({ payerId }));
  const most = Math.min(ids.length, amount);
  if (most < 2) return single;
  const several = fc.shuffledSubarray([...ids], { minLength: 2, maxLength: most }).chain((chosen) =>
    fc
      .uniqueArray(fc.integer({ min: 1, max: amount - 1 }), {
        minLength: chosen.length - 1,
        maxLength: chosen.length - 1,
      })
      .map((cuts) => {
        const points = [0, ...cuts.sort((a, b) => a - b), amount];
        return {
          payerId: chosen[0] as string,
          payers: chosen.map((memberId, index) => ({
            memberId,
            amountKrw: (points[index + 1] as number) - (points[index] as number),
          })),
        };
      }),
  );
  return fc.oneof(single, several);
}

function expenseOf(ids: readonly string[]): fc.Arbitrary<Expense> {
  return amountKrw.chain((amount) =>
    fc
      .record({
        payer: payersOf(ids, amount),
        amountKrw: fc.constant(amount),
        split: splitOf(ids, amount),
        refund: fc.constantFrom(false, false, false, true),
      })
      .map(({ refund, payer, ...rest }) => {
        const expense: Expense = { ...payer, ...rest };
        return refund ? refundOf(expense) : expense;
      }),
  );
}

function transferOf(ids: readonly string[]): fc.Arbitrary<Transfer> {
  return fc
    .record({
      ids: fc.shuffledSubarray([...ids], { minLength: 2, maxLength: 2 }),
      type: fc.constantFrom('settlement', 'pool_deposit', 'advance'),
      status: fc.constantFrom('active', 'active', 'cancelled'),
      amountKrw,
    })
    .map(({ ids: [fromId, toId], ...rest }) => ({
      ...rest,
      fromId: fromId as string,
      toId: toId as string,
    }));
}

/** 유효한 정산 입력 전체. 인원 1~20명이라 Subset DP 와 Greedy 를 모두 지난다. */
export const settlementInput: fc.Arbitrary<Required<SettlementInput>> = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 4 }), {
    minLength: 1,
    maxLength: 20,
    size: 'max',
  })
  .chain((ids) =>
    fc.record({
      members: fc
        .nat({ max: ids.length - 1 })
        .map((host) => ids.map((memberId, index) => ({ memberId, isHost: index === host }))),
      expenses: fc.array(expenseOf(ids), { maxLength: 12, size: 'max' }),
      transfers: ids.length < 2 ? fc.constant([]) : fc.array(transferOf(ids), { maxLength: 12 }),
      rounding: fc.record(
        {
          unit: fc.constantFrom(1, 10, 100, 1000),
          mode: fc.constantFrom('floor', 'ceil', 'nearest'),
          absorberId: fc.constantFrom(...ids),
        },
        { requiredKeys: ['unit', 'mode'] },
      ),
      planMode: fc.constantFrom('hub', 'min'),
    }),
  );

/** 합계 0 인 작은 잔액. 폴백과 0원 부근 경계가 자주 나온다. */
export function smallBalances(maxMembers: number, limit: number) {
  return fc
    .array(fc.integer({ min: -limit, max: limit }), { minLength: 1, maxLength: maxMembers - 1 })
    .map((nets) => [0 - nets.reduce((sum, net) => sum + net, 0), ...nets])
    .map((nets) => nets.map((net, index) => ({ memberId: `m${index}`, net })));
}
