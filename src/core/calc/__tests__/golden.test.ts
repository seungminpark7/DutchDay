import { describe, expect, it } from 'vitest';
import {
  applyRounding,
  calculateSettlement,
  computeBalances,
  convertToKrw,
  createTransferPlan,
  formatFxRate,
  MAX_TOTAL_KRW,
  roundSigned,
  scaleFxRate,
  splitExpense,
} from '../index';
import type {
  CalcErrorCode,
  Expense,
  RoundingMode,
  RoundingUnit,
  SettlementInput,
  Split,
  Transfer,
} from '../index';
import { expectCode, membersOf, settle, toBalances, toLines, toRecord } from './helpers';

describe('1. 1회성 정산', () => {
  it('10,000원 ÷ 3명: 나머지 1원은 member_id 가 가장 앞선 A 가 낸다', () => {
    const result = calculateSettlement({
      members: membersOf('A', 'B', 'C'),
      expenses: [
        { payerId: 'A', amountKrw: 10_000, split: { method: 'equal', memberIds: ['C', 'B', 'A'] } },
      ],
      transfers: [],
    });
    // A: 10000 - 3334 = 6666, B·C: 0 - 3333
    expect(result.rawBalances).toEqual([
      { memberId: 'A', paid: 10_000, share: 3_334, sent: 0, received: 0, net: 6_666 },
      { memberId: 'B', paid: 0, share: 3_333, sent: 0, received: 0, net: -3_333 },
      { memberId: 'C', paid: 0, share: 3_333, sent: 0, received: 0, net: -3_333 },
    ]);
    expect(result.absorberId).toBe('A');
    expect(result.plan.algorithm).toBe('hub');
    expect(toLines(result.plan.transfers)).toEqual(['B>A 3333', 'C>A 3333']);
  });

  it.each([
    [10_001, [3_334, 3_334, 3_333]], // 3333 × 3 = 9999, 나머지 2
    [9_999, [3_333, 3_333, 3_333]],
    [2, [1, 1, 0]],
    [1, [1, 0, 0]],
  ])('%i원 ÷ 3명', (amount, expected) => {
    const shares = splitExpense(amount, { method: 'equal', memberIds: ['A', 'B', 'C'] });
    expect(shares.map((share) => share.amountKrw)).toEqual(expected);
  });

  it('가중치 분할: 나머지가 큰 순서로 1원씩 준다', () => {
    // 30000 × 1/7 = 4285.71…, × 2/7 = 8571.42…, × 4/7 = 17142.85… → 남은 2원은 D, B
    const shares = splitExpense(30_000, {
      method: 'weight',
      weights: [
        { memberId: 'A', weight: 0 },
        { memberId: 'B', weight: 1 },
        { memberId: 'C', weight: 2 },
        { memberId: 'D', weight: 4 },
      ],
    });
    expect(shares.map((share) => share.amountKrw)).toEqual([0, 4_286, 8_571, 17_143]);
  });
});

/** 시나리오 2: 방장 A 가 공금을 걷고, 지출 4건과 이체 6건(1건 취소)이 섞인 여행. */
const TRIP: SettlementInput = {
  members: membersOf('A', 'B', 'C', 'D'),
  expenses: [
    // 1일차 숙소: 60000 × 4
    {
      payerId: 'A',
      amountKrw: 240_000,
      split: { method: 'equal', memberIds: ['A', 'B', 'C', 'D'] },
    },
    // 1일차 저녁: 직접 금액 지정
    {
      payerId: 'B',
      amountKrw: 85_000,
      split: {
        method: 'exact',
        shares: [
          { memberId: 'A', amountKrw: 20_000 },
          { memberId: 'B', amountKrw: 25_000 },
          { memberId: 'C', amountKrw: 30_000 },
          { memberId: 'D', amountKrw: 10_000 },
        ],
      },
    },
    // 2일차 렌터카: A 33334, B 33334, C 33333
    {
      payerId: 'C',
      amountKrw: 100_001,
      split: { method: 'equal', memberIds: ['A', 'B', 'C'] },
    },
    // 2일차 택시: B 4286, C 8571, D 17143
    {
      payerId: 'A',
      amountKrw: 30_000,
      split: {
        method: 'weight',
        weights: [
          { memberId: 'B', weight: 1 },
          { memberId: 'C', weight: 2 },
          { memberId: 'D', weight: 4 },
        ],
      },
    },
  ],
  transfers: [
    { type: 'pool_deposit', status: 'active', fromId: 'B', toId: 'A', amountKrw: 100_000 },
    { type: 'pool_deposit', status: 'active', fromId: 'C', toId: 'A', amountKrw: 100_000 },
    { type: 'pool_deposit', status: 'active', fromId: 'D', toId: 'A', amountKrw: 100_000 },
    { type: 'advance', status: 'active', fromId: 'A', toId: 'D', amountKrw: 50_000 },
    { type: 'settlement', status: 'active', fromId: 'C', toId: 'B', amountKrw: 5_000 },
    { type: 'settlement', status: 'cancelled', fromId: 'D', toId: 'A', amountKrw: 99_999 },
  ],
};

describe('2. 다일 여행 복합 정산', () => {
  it('결제액 - 분담액 + 보낸 이체 - 받은 이체 (취소된 99,999원은 제외)', () => {
    const { rawBalances } = calculateSettlement(TRIP);
    expect(rawBalances).toEqual([
      // 270000 - 113334 + 50000 - 300000
      {
        memberId: 'A',
        paid: 270_000,
        share: 113_334,
        sent: 50_000,
        received: 300_000,
        net: -93_334,
      },
      // 85000 - 122620 + 100000 - 5000
      { memberId: 'B', paid: 85_000, share: 122_620, sent: 100_000, received: 5_000, net: 57_380 },
      // 100001 - 131904 + 105000 - 0
      { memberId: 'C', paid: 100_001, share: 131_904, sent: 105_000, received: 0, net: 73_097 },
      // 0 - 87143 + 100000 - 50000
      { memberId: 'D', paid: 0, share: 87_143, sent: 100_000, received: 50_000, net: -37_143 },
    ]);
  });

  it('방장 경유: 채무자 → 방장, 방장 → 채권자', () => {
    expect(toLines(calculateSettlement(TRIP).plan.transfers)).toEqual([
      'D>A 37143',
      'A>B 57380',
      'A>C 73097',
    ]);
  });

  it('최소 송금', () => {
    const { plan } = calculateSettlement({ ...TRIP, planMode: 'min' });
    // A(93334)→C(73097), D(37143)→B(57380), A(20237)→B(20237)
    expect(plan.algorithm).toBe('subset-dp');
    expect(toLines(plan.transfers)).toEqual(['A>B 20237', 'A>C 73097', 'D>B 37143']);
  });

  it('transfer_type 은 계산 결과에 영향을 주지 않는다', () => {
    const expected = calculateSettlement(TRIP);
    for (const type of ['settlement', 'pool_deposit', 'advance'] as const) {
      const transfers = TRIP.transfers.map((transfer) => ({ ...transfer, type }));
      expect(calculateSettlement({ ...TRIP, transfers })).toEqual(expected);
    }
  });
});

describe('3. 부호 있는 반올림과 1원 폴백', () => {
  it.each<[number, RoundingUnit, number, number, number]>([
    // 값, 단위, floor, ceil, nearest
    [50, 100, 0, 100, 100],
    [-50, 100, -100, 0, 0], // floor(-0.5 + 0.5) = 0
    [49, 100, 0, 100, 0],
    [-51, 100, -100, 0, -100],
    [150, 100, 100, 200, 200],
    [-150, 100, -200, -100, -100],
    [-1_500, 1_000, -2_000, -1_000, -1_000],
    [200, 100, 200, 200, 200],
    [-200, 100, -200, -200, -200],
    [15, 10, 10, 20, 20],
    [-7, 1, -7, -7, -7],
    [0, 1_000, 0, 0, 0],
  ])('%i원, %i원 단위 → floor %i / ceil %i / nearest %i', (value, unit, floor, ceil, nearest) => {
    expect(roundSigned(value, unit, 'floor')).toBe(floor);
    expect(roundSigned(value, unit, 'ceil')).toBe(ceil);
    expect(roundSigned(value, unit, 'nearest')).toBe(nearest);
  });

  it.each<[RoundingUnit, RoundingMode, number, number]>([
    [100, 'floor', 6_800, -3_400],
    [100, 'ceil', 6_600, -3_300],
    [100, 'nearest', 6_600, -3_300],
    [1_000, 'floor', 8_000, -4_000],
    [1_000, 'ceil', 6_000, -3_000],
    [1_000, 'nearest', 6_000, -3_000],
  ])('A +6,666 / B·C -3,333 을 %i원 %s: 방장이 잔차 흡수', (unit, mode, host, other) => {
    const { rounding } = calculateSettlement({
      members: membersOf('A', 'B', 'C'),
      expenses: [
        { payerId: 'A', amountKrw: 10_000, split: { method: 'equal', memberIds: ['A', 'B', 'C'] } },
      ],
      transfers: [],
      rounding: { unit, mode },
    });
    expect(toRecord(rounding.balances)).toEqual({ A: host, B: other, C: other });
    expect(rounding).toMatchObject({ appliedUnit: unit, fallbackApplied: false });
  });

  it('반올림은 지출별이 아니라 최종 잔액에 한 번만 적용한다', () => {
    // B 의 빚은 40 + 40 = 80원. 지출별로 반올림하면 0원, 최종에 한 번 하면 100원이다.
    const expense: Expense = {
      payerId: 'A',
      amountKrw: 80,
      split: { method: 'equal', memberIds: ['A', 'B'] },
    };
    const { rounding } = calculateSettlement({
      members: membersOf('A', 'B'),
      expenses: [expense, expense],
      transfers: [],
      rounding: { unit: 100, mode: 'nearest' },
    });
    expect(toRecord(rounding.balances)).toEqual({ A: 100, B: -100 });
  });

  it('흡수자를 방장이 아닌 멤버로 지정할 수 있다', () => {
    const { rounding } = calculateSettlement({
      members: membersOf('A', 'B', 'C'),
      expenses: [
        { payerId: 'A', amountKrw: 10_000, split: { method: 'equal', memberIds: ['A', 'B', 'C'] } },
      ],
      transfers: [],
      rounding: { unit: 100, mode: 'nearest', absorberId: 'C' },
    });
    // A 6666 → 6700, B -3333 → -3300, C = -(6700 - 3300)
    expect(toRecord(rounding.balances)).toEqual({ A: 6_700, B: -3_300, C: -3_400 });
  });

  it('흡수자 양 → 음 반전: 전원 1원 단위로 폴백', () => {
    // 100원 nearest: B 60 → 100, C·D -40 → 0 이면 A 는 +20 에서 -100 으로 뒤집힌다.
    const result = calculateSettlement({
      members: membersOf('A', 'B', 'C', 'D'),
      expenses: [
        {
          payerId: 'A',
          amountKrw: 20,
          split: { method: 'exact', shares: [{ memberId: 'D', amountKrw: 20 }] },
        },
        {
          payerId: 'B',
          amountKrw: 60,
          split: {
            method: 'exact',
            shares: [
              { memberId: 'C', amountKrw: 40 },
              { memberId: 'D', amountKrw: 20 },
            ],
          },
        },
      ],
      transfers: [],
      rounding: { unit: 100, mode: 'nearest' },
    });
    expect(toRecord(result.rounding.balances)).toEqual({ A: 20, B: 60, C: -40, D: -40 });
    expect(result.rounding).toMatchObject({ appliedUnit: 1, fallbackApplied: true });
    expect(toLines(result.plan.transfers)).toEqual(['C>A 40', 'D>A 40', 'A>B 60']);
  });

  it('흡수자 음 → 양 반전: 전원 1원 단위로 폴백', () => {
    // 100원 floor: B 60 → 0, C -50 → -100 이면 A 는 -10 에서 +100 으로 뒤집힌다.
    const raw = { A: -10, B: 60, C: -50 };
    const result = applyRounding(toBalances(raw), { unit: 100, mode: 'floor', absorberId: 'A' });
    expect(toRecord(result.balances)).toEqual(raw);
    expect(result).toMatchObject({ appliedUnit: 1, fallbackApplied: true });
  });

  it('흡수자가 0 이 되거나 0 에서 벗어나는 것은 반전이 아니다', () => {
    const toZero = applyRounding(toBalances({ A: 30, B: -30 }), {
      unit: 100,
      mode: 'nearest',
      absorberId: 'A',
    });
    expect(toRecord(toZero.balances)).toEqual({ A: 0, B: 0 });
    expect(toZero.fallbackApplied).toBe(false);

    const fromZero = applyRounding(toBalances({ A: 0, B: 50, C: -50 }), {
      unit: 100,
      mode: 'nearest',
      absorberId: 'A',
    });
    expect(toRecord(fromZero.balances)).toEqual({ A: -100, B: 100, C: 0 });
    expect(fromZero.fallbackApplied).toBe(false);
  });
});

describe('4. 외화 BigInt 환산', () => {
  it.each<[string | number, bigint]>([
    ['1350', 1_350_000_000n],
    ['1350.5', 1_350_500_000n],
    [1350.123456, 1_350_123_456n],
    ['0.000001', 1n],
    [0.000001, 1n],
  ])('환율 %s 을 정수로 바꾼다', (rate, scaled) => {
    expect(scaleFxRate(rate)).toBe(scaled);
  });

  it.each([
    // 1000 × 9.123456 = 9123.456
    { amountMinor: 1_000, minorDigits: 0, fxRate: '9.123456', krw: 9_123 },
    // 12.34 × 1350.5 = 16665.17
    { amountMinor: 1_234, minorDigits: 2, fxRate: 1350.5, krw: 16_665 },
    // 5 × 0.1 = 0.5 → 1
    { amountMinor: 5, minorDigits: 0, fxRate: '0.1', krw: 1 },
    // 100 × 1.005 = 100.5 → 101. 부동소수점으로는 100.49999999999999 라서 100 이 된다.
    { amountMinor: 100, minorDigits: 0, fxRate: 1.005, krw: 101 },
    // 90071992547409.91 × 1.000001 = 90071992547409.91 + 90071992.54740991
    {
      amountMinor: Number.MAX_SAFE_INTEGER,
      minorDigits: 2,
      fxRate: '1.000001',
      krw: 90_072_082_619_402,
    },
    {
      amountMinor: Number.MAX_SAFE_INTEGER,
      minorDigits: 0,
      fxRate: '1',
      krw: Number.MAX_SAFE_INTEGER,
    },
  ])('$amountMinor / 10^$minorDigits × $fxRate = $krw', ({ krw, ...input }) => {
    expect(convertToKrw(input)).toBe(krw);
  });

  it('부동소수점 계산이라면 틀렸을 값임을 확인한다', () => {
    expect(Math.round(100 * 1.005)).toBe(100);
  });
});

// D1 -7000, D2 -6000 / C1 +5000, C2 +4000, C3 +3000, C4 +1000
// 최적 분할: {D1, C2, C3}, {D2, C1, C4} → 6명 - 2그룹 = 4건
const SIX = { C1: 5_000, C2: 4_000, C3: 3_000, C4: 1_000, D1: -7_000, D2: -6_000 };

/** 금액이 같은 채무자·채권자 쌍. 최소 송금은 쌍마다 1건이다. */
function pairs(count: number): Record<string, number> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => {
      const amount = 100_000 * (index + 1);
      return [
        [`P${index}`, amount],
        [`Q${index}`, -amount],
      ] as const;
    }).flat(),
  );
}

describe('환율 정수와 10진 표기', () => {
  it.each([
    [9_432_100, '9.4321'],
    [56_123, '0.056123'],
    [1_350_000_000, '1350'],
    [1, '0.000001'],
  ])('%i ↔ %s', (scaled, text) => {
    expect(formatFxRate(scaled)).toBe(text);
    expect(scaleFxRate(text)).toBe(BigInt(scaled));
  });

  it.each([0, -1, 1.5, NaN, 2 ** 53])('환율 정수 %s 를 거부한다', (scaled) => {
    expectCode(() => formatFxRate(scaled), 'FX_RATE_INVALID');
  });
});

describe('5. 송금 계획', () => {
  it('방장 경유는 5건, Subset DP 는 4건', () => {
    const balances = toBalances(SIX);
    expect(toLines(createTransferPlan(balances, 'C1', 'hub').transfers)).toEqual([
      'D1>C1 7000',
      'D2>C1 6000',
      'C1>C2 4000',
      'C1>C3 3000',
      'C1>C4 1000',
    ]);
    const min = createTransferPlan(balances, 'C1', 'min');
    expect(min.algorithm).toBe('subset-dp');
    expect(toLines(min.transfers)).toEqual([
      'D1>C2 4000',
      'D1>C3 3000',
      'D2>C1 5000',
      'D2>C4 1000',
    ]);
  });

  it('15명은 Subset DP: 6명(4건) + 3명(2건) + 3쌍(3건) = 9건', () => {
    const balances = toBalances({ ...SIX, ...pairs(3), T1: -57_000, T2: 33_000, T3: 24_000 });
    expect(balances).toHaveLength(15);
    const plan = createTransferPlan(balances, 'C1', 'min');
    expect(plan.algorithm).toBe('subset-dp');
    expect(plan.transfers).toHaveLength(9);
    expect(settle(balances, plan.transfers).every((net) => net === 0)).toBe(true);
  });

  it('16명은 Greedy: 큰 쌍 5건을 먼저 지우고 남은 6명은 5건(최적은 4건)', () => {
    const balances = toBalances({ ...SIX, ...pairs(5) });
    expect(balances).toHaveLength(16);
    const plan = createTransferPlan(balances, 'C1', 'min');
    expect(plan.algorithm).toBe('greedy');
    // D1→C1 5000, D2→C2 4000, D1→C3 2000, D2→C3 1000, D2→C4 1000
    expect(toLines(plan.transfers)).toEqual([
      'D1>C1 5000',
      'D1>C3 2000',
      'D2>C2 4000',
      'D2>C3 1000',
      'D2>C4 1000',
      'Q0>P0 100000',
      'Q1>P1 200000',
      'Q2>P2 300000',
      'Q3>P3 400000',
      'Q4>P4 500000',
    ]);
    expect(settle(balances, plan.transfers).every((net) => net === 0)).toBe(true);
  });

  it('15명 기준은 잔액이 0 이 아닌 사람만 센다', () => {
    const balances = toBalances({ ...pairs(7), Z1: 0, Z2: 0 });
    expect(balances).toHaveLength(16);
    expect(createTransferPlan(balances, 'Z1', 'min').algorithm).toBe('subset-dp');
  });

  it('금액이 같으면 member_id 오름차순으로 짝짓는다', () => {
    const plan = createTransferPlan(toBalances({ D: -10, B: 10, C: -10, A: 10 }), 'A', 'min');
    expect(toLines(plan.transfers)).toEqual(['C>A 10', 'D>B 10']);
    // A(15)→B(10)·C(10) 동률이면 B 먼저, 다음은 A(5)·D(5) 동률이면 A 먼저
    const creditorTie = createTransferPlan(toBalances({ A: -15, B: 10, C: 10, D: -5 }), 'A', 'min');
    expect(toLines(creditorTie.transfers)).toEqual(['A>B 10', 'A>C 5', 'D>C 5']);
    const debtorTie = createTransferPlan(toBalances({ A: 15, B: -10, C: -10, D: 5 }), 'A', 'min');
    expect(toLines(debtorTie.transfers)).toEqual(['B>A 10', 'C>A 5', 'C>D 5']);
  });

  it('모두 0 이면 송금이 없다', () => {
    for (const mode of ['hub', 'min'] as const) {
      expect(createTransferPlan(toBalances({ A: 0, B: 0 }), 'A', mode).transfers).toEqual([]);
    }
  });
});

describe('6. Phase 2: 회비·선차감·인분·환불', () => {
  const amounts = (amountKrw: number, split: Split): number[] =>
    splitExpense(amountKrw, split).map((share) => share.amountKrw);
  const ABC = ['A', 'B', 'C'];

  it('회비에서 낸 지출: 총무가 결제자이고 남은 회비는 송금으로 돌아간다', () => {
    const deposit = (fromId: string): Transfer => ({
      type: 'pool_deposit',
      status: 'active',
      fromId,
      toId: 'A',
      amountKrw: 10_000,
    });
    const { rawBalances, plan } = calculateSettlement({
      members: membersOf(...ABC),
      expenses: [{ payerId: 'A', amountKrw: 24_000, split: { method: 'equal', memberIds: ABC } }],
      transfers: [deposit('B'), deposit('C')],
    });
    // A: 24000 - 8000 - 20000, B·C: -8000 + 10000
    expect(toRecord(rawBalances)).toEqual({ A: -4_000, B: 2_000, C: 2_000 });
    expect(toLines(plan.transfers)).toEqual(['A>B 2000', 'A>C 2000']);
  });

  it('선차감: 혼자 먹은 8,000원을 뺀 42,000원을 셋이 나눈다', () => {
    expect(
      amounts(50_000, {
        method: 'equal',
        memberIds: ABC,
        deductions: [{ memberId: 'C', amountKrw: 8_000 }],
      }),
    ).toEqual([14_000, 14_000, 22_000]);
  });

  it('선차감 뒤 1원 나머지도 member_id 순서로 낸다. 나머지가 0원이면 선차감액만 남는다', () => {
    const split = (amountKrw: number): Split => ({
      method: 'equal',
      memberIds: ABC,
      deductions: [{ memberId: 'B', amountKrw }],
    });
    // 10000 - 3000 = 7000 → 2334 / 2333 / 2333
    expect(amounts(10_000, split(3_000))).toEqual([2_334, 5_333, 2_333]);
    expect(amounts(10_000, split(10_000))).toEqual([0, 10_000, 0]);
  });

  it('인분: 2인분 20, 1인분 10, 0.5인분 5. 배율은 결과에 영향을 주지 않는다', () => {
    const split = (scale: number): Split => ({
      method: 'weight',
      weights: [
        { memberId: 'A', weight: 4 * scale },
        { memberId: 'B', weight: 2 * scale },
        { memberId: 'C', weight: scale },
      ],
    });
    // 10000 × 4/7 = 5714.28…, 2857.14…, 1428.57… → 남은 1원은 C
    expect(amounts(10_000, split(5))).toEqual([5_714, 2_857, 1_429]);
    expect(amounts(10_000, split(1))).toEqual(amounts(10_000, split(5)));
  });

  const portions = (...weights: number[]): Split => ({
    method: 'weight',
    weights: weights.map((weight, index) => ({ memberId: ABC[index] as string, weight })),
  });

  it.each([
    // 0.5 : 1 → 3333.33… / 6666.66… → 남은 1원은 나머지가 큰 B
    [10_000, [5, 10], [3_333, 6_667]],
    // 0.5 : 0.5 : 1 → 2500.25 / 2500.25 / 5000.5 → 남은 1원은 C
    [10_001, [5, 5, 10], [2_500, 2_500, 5_001]],
    // 나머지가 같으면 member_id 가 앞선 사람부터
    [10_002, [5, 5, 10], [2_501, 2_500, 5_001]],
    [1, [5, 5, 10], [0, 0, 1]],
  ])('0.5인분: %i원을 가중치 %j 로 나눈다', (amount, weights, expected) => {
    expect(amounts(amount, portions(...weights))).toEqual(expected);
    // 환불은 1원까지 뒤집힌다.
    expect(amounts(-amount, portions(...weights))).toEqual(
      expected.map((value) => (value === 0 ? 0 : -value)),
    );
  });

  it('0.5인분 + 선차감 + 환불은 합계가 맞고 서로 상쇄된다', () => {
    const split = (sign: number): Split => ({
      ...(portions(5, 5, 10) as Extract<Split, { method: 'weight' }>),
      deductions: [{ memberId: 'A', amountKrw: sign * 3_000 }],
    });
    // 13001 - 3000 = 10001 → 2500 / 2500 / 5001, A 는 3000 을 더 낸다.
    expect(amounts(13_001, split(1))).toEqual([5_500, 2_500, 5_001]);
    expect(amounts(-13_001, split(-1))).toEqual([-5_500, -2_500, -5_001]);
    const { rawBalances } = calculateSettlement({
      members: membersOf(...ABC),
      expenses: [
        { payerId: 'A', amountKrw: 13_001, split: split(1) },
        { payerId: 'A', amountKrw: -13_001, split: split(-1) },
      ],
      transfers: [],
    });
    expect(toRecord(rawBalances)).toEqual({ A: 0, B: 0, C: 0 });
  });

  it('인분 + 선차감', () => {
    expect(
      amounts(35_000, {
        method: 'weight',
        weights: [
          { memberId: 'A', weight: 20 },
          { memberId: 'B', weight: 10 },
        ],
        deductions: [{ memberId: 'B', amountKrw: 5_000 }],
      }),
    ).toEqual([20_000, 15_000]);
  });

  it('환불: 부호만 뒤집혀 원래 지출과 1원까지 상쇄된다', () => {
    expect(amounts(-10_000, { method: 'equal', memberIds: ABC })).toEqual([-3_334, -3_333, -3_333]);
    const result = calculateSettlement({
      members: membersOf(...ABC),
      expenses: [
        { payerId: 'A', amountKrw: 10_000, split: { method: 'equal', memberIds: ABC } },
        { payerId: 'A', amountKrw: -10_000, split: { method: 'equal', memberIds: ABC } },
      ],
      transfers: [],
    });
    expect(toRecord(result.rawBalances)).toEqual({ A: 0, B: 0, C: 0 });
    expect(result.plan.transfers).toEqual([]);
  });

  it('환불의 0원 몫은 -0 이 아니라 0 이다', () => {
    const shares = amounts(-1, { method: 'equal', memberIds: ABC });
    expect(shares).toEqual([-1, 0, 0]);
    expect(shares.some((share) => Object.is(share, -0))).toBe(false);
  });

  it('환불받은 사람이 다른 멤버에게 돌려준다', () => {
    const { rawBalances } = calculateSettlement({
      members: membersOf('A', 'B'),
      expenses: [
        {
          payerId: 'B',
          amountKrw: -6_000,
          split: {
            method: 'exact',
            shares: [
              { memberId: 'A', amountKrw: -4_000 },
              { memberId: 'B', amountKrw: -2_000 },
            ],
          },
        },
      ],
      transfers: [],
    });
    expect(toRecord(rawBalances)).toEqual({ A: 4_000, B: -4_000 });
  });

  it('잘못된 선차감과 부호가 섞인 분담을 거부한다', () => {
    const equal = (amountKrw: number, deductions: unknown) => () =>
      splitExpense(amountKrw, { method: 'equal', memberIds: ['A', 'B'], deductions } as Split);
    const of = (memberId: string, amountKrw: unknown) => ({ memberId, amountKrw });
    expectCode(equal(1_000, [of('A', -1)]), 'SPLIT_DEDUCTION_INVALID');
    expectCode(equal(1_000, [of('A', 0.5)]), 'SPLIT_DEDUCTION_INVALID');
    expectCode(equal(-1_000, [of('A', 100)]), 'SPLIT_DEDUCTION_INVALID');
    expectCode(equal(-1_000, [of('A', '-100')]), 'SPLIT_DEDUCTION_INVALID');
    expectCode(equal(1_000, [of('C', 100)]), 'SPLIT_DEDUCTION_MEMBER_INVALID');
    expectCode(equal(1_000, [of('A', 1), of('A', 1)]), 'SPLIT_DEDUCTION_MEMBER_INVALID');
    expectCode(equal(1_000, [of('A', 600), of('B', 401)]), 'SPLIT_DEDUCTION_EXCEEDED');
    const mixed: Split = { method: 'exact', shares: [of('A', -1_500), of('B', 500)] as never };
    expectCode(() => splitExpense(-1_000, mixed), 'SPLIT_SHARE_INVALID');
  });
});

describe('복수 결제자 (RULES §2.2)', () => {
  const ABC = ['A', 'B', 'C'];
  const of = (memberId: string, amountKrw: number) => ({ memberId, amountKrw });
  const dinner: Expense = {
    payerId: 'A',
    payers: [of('A', 70_000), of('B', 50_000)],
    amountKrw: 120_000,
    split: { method: 'equal', memberIds: ABC },
  };
  const balances = (...expenses: Expense[]) => computeBalances(membersOf(...ABC), expenses, []);
  const net = (...expenses: Expense[]) => toRecord(balances(...expenses));

  it('각자 낸 금액만큼 결제액에 더하고 분담은 총액으로 나눈다', () => {
    expect(net(dinner)).toEqual({ A: 30_000, B: 10_000, C: -40_000 });
    expect(balances(dinner).map(({ paid, share }) => [paid, share])).toEqual([
      [70_000, 40_000],
      [50_000, 40_000],
      [0, 40_000],
    ]);
  });

  it('적은 순서와 대표 결제자는 결과에 영향이 없다', () => {
    const reversed: Expense = {
      ...dinner,
      payerId: 'B',
      payers: [of('B', 50_000), of('A', 70_000)],
    };
    expect(net(reversed)).toEqual(net(dinner));
  });

  it('결제자가 분담자가 아니어도 되고, 직접 지정·인분·선차감과 함께 쓴다', () => {
    const paid = { payerId: 'A', payers: [of('A', 6_000), of('B', 4_000)], amountKrw: 10_000 };
    expect(net({ ...paid, split: { method: 'exact', shares: [of('C', 10_000)] } })).toEqual({
      A: 6_000,
      B: 4_000,
      C: -10_000,
    });
    expect(
      net({
        ...paid,
        split: {
          method: 'weight',
          weights: [
            { memberId: 'A', weight: 10 },
            { memberId: 'C', weight: 20 },
          ],
          deductions: [of('C', 1_000)],
        },
      }),
    ).toEqual({ A: 3_000, B: 4_000, C: -7_000 });
  });

  it('나눠 돌려받은 환불은 같은 조건의 지출을 정확히 상쇄한다', () => {
    const refund: Expense = {
      ...dinner,
      payers: [of('A', -70_000), of('B', -50_000)],
      amountKrw: -120_000,
    };
    expect(net(refund)).toEqual({ A: -30_000, B: -10_000, C: 40_000 });
    expect(net(dinner, refund)).toEqual({ A: 0, B: 0, C: 0 });
  });

  it('반올림과 송금 횟수 줄이기는 그대로 총 잔액에 적용한다', () => {
    const { rounding, plan } = calculateSettlement({
      members: membersOf(...ABC),
      expenses: [{ ...dinner, payers: [of('A', 6_000), of('B', 4_000)], amountKrw: 10_000 }],
      transfers: [],
      rounding: { unit: 100, mode: 'nearest' },
      planMode: 'min',
    });
    expect(toRecord(rounding.balances)).toEqual({ A: 2_600, B: 700, C: -3_300 });
    expect(plan.transfers).toEqual([
      { fromId: 'C', toId: 'A', amountKrw: 2_600 },
      { fromId: 'C', toId: 'B', amountKrw: 700 },
    ]);
  });

  it.each<[string, Partial<Expense>, CalcErrorCode]>([
    ['0명', { payers: [] }, 'PAYERS_TOO_FEW'],
    ['1명', { payers: [of('A', 120_000)] }, 'PAYERS_TOO_FEW'],
    ['중복', { payers: [of('A', 70_000), of('A', 50_000)] }, 'PAYER_DUPLICATED'],
    ['대표 결제자가 없음', { payerId: 'C' }, 'PAYER_NOT_LISTED'],
    ['0원', { payers: [of('A', 120_000), of('B', 0)] }, 'PAYER_AMOUNT_INVALID'],
    ['소수', { payers: [of('A', 119_999.5), of('B', 0.5)] }, 'PAYER_AMOUNT_INVALID'],
    ['섞인 부호', { payers: [of('A', 130_000), of('B', -10_000)] }, 'PAYER_AMOUNT_INVALID'],
    ['환불인데 양수', { amountKrw: -120_000 }, 'PAYER_AMOUNT_INVALID'],
    ['1원 모자람', { payers: [of('A', 70_000), of('B', 49_999)] }, 'PAYERS_SUM_MISMATCH'],
    ['1원 넘침', { payers: [of('A', 70_000), of('B', 50_001)] }, 'PAYERS_SUM_MISMATCH'],
    ['방에 없는 사람', { payers: [of('A', 70_000), of('X', 50_000)] }, 'MEMBER_NOT_FOUND'],
  ])('거부: %s', (_, patch, code) => {
    expectCode(() => net({ ...dinner, ...patch }), code);
  });
});

describe('7. 도메인 에러', () => {
  const equalAB = { method: 'equal', memberIds: ['A', 'B'] } as const;
  const base: SettlementInput = { members: membersOf('A', 'B'), expenses: [], transfers: [] };
  const run = (override: Partial<SettlementInput>) => () =>
    calculateSettlement({ ...base, ...override });
  const withExpense = (expense: Partial<Expense>) =>
    run({ expenses: [{ payerId: 'A', amountKrw: 1_000, split: equalAB, ...expense }] });
  const withTransfer = (transfer: Partial<Transfer>) =>
    run({
      transfers: [
        {
          type: 'settlement',
          status: 'active',
          fromId: 'A',
          toId: 'B',
          amountKrw: 1_000,
          ...transfer,
        },
      ],
    });
  /** 타입이 막는 값도 런타임(JSON·DB 입력)에서는 들어올 수 있다. */
  const invalid = (value: unknown) => value as never;

  it('방장은 정확히 1명', () => {
    expectCode(run({ members: [] }), 'HOST_MISSING');
    expectCode(run({ members: [{ memberId: 'A', isHost: false }] }), 'HOST_MISSING');
    expectCode(
      run({
        members: [
          { memberId: 'A', isHost: true },
          { memberId: 'B', isHost: true },
        ],
      }),
      'HOST_DUPLICATED',
    );
  });

  it('멤버 ID', () => {
    expectCode(run({ members: membersOf('A', 'A') }), 'MEMBER_DUPLICATED');
    expectCode(run({ members: membersOf('') }), 'MEMBER_ID_INVALID');
    expectCode(withExpense({ payerId: '' }), 'MEMBER_ID_INVALID');
    expectCode(
      withExpense({ split: { method: 'equal', memberIds: ['A', ''] } }),
      'MEMBER_ID_INVALID',
    );
    expectCode(withExpense({ payerId: 'X' }), 'MEMBER_NOT_FOUND');
    expectCode(
      withExpense({ split: { method: 'equal', memberIds: ['A', 'X'] } }),
      'MEMBER_NOT_FOUND',
    );
    expectCode(withTransfer({ toId: 'X' }), 'MEMBER_NOT_FOUND');
    expectCode(
      run({ rounding: { unit: 100, mode: 'floor', absorberId: 'X' } }),
      'MEMBER_NOT_FOUND',
    );
    expectCode(() => createTransferPlan([], 'A', 'hub'), 'MEMBER_NOT_FOUND');
  });

  it('음수는 지출(환불)만 허용하고 이체는 거부한다', () => {
    expect(withExpense({ amountKrw: -1 })).not.toThrow();
    expectCode(withTransfer({ amountKrw: -1 }), 'AMOUNT_INVALID');
  });

  it.each([0, 0.5, -0.5, NaN, Infinity, -Infinity, 2 ** 53, -(2 ** 53), '1000', '-1000', null])(
    '금액 %s 거부 (지출·이체)',
    (amount) => {
      expectCode(withExpense({ amountKrw: invalid(amount) }), 'AMOUNT_INVALID');
      expectCode(withTransfer({ amountKrw: invalid(amount) }), 'AMOUNT_INVALID');
      expectCode(
        withTransfer({ amountKrw: invalid(amount), status: 'cancelled' }),
        'AMOUNT_INVALID',
      );
    },
  );

  it('총액 상한', () => {
    expect(withExpense({ amountKrw: MAX_TOTAL_KRW })).not.toThrow();
    expectCode(withExpense({ amountKrw: MAX_TOTAL_KRW + 1 }), 'TOTAL_OVERFLOW');
    expectCode(withExpense({ amountKrw: -MAX_TOTAL_KRW - 1 }), 'TOTAL_OVERFLOW');
    const half: Expense = { payerId: 'A', amountKrw: MAX_TOTAL_KRW / 2 + 1, split: equalAB };
    expectCode(run({ expenses: [half, half] }), 'TOTAL_OVERFLOW');
    // 환불은 상쇄하지 않고 절댓값으로 센다. 중간 합계가 범위를 벗어나지 않게 하는 상한이다.
    const refund = { ...half, amountKrw: -half.amountKrw };
    expectCode(run({ expenses: [half, refund] }), 'TOTAL_OVERFLOW');
  });

  it('분담', () => {
    const exact = (...amounts: number[]) =>
      withExpense({
        split: {
          method: 'exact',
          shares: amounts.map((amountKrw, index) => ({ memberId: index ? 'B' : 'A', amountKrw })),
        },
      });
    const weight = (...weights: number[]) =>
      withExpense({
        split: {
          method: 'weight',
          weights: weights.map((value, index) => ({ memberId: index ? 'B' : 'A', weight: value })),
        },
      });
    expectCode(exact(500, 499), 'SPLIT_SUM_MISMATCH');
    expectCode(exact(500, 501), 'SPLIT_SUM_MISMATCH');
    expectCode(exact(1_001, -1), 'SPLIT_SHARE_INVALID');
    expectCode(exact(999.5, 0.5), 'SPLIT_SHARE_INVALID');
    expectCode(exact(500, 250, 250), 'SPLIT_MEMBER_DUPLICATED');
    expectCode(exact(), 'SPLIT_EMPTY');
    expectCode(weight(1, -1), 'SPLIT_WEIGHT_INVALID');
    // 0.5인분은 정수 5 로 넘긴다. 소수 가중치는 0.5 도 받지 않는다.
    for (const bad of [0.3, 0.5, 1.5, 1.7]) {
      expectCode(weight(bad, 10), 'SPLIT_WEIGHT_INVALID');
    }
    expectCode(weight(0, 0), 'SPLIT_WEIGHT_SUM_ZERO');
    expectCode(withExpense({ split: { method: 'equal', memberIds: [] } }), 'SPLIT_EMPTY');
    expectCode(withExpense({ split: invalid({ method: 'other' }) }), 'SPLIT_METHOD_INVALID');
  });

  it('이체', () => {
    expectCode(withTransfer({ toId: 'A' }), 'TRANSFER_SELF');
    expectCode(withTransfer({ toId: 'A', status: 'cancelled' }), 'TRANSFER_SELF');
    expectCode(withTransfer({ type: invalid('gift') }), 'TRANSFER_TYPE_INVALID');
    expectCode(withTransfer({ status: invalid('pending') }), 'TRANSFER_STATUS_INVALID');
  });

  it('반올림·송금 옵션', () => {
    expectCode(run({ rounding: { unit: invalid(50), mode: 'floor' } }), 'ROUNDING_UNIT_INVALID');
    expectCode(run({ rounding: { unit: 100, mode: invalid('round') } }), 'ROUNDING_MODE_INVALID');
    expectCode(run({ planMode: invalid('fast') }), 'PLAN_MODE_INVALID');
  });

  it('잔액 목록을 직접 넘길 때', () => {
    const options = { unit: 100, mode: 'floor', absorberId: 'A' } as const;
    const plan = (record: Record<string, number>) => () =>
      createTransferPlan(toBalances(record), 'A', 'min');
    expectCode(plan({ A: 1, B: 0 }), 'BALANCE_NOT_ZERO_SUM');
    expectCode(plan({ A: 0.5, B: -0.5 }), 'BALANCE_INVALID');
    expectCode(plan({ A: 0, '': 0 }), 'MEMBER_ID_INVALID');
    expectCode(
      plan({ A: Number.MAX_SAFE_INTEGER, B: 1, C: -Number.MAX_SAFE_INTEGER, D: -1 }),
      'TOTAL_OVERFLOW',
    );
    expectCode(() => applyRounding(toBalances({ A: 1 }), options), 'BALANCE_NOT_ZERO_SUM');
    expectCode(
      () => applyRounding([...toBalances({ A: 1 }), ...toBalances({ A: -1 })], options),
      'MEMBER_DUPLICATED',
    );
    expectCode(() => roundSigned(NaN, 100, 'floor'), 'BALANCE_INVALID');
  });

  it('외화', () => {
    const fx = (override: object) => () =>
      convertToKrw({ amountMinor: 100, minorDigits: 2, fxRate: '1350', ...override });
    for (const amountMinor of [0, -1, 1.5, NaN, Infinity]) {
      expectCode(fx({ amountMinor }), 'FX_AMOUNT_INVALID');
    }
    for (const minorDigits of [-1, 0.5, 5]) {
      expectCode(fx({ minorDigits }), 'FX_MINOR_DIGITS_INVALID');
    }
    for (const fxRate of ['0', 0, '-1', '1.1234567', '1e3', 1e-7, '', 'abc', NaN, Infinity]) {
      expectCode(fx({ fxRate }), 'FX_RATE_INVALID');
    }
    // 1 × 0.000001 = 0.000001 → 0원
    expectCode(
      fx({ amountMinor: 1, minorDigits: 0, fxRate: '0.000001' }),
      'FX_RESULT_OUT_OF_RANGE',
    );
    expectCode(
      fx({ amountMinor: Number.MAX_SAFE_INTEGER, minorDigits: 0 }),
      'FX_RESULT_OUT_OF_RANGE',
    );
  });
});
