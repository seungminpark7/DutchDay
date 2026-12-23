/** 참여자 지출 총무 승인(rooms.require_expense_approval, expenses.approval_status). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, newId, RoomClient, TEST_DATE } from './harness';
import type { Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const setApproval = async (client: RoomClient, on: boolean): Promise<Reply> => {
  const { room } = await client.view();
  return client.call('PATCH', '', {
    key: 'host',
    version: room.version,
    body: { require_expense_approval: on },
  });
};

const approvalRoom = (): Promise<RoomClient> =>
  RoomClient.create(h.env, 3, { require_expense_approval: true });

const body = (client: RoomClient, amountKrw: number) => ({
  payer_id: client.members[1],
  amount_krw: amountKrw,
  expense_date: TEST_DATE,
  split: { type: 'equal', member_ids: client.members },
});

const DEVICE_A = { 'X-Author-Key': newId('device') };
const DEVICE_B = { 'X-Author-Key': newId('device') };

const add = async (
  client: RoomClient,
  amountKrw: number,
  key: 'invite' | 'host',
  headers: Record<string, string> = {},
) => {
  const expenseId = newId('expense');
  const reply = await client.call('POST', '/expenses', {
    key,
    headers,
    body: { expense_id: expenseId, ...body(client, amountKrw) },
  });
  expect(reply.status).toBe(201);
  return expenseId;
};

const statuses = async (client: RoomClient): Promise<string[]> =>
  (await client.view()).expenses.map((item: { approval_status: string }) => item.approval_status);

const nets = async (client: RoomClient): Promise<number[]> =>
  (await client.view()).settlement.balances.map((row: { net_krw: number }) => row.net_krw);

const approve = (
  client: RoomClient,
  expenseId: string,
  options: { key?: 'invite' | 'host'; version?: number } = {},
): Promise<Reply> =>
  client.call('PATCH', `/expenses/${expenseId}`, {
    key: options.key ?? 'host',
    version: options.version ?? 1,
    body: { approval_status: 'approved' },
  });

describe('승인 설정', () => {
  it('기본은 꺼짐이며 참여자의 지출이 바로 반영된다', async () => {
    const client = await RoomClient.create(h.env);
    expect((await client.view()).room.require_expense_approval).toBe(false);
    await add(client, 9000, 'invite');
    expect(await statuses(client)).toEqual(['approved']);
    expect(await nets(client)).toEqual([-3000, 6000, -3000]);
  });

  it('방장이 켜고 끈다. 참·거짓이 아니거나 확정된 방이면 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    expect((await setApproval(client, true)).status).toBe(200);
    expect((await client.view()).room.require_expense_approval).toBe(true);
    const bad = await client.call('PATCH', '', {
      key: 'host',
      version: 2,
      body: { require_expense_approval: 1 },
    });
    expect(bad.status).toBe(400);
    expect((await client.lock()).status).toBe(200);
    const locked = await setApproval(client, false);
    expect([locked.status, locked.body.error.code]).toEqual([409, 'ROOM_LOCKED']);
  });
});

describe('승인 대기 지출', () => {
  it('참여자의 지출은 대기로 저장돼 계산에 들어가지 않고, 방장의 지출은 바로 들어간다', async () => {
    const client = await approvalRoom();
    await add(client, 9000, 'invite');
    expect(await statuses(client)).toEqual(['pending']);
    const { settlement } = await client.view();
    expect(settlement.transfers).toEqual([]);
    expect(await nets(client)).toEqual([0, 0, 0]);

    await add(client, 3000, 'host');
    expect((await statuses(client)).sort()).toEqual(['approved', 'pending']);
    expect(await nets(client)).toEqual([-1000, 2000, -1000]);
  });

  it('방장만 승인하고, 승인하면 정산에 들어간다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'invite');
    const denied = await approve(client, expenseId, { key: 'invite' });
    expect([denied.status, denied.body.error.code]).toEqual([403, 'HOST_KEY_REQUIRED']);
    expect(await statuses(client)).toEqual(['pending']);

    expect((await approve(client, expenseId, { version: 9 })).status).toBe(409);
    expect((await approve(client, expenseId)).status).toBe(200);
    expect(await statuses(client)).toEqual(['approved']);
    expect(await nets(client)).toEqual([-3000, 6000, -3000]);
    const log = await h.db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE room_id = ? AND action = 'expense.approve'",
      )
      .bind(client.roomId)
      .first('n');
    expect(log).toBe(1);
  });

  it('pending 이나 모르는 상태로는 바꿀 수 없고, 만들 때 상태를 정할 수도 없다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'host');
    for (const status of ['pending', 'rejected', null, 1]) {
      const reply = await client.call('PATCH', `/expenses/${expenseId}`, {
        key: 'host',
        version: 1,
        body: { approval_status: status },
      });
      expect(reply.status).toBe(400);
    }
    const sneaky = await client.call('POST', '/expenses', {
      body: {
        expense_id: newId('expense'),
        ...body(client, 5000),
        approval_status: 'approved',
      },
    });
    expect(sneaky.status).toBe(400);
  });

  it('반려는 삭제다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'invite');
    const reply = await client.call('DELETE', `/expenses/${expenseId}`, {
      key: 'host',
      version: 1,
    });
    expect(reply.status).toBe(200);
    expect(await statuses(client)).toEqual([]);
  });

  it('참여자는 승인된 지출과 다른 기기의 대기 지출을 고치거나 지울 수 없다', async () => {
    const client = await approvalRoom();
    const approved = await add(client, 3000, 'host');
    const mine = await add(client, 6000, 'invite', DEVICE_A);
    const theirs = await add(client, 9000, 'invite', DEVICE_B);
    const unknown = await add(client, 1000, 'invite');
    const before = await client.view();

    const attempts = [approved, theirs, unknown].flatMap((id) => [
      { method: 'PATCH', id, body: { amount_krw: 1, split: body(client, 1).split } },
      { method: 'DELETE', id, body: undefined },
    ]);
    for (const { method, id, body: payload } of attempts) {
      // 기기 키가 없거나, 있어도 올린 기기가 아니면 막는다.
      for (const headers of [{}, DEVICE_A]) {
        const reply = await client.call(method, `/expenses/${id}`, {
          version: 1,
          headers,
          body: payload,
        });
        expect([reply.status, reply.body.error.code]).toEqual([403, 'EXPENSE_NOT_EDITABLE']);
      }
    }
    expect((await client.view()).expenses).toEqual(before.expenses);
    expect(await nets(client)).toEqual([-1000, 2000, -1000]);

    // 자기가 올린 대기 지출은 고치고 지울 수 있다. 고쳐도 대기로 남는다.
    const call = (method: string, version: number, payload?: object) =>
      client.call(method, `/expenses/${mine}`, { version, headers: DEVICE_A, body: payload });
    expect((await call('PATCH', 1, { title: '고침' })).status).toBe(200);
    expect(await statuses(client)).not.toContain(undefined);
    expect((await approve(client, mine, { version: 2 })).status).toBe(200);
    // 승인된 뒤에는 올린 사람도 못 고친다. 옛 버전을 보냈어도 권한 오류로 답한다.
    expect((await call('PATCH', 2, { title: '또 고침' })).status).toBe(403);
    expect((await call('DELETE', 3)).status).toBe(403);
    expect(
      (await client.call('DELETE', `/expenses/${theirs}`, { version: 1, headers: DEVICE_B }))
        .status,
    ).toBe(200);
    expect((await call('DELETE', 1)).status).toBe(403);
    const gone = await client.call('DELETE', `/expenses/${theirs}`, {
      version: 1,
      headers: DEVICE_B,
    });
    expect(gone.status).toBe(404);
  });

  it('방장은 무엇이든 고치고 지우며, 고쳐도 승인 상태가 그대로다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'invite', DEVICE_A);
    const reply = await client.call('PATCH', `/expenses/${expenseId}`, {
      key: 'host',
      version: 1,
      body: { title: '고침' },
    });
    expect(reply.status).toBe(200);
    expect(await statuses(client)).toEqual(['pending']);
    const removed = await client.call('DELETE', `/expenses/${expenseId}`, {
      key: 'host',
      version: 2,
    });
    expect(removed.status).toBe(200);
  });

  it('내가 올린 지출만 표시하고, 기기 키나 그 해시는 내보내지 않는다', async () => {
    const client = await approvalRoom();
    await add(client, 1000, 'invite', DEVICE_A);
    await add(client, 2000, 'invite', DEVICE_B);
    const reply = await client.call('GET', '', { headers: DEVICE_A });
    expect(
      reply.body.expenses.map((item: { amount_krw: number; is_mine: boolean }) => [
        item.amount_krw,
        item.is_mine,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [1000, true],
        [2000, false],
      ]),
    );
    const text = JSON.stringify(reply.body);
    expect(text).not.toContain('author_key');
    expect(text).not.toContain(DEVICE_B['X-Author-Key']);
    const { results } = await h.db
      .prepare('SELECT author_key_hash FROM expenses WHERE room_id = ?')
      .bind(client.roomId)
      .all<{ author_key_hash: string }>();
    expect(results.every((row) => /^[0-9a-f]{64}$/.test(row.author_key_hash))).toBe(true);
  });

  it('설정을 꺼도 남은 대기는 그대로이고, 참여자가 고쳐도 승인되지 않는다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'invite');
    expect((await setApproval(client, false)).status).toBe(200);
    const reply = await client.call('PATCH', `/expenses/${expenseId}`, {
      version: 1,
      body: { title: '고침' },
    });
    expect(reply.status).toBe(200);
    expect(await statuses(client)).toEqual(['pending']);
    await add(client, 3000, 'invite');
    expect((await statuses(client)).sort()).toEqual(['approved', 'pending']);
  });

  it('대기 지출이 남아 있으면 확정할 수 없다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'invite');
    const blocked = await client.lock();
    expect([blocked.status, blocked.body.error.code]).toEqual([409, 'PENDING_EXPENSES_EXIST']);
    expect((await client.view()).room.is_locked).toBe(false);
    expect((await approve(client, expenseId)).status).toBe(200);
    expect((await client.lock()).status).toBe(200);
    expect(await nets(client)).toEqual([-3000, 6000, -3000]);
  });

  it('대기 지출에 있는 멤버는 순잔액이 0원이어도 뺄 수 없다', async () => {
    const client = await approvalRoom();
    const expenseId = await add(client, 9000, 'invite');
    const remove = (member: number) =>
      client.call('DELETE', `/members/${client.members[member]}`, { key: 'host', version: 1 });
    for (const member of [1, 2]) {
      const reply = await remove(member);
      expect([reply.status, reply.body.error.code]).toEqual([409, 'MEMBER_NOT_SETTLED']);
    }
    await client.call('DELETE', `/expenses/${expenseId}`, { key: 'host', version: 1 });
    expect((await remove(2)).status).toBe(200);
  });
});
