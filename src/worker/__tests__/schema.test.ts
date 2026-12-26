import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, FAKE_ACCOUNT, newId, RoomClient } from './harness';
import type { Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());

const HASH = 'a'.repeat(64);

function countRows(table: string, roomId: string): Promise<unknown> {
  return h.db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE room_id = ?`)
    .bind(roomId)
    .first('n');
}

function insertRoom(roomId: string, hostId: string): D1PreparedStatement {
  return h.db
    .prepare(
      `INSERT INTO rooms (room_id, title, mode, invite_key_hash, host_key_hash, host_member_id,
         created_at, updated_at, expires_at) VALUES (?, 't', 'trip', ?, ?, ?, 1, 1, 1)`,
    )
    .bind(roomId, HASH, HASH, hostId);
}

function insertMember(roomId: string, id: string, isHost: number): D1PreparedStatement {
  return h.db
    .prepare(
      `INSERT INTO members (member_id, room_id, name, is_host, sort_order, created_at)
       VALUES (?, ?, ?, ?, 0, 1)`,
    )
    .bind(id, roomId, id, isHost);
}

function insertTransfer(
  client: RoomClient,
  { from = 0, to = 1, amount = 100, type = 'settlement', status = 'confirmed' } = {},
): D1PreparedStatement {
  return h.db
    .prepare(
      `INSERT INTO transfers (transfer_id, room_id, from_member_id, to_member_id, amount_krw,
         transfer_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)`,
    )
    .bind(
      newId('t'),
      client.roomId,
      client.members[from],
      client.members[to],
      amount,
      type,
      status,
    );
}

function insertExpense(
  roomId: string,
  payer: string,
  amount: number,
  date = '2026-12-22',
): D1PreparedStatement {
  return h.db
    .prepare(
      `INSERT INTO expenses (expense_id, room_id, payer_id, amount_krw, split_type, expense_date,
         created_at, updated_at) VALUES (?, ?, ?, ?, 'equal', ?, 1, 1)`,
    )
    .bind(newId('e'), roomId, payer, amount, date);
}

describe('방장은 방마다 정확히 1명', () => {
  it('방장 1명이면 만들 수 있다', async () => {
    const room = newId();
    const host = newId();
    await h.db.batch([insertRoom(room, host), insertMember(room, host, 1)]);
  });

  // D1 은 커밋 시점의 지연 외래 키 위반을 'internal error' 로 알린다. 문구 대신 롤백 여부를 확인한다.
  it('방장 0명인 방은 커밋되지 않는다', async () => {
    const room = newId();
    const member = newId();
    await expect(
      h.db.batch([insertRoom(room, member), insertMember(room, member, 0)]),
    ).rejects.toThrow();
    await expect(insertRoom(room, newId()).run()).rejects.toThrow();
    expect(await countRows('rooms', room)).toBe(0);
    expect(await countRows('members', room)).toBe(0);
  });

  it('방장 2명은 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    await expect(insertMember(client.roomId, newId(), 1).run()).rejects.toThrow(/UNIQUE/);
  });

  it('유일한 방장을 내리거나 지우거나 삭제 표시할 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    for (const sql of [
      'UPDATE members SET is_host = 0 WHERE member_id = ?',
      'DELETE FROM members WHERE member_id = ?',
      'UPDATE members SET deleted_at = 1 WHERE member_id = ?',
    ]) {
      await expect(h.db.prepare(sql).bind(client.members[0]).run(), sql).rejects.toThrow();
      const { members } = await client.view();
      expect(members[0]).toMatchObject({ is_host: true, deleted_at: null, version: 1 });
    }
  });
});

describe('금액과 이체 CHECK', () => {
  it('이체는 양수만, 지출은 0 이 아닌 1조 원 이하만 허용한다(음수는 환불)', async () => {
    const client = await RoomClient.create(h.env);
    for (const amount of [0, -1]) {
      await expect(insertTransfer(client, { amount }).run()).rejects.toThrow(/CHECK/);
    }
    const expense = (amount: number): Promise<unknown> =>
      insertExpense(client.roomId, client.members[0] as string, amount).run();
    for (const amount of [0, 1e12 + 1, -1e12 - 1]) {
      await expect(expense(amount)).rejects.toThrow(/CHECK/);
    }
    await expense(-1);
  });

  it('소수 금액을 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    await expect(insertTransfer(client, { amount: 1.5 }).run()).rejects.toThrow(/INTEGER/);
  });

  it('자기 자신에게 보내는 이체는 pool_deposit 만 허용한다', async () => {
    const client = await RoomClient.create(h.env);
    await expect(insertTransfer(client, { to: 0 }).run()).rejects.toThrow(/transfer_self/);
    await expect(insertTransfer(client, { to: 0, type: 'advance' }).run()).rejects.toThrow(
      /transfer_self/,
    );
    await insertTransfer(client, { to: 0, type: 'pool_deposit' }).run();
  });

  it('알 수 없는 종류와 상태를 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    await expect(insertTransfer(client, { type: 'prepayment' }).run()).rejects.toThrow(/CHECK/);
    await expect(insertTransfer(client, { status: 'sent' }).run()).rejects.toThrow(/CHECK/);
  });
});

describe('지출 날짜와 계좌 제약', () => {
  it('없는 날짜와 형식이 다른 날짜를 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const insert = (date: string): Promise<unknown> =>
      insertExpense(client.roomId, client.members[0] as string, 100, date).run();
    for (const date of ['2026-02-30', '2026-12-22 10:00', '20261222', '']) {
      await expect(insert(date), date).rejects.toThrow(/CHECK/);
    }
    await insert('2028-02-29');
  });

  it('계좌 세 값은 함께 있거나 함께 없어야 한다', async () => {
    const client = await RoomClient.create(h.env);
    await expect(
      h.db
        .prepare("UPDATE members SET bank_name = 'x' WHERE member_id = ?")
        .bind(client.members[0])
        .run(),
    ).rejects.toThrow(/account_all_or_none/);
  });

  it('(room_id, expense_date) 인덱스를 쓴다', async () => {
    const plan = await h.db
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM expenses WHERE room_id = ? ORDER BY expense_date')
      .bind('x')
      .all<{ detail: string }>();
    expect(plan.results[0]?.detail).toContain('idx_expenses_room_date');
  });
});

describe('계좌 요청의 제약', () => {
  it('빈 요청, 일부만 적은 계좌, 다른 주소의 링크, 해시가 아닌 키, 남의 방 멤버를 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const other = await RoomClient.create(h.env);
    const good = {
      room: client.roomId,
      member: client.members[1],
      bank: '국민' as string | null,
      no: FAKE_ACCOUNT as string | null,
      holder: '예금주' as string | null,
      link: null as string | null,
      hash: HASH,
    };
    const insert = (patch: Partial<typeof good>): Promise<unknown> => {
      const row = { ...good, ...patch };
      return h.db
        .prepare('INSERT INTO member_account_requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)')
        .bind(newId('q'), row.room, row.member, row.bank, row.no, row.holder, row.link, row.hash)
        .run();
    };
    const empty = { bank: null, no: null, holder: null };
    await expect(insert(empty)).rejects.toThrow(/request_not_empty/);
    await expect(insert({ holder: null })).rejects.toThrow(/request_account_all_or_none/);
    await expect(insert({ ...empty, holder: 'x' })).rejects.toThrow(/CHECK/);
    for (const link of ['https://qr.kakaopay.com/', 'https://evil.test/qr.kakaopay.com/x']) {
      await expect(insert({ link }), link).rejects.toThrow(/CHECK/);
    }
    await expect(insert({ hash: 'a' })).rejects.toThrow(/CHECK/);
    await expect(insert({ member: other.members[1] })).rejects.toThrow(/FOREIGN KEY/);
    await insert(good);
    await expect(insert(good)).rejects.toThrow(/UNIQUE/);
    await insert({ ...empty, link: 'https://qr.kakaopay.com/TestLink0000', hash: 'b'.repeat(64) });
  });
});

describe('푸시 구독의 제약', () => {
  it('https 가 아닌 주소, 한 방의 같은 주소, 없는 방을 거부한다', async () => {
    const client = await RoomClient.create(h.env);
    const other = await RoomClient.create(h.env);
    const insert = (endpoint: string, roomId = client.roomId): Promise<unknown> =>
      h.db
        .prepare("INSERT INTO push_subscriptions VALUES (?, ?, ?, 'k', 'a', 1, 1)")
        .bind(newId('p'), roomId, endpoint)
        .run();
    for (const endpoint of [
      'http://push.example.com/a',
      'https://',
      'HTTPS://push.example.com/a',
    ]) {
      await expect(insert(endpoint), endpoint).rejects.toThrow(/CHECK/);
    }
    await expect(insert('https://push.example.com/a', newId('room'))).rejects.toThrow(
      /FOREIGN KEY/,
    );
    await insert('https://push.example.com/a');
    await expect(insert('https://push.example.com/a')).rejects.toThrow(/UNIQUE/);
    // 한 기기가 여러 방의 총무일 수 있다.
    await insert('https://push.example.com/a', other.roomId);
  });

  it('(room_id) 인덱스가 있다', async () => {
    const { results } = await h.db
      .prepare("SELECT name FROM pragma_index_info('idx_push_subscriptions_room')")
      .all();
    expect(results).toEqual([{ name: 'room_id' }]);
  });
});

describe('방 경계와 삭제', () => {
  it('다른 방의 멤버를 결제자로 쓸 수 없다', async () => {
    const a = await RoomClient.create(h.env);
    const b = await RoomClient.create(h.env);
    await expect(insertExpense(a.roomId, b.members[0] as string, 100).run()).rejects.toThrow(
      /FOREIGN KEY/,
    );
  });

  it.each(['expense_shares', 'expense_payers'])(
    '%s: member_id 인덱스가 있고 실제로 쓰인다',
    async (table) => {
      const plan = await h.db
        .prepare(`EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE member_id = ?`)
        .bind('x')
        .all<{ detail: string }>();
      expect(plan.results[0]?.detail).toContain(`idx_${table}_member`);
    },
  );

  it('계좌 요청: (room_id, member_id) 인덱스가 있고 실제로 쓰인다', async () => {
    const plan = await h.db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT * FROM member_account_requests
         WHERE room_id = ? AND member_id = ?`,
      )
      .bind('x', 'y')
      .all<{ detail: string }>();
    expect(plan.results[0]?.detail).toContain('idx_member_account_requests_member');
  });

  it('방을 지우면 모든 하위 행이 함께 지워진다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    await client.addSplitExpense([20_000, 10_000]);
    expect(await countRows('expense_payers', client.roomId)).toBe(2);
    await client.requestAccount(1);
    expect(await countRows('member_account_requests', client.roomId)).toBe(1);
    await h.db
      .prepare(
        "INSERT INTO push_subscriptions VALUES (?, ?, 'https://push.example.com/a', 'k', 'a', 1, 1)",
      )
      .bind(newId('p'), client.roomId)
      .run();
    await client.lock();
    await client.addTransfer(client.members[1] as string, client.members[0] as string, 10_000);
    const reply = await client.call('DELETE', '', { key: 'host' });
    expect(reply.status).toBe(200);
    for (const table of [
      'rooms',
      'members',
      'expenses',
      'expense_shares',
      'expense_payers',
      'transfers',
      'member_account_requests',
      'push_subscriptions',
      'settlement_snapshots',
      'write_ops',
      'audit_logs',
    ]) {
      expect(await countRows(table, client.roomId), table).toBe(0);
    }
    expect((await client.call('GET', '')).status).toBe(404);
  });
});

describe('스냅샷 불변성', () => {
  it('확정한 내용은 고칠 수 없고 무효화는 한 번만 된다', async () => {
    const client = await RoomClient.create(h.env);
    await client.addExpense(0, 30_000);
    await client.lock();
    const update = (sql: string): Promise<unknown> =>
      h.db
        .prepare(`UPDATE settlement_snapshots SET ${sql} WHERE room_id = ?`)
        .bind(client.roomId)
        .run();
    await expect(update("plan_json = '[]'")).rejects.toThrow(/snapshot_immutable/);
    expect((await client.unlock()).status).toBe(200);
    await expect(update('invalidated_at = NULL')).rejects.toThrow(/snapshot_immutable/);
  });

  it('유효 스냅샷 없이 잠글 수 없다', async () => {
    const client = await RoomClient.create(h.env);
    await expect(
      h.db
        .prepare('UPDATE rooms SET is_locked = 1, locked_at = 1 WHERE room_id = ?')
        .bind(client.roomId)
        .run(),
    ).rejects.toThrow(/lock_has_snapshot/);
  });
});
