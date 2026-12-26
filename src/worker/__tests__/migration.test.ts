import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, migrate, newId, send } from './harness';
import type { Harness } from './harness';

// 0001 만 적용한 DB 에 Phase 1 데이터를 SQL 로 넣고 0002 를 올린다. 테스트마다 새 DB 를 쓴다.
let h: Harness;
beforeEach(async () => {
  h = await createHarness(1);
});
afterEach(() => h.dispose());

const rows = async (sql: string): Promise<Record<string, unknown>[]> =>
  (await h.db.prepare(sql).all()).results;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const [E1, E2, E3, E4] = [newId('e'), newId('e'), newId('e'), newId('e')];
const OLD_EXPENSE = `expense_id, room_id, payer_id, amount_krw, split_type, memo, expense_date,
  round_label, title, version, created_at, updated_at`;
const OLD_SHARE = 'room_id, expense_id, member_id, amount_krw, weight';

/** 방 하나, 멤버 3명, 원화·외화 지출, 이체 2종을 0001 스키마에 넣는다. */
async function seedPhase1(): Promise<{ roomId: string; inviteKey: string }> {
  const roomId = newId('room');
  const inviteKey = newId('invite');
  const [host, a, b] = [newId('m'), newId('m'), newId('m')];
  const run = (sql: string, ...params: unknown[]): D1PreparedStatement =>
    h.db.prepare(sql).bind(...params);
  const expense = (id: string, amount: number, type: string, fx: unknown[]): D1PreparedStatement =>
    run(
      `INSERT INTO expenses (expense_id, room_id, payer_id, amount_krw, split_type, fx_currency,
         fx_amount_minor, fx_minor_digits, fx_rate, memo, expense_date, round_label, title, version,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '메모', '2026-12-21', '1차', '저녁', 3, 11, 12)`,
      ...[id, roomId, host, amount, type, ...fx],
    );
  const share = (id: string, member: string, amount: number, weight: number | null = null) =>
    run(
      `INSERT INTO expense_shares (${OLD_SHARE}) VALUES (?, ?, ?, ?, ?)`,
      ...[roomId, id, member, amount, weight],
    );
  const noFx = [null, null, null, null];
  await h.db.batch([
    run('PRAGMA defer_foreign_keys = ON'),
    run(
      `INSERT INTO rooms (room_id, title, mode, host_member_id, invite_key_hash, host_key_hash,
         share_row_count, created_at, updated_at, expires_at)
       VALUES (?, '옛 방', 'trip', ?, ?, ?, 7, 1, 1, ?)`,
      ...[roomId, host, await sha256(inviteKey), await sha256(newId('host'))],
      Date.now() + 86_400_000,
    ),
    ...[host, a, b].map((id, index) =>
      run(
        `INSERT INTO members (member_id, room_id, name, is_host, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, 1)`,
        ...[id, roomId, `멤버${index}`, index === 0 ? 1 : 0, index],
      ),
    ),
    expense(E1, 10_000, 'equal', noFx),
    ...[
      [host, 3334],
      [a, 3333],
      [b, 3333],
    ].map(([id, amount]) => share(E1, id as string, amount as number)),
    expense(E2, 9_123, 'weight', ['JPY', 1000, 0, '9.1234']),
    share(E2, host, 6_082, 20),
    share(E2, a, 3_041, 10),
    expense(E3, 1_385_123, 'exact', ['USD', 100_000, 2, '1385.123456']),
    share(E3, b, 1_385_123),
    expense(E4, 1, 'exact', ['VND', 20, 0, '0.050000']),
    share(E4, b, 1),
    run(
      `INSERT INTO transfers (transfer_id, room_id, from_member_id, to_member_id, amount_krw,
         transfer_type, status, created_at, updated_at)
       VALUES ('t1', ?1, ?2, ?3, 500, 'settlement', 'confirmed', 1, 1),
              ('t2', ?1, ?2, ?3, 700, 'settlement', 'pending', 1, 1)`,
      ...[roomId, a, host],
    ),
  ]);
  return { roomId, inviteKey };
}

describe('0002_phase2 마이그레이션', () => {
  it('빈 DB 에 적용된다', async () => {
    await migrate(h.db, 2, 2);
    expect(await rows('PRAGMA foreign_key_check')).toEqual([]);
    const tables = await rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
    const names = tables.map((row) => row.name);
    expect(names).toEqual(expect.arrayContaining(['audit_logs', 'expenses', 'expense_shares']));
    expect(names.filter((name) => String(name).endsWith('_v2'))).toEqual([]);
  });

  it('기존 데이터 DB 에서 한 행도 잃지 않고 외화 환율을 정확히 옮긴다', async () => {
    const { roomId, inviteKey } = await seedPhase1();
    const read = async (): Promise<unknown> => ({
      rooms: await rows('SELECT * FROM rooms'),
      members: await rows(
        'SELECT member_id, room_id, name, sort_order, version FROM members ORDER BY member_id',
      ),
      expenses: await rows(`SELECT ${OLD_EXPENSE} FROM expenses ORDER BY expense_id`),
      shares: await rows(`SELECT ${OLD_SHARE} FROM expense_shares ORDER BY expense_id, member_id`),
      transfers: await rows('SELECT * FROM transfers ORDER BY transfer_id'),
    });
    const before = await read();
    await migrate(h.db, 2, 2);

    expect(await read()).toEqual(before);
    expect((await rows('SELECT * FROM expense_shares')).length).toBe(7);
    expect(await rows('PRAGMA foreign_key_check')).toEqual([]);
    const fx = await rows(
      `SELECT currency, original_amount, original_minor_digits, fx_rate_snapshot,
         billed_krw_amount, paid_from_pool FROM expenses ORDER BY expense_id`,
    );
    const rest = { billed_krw_amount: null, paid_from_pool: 0 };
    expect(fx).toEqual(
      [
        [null, null, null, null],
        ['JPY', 1000, 0, 9_123_400],
        ['USD', 100_000, 2, 1_385_123_456],
        ['VND', 20, 0, 50_000],
      ].map(([currency, original_amount, original_minor_digits, fx_rate_snapshot]) => ({
        currency,
        original_amount,
        original_minor_digits,
        fx_rate_snapshot,
        ...rest,
      })),
    );

    // 나머지 마이그레이션까지 적용하면 옮긴 방을 API 로 읽고 이어서 쓸 수 있다.
    await migrate(h.db, 3);
    const headers = { 'X-Invite-Key': inviteKey };
    const view = await send(h.env, 'GET', `/api/rooms/${roomId}`, { headers });
    expect(view.status).toBe(200);
    expect(view.body.expenses).toHaveLength(4);
    expect(view.body.members[0]).toMatchObject({ default_weight: 10, has_kakaopay: false });
    const removed = await send(h.env, 'DELETE', `/api/rooms/${roomId}/expenses/${E1}`, {
      headers: { ...headers, 'X-Op-Id': newId('op'), 'X-Base-Version': '3' },
    });
    expect(removed.status).toBe(200);
    expect((await rows('SELECT * FROM expense_shares')).length).toBe(4);
  });

  it('방을 지우면 새 테이블의 하위 데이터도 함께 지워진다', async () => {
    const { roomId } = await seedPhase1();
    await migrate(h.db, 2, 2);
    await h.db
      .prepare("INSERT INTO audit_logs VALUES (?, 1, 'expense.create', 'x', 'invite', 1)")
      .bind(roomId)
      .run();
    await h.db.prepare('DELETE FROM rooms WHERE room_id = ?').bind(roomId).run();
    for (const table of ['members', 'expenses', 'expense_shares', 'transfers', 'audit_logs']) {
      expect(await rows(`SELECT * FROM ${table}`), table).toEqual([]);
    }
  });
});

describe('0003_expense_approval 마이그레이션', () => {
  it('기존 방은 승인 꺼짐, 기존 지출은 모두 승인됨이 되고 다른 값은 그대로다', async () => {
    await seedPhase1();
    await migrate(h.db, 2, 2);
    const read = async (): Promise<Record<string, unknown>[][]> => [
      await rows('SELECT * FROM rooms'),
      await rows('SELECT * FROM expenses ORDER BY expense_id'),
      await rows('SELECT * FROM expense_shares ORDER BY expense_id, member_id'),
    ];
    const [rooms = [], expenses = [], shares = []] = await read();
    expect(expenses).toHaveLength(4);
    await migrate(h.db, 3, 3);

    expect(await read()).toEqual([
      rooms.map((row) => ({ ...row, require_expense_approval: 0 })),
      expenses.map((row) => ({ ...row, approval_status: 'approved' })),
      shares,
    ]);
    await expect(
      h.db.prepare('UPDATE rooms SET require_expense_approval = 2').run(),
    ).rejects.toThrow();
    await expect(
      h.db.prepare("UPDATE expenses SET approval_status = 'rejected'").run(),
    ).rejects.toThrow();
  });
});

describe('0005_recovery_people 마이그레이션', () => {
  it('기존 계정과 지출은 그대로이고 새 컬럼만 비어 있다', async () => {
    await seedPhase1();
    await migrate(h.db, 2, 4);
    await h.db
      .prepare("INSERT INTO users VALUES (?, 'old_name', 'salt', 25000, ?, 'key', 1)")
      .bind(newId('user'), 'f'.repeat(64))
      .run();
    const users = await rows('SELECT * FROM users');
    const expenses = await rows('SELECT * FROM expenses ORDER BY expense_id');
    expect(expenses).toHaveLength(4);
    await migrate(h.db, 5, 5);

    expect(await rows('SELECT * FROM users')).toEqual(
      users.map((row) => ({ ...row, recovery_code_hash: null, recovery_data_key: null })),
    );
    expect(await rows('SELECT * FROM expenses ORDER BY expense_id')).toEqual(
      expenses.map((row) => ({ ...row, author_key_hash: null })),
    );
    expect(await rows('SELECT * FROM user_people')).toEqual([]);
    // 원문이 실수로 들어가지 않게 해시 길이를 DB 가 지킨다.
    await expect(
      h.db.prepare("UPDATE users SET recovery_code_hash = 'ABCDE'").run(),
    ).rejects.toThrow();
  });
});

describe('0007_expense_payers 마이그레이션', () => {
  it('기존 지출은 그대로 두고 빈 표만 만든다. 표가 금액과 참조를 지킨다', async () => {
    const { roomId } = await seedPhase1();
    await migrate(h.db, 2, 6);
    const read = async (): Promise<Record<string, unknown>[][]> => [
      await rows('SELECT * FROM rooms'),
      await rows('SELECT * FROM expenses ORDER BY expense_id'),
      await rows('SELECT * FROM expense_shares ORDER BY expense_id, member_id'),
    ];
    const before = await read();
    await migrate(h.db, 7, 7);
    expect(await read()).toEqual(before);
    expect(await rows('SELECT * FROM expense_payers')).toEqual([]);

    const [member] = await rows('SELECT member_id FROM members WHERE is_host = 1');
    const insert = (room: string, expense: string, id: unknown, amount: number) =>
      h.db
        .prepare('INSERT INTO expense_payers VALUES (?, ?, ?, ?)')
        .bind(room, expense, id, amount)
        .run();
    const id = member?.member_id;
    await expect(insert(roomId, E1, id, 0)).rejects.toThrow(/CHECK/);
    await expect(insert(roomId, E1, id, 1_000_000_000_001)).rejects.toThrow(/CHECK/);
    await expect(insert(roomId, E1, newId('m'), 1)).rejects.toThrow(/FOREIGN KEY/);
    await expect(insert(newId('room'), E1, id, 1)).rejects.toThrow(/FOREIGN KEY/);
    await insert(roomId, E1, id, -500);
    await expect(insert(roomId, E1, id, 1)).rejects.toThrow(/UNIQUE/);
    await h.db.prepare('DELETE FROM expenses WHERE expense_id = ?').bind(E1).run();
    expect(await rows('SELECT * FROM expense_payers')).toEqual([]);
  });
});

describe('0008_member_account_requests 마이그레이션', () => {
  it('기존 행은 그대로 두고 빈 표만 만든다', async () => {
    await seedPhase1();
    await migrate(h.db, 2, 7);
    const read = async (): Promise<Record<string, unknown>[][]> => [
      await rows('SELECT * FROM rooms'),
      await rows('SELECT * FROM members ORDER BY member_id'),
      await rows('SELECT * FROM expenses ORDER BY expense_id'),
    ];
    const before = await read();
    await migrate(h.db, 8, 8);
    expect(await read()).toEqual(before);
    expect(await rows('SELECT * FROM member_account_requests')).toEqual([]);
  });
});

describe('0009_push_subscriptions 마이그레이션', () => {
  it('기존 행은 그대로 두고 빈 표만 만든다', async () => {
    await seedPhase1();
    await migrate(h.db, 2, 8);
    const read = async (): Promise<Record<string, unknown>[][]> => [
      await rows('SELECT * FROM rooms'),
      await rows('SELECT * FROM members ORDER BY member_id'),
      await rows('SELECT * FROM expenses ORDER BY expense_id'),
    ];
    const before = await read();
    await migrate(h.db, 9, 9);
    expect(await read()).toEqual(before);
    expect(await rows('SELECT * FROM push_subscriptions')).toEqual([]);
  });
});

describe('0010_write_ops_room_scope 마이그레이션', () => {
  const HASH = 'f'.repeat(64);
  const op = (roomId: string, entity: string, base: number, hash = HASH): D1PreparedStatement =>
    h.db
      .prepare('INSERT INTO write_ops VALUES (?, ?, ?, ?, ?, 1, 5)')
      .bind(newId('op'), roomId, entity, base, hash);
  const indexes = async (): Promise<unknown[]> =>
    (
      await rows(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND tbl_name = 'write_ops' AND sql IS NOT NULL ORDER BY name`,
      )
    ).map(({ name }) => name);

  it('한 행도 잃지 않고 옮기고, 계좌 요청에만 종류를 붙인다', async () => {
    const { roomId } = await seedPhase1();
    await migrate(h.db, 2, 9);
    const requestId = newId('request');
    await h.db.batch([
      op(roomId, roomId, 0),
      op(roomId, roomId, 1),
      op(roomId, E1, 0),
      op(roomId, requestId, 0),
      op(roomId, requestId, 1),
      op(roomId, `ocr:${HASH}`, 1, 'receipt-ocr'),
      ...[
        ['room.update', roomId],
        ['expense.create', E1],
        ['account_request.create', requestId],
        ['account_request.cancel', requestId],
      ].map(([action, entity], index) =>
        h.db
          .prepare("INSERT INTO audit_logs VALUES (?, ?, ?, ?, 'host', 5)")
          .bind(roomId, index + 2, action, entity),
      ),
    ]);
    const before = await rows('SELECT * FROM write_ops ORDER BY op_id');
    expect(before).toHaveLength(6);
    await migrate(h.db, 10, 10);

    expect(await rows('SELECT * FROM write_ops ORDER BY op_id')).toEqual(
      before.map((row) =>
        row.entity_id === requestId ? { ...row, entity_id: `account_request:${requestId}` } : row,
      ),
    );
    expect(await rows('PRAGMA foreign_key_check')).toEqual([]);
    expect(await rows("SELECT name FROM sqlite_master WHERE name LIKE '%_v2'")).toEqual([]);
    expect(await indexes()).toEqual(['idx_write_ops_ocr', 'idx_write_ops_room']);

    // 방 안에서만 고유하고, 쓴 계좌 요청 ID 는 여전히 다시 쓸 수 없다.
    const other = newId('room');
    await h.db.batch([
      h.db.prepare('PRAGMA defer_foreign_keys = ON'),
      h.db
        .prepare(
          `INSERT INTO rooms (room_id, title, mode, host_member_id, invite_key_hash, host_key_hash,
             created_at, updated_at, expires_at) VALUES (?1, '다른 방', 'trip', ?2, ?3, ?3, 1, 1, 9)`,
        )
        .bind(other, `${other}-m`, HASH),
      h.db
        .prepare(
          "INSERT INTO members (member_id, room_id, name, is_host, sort_order, created_at) VALUES (?, ?, '가', 1, 0, 1)",
        )
        .bind(`${other}-m`, other),
      op(other, roomId, 1),
    ]);
    await expect(op(roomId, roomId, 1).run()).rejects.toThrow(/UNIQUE/);
    await expect(op(roomId, `account_request:${requestId}`, 0).run()).rejects.toThrow(/UNIQUE/);
    await h.db.prepare('DELETE FROM rooms WHERE room_id = ?').bind(roomId).run();
    expect(await rows('SELECT room_id FROM write_ops')).toEqual([{ room_id: other }]);
  });

  it('접속 주소의 인식 횟수는 표 전체를 훑지 않고 센다', async () => {
    await migrate(h.db, 2);
    const [plan] = await rows(
      `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM write_ops
       WHERE request_hash = 'receipt-ocr' AND entity_id = 'ocr:x' AND created_at > 0`,
    );
    expect(plan?.detail).toMatch(/^SEARCH .*idx_write_ops_ocr/);
  });
});
