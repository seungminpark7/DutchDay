import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { CreateExpenseBody, ReceiptDraft } from '../api-types';
import {
  addQuickExpenses,
  batchBadges,
  batchRounds,
  batchTotal,
  editItem,
  quickBatchItems,
  roomBatchItems,
  sendBatch,
  withRound,
} from '../expense-batch';
import type { AutoBatch, BatchItem, SentDrafts } from '../expense-batch';
import { buildExpenseBody } from '../expense-form';
import { addMember, createDraft, MAX_EXPENSES } from '../quick';
import type { QuickDraft } from '../quick';
import { parseVoiceDrafts } from '../voice-draft';
import { AMY, BOB, HOST, sampleView } from './view-fixture';

const today = '2026-12-25';
const { members, expenses } = sampleView();
const receipt = (patch: Partial<ReceiptDraft>): ReceiptDraft => ({
  total: '12000',
  currency: 'KRW',
  merchant: '고깃집',
  date: '2026-12-20',
  items: [],
  ...patch,
});
const receipts = (...drafts: Partial<ReceiptDraft>[]): AutoBatch => ({
  source: 'receipt',
  notes: [],
  drafts: drafts.map(receipt),
});
const voice = (...spoken: object[]): AutoBatch => ({
  source: 'voice',
  notes: [],
  drafts: parseVoiceDrafts({ expenses: spoken }).drafts,
});
const room = (batch: AutoBatch, meId = HOST): BatchItem[] =>
  roomBatchItems(batch, { members, expenses, today, payerId: meId || HOST, meId });
const at = (items: readonly BatchItem[], index: number): BatchItem => {
  const item = items[index];
  if (!item) throw new Error('없음');
  return item;
};

describe('사진에서 읽은 영수증', () => {
  const blob = new Blob(['x']);
  const batch = (...drafts: Partial<ReceiptDraft>[]): AutoBatch => ({
    source: 'receipt',
    notes: [],
    drafts: drafts.map((patch, index) => ({
      ...receipt(patch),
      photo: { blob, at: 1, nth: index + 1, of: drafts.length },
    })),
  });

  it('사진과 시각, 확인 필요 표시를 건마다 옮긴다', () => {
    const drafts = batch({ time: '18:32' }, { uncertain: true });
    for (const items of [
      room(drafts),
      quickBatchItems(drafts, { members: [{ id: 'q', name: '지영' }], today }),
    ]) {
      expect(items).toMatchObject([
        { uncertain: false, time: '18:32', photo: { at: 1, nth: 1, of: 2 } },
        { uncertain: true, photo: { blob, nth: 2 } },
      ]);
      expect(items.map(batchBadges)).toEqual([[], ['금액 확인 필요']]);
      expect(at(items, 1).warnings.join()).toContain('영수증과 비교해 주세요');
    }
  });

  it('금액을 고치면 확인한 것으로 보고, 다른 칸이나 쉼표만 바뀌면 그대로 둔다', () => {
    const item = at(room(batch({ uncertain: true })), 0);
    expect(editItem(item, { title: '저녁' }).uncertain).toBe(true);
    expect(editItem(item, { amount: '12000' }).uncertain).toBe(true);
    const edited = editItem(item, { amount: '13,000' });
    expect(edited).toMatchObject({ uncertain: false, form: { amount: '13,000' } });
    expect(batchBadges(edited)).toEqual([]);
  });

  it('금액을 아예 못 읽었으면 금액 누락만 표시한다', () => {
    expect(room(batch({ total: null, uncertain: true })).map(batchBadges)).toEqual([['금액 누락']]);
  });
});

describe('차수 붙이기', () => {
  const titles = (items: readonly BatchItem[], before = 0): string[] => {
    const rounds = batchRounds(items, before);
    return items.map((item) => withRound(item, rounds.get(item.id)).form.title);
  };
  const capture = room(
    receipts(
      { merchant: '노래방', paid_at: '2026-12-20 23:10' },
      { merchant: '회', paid_at: '2026-12-20 21:20' },
      { merchant: '약국', paid_at: '2026-12-20 20:00' },
      { merchant: '삼겹살', paid_at: '2026-12-20 19:05' },
    ),
  );

  it('최신이 위인 캡처를 오래된 순으로 놓고 차수를 붙인다', () => {
    expect(titles(capture)).toEqual(['1차 삼겹살', '2차 약국', '3차 회', '4차 노래방']);
    expect(at(capture, 0).time).toBe('19:05');
  });

  it('중간 건을 빼면 빈 번호 없이 다시 센다', () => {
    const selected = capture.filter(({ form }) => form.title !== '약국');
    expect(titles(selected)).toEqual(['1차 삼겹살', '2차 회', '3차 노래방']);
  });

  it('이미 등록한 지출 뒤로 이어 붙인다', () => {
    expect(titles(capture.slice(0, 2), 3)).toEqual(['4차 삼겹살', '5차 약국']);
  });

  it('제목이나 차수 칸에 차수가 있으면 붙이지 않고, 순서에는 넣는다', () => {
    const spoken = room(
      voice(
        { title: '고기', roundLabel: '1차', amountKrw: 1000 },
        { title: '2차 카페', amountKrw: 1000 },
        { title: '택시', amountKrw: 1000 },
      ),
    );
    expect(titles(spoken)).toEqual(['고기', '2차 카페', '3차 택시']);
    expect(titles(room(receipts({ merchant: '2차선 국밥' })))).toEqual(['1차 2차선 국밥']);
  });

  it('붙이지 않으면 그대로이고, 긴 제목은 상한에 맞춘다', () => {
    const item = at(capture, 0);
    expect(withRound(item, undefined)).toBe(item);
    const long = withRound(editItem(item, { title: '가'.repeat(60) }), '12차').form.title;
    expect(long).toBe(`12차 ${'가'.repeat(56)}`);
  });
});

describe('방의 초안', () => {
  it('말한 건마다 결제자와 빠진 사람을 따로 채우고, 듣지 못한 결제자는 나로 둔다', () => {
    const items = room(
      voice(
        { title: '고기', roundLabel: '1차', amountKrw: 120_000, payerName: '민수' },
        { title: '카페', roundLabel: '2차', amountKrw: 24_000, excludedNames: ['민수'] },
      ),
    );
    expect(items.map(({ form }) => form)).toMatchObject([
      { title: '고기', roundLabel: '1차', amount: '120,000', payerId: AMY, excludedIds: [] },
      { title: '카페', roundLabel: '2차', amount: '24,000', payerId: HOST, excludedIds: [AMY] },
    ]);
    expect(items.map(({ form }) => form.date)).toEqual([today, today]);
    expect(new Set(items.map(({ id }) => id)).size).toBe(2);
    expect(items.flatMap(batchBadges)).toEqual([]);
  });

  it('금액 누락, 미등록 이름, 외화를 건별로 표시하고 금액을 적으면 표시가 사라진다', () => {
    const items = room(
      voice(
        { title: '고기' },
        { title: '카페', amountKrw: 24_000, payerName: '철수' },
        { title: '면세점', foreignAmount: '50 USD' },
      ),
    );
    expect(items.map(batchBadges)).toEqual([
      ['금액 누락'],
      ['미등록 이름'],
      ['외화 환산 확인 필요'],
    ]);
    expect(at(items, 1).warnings).toEqual(['참여자에 없는 이름이 있어요: 철수']);
    const first = at(items, 0);
    expect(batchBadges({ ...first, form: { ...first.form, amount: '1,000' } })).toEqual([]);
  });

  it('영수증의 날짜와 외화를 옮기고 환율 확인을 알린다', () => {
    const items = room(receipts({}, { total: '1000', currency: 'JPY', date: null }));
    expect(at(items, 0).form).toMatchObject({ amount: '12,000', date: '2026-12-20' });
    expect(at(items, 1).form).toMatchObject({ currency: 'JPY', foreign: '1,000', date: today });
    expect(items.map(batchBadges)).toEqual([[], ['외화 환산 확인 필요']]);
  });

  it('합계는 환불을 빼고, 금액이 없는 건을 따로 센다', () => {
    const items = room(voice({ title: 'a', amountKrw: 5000 }, { title: 'b' }));
    const refund = { ...at(items, 0), form: { ...at(items, 0).form, refund: true } };
    expect(batchTotal(items)).toEqual({ total: 5000, missing: 1 });
    expect(batchTotal([at(items, 0), refund, refund])).toEqual({ total: -5000, missing: 0 });
  });
});

describe('빠른 정산에 넣기', () => {
  const start = (): QuickDraft => {
    const added = addMember(createDraft(), '영희');
    if (!added.ok) throw new Error(added.message);
    return { ...added.value, form: { ...added.value.form, title: '적던 것' } };
  };
  const forms = (draft: QuickDraft, batch: AutoBatch) =>
    quickBatchItems(batch, { members: draft.members, today }).map(({ form }) => form);

  it('모두 한 번에 넣고 차수를 이어 붙이며, 적던 입력은 그대로 둔다', () => {
    const draft = start();
    const [me, friend] = draft.members;
    const batch = voice(
      { title: '고기', amountKrw: 30_000, payerName: '영희' },
      { title: '택시', amountKrw: 9000, excludedNames: ['영희'] },
    );
    const added = addQuickExpenses(draft, forms(draft, batch), today);
    if (!added.ok) throw new Error(added.message);
    expect(added.value.expenses).toMatchObject([
      { title: '고기', roundLabel: '1차', payerId: friend?.id, amountKrw: 30_000 },
      {
        title: '택시',
        roundLabel: '2차',
        payerId: me?.id,
        split: { type: 'equal', memberIds: [me?.id] },
      },
    ]);
    expect(added.value.form).toEqual(draft.form);
  });

  it('하나라도 받을 수 없으면 아무것도 넣지 않는다', () => {
    const draft = start();
    const batch = receipts({}, { total: null });
    expect(addQuickExpenses(draft, forms(draft, batch), today)).toMatchObject({
      ok: false,
      message: '금액을 입력해 주세요.',
    });
    expect(draft.expenses).toEqual([]);
  });

  it('외화 영수증은 원화 금액을 비워 두고, 상한을 넘기지 않는다', () => {
    const draft = start();
    const items = quickBatchItems(receipts({ total: '50', currency: 'USD' }), {
      members: draft.members,
      today,
    });
    expect(at(items, 0).form).toMatchObject({ amount: '', currency: '' });
    expect(batchBadges(at(items, 0))).toEqual(['외화 환산 확인 필요']);

    const one = addQuickExpenses(draft, forms(draft, receipts({})), today);
    const [expense] = one.ok ? one.value.expenses : [];
    if (!expense) throw new Error('없음');
    const almost = { ...draft, expenses: Array.from({ length: MAX_EXPENSES - 1 }, () => expense) };
    expect(addQuickExpenses(almost, forms(draft, receipts({})), today).ok).toBe(true);
    expect(addQuickExpenses(almost, forms(draft, receipts({}, {})), today).ok).toBe(false);
  });
});

describe('방에 등록하기', () => {
  const ROOM = { roomId: 'room', keys: { inviteKey: 'i' } };
  const sleep = () => Promise.resolve();
  const entriesOf = (items: readonly BatchItem[]) =>
    items.map(({ id, form }) => {
      const built = buildExpenseBody(form, members);
      if (!built.ok) throw new Error(built.message);
      return { id, form, body: built.value };
    });
  /** op_id 와 expense_id 를 서버처럼 기억한다. */
  function fakeServer() {
    const ops = new Map<string, string>();
    const saved = new Map<string, CreateExpenseBody>();
    const createExpense = vi.fn(
      (_room: string, _keys: object, opId: string, body: CreateExpenseBody) => {
        const text = JSON.stringify(body);
        if (ops.has(opId)) {
          return ops.get(opId) === text
            ? Promise.resolve({} as never)
            : Promise.reject(new ApiError(409, 'OP_ID_REUSED', ''));
        }
        if (saved.has(body.expense_id)) return Promise.reject(new ApiError(409, 'ID_TAKEN', ''));
        ops.set(opId, text);
        saved.set(body.expense_id, body);
        return Promise.resolve({} as never);
      },
    );
    return { createExpense, saved };
  }
  const three = () => room(receipts({ merchant: 'a' }, { merchant: 'b' }, { merchant: 'c' }));

  it('건마다 다른 op_id 로 차례로 보낸다', async () => {
    const server = fakeServer();
    const items = three();
    const done: string[] = [];
    const result = await sendBatch(server, ROOM, entriesOf(items), new Map(), {
      onSaved: (id) => done.push(id),
      sleep,
    });
    expect(result).toEqual({ already: 0, failed: null });
    expect(done).toEqual(items.map(({ id }) => id));
    expect(new Set(server.createExpense.mock.calls.map((call) => call[2])).size).toBe(3);
    expect([...server.saved.values()].map(({ title }) => title)).toEqual(['a', 'b', 'c']);
  });

  it('중간에 실패하면 멈추고, 남은 건만 다시 보내면 두 번 등록되지 않는다', async () => {
    const server = fakeServer();
    const sent: SentDrafts = new Map();
    const items = three();
    const done = new Set<string>();
    const onSaved = (id: string) => done.add(id);
    const real = server.createExpense.getMockImplementation()!;
    server.createExpense.mockImplementation((...args) =>
      args[3].title === 'b' ? Promise.reject(new ApiError(409, 'ROOM_LOCKED', '')) : real(...args),
    );
    const first = await sendBatch(server, ROOM, entriesOf(items), sent, { onSaved, sleep });
    expect(first.failed).toMatchObject({ id: at(items, 1).id, error: { code: 'ROOM_LOCKED' } });
    // 고칠 수 없는 오류는 되풀이하지 않고, 뒤의 건도 보내지 않는다.
    expect(server.createExpense).toHaveBeenCalledTimes(2);

    server.createExpense.mockImplementation(real);
    const left = items.filter(({ id }) => !done.has(id));
    expect(left).toHaveLength(2);
    expect((await sendBatch(server, ROOM, entriesOf(left), sent, { onSaved, sleep })).failed).toBe(
      null,
    );
    expect([...server.saved.values()].map(({ title }) => title)).toEqual(['a', 'b', 'c']);
  });

  it('저장됐는데 응답만 잃었으면 같은 op_id 로 다시 보내 한 번만 등록한다', async () => {
    const server = fakeServer();
    const real = server.createExpense.getMockImplementation()!;
    const lost = new ApiError(0, 'NETWORK', '');
    server.createExpense.mockImplementationOnce(async (...args) => {
      await real(...args);
      throw lost;
    });
    const items = room(receipts({}));
    const result = await sendBatch(server, ROOM, entriesOf(items), new Map(), { sleep });
    expect(result).toEqual({ already: 0, failed: null });
    expect(server.saved.size).toBe(1);
    const [one, two] = server.createExpense.mock.calls;
    expect(one?.[2]).toBe(two?.[2]);
  });

  it('응답을 잃은 뒤 고쳐서 다시 보내도 두 건이 되지 않고, 앞서 저장됐다고 알린다', async () => {
    const server = fakeServer();
    const real = server.createExpense.getMockImplementation()!;
    server.createExpense.mockImplementation(async (...args) => {
      await real(...args);
      throw new ApiError(0, 'NETWORK', '');
    });
    const sent: SentDrafts = new Map();
    const [item] = room(receipts({}));
    if (!item) throw new Error('없음');
    const first = await sendBatch(server, ROOM, entriesOf([item]), sent, { sleep });
    expect(first.failed?.id).toBe(item.id);
    server.createExpense.mockImplementation(real);
    const edited = { ...item, form: { ...item.form, amount: '9,000', excludedIds: [BOB] } };
    const second = await sendBatch(server, ROOM, entriesOf([edited]), sent, { sleep });
    expect(second).toEqual({ already: 1, failed: null });
    expect(server.saved.size).toBe(1);
  });

  it('그만두면 다음 건을 보내지 않는다', async () => {
    const server = fakeServer();
    let stop = false;
    await sendBatch(server, ROOM, entriesOf(three()), new Map(), {
      onSaved: () => (stop = true),
      shouldStop: () => stop,
      sleep,
    });
    expect(server.saved.size).toBe(1);
  });
});
