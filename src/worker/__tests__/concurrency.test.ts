import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createHarness,
  FAKE_ACCOUNT,
  FAKE_ACCOUNT_2,
  newId,
  RoomClient,
  send,
  TEST_DATE,
} from './harness';
import type { Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const statuses = (replies: { status: number }[]): number[] =>
  replies.map((reply) => reply.status).sort();

function expenseBody(client: RoomClient, expenseId = newId('expense')): Record<string, unknown> {
  return {
    expense_id: expenseId,
    payer_id: client.members[0],
    amount_krw: 30_000,
    expense_date: TEST_DATE,
    split: { type: 'equal', member_ids: client.members },
  };
}

describe('op_id 멱등성', () => {
  it('같은 요청을 다시 보내면 한 번만 적용하고 성공으로 답한다', async () => {
    const client = await RoomClient.create(h.env);
    const options = { opId: newId('op'), body: expenseBody(client) };
    const first = await client.call('POST', '/expenses', options);
    const second = await client.call('POST', '/expenses', options);
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.body).toMatchObject({ replayed: true, entity_version: 1 });
    const view = await client.view();
    expect(view.expenses).toHaveLength(1);
    expect(view.room.revision).toBe(2);
  });

  it('동시에 들어온 같은 요청도 한 번만 적용한다', async () => {
    const client = await RoomClient.create(h.env);
    const options = { opId: newId('op'), body: expenseBody(client) };
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => client.call('POST', '/expenses', options)),
    );
    expect(statuses(replies)).toEqual([200, 200, 200, 200, 201]);
    expect((await client.view()).room.revision).toBe(2);
  });

  it('같은 op_id 로 다른 내용을 보내면 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const opId = newId('op');
    await client.call('POST', '/expenses', { opId, body: expenseBody(client) });
    const reply = await client.call('POST', '/expenses', { opId, body: expenseBody(client) });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('OP_ID_REUSED');
  });

  it('다른 방의 op_id 를 재사용해도 성공으로 답하지 않는다', async () => {
    const a = await RoomClient.create(h.env);
    const b = await RoomClient.create(h.env);
    const opId = newId('op');
    await a.call('POST', '/expenses', { opId, body: expenseBody(a) });
    const reply = await b.call('POST', '/expenses', { opId, body: expenseBody(b) });
    expect(reply.body.error.code).toBe('OP_ID_REUSED');
  });

  it('방 생성 재시도는 키까지 같을 때만 성공한다', async () => {
    const client = new RoomClient(h.env, 2);
    const opId = newId('op');
    expect((await client.createRoom({}, opId)).status).toBe(201);
    expect((await client.createRoom({}, opId)).body.replayed).toBe(true);
    client.hostKey = newId('stolen');
    const reply = await client.createRoom({}, opId);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('ID_TAKEN');
  });

  it('잠금 재시도는 이미 잠긴 뒤에도 성공으로 답한다', async () => {
    const client = await RoomClient.create(h.env);
    const options = {
      key: 'host' as const,
      opId: newId('op'),
      version: 1,
      revision: 1,
      body: {},
    };
    expect((await client.call('POST', '/lock', options)).status).toBe(200);
    expect((await client.call('POST', '/lock', options)).body.replayed).toBe(true);
    const count = await h.db
      .prepare('SELECT COUNT(*) AS n FROM settlement_snapshots WHERE room_id = ?')
      .bind(client.roomId)
      .first('n');
    expect(count).toBe(1);
  });
});

describe('버전 충돌', () => {
  it('같은 base_version 의 동시 수정은 하나만 성공한다', async () => {
    const client = await RoomClient.create(h.env);
    const expenseId = await client.addExpense(0, 30_000);
    const replies = await Promise.all(
      ['가', '나', '다'].map((memo) =>
        client.call('PATCH', `/expenses/${expenseId}`, { version: 1, body: { memo } }),
      ),
    );
    expect(statuses(replies)).toEqual([200, 409, 409]);
    const failed = replies.find((reply) => reply.status === 409);
    expect(failed?.body.error.code).toBe('VERSION_CONFLICT');
    expect((await client.view()).expenses[0].version).toBe(2);
  });

  it.each([1, 3, 99])('현재 버전이 2 일 때 base_version %i 는 거부한다', async (version) => {
    const client = await RoomClient.create(h.env);
    const expenseId = await client.addExpense(0, 30_000);
    await client.call('PATCH', `/expenses/${expenseId}`, { version: 1, body: { memo: '가' } });
    const reply = await client.call('DELETE', `/expenses/${expenseId}`, { version });
    expect(reply.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('DB 가 방 안의 (entity_id, base_version) 중복과 guard ≠ 1 을 직접 막는다', async () => {
    const client = await RoomClient.create(h.env);
    const other = await RoomClient.create(h.env);
    const insert = (entity: string, guard: number | null, { roomId } = client): Promise<unknown> =>
      h.db
        .prepare(
          `INSERT INTO write_ops (op_id, room_id, entity_id, base_version, request_hash, guard, created_at)
           VALUES (?, ?, ?, 1, 'h', ?, 1)`,
        )
        .bind(newId('op'), roomId, entity, guard)
        .run();
    const entity = newId();
    await insert(entity, 1);
    await expect(insert(entity, 1)).rejects.toThrow(/UNIQUE/);
    await insert(entity, 1, other);
    await expect(insert(newId(), 0)).rejects.toThrow(/write_guard/);
    await expect(insert(newId(), null)).rejects.toThrow(/NOT NULL/);
  });

  it('guard 가 실패하면 뒤 문장까지 전부 롤백한다', async () => {
    const client = await RoomClient.create(h.env);
    const expenseId = await client.addExpense(0, 30_000);
    const before = await client.view();
    const reply = await client.call('PATCH', `/expenses/${expenseId}`, {
      version: 7,
      body: { amount_krw: 5, split: { type: 'equal', member_ids: [client.members[0]] } },
    });
    expect(reply.status).toBe(409);
    expect(await client.view()).toEqual(before);
  });

  it('다른 방의 지출은 찾을 수 없다', async () => {
    const a = await RoomClient.create(h.env);
    const b = await RoomClient.create(h.env);
    const expenseId = await a.addExpense(0, 30_000);
    const reply = await b.call('DELETE', `/expenses/${expenseId}`, { version: 1 });
    expect(reply.status).toBe(404);
    expect((await a.view()).expenses).toHaveLength(1);
  });
});

describe('다른 항목의 ID 를 먼저 차지해도 막히지 않는다', () => {
  const VERSIONS = 6;

  /** expense_id 를 고른 지출을 만들고 여러 번 고쳐 (그 ID, 0~VERSIONS) 를 모두 차지한다. */
  async function occupy(client: RoomClient, id: string): Promise<void> {
    const created = await client.call('POST', '/expenses', {
      body: {
        expense_id: id,
        payer_id: client.members[0],
        amount_krw: 3_000,
        expense_date: TEST_DATE,
        split: { type: 'equal', member_ids: client.members },
      },
    });
    expect(created).toMatchObject({ status: 201, body: { entity_id: id } });
    for (let version = 1; version <= VERSIONS; version += 1) {
      const reply = await client.call('PATCH', `/expenses/${id}`, {
        version,
        body: { memo: `${version}` },
      });
      expect(reply.status).toBe(200);
    }
  }

  /** 방 버전을 쓰는 모든 총무 작업. 하나라도 막히면 실패한다. */
  async function expectHostWorks(client: RoomClient): Promise<void> {
    const version = async (): Promise<number> => (await client.view()).room.version as number;
    const patch = async (body: unknown): Promise<unknown> =>
      (await client.call('PATCH', '', { key: 'host', version: await version(), body })).body;
    expect(await patch({ title: '새 이름' })).toMatchObject({ entity_id: client.roomId });
    expect(await patch({ host_member_id: client.members[1] })).toMatchObject({ replayed: false });

    const [inviteKey, hostKey] = [newId('invite'), newId('host')];
    const reissued = await client.call('POST', '/reissue-keys', {
      key: 'host',
      version: await version(),
      body: { new_invite_key: inviteKey, new_host_key: hostKey },
    });
    expect(reissued.status).toBe(200);
    Object.assign(client, { inviteKey, hostKey });

    expect((await client.lock()).status).toBe(200);
    expect((await client.unlock()).status).toBe(200);
    expect((await client.view()).room).toMatchObject({ title: '새 이름', version: 6 });
  }

  it('다른 방이 피해 방의 room_id 를 지출 ID 로 써도 설정·키 재발급·확정이 된다', async () => {
    const victim = await RoomClient.create(h.env);
    await victim.addExpense(0, 30_000);
    await occupy(await RoomClient.create(h.env), victim.roomId);
    await expectHostWorks(victim);
  });

  it('다른 방이 피해 방의 멤버 ID 와 계좌 요청 ID 를 써도 멤버 수정과 승인이 된다', async () => {
    const victim = await RoomClient.create(h.env);
    const attacker = await RoomClient.create(h.env);
    const { requestId } = await victim.requestAccount(1);
    await occupy(attacker, victim.members[1] as string);
    await occupy(attacker, requestId);
    const approved = await victim.call('PATCH', `/account-requests/${requestId}`, {
      key: 'host',
      body: { member_version: 1 },
    });
    expect(approved.status).toBe(200);
    expect((await victim.setAccount(1, FAKE_ACCOUNT_2, 2)).status).toBe(200);
  });

  it('같은 방의 참여자가 room_id 와 멤버 ID 를 지출 ID 로 써도 막히지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    await occupy(client, client.roomId);
    await occupy(client, client.members[2] as string);
    expect((await client.setAccount(2, FAKE_ACCOUNT)).status).toBe(200);
    await expectHostWorks(client);
  });

  it('종류를 붙여 저장하고, 응답과 재시도에는 원래 ID 를 돌려준다', async () => {
    const client = await RoomClient.create(h.env);
    const [memberId, opId] = [newId('member'), newId('op')];
    const add = (): ReturnType<RoomClient['call']> =>
      client.call('POST', '/members', {
        key: 'host',
        opId,
        body: { member_id: memberId, name: '새 사람' },
      });
    expect((await add()).body).toMatchObject({ entity_id: memberId, replayed: false });
    expect((await add()).body).toMatchObject({ entity_id: memberId, replayed: true });
    const expenseId = await client.addExpense(0, 30_000);
    const { requestId } = await client.requestAccount(1);
    const { transferId } = await client.addTransfer(
      client.members[1] as string,
      client.members[0] as string,
      1_000,
    );
    const { results } = await h.db
      .prepare('SELECT entity_id FROM write_ops WHERE room_id = ?')
      .bind(client.roomId)
      .all();
    expect(results.map((row) => row.entity_id).sort()).toEqual(
      [
        `room:${client.roomId}`,
        `member:${memberId}`,
        `expense:${expenseId}`,
        `account_request:${requestId}`,
        `transfer:${transferId}`,
      ].sort(),
    );
    // 변경 이력에는 종류가 action 에 있으므로 무작위 ID 만 남는다.
    const audit = await h.db
      .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE room_id = ? AND entity_id LIKE '%:%'")
      .bind(client.roomId)
      .first('n');
    expect(audit).toBe(0);
  });
});

describe('이중 송금 방지', () => {
  it('같은 화면(revision)에서 두 사람이 기록하면 하나만 남는다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    const { room } = await client.view();
    const record = (): ReturnType<RoomClient['call']> =>
      client.call('POST', '/transfers', {
        revision: room.revision,
        body: {
          transfer_id: newId('transfer'),
          from_member_id: client.members[1],
          to_member_id: client.members[0],
          amount_krw: 10_000,
          transfer_type: 'settlement',
        },
      });
    const replies = await Promise.all([record(), record()]);
    expect(statuses(replies)).toEqual([201, 409]);
    const failed = replies.find((reply) => reply.status === 409);
    expect(failed?.body.error.code).toBe('REVISION_CONFLICT');
    expect((await client.view()).transfers).toHaveLength(1);
  });

  it('잠금과 지출 추가가 겹치면 스냅샷이 옛 상태로 고정되지 않는다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    const { room } = await client.view();
    const [lock, expense] = await Promise.all([
      client.call('POST', '/lock', {
        key: 'host',
        version: room.version,
        revision: room.revision,
        body: {},
      }),
      client.call('POST', '/expenses', { body: expenseBody(client) }),
    ]);
    // 어느 쪽이 먼저든 둘 중 하나만 성공한다.
    expect([lock.status === 200, expense.status === 201].filter(Boolean)).toHaveLength(1);
  });
});

describe('분담 행 5,000개 상한', () => {
  it('상한까지는 허용하고 넘으면 지출 전체를 거부한다', async () => {
    const client = await RoomClient.create(h.env, 3);
    await h.db
      .prepare('UPDATE rooms SET share_row_count = 4997 WHERE room_id = ?')
      .bind(client.roomId)
      .run();
    const expenseId = await client.addExpense(0, 30_000);
    expect((await client.view()).room.share_row_count).toBe(5000);

    const reply = await client.call('POST', '/expenses', { body: expenseBody(client) });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('SHARE_ROW_LIMIT');
    expect((await client.view()).expenses).toHaveLength(1);

    // 지우면 다시 자리가 생긴다.
    await client.call('DELETE', `/expenses/${expenseId}`, { version: 1 });
    expect((await client.view()).room.share_row_count).toBe(4997);
  });

  it('추가·수정·삭제 뒤 share_row_count 가 실제 행 수와 같다', async () => {
    const client = await RoomClient.create(h.env, 5);
    const [a, b, , d] = client.members;
    const first = await client.addExpense(0, 10_000);
    const second = await client.addExpense(1, 999, [a as string, b as string]);
    await client.call('PATCH', `/expenses/${first}`, {
      version: 1,
      body: {
        amount_krw: 700,
        split: { type: 'exact', shares: [{ member_id: d, amount_krw: 700 }] },
      },
    });
    await client.call('DELETE', `/expenses/${second}`, { version: 1 });
    const actual = await h.db
      .prepare('SELECT COUNT(*) AS n FROM expense_shares WHERE room_id = ?')
      .bind(client.roomId)
      .first('n');
    expect(actual).toBe(1);
    expect((await client.view()).room.share_row_count).toBe(1);
  });
});

it('op_id 가 없으면 쓰기를 거부한다', async () => {
  const client = await RoomClient.create(h.env);
  const reply = await send(h.env, 'POST', `/api/rooms/${client.roomId}/expenses`, {
    headers: { 'X-Invite-Key': client.inviteKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(expenseBody(client)),
  });
  expect(reply.status).toBe(400);
});
