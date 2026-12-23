import { expect, it } from 'vitest';
import type { RoomExpense, RoomMember, RoomView } from '../api-types';
import { buildClonePlan } from '../clone';
import { buildSummaryText } from '../summary';
import { PLAIN_EXPENSE, token } from './memory';
import { sampleView } from './view-fixture';

const [a, b] = [token('a'), token('b')];

it('인분·선차감·외화·환불은 그대로 옮기고, 회비·계좌·링크는 옮기지 않는다', () => {
  const base = {
    ...PLAIN_EXPENSE,
    payer_id: a,
    title: null,
    round_label: null,
    memo: null,
    expense_date: '2026-12-22',
  };
  const view = {
    room: { mode: 'trip', rounding_unit: 1, rounding_mode: 'nearest', transfer_mode: 'hub' },
    members: [
      { member_id: a, name: '가영', is_host: true, default_weight: 10, deleted_at: null },
      { member_id: b, name: '나리', default_weight: 20, has_kakaopay: true, deleted_at: null },
    ] as Partial<RoomMember>[],
    expenses: [
      {
        ...base,
        amount_krw: -93_000,
        split_type: 'weight',
        paid_from_pool: true,
        currency: 'JPY',
        original_amount: -10_000,
        fx_rate_snapshot: 9_123_400,
        billed_krw_amount: -93_000,
        shares: [
          { member_id: a, amount_krw: -33_000, weight: 10, deducted_amount: -3000 },
          { member_id: b, amount_krw: -60_000, weight: 20, deducted_amount: 0 },
        ],
      },
      {
        ...base,
        amount_krw: 100,
        split_type: 'equal',
        shares: [{ member_id: b, amount_krw: 100, weight: null, deducted_amount: 0 }],
      },
    ] as RoomExpense[],
  } as unknown as RoomView;

  const plan = buildClonePlan(view, { title: '복사', includeExpenses: true });
  const { members } = plan.room.body;
  const [newA, newB] = members.map((member) => member.member_id);
  expect(members.map((member) => [member.name, member.default_weight])).toEqual([
    ['가영', 10],
    ['나리', 20],
  ]);
  const [refund, plain] = plan.expenses.map((item) => item.body);
  expect(refund).toMatchObject({
    payer_id: newA,
    amount_krw: -93_000,
    split: {
      type: 'weight',
      weights: [
        { member_id: newA, weight: 10 },
        { member_id: newB, weight: 20 },
      ],
      deductions: [{ member_id: newA, amount_krw: -3000 }],
    },
    fx: {
      currency: 'JPY',
      original_amount: -10_000,
      fx_rate_snapshot: 9_123_400,
      billed_krw_amount: -93_000,
    },
  });
  expect(plain?.split).toEqual({ type: 'equal', member_ids: [newB] });
  for (const body of [refund, plain]) expect(body).not.toHaveProperty('paid_from_pool');
  expect(plain).not.toHaveProperty('fx');
  expect(JSON.stringify(plan)).not.toContain('kakaopay');
});

it('요약에는 환불을 받은 사람과 양수 금액으로 적는다', () => {
  const text = buildSummaryText({
    title: '제주',
    memberCount: 2,
    expenses: [
      { label: '숙소', amountKrw: 50_000, payerName: '가영', participantCount: 2 },
      { label: '보증금', amountKrw: -10_000, payerName: '가영', participantCount: 2 },
    ],
    transfers: [],
    appliedUnit: 1,
  });
  expect(text).toContain('총 지출 40,000원');
  expect(text).toContain('- 보증금 환불 10,000원 (가영 환불 수령, 2명)');
});

it('승인 설정은 옮기고 승인 대기 지출은 옮기지 않는다', () => {
  const view = sampleView();
  const [first, second] = view.expenses;
  if (!first || !second) throw new Error('fixture');
  const plan = buildClonePlan(
    {
      ...view,
      room: { ...view.room, require_expense_approval: true },
      expenses: [first, { ...second, approval_status: 'pending' }],
    },
    { title: '복사', includeExpenses: true },
  );
  expect(plan.room.body.require_expense_approval).toBe(true);
  expect(plan.expenses.map((item) => item.body.title)).toEqual([first.title]);
});
