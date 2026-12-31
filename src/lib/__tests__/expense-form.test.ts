import { describe, expect, it } from 'vitest';
import type { RoomExpense, RoomMember } from '../api-types';
import {
  amountOf,
  appliedOptions,
  buildExpenseBody,
  changeCurrency,
  createExpenseDrafts,
  emptySheetForm,
  formFromExpense,
  markSent,
  newDraft,
  portionLabel,
  PORTIONS,
  previewShares,
  remainderOf,
  resumeDraft,
  selectableMembers,
  splitPayBlocked,
} from '../expense-form';
import type { SheetForm } from '../expense-form';
import { createJsonStorage } from '../storage';
import { memoryStore, PLAIN_EXPENSE, token } from './memory';

const member = (label: string, deleted = false): RoomMember => ({
  member_id: token(label),
  name: label,
  is_host: label === 'a',
  sort_order: 0,
  bank: null,
  account_updated_at: null,
  default_weight: 10,
  has_kakaopay: false,
  version: 1,
  deleted_at: deleted ? 1 : null,
});

const members = [member('a'), member('b'), member('c', true)];
const [a, b, c] = members.map((item) => item.member_id) as [string, string, string];
const active = selectableMembers(members);

const form = (patch: Partial<SheetForm> = {}): SheetForm => ({
  ...emptySheetForm('2026-12-22', a),
  amount: '10,000',
  ...patch,
});

const expense: RoomExpense = {
  expense_id: token('expense'),
  payer_id: c,
  amount_krw: 9000,
  split_type: 'exact',
  ...PLAIN_EXPENSE,
  memo: '메모',
  expense_date: '2026-12-21',
  title: '저녁',
  round_label: '1차',
  version: 3,
  created_at: 1,
  updated_at: 1,
  shares: [
    { member_id: a, amount_krw: 9000, weight: null, deducted_amount: 0 },
    { member_id: c, amount_krw: 0, weight: null, deducted_amount: 0 },
  ],
};

describe('지출 입력', () => {
  it('기본은 전원 균등 분할이고, 빈 글자 칸은 null 로 보낸다', () => {
    expect(buildExpenseBody(form(), active)).toEqual({
      ok: true,
      value: {
        payer_id: a,
        amount_krw: 10000,
        split: { type: 'equal', member_ids: [a, b] },
        expense_date: '2026-12-22',
        title: null,
        round_label: null,
        memo: null,
        fx: null,
        paid_from_pool: false,
      },
    });
  });

  it('직접 지정은 합이 맞아야 한다', () => {
    const short = form({ splitType: 'exact', exact: { [a]: '6,000', [b]: '3,000' } });
    expect(remainderOf(short, active)).toBe(1000);
    expect(buildExpenseBody(short, active)).toMatchObject({ ok: false });
    const exact = form({ splitType: 'exact', exact: { [a]: '6,000', [b]: '4,000' } });
    expect(buildExpenseBody(exact, active)).toMatchObject({
      ok: true,
      value: {
        split: {
          type: 'exact',
          shares: [
            { member_id: a, amount_krw: 6000 },
            { member_id: b, amount_krw: 4000 },
          ],
        },
      },
    });
  });

  it.each([
    [{ amount: '' }, '금액'],
    [{ excludedIds: [a, b] }, '함께한 사람'],
    [{ title: '000-0000-0000-00' }, '계좌번호'],
    [{ memo: '가'.repeat(201) }, '200자'],
    [{ payerId: token('nobody') }, '결제한 사람'],
    [{ date: '' }, '날짜'],
  ])('%o 는 거부한다', (patch, message) => {
    const result = buildExpenseBody(form(patch), active);
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.message).toContain(message);
  });

  describe('분할 결제', () => {
    const payers = [
      { id: b, amount: '7,000' },
      { id: a, amount: '3,000' },
    ];

    it('첫 번째 사람을 대표 결제자로 보내고, 환불이면 모두 음수다', () => {
      expect(buildExpenseBody(form({ payers }), active)).toMatchObject({
        ok: true,
        value: {
          payer_id: b,
          amount_krw: 10_000,
          payers: [
            { member_id: b, amount_krw: 7_000 },
            { member_id: a, amount_krw: 3_000 },
          ],
        },
      });
      expect(buildExpenseBody(form({ payers, refund: true }), active)).toMatchObject({
        value: {
          amount_krw: -10_000,
          payers: [
            { member_id: b, amount_krw: -7_000 },
            { member_id: a, amount_krw: -3_000 },
          ],
        },
      });
    });

    it.each([
      [[{ id: a, amount: '10,000' }], '두 명 이상'],
      [[payers[0], { id: a, amount: '' }], '사람마다 금액'],
      [[payers[0], { id: a, amount: '2,000' }], '합이 지출 금액과'],
      [[payers[0], { id: b, amount: '3,000' }], '다시 골라'],
      [[payers[0], { id: token('nobody'), amount: '3,000' }], '결제한 사람을 골라'],
    ])('%j 는 거부한다', (list, message) => {
      const result = buildExpenseBody(form({ payers: list as typeof payers }), active);
      expect(result.ok ? '' : result.message).toContain(message);
    });

    it('회비나 외화를 고르면 적어 둔 값은 두고 한 명이 낸 것으로 보낸다', () => {
      const pool = form({ payers, fromPool: true });
      expect(splitPayBlocked(pool)).toContain('회비');
      expect(splitPayBlocked(form({ currency: 'JPY' }))).toContain('외화');
      expect(splitPayBlocked(form())).toBeNull();
      const result = buildExpenseBody(pool, active);
      expect(result).toMatchObject({ ok: true, value: { payer_id: a, paid_from_pool: true } });
      expect(result.ok && result.value).not.toHaveProperty('payers');
    });

    it('저장한 지출을 열면 결제자와 금액이 그대로고, 삭제된 결제자도 고를 수 있다', () => {
      const saved: RoomExpense = {
        ...expense,
        payer_id: a,
        payers: [
          { member_id: a, amount_krw: 5_000 },
          { member_id: c, amount_krw: 4_000 },
        ],
        shares: expense.shares.slice(0, 1),
      };
      expect(selectableMembers(members, saved).map((item) => item.member_id)).toEqual([a, b, c]);
      expect(formFromExpense(saved, members).payers).toEqual([
        { id: a, amount: '5,000' },
        { id: c, amount: '4,000' },
      ]);
    });

    it('작성 중인 결제자도 임시 저장에서 되살린다', () => {
      const backend = memoryStore();
      const drafts = createExpenseDrafts(createJsonStorage(backend), token('room'));
      const filled = form({ payers, amountFromPayers: true });
      drafts.put('new', newDraft(filled));
      expect(drafts.get('new')?.form).toMatchObject({ payers, amountFromPayers: true });
    });
  });

  it('지출에 남은 삭제된 멤버는 수정할 때 고를 수 있다', () => {
    expect(active.map((item) => item.member_id)).toEqual([a, b]);
    expect(selectableMembers(members, expense).map((item) => item.member_id)).toEqual([a, b, c]);
    expect(formFromExpense(expense, members)).toMatchObject({
      amount: '9,000',
      payerId: c,
      excludedIds: [b],
      splitType: 'exact',
      exact: { [a]: '9,000', [c]: '0' },
    });
  });

  it('기본 인분이 다른 멤버가 있으면 처음부터 인분으로 나눈다', () => {
    const couple = active.map((item, index) => ({ ...item, default_weight: index ? 20 : 10 }));
    const start = { ...emptySheetForm('2026-12-22', a, couple), amount: '30,000' };
    expect(start.splitType).toBe('weight');
    expect(emptySheetForm('2026-12-22', a, active).splitType).toBe('equal');
    expect(previewShares(start, couple)).toEqual(
      new Map([
        [a, 10000],
        [b, 20000],
      ]),
    );
    expect(buildExpenseBody({ ...start, portions: { [a]: 5 } }, couple)).toMatchObject({
      value: {
        split: {
          type: 'weight',
          weights: [
            { member_id: a, weight: 5 },
            { member_id: b, weight: 20 },
          ],
        },
      },
    });
  });

  it('0.5인분은 가중치 5 이고, 새 지출의 기본 인분으로도 쓴다', () => {
    expect(PORTIONS[0]).toEqual({ value: 5, label: '0.5인분' });
    expect(portionLabel(5)).toBe('0.5인분');
    const child = active.map((item, index) => ({ ...item, default_weight: index ? 10 : 5 }));
    const start = { ...emptySheetForm('2026-12-22', a, child), amount: '10,000' };
    expect(start.splitType).toBe('weight');
    expect(previewShares(start, child)).toEqual(
      new Map([
        [a, 3333],
        [b, 6667],
      ]),
    );
  });

  it('혼자 먹은 것은 참여자 것만 보내고, 지출보다 크면 거부한다', () => {
    const solo = form({ deductions: { [a]: '4,000', [b]: '', [c]: '9,999' } });
    expect(buildExpenseBody(solo, active)).toMatchObject({
      value: {
        split: { type: 'equal', deductions: [{ member_id: a, amount_krw: 4000 }] },
      },
    });
    expect(previewShares(solo, active)?.get(a)).toBe(7000);
    const over = buildExpenseBody(form({ deductions: { [a]: '10,001' } }), active);
    expect(over).toMatchObject({ ok: false, message: '혼자 먹은 금액이 지출 금액보다 커요.' });
  });

  it('환불은 금액·선차감·직접 지정·외화의 부호를 모두 바꾸고 -0 을 만들지 않는다', () => {
    const refund = buildExpenseBody(
      form({
        refund: true,
        deductions: { [a]: '1,000' },
        currency: 'JPY',
        foreign: '1,000',
        rate: '912.34',
        billed: '9,300',
      }),
      active,
    );
    expect(refund).toMatchObject({
      value: {
        amount_krw: -9300,
        split: { deductions: [{ member_id: a, amount_krw: -1000 }] },
        fx: { original_amount: -1000, fx_rate_snapshot: 9_123_400, billed_krw_amount: -9300 },
      },
    });
    const exact = buildExpenseBody(
      form({ refund: true, splitType: 'exact', exact: { [a]: '10,000', [b]: '0' } }),
      active,
    );
    expect(exact).toMatchObject({
      value: {
        split: {
          shares: [
            { member_id: a, amount_krw: -10000 },
            { member_id: b, amount_krw: 0 },
          ],
        },
      },
    });
  });

  describe('통화 바꾸기', () => {
    const usd: RoomExpense = {
      ...expense,
      currency: 'USD',
      original_amount: 1234,
      fx_rate_snapshot: 1_400_000_000,
    };
    const change = (
      before: SheetForm,
      currency: SheetForm['currency'],
      expenses: readonly RoomExpense[] = [],
    ): SheetForm => ({ ...before, ...changeCurrency(before, currency, expenses) });

    it('원화에서 외화로 가면 적은 원화 금액을 옮기지 않고 비운다', () => {
      const next = change(form({ amount: '10,000,000' }), 'USD', [usd]);
      expect(next).toMatchObject({ amount: '', foreign: '', rate: '1,400', billed: '' });
      expect(amountOf(next)).toBeNull();
      expect(buildExpenseBody(next, active)).toMatchObject({ ok: false, at: 'foreign' });
      // 마지막에 쓴 환율이 없으면 비운다.
      expect(change(form(), 'JPY', [usd]).rate).toBe('');
    });

    it('결제 금액의 합으로 채운 총액도 비우고, 원화로 돌아오면 그 합으로 다시 채운다', () => {
      const payers = [
        { id: a, amount: '7,000' },
        { id: b, amount: '3,000' },
      ];
      const away = change(form({ payers, amountFromPayers: true }), 'USD');
      expect(away).toMatchObject({ amount: '', amountFromPayers: false, payers });
      expect(change(away, '')).toMatchObject({ amount: '10,000', amountFromPayers: true, payers });
    });

    it('외화끼리는 현지 금액만 두고 환율과 청구액은 앞 통화의 것을 쓰지 않는다', () => {
      const yen = form({ amount: '', currency: 'JPY', foreign: '5,000', rate: '900', billed: '1' });
      expect(change(yen, 'USD', [usd])).toMatchObject({
        amount: '',
        foreign: '5,000',
        rate: '1,400',
        billed: '',
      });
      expect(change(yen, 'EUR', [usd]).rate).toBe('');
      // 엔에는 소수가 없어 읽을 수 없다.
      const dollars = form({ amount: '', currency: 'USD', foreign: '12.34', rate: '1,400' });
      expect(change(dollars, 'JPY')).toMatchObject({ foreign: '', rate: '' });
    });

    it('외화에서 원화로 가면 보이던 원화 금액을 잇고, 없으면 비운다', () => {
      const dollars = form({ amount: '999', currency: 'USD', foreign: '10', rate: '1,400' });
      expect(change(dollars, '')).toMatchObject({
        currency: '',
        amount: '14,000',
        foreign: '',
        rate: '',
        billed: '',
      });
      expect(change({ ...dollars, billed: '15,000' }, '').amount).toBe('15,000');
      // 예전에 저장한 원화 금액이 남아 있어도 되살리지 않는다.
      expect(change({ ...dollars, rate: '' }, '').amount).toBe('');
      expect(change(change(form({ amount: '10,000,000' }), 'USD'), '').amount).toBe('');
    });
  });

  it('외화는 청구액이 있으면 청구액, 없으면 환산 금액을 쓴다', () => {
    const fx = form({ amount: '1', currency: 'USD', foreign: '19.99', rate: '1,385.5' });
    expect(amountOf(fx)).toBe(27_696);
    expect(amountOf({ ...fx, billed: '28,000' })).toBe(28_000);
    expect(buildExpenseBody({ ...fx, foreign: '19.999' }, active)).toMatchObject({ ok: false });
    expect(buildExpenseBody({ ...fx, rate: '' }, active)).toMatchObject({ ok: false });
    expect(buildExpenseBody({ ...fx, foreign: '0.01', rate: '1' }, active)).toMatchObject({
      ok: false,
    });
  });

  it('저장된 지출을 폼으로 읽었다가 그대로 보내면 같은 내용이 된다', () => {
    const saved: RoomExpense = {
      ...expense,
      payer_id: a,
      amount_krw: -93_000,
      split_type: 'weight',
      paid_from_pool: true,
      currency: 'JPY',
      original_amount: -10_000,
      original_minor_digits: 0,
      fx_rate_snapshot: 9_123_400,
      billed_krw_amount: -93_000,
      shares: [
        { member_id: a, amount_krw: -63_000, weight: 20, deducted_amount: -3000 },
        { member_id: b, amount_krw: -30_000, weight: 10, deducted_amount: 0 },
      ],
    };
    const read = formFromExpense(saved, members);
    expect(read).toMatchObject({ refund: true, foreign: '10,000', rate: '912.34' });
    expect(buildExpenseBody(read, active)).toMatchObject({
      ok: true,
      value: {
        amount_krw: -93_000,
        paid_from_pool: true,
        split: {
          type: 'weight',
          weights: [
            { member_id: a, weight: 20 },
            { member_id: b, weight: 10 },
          ],
          deductions: [{ member_id: a, amount_krw: -3000 }],
        },
        fx: {
          currency: 'JPY',
          original_amount: -10_000,
          fx_rate_snapshot: 9_123_400,
          billed_krw_amount: -93_000,
        },
      },
    });
    expect(appliedOptions(read, members)).toEqual(['환불', 'JPY', '인분', '혼자 먹은 것']);
  });

  it('본문이 같으면 op_id 를 다시 쓰고, 바뀌면 새로 만든다', () => {
    const body = buildExpenseBody(form(), active);
    if (!body.ok) throw new Error(body.message);
    const first = markSent(newDraft(form()), body.value);
    expect(markSent(first, body.value).opId).toBe(first.opId);
    const changed = markSent(first, { ...body.value, amount_krw: 1 });
    expect(changed.opId).not.toBe(first.opId);
    expect(changed.expenseId).toBe(first.expenseId);
  });
});

describe('작성 중 지출 임시 저장', () => {
  it('열려 있던 대상을 기억하고, 계좌번호 꼴은 가린다', () => {
    const backend = memoryStore();
    const drafts = createExpenseDrafts(createJsonStorage(backend), token('room'));
    const draft = newDraft(form({ title: '000-0000-0000-00', memo: '00000000000000' }));
    drafts.put('new', draft);
    expect(drafts.openTarget()).toBe('new');
    expect(drafts.get('new')).toMatchObject({ expenseId: draft.expenseId });
    expect(backend.dump()).not.toContain('000-0000-0000-00');
    expect(backend.dump()).not.toContain('00000000000000');

    // 새 지출은 닫아도 입력값이 남고, 버리면 저장소에서 사라진다.
    drafts.close('new', true);
    expect(drafts.openTarget()).toBeNull();
    expect(drafts.get('new')?.form.amount).toBe('10,000');
    drafts.close('new', false);
    expect(backend.dump()).toBe('');
  });

  it('되살린 새 지출은 손대지 않은 날짜만 오늘로 옮긴다', () => {
    const untouched = newDraft(form({ date: '2026-12-20' }));
    expect(resumeDraft(untouched, '2026-12-22').form.date).toBe('2026-12-22');
    const picked = { ...untouched, form: { ...untouched.form, date: '2026-12-19' } };
    expect(resumeDraft(picked, '2026-12-22').form.date).toBe('2026-12-19');
    // 이미 보낸 요청은 같은 본문으로 다시 보내야 한다.
    expect(resumeDraft({ ...untouched, sent: '{}' }, '2026-12-22').form.date).toBe('2026-12-20');
  });

  it('Phase 2 칸도 저장하고, 그 전에 저장한 값은 기본값으로 읽는다', () => {
    const backend = memoryStore();
    const drafts = createExpenseDrafts(createJsonStorage(backend), token('room'));
    const filled = form({
      refund: true,
      splitType: 'weight',
      portions: { [a]: 20 },
      deductions: { [b]: '1,000' },
      currency: 'VND',
      foreign: '1500000000',
      rate: '5.43',
      billed: '81,450,000',
    });
    drafts.put('new', newDraft(filled));
    // 긴 금액이 계좌번호로 가려지지 않는다.
    expect(drafts.get('new')?.form).toEqual({ ...filled, foreign: '1,500,000,000' });

    const key = `dutchday:expense-draft:v1:${token('room')}`;
    const old = JSON.parse(backend.getItem(key) ?? '') as {
      drafts: { new: { form: Record<string, unknown> } };
    };
    for (const field of ['refund', 'fromPool', 'portions', 'deductions', 'currency', 'foreign']) {
      delete old.drafts.new.form[field];
    }
    old.drafts.new.form.splitType = 'equal';
    backend.setItem(key, JSON.stringify(old));
    expect(drafts.get('new')?.form).toMatchObject({
      amount: '10,000',
      splitType: 'equal',
      refund: false,
      fromPool: false,
      portions: {},
      deductions: {},
      currency: '',
      foreign: '',
    });
  });

  it('깨진 저장값은 무시한다', () => {
    const backend = memoryStore();
    const storage = createJsonStorage(backend);
    const drafts = createExpenseDrafts(storage, token('room'));
    backend.setItem(`dutchday:expense-draft:v1:${token('room')}`, '{"drafts":{"new":{"form":1}}}');
    expect(drafts.get('new')).toBeUndefined();
  });
});
