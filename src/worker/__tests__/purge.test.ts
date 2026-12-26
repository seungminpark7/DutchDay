import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import worker from '../index';
import {
  PURGE_GRACE_MS,
  PURGE_LEASE_MS,
  PURGE_MIN_BATCH,
  PURGE_ROW_BUDGET,
  purgeExpired,
} from '../purge';
import { createHarness, FAKE_ACCOUNT, newId, RoomClient } from './harness';
import type { Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());
// 임대 잠금과 만료 방은 DB 전역이라 테스트마다 비운다.
beforeEach(async () => {
  await h.db.batch([
    h.db.prepare('DELETE FROM rooms'),
    h.db.prepare('DELETE FROM users'),
    h.db.prepare('DELETE FROM login_attempts'),
    h.db.prepare('DELETE FROM ocr_calls'),
    h.db.prepare("UPDATE system_meta SET lease_until = 0 WHERE key = 'purge'"),
  ]);
});

const CHILD_TABLES = [
  'members',
  'expenses',
  'expense_shares',
  'expense_payers',
  'transfers',
  'member_account_requests',
  'push_subscriptions',
  'user_rooms',
  'settlement_snapshots',
  'audit_logs',
  'write_ops',
];

async function count(table: string): Promise<number> {
  return (await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>('n')) ?? 0;
}

async function totalRows(): Promise<number> {
  let total = await count('rooms');
  for (const table of CHILD_TABLES) total += await count(table);
  return total;
}

async function expire(client: RoomClient, at: number): Promise<void> {
  await h.db
    .prepare('UPDATE rooms SET expires_at = ? WHERE room_id = ?')
    .bind(at, client.roomId)
    .run();
}

/** 지출 expenses 건 × 멤버 전원 분담과 op 기록 ops 건을 SQL 로 직접 채운다. */
async function fill(client: RoomClient, expenses: number, ops: number): Promise<void> {
  const series = (n: number): string =>
    `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n})`;
  const { roomId } = client;
  await h.db.batch([
    h.db
      .prepare(
        `${series(expenses)} INSERT INTO expenses (expense_id, room_id, payer_id, amount_krw,
           split_type, expense_date, created_at, updated_at)
         SELECT ?1 || '-e' || i, ?1, ?2, 1000, 'equal', '2026-12-22', 1, 1 FROM s`,
      )
      .bind(roomId, client.members[0]),
    h.db
      .prepare(
        `INSERT INTO expense_shares (room_id, expense_id, member_id, amount_krw)
         SELECT e.room_id, e.expense_id, m.member_id, 100
         FROM expenses e JOIN members m ON m.room_id = e.room_id WHERE e.room_id = ?`,
      )
      .bind(roomId),
    h.db
      .prepare(
        `INSERT INTO expense_payers (room_id, expense_id, member_id, amount_krw)
         SELECT e.room_id, e.expense_id, m.member_id, 100
         FROM expenses e JOIN members m ON m.room_id = e.room_id
         WHERE e.room_id = ? AND e.expense_id LIKE '%00'`,
      )
      .bind(roomId),
    h.db
      .prepare(
        `INSERT INTO member_account_requests (request_id, room_id, member_id, kakaopay_link,
           author_key_hash, created_at)
         SELECT member_id || '-q', room_id, member_id, 'https://qr.kakaopay.com/TestLink0000', ?, 1
         FROM members WHERE room_id = ?`,
      )
      .bind('a'.repeat(64), roomId),
    h.db
      .prepare(
        `INSERT INTO push_subscriptions (subscription_id, room_id, endpoint, p256dh, auth,
           created_at, updated_at)
         SELECT member_id || '-p', room_id, 'https://push.example.com/' || member_id, 'k', 'a', 1, 1
         FROM members WHERE room_id = ? LIMIT 5`,
      )
      .bind(roomId),
    h.db
      .prepare(
        `${series(ops)} INSERT INTO write_ops (op_id, room_id, entity_id, base_version,
           request_hash, guard, created_at)
         SELECT ?1 || '-o' || i, ?1, ?1 || '-x' || i, 0, 'h', 1, 1 FROM s`,
      )
      .bind(roomId),
  ]);
}

it('만료된 방만 하위 데이터까지 지우고 살아 있는 방은 그대로 둔다', async () => {
  const now = Date.now();
  const expired = await RoomClient.create(h.env);
  await expired.addExpense(0, 30_000);
  expect((await expired.requestAccount(1)).status).toBe(201);
  await expired.lock();
  await expired.addTransfer(expired.members[1] as string, expired.members[0] as string, 10_000);
  const alive = await RoomClient.create(h.env);
  await alive.addExpense(0, 30_000);
  expect((await alive.requestAccount(1)).status).toBe(201);
  const before = await alive.view();
  await expire(expired, now - PURGE_GRACE_MS);

  for (const { roomId } of [expired, alive]) {
    await h.db
      .prepare(
        "INSERT INTO push_subscriptions VALUES (?, ?, 'https://push.example.com/a', 'k', 'a', 1, 1)",
      )
      .bind(newId('p'), roomId)
      .run();
  }

  const expected = await totalRows();
  const result = await purgeExpired(h.db, now);
  expect(result).toMatchObject({ acquired: true, deletedRooms: 1 });
  expect(expected - (await totalRows())).toBe(result.deletedRows);
  expect(await alive.view()).toEqual(before);
  expect(before.account_requests).toHaveLength(0); // 보낸 기기가 아니면 보이지 않는다
  expect(await count('member_account_requests')).toBe(1);
  expect(await count('push_subscriptions')).toBe(1);
  expect(await count('rooms')).toBe(1);
});

it('방금 만료된 방은 유예 시간이 지난 뒤에 지운다', async () => {
  const now = Date.now();
  const client = await RoomClient.create(h.env);
  await expire(client, now - PURGE_GRACE_MS + 1);
  expect((await purgeExpired(h.db, now)).deletedRooms).toBe(0);
});

it('60초 임대 잠금: 동시·연속 실행은 하나만 진행하고 만료 뒤 다시 얻는다', async () => {
  const now = Date.now();
  const results = await Promise.all([1, 2, 3].map(() => purgeExpired(h.db, now)));
  expect(results.filter((result) => result.acquired)).toHaveLength(1);
  expect((await purgeExpired(h.db, now + PURGE_LEASE_MS - 1)).acquired).toBe(false);
  expect((await purgeExpired(h.db, now + PURGE_LEASE_MS)).acquired).toBe(true);
});

it('여러 방을 합쳐 5,000행을 넘지 않고 오래된 방부터 지운다', async () => {
  const now = Date.now();
  const rooms: RoomClient[] = [];
  for (let index = 0; index < 3; index += 1) {
    const client = await RoomClient.create(h.env, 10);
    await fill(client, 200, 200); // 방마다 약 2,400행
    await expire(client, 1000 + index);
    rooms.push(client);
  }
  const before = await totalRows();
  const first = await purgeExpired(h.db, now);
  expect(first.deletedRooms).toBe(2);
  expect(before - (await totalRows())).toBe(first.deletedRows);
  expect(first.deletedRows).toBeLessThanOrEqual(PURGE_ROW_BUDGET);
  const left = await h.db.prepare('SELECT room_id FROM rooms').all();
  expect(left.results).toEqual([{ room_id: rooms[2]?.roomId }]);

  expect((await purgeExpired(h.db, now + PURGE_LEASE_MS)).deletedRooms).toBe(1);
  expect(await totalRows()).toBe(0);
});

it('예산보다 큰 방도 회당 5,000행씩 줄어 결국 지워진다', async () => {
  let now = Date.now();
  const client = await RoomClient.create(h.env, 10);
  await client.lock();
  await client.unlock();
  await client.lock();
  await fill(client, 500, 6000); // 약 11,500행
  await expire(client, 1);
  for (let run = 0; run < 2; run += 1) {
    const before = await totalRows();
    const result = await purgeExpired(h.db, now);
    expect(result).toMatchObject({ deletedRooms: 0, deletedRows: PURGE_ROW_BUDGET });
    expect(before - (await totalRows())).toBe(PURGE_ROW_BUDGET);
    expect(result.rowsWritten).toBeLessThanOrEqual(30_000);
    now += PURGE_LEASE_MS;
  }
  expect((await purgeExpired(h.db, now)).deletedRooms).toBe(1);
  expect(await totalRows()).toBe(0);
});

/** 계정 n 개. 방을 주면 모두 그 방을 목록에 담고, 끝난 세션도 하나씩 갖는다. */
async function fillUsers(n: number, client?: RoomClient): Promise<void> {
  const statements = [
    h.db
      .prepare(
        `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
         INSERT INTO users (user_id, username, password_salt, password_iterations,
           password_verifier, data_key, created_at)
         SELECT 'u' || i, 'user_' || i, 's', 1000, printf('%064d', i), 'k', 1 FROM s`,
      )
      .bind(n),
    h.db.prepare(
      `INSERT INTO user_sessions SELECT password_verifier, user_id, 'k', 1, rowid FROM (
         SELECT password_verifier, user_id, ROW_NUMBER() OVER () AS rowid FROM users)`,
    ),
  ];
  if (client) {
    statements.push(
      h.db
        .prepare("INSERT INTO user_rooms SELECT user_id, ?, 'sealed', 1 FROM users")
        .bind(client.roomId),
    );
  }
  await h.db.batch(statements);
}

it('계정이 담아 둔 행이 예산보다 많은 방에서 멈추지 않고 뒤의 만료 방까지 지운다', async () => {
  let now = Date.now();
  const popular = await RoomClient.create(h.env);
  await fillUsers(PURGE_ROW_BUDGET + 300, popular);
  await expire(popular, 1);
  const waiting = await RoomClient.create(h.env);
  expect((await waiting.setAccount(1, FAKE_ACCOUNT)).status).toBe(200);
  expect((await waiting.requestAccount(2)).status).toBe(201);
  await expire(waiting, 2);

  const before = await totalRows();
  const first = await purgeExpired(h.db, now);
  expect(first).toMatchObject({ deletedRooms: 0, deletedRows: PURGE_ROW_BUDGET });
  expect(before - (await totalRows())).toBe(PURGE_ROW_BUDGET);
  now += PURGE_LEASE_MS;
  expect((await purgeExpired(h.db, now)).deletedRooms).toBe(2);
  expect(await totalRows()).toBe(0);
  // 계정 자체는 방과 상관없이 남는다.
  expect(await count('users')).toBe(PURGE_ROW_BUDGET + 300);
});

it('나눠 지울 때 방에 딸린 모든 테이블을 비운다(멤버와 유효 스냅샷은 방과 함께)', async () => {
  const { results } = await h.db
    .prepare(
      `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND m.name <> 'rooms' AND c.name = 'room_id' ORDER BY m.name`,
    )
    .all();
  expect(results.map(({ name }) => name)).toEqual([...CHILD_TABLES].sort());

  const client = await RoomClient.create(h.env, 10);
  await client.addTransfer(client.members[1] as string, client.members[0] as string, 1_000);
  await client.lock();
  await fillUsers(20, client);
  await fill(client, 10, PURGE_ROW_BUDGET);
  await expire(client, 1);
  // op 기록이 가장 많아 예산이 거기서 끝난다. 두 번째 실행 전에는 방이 남아 있다.
  await purgeExpired(h.db, Date.now());
  for (const table of ['expenses', 'expense_shares', 'transfers', 'user_rooms', 'audit_logs']) {
    expect(await count(table), table).toBe(0);
  }
  expect(await count('rooms')).toBe(1);
});

const HOUR_MS = 60 * 60 * 1000;
async function fillAttemptsAndOcr(n: number, now: number): Promise<void> {
  const series = 'WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?1)';
  await h.db.batch([
    h.db.prepare(`${series} INSERT INTO login_attempts SELECT 'a' || i, 1, i FROM s`).bind(n),
    h.db
      .prepare(`${series} INSERT INTO ocr_calls SELECT 'o' || i, 'ocr:x', ?2 + i FROM s`)
      .bind(n, now - 48 * HOUR_MS),
  ]);
}

it('방을 지우고 남은 예산만큼 세션·로그인 시도·인식 기록을 한 번에 지운다', async () => {
  const now = Date.now();
  await fillUsers(1_000);
  await fillAttemptsAndOcr(1_500, now);
  await h.db
    .prepare("INSERT INTO login_attempts VALUES ('live', 1, ?)")
    .bind(now + 1)
    .run();
  const { rowsWritten } = await purgeExpired(h.db, now);
  expect(await count('user_sessions')).toBe(0);
  expect(await count('login_attempts')).toBe(1);
  expect(await count('ocr_calls')).toBe(0);
  expect(rowsWritten).toBeLessThanOrEqual(30_000);
});

it('합계가 남은 예산을 넘으면 나눠 지우고, 방이 예산을 다 써도 표마다 조금씩은 지운다', async () => {
  const now = Date.now();
  await fillAttemptsAndOcr(4_000, now);
  await purgeExpired(h.db, now);
  expect(await count('login_attempts')).toBe(0);
  expect(await count('ocr_calls')).toBe(4_000 - (PURGE_ROW_BUDGET - 4_000));

  const client = await RoomClient.create(h.env);
  await fill(client, 1, PURGE_ROW_BUDGET);
  await expire(client, 1);
  const { deletedRows } = await purgeExpired(h.db, now + PURGE_LEASE_MS);
  expect(deletedRows).toBe(PURGE_ROW_BUDGET);
  expect(await count('ocr_calls')).toBe(3_000 - PURGE_MIN_BATCH);
});

it.each([
  ['분담 행 위주', 490, 0],
  ['op 기록 위주', 1, 4900],
])('회당 쓰기 행이 하루 예산 30,000 이내다: %s', async (_, expenses, ops) => {
  const client = await RoomClient.create(h.env, 9);
  await fill(client, expenses, ops);
  await expire(client, 1);
  const { deletedRows, rowsWritten } = await purgeExpired(h.db, Date.now());
  expect(deletedRows).toBeGreaterThan(4800);
  expect(rowsWritten).toBeGreaterThan(0);
  expect(rowsWritten).toBeLessThanOrEqual(30_000);
});

it('하루가 지난 방 없는 영수증 인식 기록을 지운다', async () => {
  const now = Date.now() + 10 * 24 * 60 * 60 * 1000;
  await h.db.exec('DELETE FROM ocr_calls');
  await h.db.exec("UPDATE system_meta SET lease_until = 0 WHERE key = 'purge'");
  await h.db
    .prepare('INSERT INTO ocr_calls (call_id, client_key, created_at) VALUES (?, ?, ?), (?, ?, ?)')
    .bind('old', 'ocr:a', now - 24 * 60 * 60 * 1000, 'new', 'ocr:a', now - 60_000)
    .run();
  await purgeExpired(h.db, now);
  const { results } = await h.db.prepare('SELECT call_id FROM ocr_calls').all();
  expect(results).toEqual([{ call_id: 'new' }]);
});

it('scheduled 핸들러가 정리를 실행하고, 실패는 코드만 남긴다', async () => {
  const client = await RoomClient.create(h.env);
  await expire(client, 1);
  const controller = {} as ScheduledController;
  await worker.scheduled(controller, h.env);
  expect(await count('rooms')).toBe(0);
  const meta = (): Promise<Record<string, unknown> | null> =>
    h.db.prepare('SELECT * FROM system_meta').first();
  expect(await meta()).toMatchObject({
    key: 'purge',
    last_deleted_rooms: 1,
    last_error_code: null,
  });

  // 후보 조회가 실패하도록 테이블 이름을 바꾼다. 스키마가 망가지므로 이 테스트가 마지막이어야 한다.
  await h.db.prepare('UPDATE system_meta SET lease_until = 0').run();
  await h.db.prepare(`ALTER TABLE transfers RENAME TO ${'t' + newId().slice(0, 6)}`).run();
  await expect(worker.scheduled(controller, h.env)).rejects.toThrow();
  expect((await meta())?.last_error_code).toMatch(/^[A-Z_]+$|^Error$/);
});
