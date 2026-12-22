import { describe, expect, it } from 'vitest';
import type { RoomExpense, RoomMember } from '../api-types';
import {
  buildExpenseBody,
  createExpenseDrafts,
  emptySheetForm,
  formFromExpense,
  markSent,
  newDraft,
  remainderOf,
  resumeDraft,
  selectableMembers,
} from '../expense-form';
import type { SheetForm } from '../expense-form';
import { createJsonStorage } from '../storage';
import { memoryStore, token } from './memory';

const member = (label: string, deleted = false): RoomMember => ({
  member_id: token(label),
  name: label,
  is_host: label === 'a',
  sort_order: 0,
  bank: null,
  account_updated_at: null,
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
  memo: '메모',
  expense_date: '2026-12-21',
  title: '저녁',
  round_label: '1차',
  version: 3,
  created_at: 1,
  updated_at: 1,
  shares: [
    { member_id: a, amount_krw: 9000 },
    { member_id: c, amount_krw: 0 },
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

  it('깨진 저장값은 무시한다', () => {
    const backend = memoryStore();
    const storage = createJsonStorage(backend);
    const drafts = createExpenseDrafts(storage, token('room'));
    backend.setItem(`dutchday:expense-draft:v1:${token('room')}`, '{"drafts":{"new":{"form":1}}}');
    expect(drafts.get('new')).toBeUndefined();
  });
});
