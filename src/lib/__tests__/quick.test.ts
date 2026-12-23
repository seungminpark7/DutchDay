import { describe, expect, it } from 'vitest';
import {
  addMember,
  addMembers,
  createDraft,
  deleteExpense,
  editExpense,
  emptyForm,
  exactRemainder,
  planPromotion,
  removeMember,
  renewIdentity,
  settleDraft,
  submitExpense,
} from '../quick';
import type { ExpenseForm, QuickDraft, Result } from '../quick';
import { buildSummaryText } from '../summary';

const TODAY = '2026-12-22';

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

const withMembers = (...names: string[]): QuickDraft =>
  names.reduce((draft, name) => value(addMember(draft, name)), createDraft());

const spend = (draft: QuickDraft, form: Partial<ExpenseForm>): QuickDraft =>
  value(submitExpense({ ...draft, form: { ...emptyForm(), ...form } }, TODAY));

const nets = (draft: QuickDraft): number[] => {
  const balances = settleDraft(draft).rounding.balances;
  return draft.members.map(({ id }) => balances.find((item) => item.memberId === id)?.net ?? NaN);
};

describe('빠른 N빵 로컬 계산', () => {
  it('참여자 전원이 기본이고 결제자는 나다', () => {
    const draft = spend(withMembers('지영', '민수'), { amount: '30,000' });
    expect(draft.expenses[0]).toMatchObject({
      amountKrw: 30000,
      roundLabel: '1차',
      payerId: draft.members[0]?.id,
      date: TODAY,
    });
    expect(nets(draft)).toEqual([20000, -10000, -10000]);
    expect(settleDraft(draft).plan.transfers).toHaveLength(2);
    expect(draft.form).toEqual(emptyForm());
  });

  it('차수마다 빠진 사람을 빼고 계산한다', () => {
    let draft = spend(withMembers('지영', '민수'), { amount: '30,000' });
    const [, jiyoung = '', minsu = ''] = draft.members.map(({ id }) => id);
    draft = spend(draft, { amount: '10,000', payerId: jiyoung, excludedIds: [minsu] });
    expect(draft.expenses[1]?.roundLabel).toBe('2차');
    expect(nets(draft)).toEqual([15000, -5000, -10000]);
  });

  it('직접 지정은 합계가 맞아야 한다', () => {
    const base = withMembers('지영');
    const [me = '', other = ''] = base.members.map(({ id }) => id);
    const form: ExpenseForm = {
      ...emptyForm(),
      amount: '10,000',
      splitType: 'exact',
      exact: { [me]: '3,000', [other]: '6,000' },
    };
    expect(exactRemainder({ ...base, form })).toBe(1000);
    expect(submitExpense({ ...base, form }, TODAY)).toMatchObject({ ok: false });
    const draft = spend(base, { ...form, exact: { [me]: '3,000', [other]: '7,000' } });
    expect(nets(draft)).toEqual([7000, -7000]);
  });

  it('100원 단위와 이체 줄이기를 반영한다', () => {
    let draft = spend(withMembers('지영', '민수'), { amount: '10,000' });
    draft = { ...draft, roundingUnit: 100 };
    expect(nets(draft).map((net) => Math.abs(net % 100))).toEqual([0, 0, 0]);
    expect(settleDraft({ ...draft, mergeTransfers: true }).plan.algorithm).toBe('subset-dp');
    expect(settleDraft(draft).plan.algorithm).toBe('hub');
  });

  it('지출을 고치면 ID 를 유지하고, 지울 수 있다', () => {
    const draft = spend(withMembers('지영'), { amount: '10,000', title: '저녁' });
    const id = draft.expenses[0]?.id ?? '';
    const editing = editExpense(draft, id);
    expect(editing.form).toMatchObject({ editingId: id, amount: '10,000', title: '저녁' });
    const edited = value(
      submitExpense({ ...editing, form: { ...editing.form, amount: '20,000' } }, '2030-01-01'),
    );
    expect(edited.expenses).toHaveLength(1);
    expect(edited.expenses[0]).toMatchObject({ id, amountKrw: 20000, date: TODAY });
    expect(deleteExpense(edited, id).expenses).toEqual([]);
  });

  it('참여자 입력 규칙: 중복·긴 숫자·빈 값, 결제한 사람 삭제를 막는다', () => {
    const draft = withMembers('지영');
    expect(addMember(draft, ' 지영 ')).toMatchObject({ ok: false });
    expect(addMember(draft, '   ')).toMatchObject({ ok: false });
    expect(addMember(draft, '000-000000-000')).toMatchObject({ ok: false });
    expect(removeMember(draft, draft.members[0]?.id ?? '')).toMatchObject({ ok: false });
    const other = draft.members[1]?.id ?? '';
    const paid = spend(draft, { amount: '1,000', payerId: other });
    expect(removeMember(paid, other)).toMatchObject({ ok: false });
    // 균등 분할에만 들어 있으면 빼고 다시 나눈다.
    const shared = spend(draft, { amount: '1,000' });
    expect(nets(value(removeMember(shared, other)))).toEqual([0]);
  });

  it('저장 취소는 ID 를 새로 만들되 1원 나머지 배분을 유지한다', () => {
    const draft = spend(withMembers('지영', '민수'), { amount: '10,000' });
    const renewed = renewIdentity(draft);
    expect(renewed.roomId).not.toBe(draft.roomId);
    expect(renewed.hostKey).not.toBe(draft.hostKey);
    const oldIds = draft.members.map(({ id }) => id);
    expect(renewed.members.some(({ id }) => oldIds.includes(id))).toBe(false);
    expect(renewed.expenses[0]?.id).not.toBe(draft.expenses[0]?.id);
    expect(nets(renewed)).toEqual(nets(draft));
  });

  it('승격 요청은 로컬 ID 를 그대로 쓰고 첫 멤버가 방장이다', () => {
    const draft = spend(withMembers('지영'), { amount: '10,000', title: '저녁' });
    const plan = planPromotion({ ...draft, mergeTransfers: true }, '송년회');
    expect(plan).toMatchObject({
      roomId: draft.roomId,
      inviteKey: draft.inviteKey,
      hostKey: draft.hostKey,
      room: { body: { title: '송년회', mode: 'quick', transfer_mode: 'min' } },
    });
    expect(plan.room.body.members[0]).toEqual({ member_id: draft.members[0]?.id, name: '나' });
    expect(plan.expenses[0]?.body).toMatchObject({
      expense_id: draft.expenses[0]?.id,
      title: '저녁',
      round_label: '1차',
      expense_date: TODAY,
    });
    expect(plan.expenses[0]?.opId).not.toBe(plan.room.opId);
  });
});

describe('카톡 정산 요약', () => {
  const input = {
    title: '송년회',
    memberCount: 3,
    expenses: [{ label: '1차 저녁', amountKrw: 90000, payerName: '나', participantCount: 3 }],
    transfers: [{ fromName: '지영', toName: '나', amountKrw: 30000 }],
    appliedUnit: 1,
  };

  it('총액·보낼 돈·지출을 적고 링크는 넣지 않는다', () => {
    const text = buildSummaryText(input);
    expect(text).toBe(
      [
        '[DutchDay 정산] 송년회',
        '총 지출 90,000원 · 3명',
        '',
        '■ 보낼 돈',
        '- 지영 → 나: 30,000원',
        '',
        '■ 지출 내역',
        '- 1차 저녁 90,000원 (나 결제, 3명)',
      ].join('\n'),
    );
    expect(text).not.toContain('http');
  });

  it('보낼 돈이 없거나 단위를 맞춘 경우를 적는다', () => {
    const text = buildSummaryText({ ...input, transfers: [], appliedUnit: 100 });
    expect(text).toContain('보낼 돈이 없어요');
    expect(text).toContain('100원 단위');
  });
});

describe('자주 쓰는 참여자 한 번에 넣기', () => {
  it('이미 있는 이름은 건너뛰고 50명에서 멈춘다', () => {
    const draft = withMembers('지영');
    const { draft: next, result } = addMembers(draft, ['지영', '민수', '민수', '수진']);
    expect(next.members.map((member) => member.name)).toEqual(['나', '지영', '민수', '수진']);
    expect(next.members.slice(0, 2)).toEqual(draft.members);
    expect(new Set(next.members.map((member) => member.id)).size).toBe(4);
    expect(result).toMatchObject({ added: 2, skipped: 1 });

    const many = Array.from({ length: 60 }, (_, index) => `친구${index}`);
    expect(addMembers(next, many).draft.members).toHaveLength(50);
  });
});
