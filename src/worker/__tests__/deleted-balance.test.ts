/** 삭제한 참여자의 잔액이 되살아나는 변경을 막는지. 규칙은 src/worker/deleted-balance.ts. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, newId, RoomClient, TEST_DATE } from './harness';
import type { Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const REVIVED = {
  status: 409,
  body: {
    error: {
      code: 'DELETED_MEMBER_BALANCE_NONZERO',
      message: '이미 삭제된 참여자의 잔액이 생겨 바꿀 수 없어요.',
    },
  },
};

type Amounts = Record<number, number>;

/** 총무 0, 참여자 1·2, 그리고 정산을 마치고 삭제할 3 이 있는 방. */
class Room {
  readonly client: RoomClient;
  constructor(client: RoomClient) {
    this.client = client;
  }
  static async open(settings: Record<string, unknown> = {}): Promise<Room> {
    return new Room(await RoomClient.create(h.env, 4, settings));
  }
  id(index: number): string {
    return this.client.members[index] as string;
  }
  amounts(by: Amounts): { member_id: string; amount_krw: number }[] {
    return Object.entries(by).map(([index, amount_krw]) => ({
      member_id: this.id(Number(index)),
      amount_krw,
    }));
  }
  exact(by: Amounts) {
    return { type: 'exact', shares: this.amounts(by) };
  }
  async add(payer: number, shares: Amounts, extra: Record<string, unknown> = {}): Promise<string> {
    const reply = await this.client.call('POST', '/expenses', {
      key: 'host',
      body: {
        expense_id: newId('expense'),
        payer_id: this.id(payer),
        amount_krw: Object.values(shares).reduce((a, b) => a + b, 0),
        expense_date: TEST_DATE,
        split: this.exact(shares),
        ...extra,
      },
    });
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
    return reply.body.entity_id as string;
  }
  edit(id: string, body: unknown, key: 'host' | 'invite' = 'host', version = 1): Promise<Reply> {
    return this.client.call('PATCH', `/expenses/${id}`, { key, version, body });
  }
  drop(id: string, key: 'host' | 'invite' = 'host', version = 1): Promise<Reply> {
    return this.client.call('DELETE', `/expenses/${id}`, { key, version });
  }
  async send(from: number, to: number, amount: number, status?: 'pending'): Promise<string> {
    const reply = await this.client.addTransfer(this.id(from), this.id(to), amount, status);
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
    return reply.transferId;
  }
  mark(id: string, status: 'confirmed' | 'cancelled', version = 1): Promise<Reply> {
    return this.client.call('PATCH', `/transfers/${id}`, {
      key: 'host',
      version,
      body: { status },
    });
  }
  remove(): Promise<Reply> {
    return this.client.call('DELETE', `/members/${this.id(3)}`, { key: 'host', version: 1 });
  }
  /** 삭제한 3 의 반올림 전 순잔액. */
  async left(): Promise<number> {
    const { settlement } = await this.client.view();
    return settlement.balances.find((row: { member_id: string }) => row.member_id === this.id(3))
      .raw_net_krw;
  }
}

/** 3 이 10,000원을 빚지고 갚은 뒤 삭제된 방. */
async function settledRoom() {
  const room = await Room.open();
  const dinner = await room.add(0, { 0: 10_000, 1: 10_000, 3: 10_000 });
  const paid = await room.send(3, 0, 10_000);
  expect((await room.remove()).status).toBe(200);
  return { room, dinner, paid };
}

describe('송금', () => {
  it('확인한 송금의 취소를 막고 아무것도 바꾸지 않는다', async () => {
    const { room, paid } = await settledRoom();
    const before = await room.client.view();
    expect(await room.mark(paid, 'cancelled')).toMatchObject(REVIVED);
    expect(await room.client.view()).toEqual(before);
  });

  it('삭제한 사람에게 보내거나 받는 새 기록을 막는다. 확인 대기도 막는다', async () => {
    const { room } = await settledRoom();
    const { members } = room.client;
    for (const status of ['confirmed', 'pending'] as const) {
      const reply = await room.client.addTransfer(members[0]!, members[3]!, 1, status);
      expect(reply).toMatchObject(REVIVED);
    }
  });

  it('남은 사람끼리의 송금은 기록·확인·취소할 수 있다', async () => {
    const { room } = await settledRoom();
    const id = await room.send(1, 0, 10_000, 'pending');
    expect((await room.mark(id, 'confirmed')).status).toBe(200);
    expect((await room.mark(id, 'cancelled', 2)).status).toBe(200);
    expect(await room.left()).toBe(0);
  });
});

describe('지출 삭제', () => {
  it('삭제한 사람의 몫이 있던 지출은 총무도 참여자도 지울 수 없다', async () => {
    const { room, dinner } = await settledRoom();
    expect(await room.drop(dinner)).toMatchObject(REVIVED);
    expect(await room.drop(dinner, 'invite')).toMatchObject(REVIVED);
    expect((await room.client.view()).room.share_row_count).toBe(3);
  });

  it('삭제한 사람이 없거나, 있어도 그 사람의 잔액에 영향이 없는 지출은 지울 수 있다', async () => {
    const room = await Room.open();
    const others = await room.add(1, { 0: 500, 1: 500 });
    // 3 이 자기 것만 결제해 순잔액에 영향이 없다.
    const own = await room.add(3, { 3: 7_000 });
    // 0원 분담자로만 들어 있다.
    const zero = await room.add(0, { 0: 100, 3: 0 });
    expect((await room.remove()).status).toBe(200);
    for (const id of [others, own, zero]) expect((await room.drop(id)).status).toBe(200);
    expect(await room.left()).toBe(0);
  });
});

describe('지출 수정', () => {
  it('삭제한 사람의 몫이 바뀌면 막고, 그대로면 받는다', async () => {
    const { room, dinner } = await settledRoom();
    const money = (shares: Amounts) => ({
      amount_krw: Object.values(shares).reduce((a, b) => a + b, 0),
      split: room.exact(shares),
    });
    const changed: Amounts[] = [
      { 0: 10_000, 1: 10_000, 3: 10_001 },
      { 0: 15_000, 1: 15_000 },
      { 0: 10_000, 1: 20_000, 3: 0 },
    ];
    for (const shares of changed) {
      expect(await room.edit(dinner, money(shares))).toMatchObject(REVIVED);
      expect(await room.edit(dinner, money(shares), 'invite')).toMatchObject(REVIVED);
    }
    expect((await room.edit(dinner, { title: '저녁', memo: '메모' })).status).toBe(200);
    expect((await room.edit(dinner, money({ 0: 1, 2: 2, 3: 10_000 }), 'invite', 2)).status).toBe(
      200,
    );
    expect((await room.edit(dinner, { payer_id: room.id(1) }, 'host', 3)).status).toBe(200);
    expect(await room.left()).toBe(0);
  });

  it('삭제한 사람이 결제자이면 결제자와 금액을 바꿀 수 없다', async () => {
    const room = await Room.open();
    const taxi = await room.add(3, { 0: 3_000, 1: 3_000 });
    await room.send(0, 3, 6_000);
    expect((await room.remove()).status).toBe(200);
    expect(await room.edit(taxi, { payer_id: room.id(0) })).toMatchObject(REVIVED);
    expect(
      await room.edit(taxi, { amount_krw: 7_000, split: room.exact({ 0: 7_000 }) }),
    ).toMatchObject(REVIVED);
    // 같은 금액을 다른 사람끼리 다시 나누는 것은 된다.
    const split = room.exact({ 1: 1_000, 2: 5_000 });
    expect((await room.edit(taxi, { amount_krw: 6_000, split })).status).toBe(200);
    expect(await room.left()).toBe(0);
  });

  it('분할 결제에서도 낸 금액을 따로 본다', async () => {
    const room = await Room.open();
    const split = room.exact({ 0: 5_000, 1: 5_000 });
    const by = (payers: Amounts) => ({
      payer_id: room.id(Number(Object.keys(payers)[0])),
      payers: room.amounts(payers),
      amount_krw: 10_000,
      split,
    });
    const id = await room.add(1, { 0: 5_000, 1: 5_000 }, by({ 1: 6_000, 3: 4_000 }));
    await room.send(0, 3, 4_000);
    expect((await room.remove()).status).toBe(200);
    expect(await room.edit(id, by({ 1: 5_000, 3: 5_000 }))).toMatchObject(REVIVED);
    expect(await room.edit(id, by({ 1: 6_000, 2: 4_000 }))).toMatchObject(REVIVED);
    // payers 를 빼면 한 사람이 전액을 낸 지출이 된다.
    expect(await room.edit(id, { payer_id: room.id(1) })).toMatchObject(REVIVED);
    expect((await room.edit(id, by({ 2: 6_000, 3: 4_000 }))).status).toBe(200);
    expect(await room.left()).toBe(0);
  });

  it('환불에서도 같다', async () => {
    const room = await Room.open();
    const refund = await room.add(0, { 1: -2_000, 3: -2_000 });
    await room.send(0, 3, 2_000);
    expect((await room.remove()).status).toBe(200);
    expect(await room.drop(refund)).toMatchObject(REVIVED);
    const split = room.exact({ 1: -3_000, 3: -2_000 });
    expect((await room.edit(refund, { amount_krw: -5_000, split })).status).toBe(200);
    expect(await room.left()).toBe(0);
  });
});

it('승인 방: 대기 지출은 잔액에 없으므로 자유롭게 고치고 승인한다', async () => {
  const room = await Room.open({ require_expense_approval: true });
  expect((await room.remove()).status).toBe(200);
  const reply = await room.client.call('POST', '/expenses', {
    headers: { 'X-Author-Key': 'author-key-abcdefghijklmnop' },
    body: {
      expense_id: newId('expense'),
      payer_id: room.id(1),
      amount_krw: 3_000,
      expense_date: TEST_DATE,
      split: room.exact({ 0: 3_000 }),
    },
  });
  expect(reply.status).toBe(201);
  expect((await room.edit(reply.body.entity_id, { approval_status: 'approved' })).status).toBe(200);
  expect(await room.left()).toBe(0);
});

it('삭제와 송금 취소가 동시에 들어와도 삭제한 사람의 잔액은 0 이다', async () => {
  for (let round = 0; round < 5; round += 1) {
    const room = await Room.open();
    await room.add(0, { 0: 100, 3: 100 });
    const paid = await room.send(3, 0, 100);
    const replies = await Promise.all([room.remove(), room.mark(paid, 'cancelled')]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const { members } = await room.client.view();
    if (members[3].deleted_at !== null) expect(await room.left()).toBe(0);
  }
});

it('이미 잔액이 남아 있던 방은 0 에 가까워지는 변경으로만 정리할 수 있다', async () => {
  const room = await Room.open();
  await room.add(0, { 0: 100, 3: 5_000 });
  // 이 검사가 생기기 전의 방을 흉내 낸다.
  await h.db
    .prepare('UPDATE members SET deleted_at = 1 WHERE member_id = ?')
    .bind(room.id(3))
    .run();
  const { members } = room.client;
  expect(await room.client.addTransfer(members[0]!, members[3]!, 1)).toMatchObject(REVIVED);
  // 삭제한 사람과 상관없는 변경은 막지 않는다.
  await room.add(1, { 0: 10, 1: 10 });
  await room.send(3, 0, 2_000);
  await room.send(3, 0, 3_000);
  expect(await room.left()).toBe(0);
});
