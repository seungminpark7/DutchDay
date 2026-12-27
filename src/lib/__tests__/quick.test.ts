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
import { loadDraft, saveDraft } from '../quick-storage';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { buildSummaryText } from '../summary';
import { memoryStore } from './memory';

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

describe('빠른 정산 로컬 계산', () => {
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

  it.each([
    ['nearest', [5000, -3000, -2000]],
    ['floor', [6000, -3000, -3000]],
    ['ceil', [4000, -2000, -2000]],
  ] as const)('1000원 단위 %s 로 계산하고 공유 방에 그대로 보낸다', (roundingMode, expected) => {
    const base = withMembers('지영', '민수');
    const [me = '', jiyoung = '', minsu = ''] = base.members.map(({ id }) => id);
    const draft: QuickDraft = {
      ...spend(base, {
        amount: '10,000',
        splitType: 'exact',
        exact: { [me]: '5,200', [jiyoung]: '2,600', [minsu]: '2,200' },
      }),
      roundingUnit: 1000,
      roundingMode,
    };
    expect(nets(draft)).toEqual(expected);
    expect(settleDraft(draft).rounding.appliedUnit).toBe(1000);
    expect(planPromotion(draft, '송년회').room.body).toMatchObject({
      rounding_unit: 1000,
      rounding_mode: roundingMode,
      transfer_mode: 'hub',
    });
  });

  it('계산 방식이 없던 저장은 반올림으로 되살리고, 모르는 값은 버린다', () => {
    const backend = memoryStore();
    const storage = createJsonStorage(backend);
    const draft = spend(withMembers('지영'), { amount: '10,000' });
    const legacy: Record<string, unknown> = { ...draft, roundingUnit: 100, mergeTransfers: true };
    delete legacy.roundingMode;
    storage.write(STORAGE_KEYS.quickDraft, legacy);
    const restored = loadDraft(storage);
    expect(restored).toMatchObject({
      roundingUnit: 100,
      roundingMode: 'nearest',
      mergeTransfers: true,
      members: draft.members,
      expenses: draft.expenses,
    });
    expect(restored).not.toHaveProperty('settingsTouched');

    storage.write(STORAGE_KEYS.quickDraft, {
      ...draft,
      roundingUnit: 5,
      roundingMode: 'up',
      settingsTouched: 'true',
    });
    const fixed = loadDraft(storage);
    expect(fixed).toMatchObject({ roundingUnit: 1, roundingMode: 'nearest' });
    expect(fixed).not.toHaveProperty('settingsTouched');

    const chosen: QuickDraft = {
      ...draft,
      roundingUnit: 1000,
      roundingMode: 'floor',
      settingsTouched: true,
    };
    saveDraft(storage, chosen);
    expect(loadDraft(storage)).toEqual(chosen);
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

describe('빠른 정산 분할 결제', () => {
  const base = withMembers('지영', '민수');
  const [, jiyoung = '', minsu = ''] = base.members.map(({ id }) => id);
  const split = (draft: QuickDraft = base) =>
    spend(draft, {
      amount: '120,000',
      title: '저녁',
      payers: [
        { id: jiyoung, amount: '70,000' },
        { id: minsu, amount: '50,000' },
      ],
    });

  it('각자 낸 금액으로 정산하고 첫 번째 사람이 대표 결제자다', () => {
    const draft = split();
    expect(draft.expenses[0]).toMatchObject({
      payerId: jiyoung,
      payers: [
        { memberId: jiyoung, amountKrw: 70_000 },
        { memberId: minsu, amountKrw: 50_000 },
      ],
    });
    expect(nets(draft)).toEqual([-40_000, 30_000, 10_000]);
    expect(draft.form).toEqual(emptyForm());
  });

  it('합계가 다르거나 한 명뿐이면 추가하지 않는다', () => {
    for (const payers of [
      [{ id: jiyoung, amount: '10,000' }],
      [
        { id: jiyoung, amount: '7,000' },
        { id: minsu, amount: '2,000' },
      ],
    ]) {
      const form = { ...emptyForm(), amount: '10,000', payers };
      expect(submitExpense({ ...base, form }, TODAY)).toMatchObject({ ok: false });
    }
  });

  it('고칠 때 내역이 그대로 열리고, 한 명으로 되돌리면 payers 가 없어진다', () => {
    const draft = split();
    const editing = editExpense(draft, draft.expenses[0]?.id ?? '');
    expect(editing.form.payers).toEqual([
      { id: jiyoung, amount: '70,000' },
      { id: minsu, amount: '50,000' },
    ]);
    const single = value(
      submitExpense({ ...editing, form: { ...editing.form, payers: null } }, TODAY),
    );
    expect(single.expenses[0]).not.toHaveProperty('payers');
    expect(nets(single)).toEqual([-40_000, 80_000, -40_000]);
  });

  it('돈을 낸 사람은 뺄 수 없고, 고르던 칸에서는 함께 빠진다', () => {
    expect(removeMember(split(), minsu)).toMatchObject({ ok: false });
    const form = { ...emptyForm(), payers: [{ id: minsu, amount: '1,000' }] };
    expect(value(removeMember({ ...base, form }, minsu)).form.payers).toEqual([]);
  });

  it('임시 저장, 저장 취소, 공유 방 이관에 내역이 그대로 남는다', () => {
    const draft = split();
    const storage = createJsonStorage(memoryStore());
    saveDraft(storage, editExpense(draft, draft.expenses[0]?.id ?? ''));
    const loaded = loadDraft(storage);
    expect(loaded?.expenses).toEqual(draft.expenses);
    expect(loaded?.form.payers).toHaveLength(2);

    const renewed = renewIdentity(draft);
    const ids = renewed.members.map(({ id }) => id);
    expect(nets(renewed)).toEqual(nets(draft));
    expect(planPromotion(renewed, '송년회').expenses[0]?.body).toMatchObject({
      payer_id: ids[1],
      payers: [
        { member_id: ids[1], amount_krw: 70_000 },
        { member_id: ids[2], amount_krw: 50_000 },
      ],
      amount_krw: 120_000,
    });
    expect(
      planPromotion(spend(base, { amount: '1,000' }), '').expenses[0]?.body,
    ).not.toHaveProperty('payers');
  });
});

describe('카톡 정산 요약', () => {
  const input = {
    title: '송년회',
    memberCount: 3,
    expenses: [{ label: '1차 저녁', amountKrw: 90000, payerName: '나', participantCount: 3 }],
    transfers: [{ kind: 'line' as const, fromName: '지영', toName: '나', amount: '30,000원' }],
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

  it('지출 항목 넣기를 끄면 총 지출은 남기고 지출 내역만 뺀다', () => {
    const text = buildSummaryText({ ...input, includeItems: false, appliedUnit: 100 });
    expect(text).toContain('총 지출 90,000원 · 3명');
    expect(text).toContain('- 지영 → 나: 30,000원');
    expect(text).not.toContain('■ 지출 내역');
    expect(text).not.toContain('1차 저녁');
    expect(text).toContain('100원 단위');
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
