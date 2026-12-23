/** 복수 결제자(docs/BACKEND_0C.md §9.3)의 생성·수정·조회 계약과 멤버 삭제 보호. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, newId, RoomClient, TEST_DATE } from './harness';
import type { Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

type Body = Record<string, unknown>;
type Three = [string, string, string];

const amount = (member_id: string | undefined, amount_krw: number) => ({ member_id, amount_krw });

/** 총무 70,000 + 멤버1 50,000 을 셋이 나눈다. */
const dinner = (client: RoomClient, change: Body = {}): Body => ({
  payer_id: client.members[0],
  payers: [amount(client.members[0], 70_000), amount(client.members[1], 50_000)],
  amount_krw: 120_000,
  split: { type: 'equal', member_ids: client.members },
  ...change,
});

const post = (
  client: RoomClient,
  body: Body,
  { id = newId('expense'), key = 'invite' as const } = {},
): Promise<Reply> =>
  client.call('POST', '/expenses', {
    key,
    body: { expense_id: id, expense_date: TEST_DATE, ...body },
  });

const patch = (client: RoomClient, id: string, version: number, body: Body): Promise<Reply> =>
  client.call('PATCH', `/expenses/${id}`, { version, body });

const outcome = ({ status, body }: Reply): unknown => [status, body.error?.code];

async function nets(client: RoomClient): Promise<number[]> {
  const { settlement } = await client.view();
  const rows = settlement.balances as { member_id: string; net_krw: number }[];
  return client.members.map((id) => rows.find((row) => row.member_id === id)?.net_krw ?? NaN);
}

/** 저장된 행 수와 방의 행 수 집계가 맞는지 함께 본다. */
async function payerRows(client: RoomClient): Promise<number> {
  const count = (table: string): Promise<number | null> =>
    h.db
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE room_id = ?`)
      .bind(client.roomId)
      .first<number>('n');
  const payers = (await count('expense_payers')) ?? NaN;
  const shares = (await count('expense_shares')) ?? NaN;
  expect((await client.view()).room.share_row_count).toBe(payers + shares);
  return payers;
}

describe('생성과 조회', () => {
  it('각자 낸 금액으로 정산하고, 조회는 대표 결제자부터 돌려준다', async () => {
    const client = await RoomClient.create(h.env);
    const [host, a, b] = client.members as Three;
    // 대표 결제자는 넣은 순서와 상관없이 첫 번째다.
    const payers = [amount(b, 50_000), amount(host, 40_000), amount(a, 30_000)];
    expect((await post(client, dinner(client, { payer_id: b, payers }))).status).toBe(201);
    const { expenses } = await client.view();
    expect(expenses[0]).toMatchObject({ payer_id: b, amount_krw: 120_000, payers });
    expect(await nets(client)).toEqual([0, -10_000, 10_000]);
    expect(await payerRows(client)).toBe(3);
  });

  it('한 명이 낸 지출은 payers 필드도 행도 없다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    expect((await post(client, dinner(client, { payers: null }))).status).toBe(201);
    const { expenses } = await client.view();
    expect(expenses.map((item: Body) => 'payers' in item)).toEqual([false, false]);
    expect(await payerRows(client)).toBe(0);
    expect(await nets(client)).toEqual([100_000, -50_000, -50_000]);
  });

  it('나눠 돌려받은 환불은 금액이 모두 음수이고 지출을 상쇄한다', async () => {
    const client = await RoomClient.create(h.env);
    const [host, a] = client.members as Three;
    await post(client, dinner(client));
    const refund = { payers: [amount(host, -70_000), amount(a, -50_000)], amount_krw: -120_000 };
    expect((await post(client, dinner(client, refund))).status).toBe(201);
    expect(await nets(client)).toEqual([0, 0, 0]);
    expect((await client.view()).expenses[1].payers).toEqual(refund.payers);
  });

  it('확정하면 스냅샷에도 각자 낸 금액이 들어간다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addSplitExpense([70_000, 50_000]);
    expect((await client.lock()).status).toBe(200);
    const { settlement } = await client.view();
    expect(settlement).toMatchObject({ basis: 'snapshot', rules_version: 'RULES-1.2.0' });
    expect(settlement.balances.map((row: { paid_krw: number }) => row.paid_krw)).toEqual([
      70_000, 50_000, 0,
    ]);
  });
});

describe('거부', () => {
  it.each<[string, (m: Three) => Body, string]>([
    ['1명', ([host]) => ({ payers: [amount(host, 120_000)] }), 'PAYERS_TOO_FEW'],
    [
      '중복',
      ([host]) => ({ payers: [amount(host, 70_000), amount(host, 50_000)] }),
      'PAYER_DUPLICATED',
    ],
    [
      '0원',
      ([host, a]) => ({ payers: [amount(host, 120_000), amount(a, 0)] }),
      'PAYER_AMOUNT_INVALID',
    ],
    [
      '합계 불일치',
      ([host, a]) => ({ payers: [amount(host, 70_000), amount(a, 49_999)] }),
      'PAYERS_SUM_MISMATCH',
    ],
    [
      '섞인 부호',
      ([host, a]) => ({ payers: [amount(host, 130_000), amount(a, -10_000)] }),
      'PAYER_AMOUNT_INVALID',
    ],
    ['환불인데 양수', () => ({ amount_krw: -120_000 }), 'PAYER_AMOUNT_INVALID'],
    ['대표 결제자가 목록에 없음', ([, , b]) => ({ payer_id: b }), 'PAYER_NOT_LISTED'],
    ['대표 결제자가 첫 번째가 아님', ([, a]) => ({ payer_id: a }), 'PAYER_NOT_FIRST'],
    ['회비에서 결제', () => ({ paid_from_pool: true }), 'PAYERS_WITH_POOL'],
    [
      '외화 지출',
      () => ({
        fx: { currency: 'JPY', original_amount: 12_000, fx_rate_snapshot: 10_000_000 },
      }),
      'PAYERS_WITH_FX',
    ],
  ])('%s', async (_, change, code) => {
    const client = await RoomClient.create(h.env);
    const reply = await post(client, dinner(client, change(client.members as Three)));
    expect(outcome(reply)).toEqual([400, code]);
    // 수정도 같은 규칙이고, 거부하면 아무것도 바뀌지 않는다.
    const id = await client.addExpense(0, 9_000);
    const before = await client.view();
    const edited = await patch(client, id, 1, dinner(client, change(client.members as Three)));
    expect(outcome(edited)).toEqual([400, code]);
    expect(await client.view()).toEqual(before);
  });

  it('방에 없는 사람은 결제자가 될 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    const payers = [amount(client.members[0], 70_000), amount(newId('stranger'), 50_000)];
    expect(outcome(await post(client, dinner(client, { payers })))).toEqual([
      404,
      'MEMBER_NOT_FOUND',
    ]);
  });
});

describe('수정과 삭제', () => {
  it('단일 → 복수 → 복수(다른 금액) → 단일로 바꾸고 행을 정리한다', async () => {
    const client = await RoomClient.create(h.env);
    const [host, a, b] = client.members as Three;
    const id = await client.addExpense(0, 120_000);
    expect((await patch(client, id, 1, dinner(client))).status).toBe(200);
    expect(await nets(client)).toEqual([30_000, 10_000, -40_000]);
    expect(await payerRows(client)).toBe(2);

    const payers = [amount(a, 1_000), amount(b, 2_000), amount(host, 6_000)];
    const changed = dinner(client, { payer_id: a, payers, amount_krw: 9_000 });
    expect((await patch(client, id, 2, changed)).status).toBe(200);
    expect(await nets(client)).toEqual([3_000, -2_000, -1_000]);
    expect(await payerRows(client)).toBe(3);

    // payers 없이 금액 묶음을 보내면 payer_id 가 전액을 낸 지출이 된다.
    const { payer_id, amount_krw, split } = changed;
    expect((await patch(client, id, 3, { payer_id, amount_krw, split })).status).toBe(200);
    expect(await nets(client)).toEqual([-3_000, 6_000, -3_000]);
    expect(await payerRows(client)).toBe(0);
    expect((await client.view()).expenses[0]).not.toHaveProperty('payers');
  });

  it('결제자만 바꿔도 한 명이 낸 지출이 되고, 내용만 바꾸면 결제 내역이 남는다', async () => {
    const client = await RoomClient.create(h.env);
    const [, , b] = client.members as Three;
    const id = await client.addSplitExpense([70_000, 50_000]);
    expect((await patch(client, id, 1, { title: '저녁' })).status).toBe(200);
    expect(await payerRows(client)).toBe(2);
    expect((await patch(client, id, 2, { payer_id: b })).status).toBe(200);
    expect(await payerRows(client)).toBe(0);
    expect(await nets(client)).toEqual([-40_000, -40_000, 80_000]);
  });

  it('payers 는 금액·분담과 한 묶음이다', async () => {
    const client = await RoomClient.create(h.env);
    const id = await client.addExpense(0, 120_000);
    const { payers } = dinner(client);
    expect((await patch(client, id, 1, { payers })).status).toBe(400);
  });

  it('회비 지출과 복수 결제는 한쪽만 바꿔도 함께 저장되지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    const split = await client.addSplitExpense([70_000, 50_000]);
    expect(outcome(await patch(client, split, 1, { paid_from_pool: true }))).toEqual([
      409,
      'PAYERS_WITH_POOL',
    ]);
    const id = newId('expense');
    const pooled = dinner(client, { payers: null, paid_from_pool: true });
    expect((await post(client, pooled, { id })).status).toBe(201);
    expect(outcome(await patch(client, id, 1, dinner(client)))).toEqual([409, 'PAYERS_WITH_POOL']);
    // 회비 표시를 함께 끄면 된다.
    const cleared = dinner(client, { paid_from_pool: false });
    expect((await patch(client, id, 1, cleared)).status).toBe(200);
    // 반대로 한 명으로 바꾸면서 회비 지출로 만들 수 있다.
    const back = dinner(client, { payers: null, paid_from_pool: true });
    expect((await patch(client, split, 1, back)).status).toBe(200);
    expect(await payerRows(client)).toBe(2);
  });

  it('지출을 지우면 결제자 행도 지워진다', async () => {
    const client = await RoomClient.create(h.env);
    const id = await client.addSplitExpense([10_000, 20_000, 30_000]);
    expect(await payerRows(client)).toBe(3);
    expect((await client.call('DELETE', `/expenses/${id}`, { version: 1 })).status).toBe(200);
    expect(await payerRows(client)).toBe(0);
    expect((await client.view()).room.share_row_count).toBe(0);
  });

  it('분담 행과 결제자 행을 더해 5,000행을 넘지 못한다', async () => {
    const client = await RoomClient.create(h.env);
    await h.db
      .prepare('UPDATE rooms SET share_row_count = 4996 WHERE room_id = ?')
      .bind(client.roomId)
      .run();
    expect(outcome(await post(client, dinner(client)))).toEqual([409, 'SHARE_ROW_LIMIT']);
    expect((await post(client, dinner(client, { payers: null }))).status).toBe(201);
  });
});

describe('멤버 삭제 보호', () => {
  const remove = (client: RoomClient, member: number, version = 1): Promise<Reply> =>
    client.call('DELETE', `/members/${client.members[member]}`, { key: 'host', version });

  it('복수 결제자는 정산이 끝나야 지울 수 있고, 지운 뒤에도 기록과 수정이 남는다', async () => {
    const client = await RoomClient.create(h.env);
    const [host, a, b] = client.members as Three;
    // a 는 결제만 하고 분담하지 않았다.
    const id = newId('expense');
    const body = dinner(client, { split: { type: 'equal', member_ids: [host, b] } });
    expect((await post(client, body, { id })).status).toBe(201);
    expect(outcome(await remove(client, 1))).toEqual([409, 'MEMBER_NOT_SETTLED']);

    expect((await client.addTransfer(host, a, 50_000)).status).toBe(201);
    expect((await remove(client, 1)).status).toBe(200);
    const view = await client.view();
    expect(view.expenses[0].payers).toEqual(body.payers);
    expect(view.members.find((m: { member_id: string }) => m.member_id === a)).toMatchObject({
      deleted_at: expect.any(Number) as number,
    });
    // 이미 들어 있던 삭제된 결제자는 그대로 고칠 수 있지만, 새 지출에는 넣을 수 없다.
    expect((await patch(client, id, 1, { ...body, title: '점심' })).status).toBe(200);
    expect(outcome(await post(client, body))).toEqual([404, 'MEMBER_NOT_FOUND']);
  });

  it('승인을 기다리는 지출의 복수 결제자도 지울 수 없다', async () => {
    const client = await RoomClient.create(h.env, 4, { require_expense_approval: true });
    const [host, a, b, c] = client.members as [string, string, string, string];
    const body = dinner(client, {
      payer_id: a,
      payers: [amount(a, 70_000), amount(b, 50_000)],
      split: { type: 'equal', member_ids: [host, a] },
    });
    expect((await post(client, body)).status).toBe(201);
    expect((await client.view()).expenses[0].approval_status).toBe('pending');
    expect(await nets(client)).toEqual([0, 0, 0, 0]);
    expect(outcome(await remove(client, 2))).toEqual([409, 'MEMBER_NOT_SETTLED']);
    expect((await remove(client, client.members.indexOf(c))).status).toBe(200);
  });
});
