/**
 * 관리자 화면의 모든 DB 조회. SELECT 만 쓴다(문장의 앞부분은 타입으로 막는다).
 * 계좌, 카카오페이 링크, 암호문, 키와 해시 컬럼은 읽지 않는다. scripts/check_infra.py 가 이 폴더를 검사한다.
 */

export const ACCOUNTS_PER_PAGE = 50;
export const ROOMS_PER_PAGE = 30;
const RECENT_ROOMS = 3;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

type SelectSql = `SELECT ${string}`;

async function select<T>(db: D1Database, sql: SelectSql, ...values: unknown[]): Promise<T[]> {
  const { results } = await db
    .prepare(sql)
    .bind(...values)
    .all<T>();
  return results;
}

async function selectOne<T>(db: D1Database, sql: SelectSql, ...values: unknown[]): Promise<T> {
  const [row] = await select<T>(db, sql, ...values);
  if (row === undefined) throw new Error('NO_ROW');
  return row;
}

export interface Page<T> {
  readonly items: T[];
  readonly total: number;
  readonly page: number;
  readonly pages: number;
}

/** 범위를 넘은 쪽 번호는 마지막 쪽으로 본다. */
function paginate(total: number, requested: number, size: number): { page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(total / size));
  return { page: Math.min(Math.max(1, requested), pages), pages };
}

// ─── 운영 현황 ───────────────────────────────────────────────

export interface RoomTotals {
  readonly total: number;
  readonly active: number;
  readonly locked: number;
  readonly expiring: number;
  readonly expired: number;
  readonly created: number;
  readonly touched: number;
  readonly oldest_expired_at: number | null;
}

const TABLES = [
  'users',
  'user_sessions',
  'user_rooms',
  'members',
  'expenses',
  'transfers',
  'ocr_calls',
  'audit_logs',
  'write_ops',
] as const;

export type TableCounts = Record<(typeof TABLES)[number], number>;

export interface PurgeStatus {
  readonly last_started_at: number | null;
  readonly last_success_at: number | null;
  readonly last_deleted_rooms: number;
  readonly last_deleted_rows: number;
  readonly last_error_code: string | null;
}

export interface Overview {
  readonly rooms: RoomTotals;
  readonly tables: TableCounts;
  readonly purge: PurgeStatus | null;
  /** 만료됐지만 아직 지우지 않은 방 가운데 가장 오래된 것이 기다린 시간. */
  readonly oldestWaitingHours: number | null;
}

export async function loadOverview(db: D1Database, now: number): Promise<Overview> {
  const counts = TABLES.map((table) => `(SELECT COUNT(*) FROM ${table}) AS ${table}`).join(', ');
  const [rooms, tables, purge] = await Promise.all([
    // 기준은 scripts/admin-stats.sql 과 같다.
    selectOne<RoomTotals>(
      db,
      `SELECT COUNT(*) AS total,
         COALESCE(SUM(expires_at > ?1 AND is_locked = 0), 0) AS active,
         COALESCE(SUM(expires_at > ?1 AND is_locked = 1), 0) AS locked,
         COALESCE(SUM(expires_at > ?1 AND expires_at <= ?2), 0) AS expiring,
         COALESCE(SUM(expires_at <= ?1), 0) AS expired,
         COALESCE(SUM(created_at > ?3), 0) AS created,
         COALESCE(SUM(updated_at > ?3), 0) AS touched,
         MIN(CASE WHEN expires_at <= ?1 THEN expires_at END) AS oldest_expired_at
       FROM rooms`,
      now,
      now + 7 * DAY_MS,
      now - DAY_MS,
    ),
    selectOne<TableCounts>(db, `SELECT ${counts}`),
    select<PurgeStatus>(
      db,
      `SELECT last_started_at, last_success_at, last_deleted_rooms, last_deleted_rows, last_error_code
       FROM system_meta WHERE key = 'purge'`,
    ),
  ]);
  const oldest = rooms.oldest_expired_at;
  return {
    rooms,
    tables,
    purge: purge[0] ?? null,
    oldestWaitingHours: oldest === null ? null : (now - oldest) / HOUR_MS,
  };
}

// ─── 참여자 ─────────────────────────────────────────────────

export interface Member {
  readonly name: string;
  readonly is_host: number;
}

/** 방마다 지금 참여 중인 사람. 총무가 맨 앞이다. */
async function membersOf(
  db: D1Database,
  roomIds: readonly string[],
): Promise<Map<string, Member[]>> {
  const rows = await select<Member & { room_id: string }>(
    db,
    `SELECT room_id, name, is_host FROM members
     WHERE room_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
     ORDER BY room_id, is_host DESC, sort_order, member_id`,
    JSON.stringify([...new Set(roomIds)]),
  );
  return Map.groupBy(rows, (row) => row.room_id);
}

// ─── 계정 ───────────────────────────────────────────────────

export interface RecentRoom {
  readonly room_id: string;
  readonly title: string;
  readonly members: readonly Member[];
}

export interface Account {
  readonly username: string;
  readonly created_at: number;
  readonly room_count: number;
  readonly session_count: number;
  readonly rooms: readonly RecentRoom[];
}

export async function loadAccounts(
  db: D1Database,
  now: number,
  query: string,
  requested: number,
): Promise<Page<Account>> {
  // LIKE 는 와일드카드와 패턴 길이 제한이 있어 instr 로 찾는다. 빈 검색어는 모두와 맞는다.
  const { total } = await selectOne<{ total: number }>(
    db,
    'SELECT COUNT(*) AS total FROM users WHERE instr(username, lower(?)) > 0',
    query,
  );
  const { page, pages } = paginate(total, requested, ACCOUNTS_PER_PAGE);
  const users = await select<Omit<Account, 'rooms'> & { user_id: string }>(
    db,
    `SELECT u.user_id, u.username, u.created_at,
       (SELECT COUNT(*) FROM user_rooms r WHERE r.user_id = u.user_id) AS room_count,
       (SELECT COUNT(*) FROM user_sessions s
        WHERE s.user_id = u.user_id AND s.expires_at > ?) AS session_count
     FROM users u WHERE instr(u.username, lower(?)) > 0
     ORDER BY u.created_at DESC, u.user_id LIMIT ? OFFSET ?`,
    now,
    query,
    ACCOUNTS_PER_PAGE,
    (page - 1) * ACCOUNTS_PER_PAGE,
  );
  const recent = await select<{ user_id: string; room_id: string; title: string }>(
    db,
    `SELECT v.user_id, v.room_id, r.title
     FROM (
       SELECT user_id, room_id,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY visited_at DESC, room_id) AS position
       FROM user_rooms WHERE user_id IN (SELECT value FROM json_each(?))
     ) v JOIN rooms r ON r.room_id = v.room_id
     WHERE v.position <= ? ORDER BY v.user_id, v.position`,
    JSON.stringify(users.map((user) => user.user_id)),
    RECENT_ROOMS,
  );
  const members = await membersOf(
    db,
    recent.map((room) => room.room_id),
  );
  const rooms = Map.groupBy(recent, (room) => room.user_id);
  return {
    items: users.map(({ user_id: userId, ...user }) => ({
      ...user,
      rooms: (rooms.get(userId) ?? []).map(({ room_id: roomId, title }) => ({
        room_id: roomId,
        title,
        members: members.get(roomId) ?? [],
      })),
    })),
    total,
    page,
    pages,
  };
}

// ─── 방 ─────────────────────────────────────────────────────

export interface Room {
  readonly room_id: string;
  readonly title: string;
  readonly mode: 'quick' | 'trip';
  readonly is_locked: number;
  readonly created_at: number;
  readonly updated_at: number;
  readonly expires_at: number;
  readonly expense_count: number;
  readonly members: readonly Member[];
}

const ROOM_MATCH = `(instr(lower(r.title), lower(?1)) > 0 OR instr(lower(r.room_id), lower(?1)) > 0
  OR EXISTS (SELECT 1 FROM members m WHERE m.room_id = r.room_id AND m.deleted_at IS NULL
    AND instr(lower(m.name), lower(?1)) > 0))`;

export async function loadRooms(
  db: D1Database,
  query: string,
  requested: number,
): Promise<Page<Room>> {
  const { total } = await selectOne<{ total: number }>(
    db,
    `SELECT COUNT(*) AS total FROM rooms r WHERE ${ROOM_MATCH}`,
    query,
  );
  const { page, pages } = paginate(total, requested, ROOMS_PER_PAGE);
  const rooms = await select<Omit<Room, 'members'>>(
    db,
    `SELECT r.room_id, r.title, r.mode, r.is_locked, r.created_at, r.updated_at, r.expires_at,
       (SELECT COUNT(*) FROM expenses e WHERE e.room_id = r.room_id) AS expense_count
     FROM rooms r WHERE ${ROOM_MATCH}
     ORDER BY r.created_at DESC, r.room_id LIMIT ?2 OFFSET ?3`,
    query,
    ROOMS_PER_PAGE,
    (page - 1) * ROOMS_PER_PAGE,
  );
  const members = await membersOf(
    db,
    rooms.map((room) => room.room_id),
  );
  return {
    items: rooms.map((room) => ({ ...room, members: members.get(room.room_id) ?? [] })),
    total,
    page,
    pages,
  };
}
