import { getPlatformProxy } from 'wrangler';
import { migrate } from '../../../src/worker/__tests__/harness';
import type { Env } from '../env';
import worker from '../index';

export const ADMIN = 'owner@example.com';
export const AUD = 'test-aud-tag';
export const TEAM = 'dutchday-test.cloudflareaccess.com';

/** 민감 컬럼에 넣는 값. 응답 어디에도 나오면 안 된다. 계좌번호는 숫자를 모두 0 으로 쓴다. */
export const SECRETS = {
  account: '000-0000-0000-00',
  holder: '비밀예금주',
  bank: '비밀은행',
  kakaopay: 'https://qr.kakaopay.com/secret-link',
  sealed: 'sealed-secret-value',
  dataKey: 'data-key-secret-value',
  salt: 'salt-secret-value',
  recoveryKey: 'recovery-key-secret-value',
  verifier: 'a1'.repeat(32),
  token: 'b2',
  invite: 'c3'.repeat(32),
  host: 'd4'.repeat(32),
  recovery: 'e5'.repeat(32),
  author: 'f6'.repeat(32),
} as const;

export interface AdminHarness {
  readonly db: D1Database;
  /** 지금까지 실행한 SQL. */
  readonly statements: string[];
  readonly env: Env;
  dispose(): Promise<void>;
}

/** admin/wrangler.toml 의 DB 바인딩을 메모리 D1 로 띄우고, Worker 가 실행하는 SQL 을 기록한다. */
export async function createAdminHarness(): Promise<AdminHarness> {
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: 'admin/wrangler.toml',
    persist: false,
    remoteBindings: false,
    envFiles: [],
  });
  const db = proxy.env.DB;
  await migrate(db);
  const statements: string[] = [];
  const recorded = {
    prepare(sql: string) {
      statements.push(sql);
      return db.prepare(sql);
    },
  } as D1Database;
  return {
    db,
    statements,
    env: { DB: recorded, ADMIN_ALLOWED_EMAIL: ADMIN },
    dispose: () => proxy.dispose(),
  };
}

export const accessOf = (email: string | undefined, aud = AUD): CloudflareAccessContext => ({
  aud,
  getIdentity: () => Promise.resolve(email === undefined ? undefined : { email }),
});

export async function open(
  env: Env,
  path = '/',
  {
    access,
    method = 'GET',
    headers = {},
  }: {
    access?: CloudflareAccessContext;
    method?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; headers: Headers; body: string }> {
  const request = new Request(`https://dutchday-admin.test${path}`, { method, headers });
  const context = { access } as unknown as ExecutionContext;
  const response = await worker.fetch(
    request as unknown as Parameters<typeof worker.fetch>[0],
    env,
    context,
  );
  return { status: response.status, headers: response.headers, body: await response.text() };
}

export interface RoomSeed {
  readonly id: string;
  readonly title?: string;
  readonly mode?: 'quick' | 'trip';
  /** 첫 번째가 총무. */
  readonly names?: readonly string[];
  readonly removed?: readonly string[];
  readonly expenses?: number;
  readonly locked?: boolean;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export async function seedRoom(db: D1Database, seed: RoomSeed): Promise<void> {
  const { id, title = '방', mode = 'trip', names = ['총무'], removed = [], locked = false } = seed;
  const members = [...names, ...removed];
  await db.batch([
    db
      .prepare(
        `INSERT INTO rooms (room_id, title, mode, invite_key_hash, host_key_hash, host_member_id,
           is_locked, locked_at, active_snapshot_id, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        title,
        mode,
        SECRETS.invite,
        SECRETS.host,
        `${id}-m0`,
        locked ? 1 : 0,
        locked ? seed.createdAt : null,
        locked ? `${id}-snapshot` : null,
        seed.createdAt,
        seed.createdAt,
        seed.expiresAt,
      ),
    ...members.map((name, index) =>
      db
        .prepare(
          `INSERT INTO members (member_id, room_id, name, is_host, sort_order, bank_name, account_no,
             account_holder, kakaopay_link, created_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          `${id}-m${index}`,
          id,
          name,
          index === 0 ? 1 : 0,
          index,
          SECRETS.bank,
          SECRETS.account,
          SECRETS.holder,
          SECRETS.kakaopay,
          seed.createdAt,
          index < names.length ? null : seed.createdAt,
        ),
    ),
    ...(locked
      ? [
          db
            .prepare(
              `INSERT INTO settlement_snapshots (snapshot_id, room_id, rules_version, base_revision,
                 algorithm, applied_unit, fallback_applied, balances_json, plan_json, created_at)
               VALUES (?, ?, '1', 1, 'hub', 1, 0, '[]', '[]', ?)`,
            )
            .bind(`${id}-snapshot`, id, seed.createdAt),
        ]
      : []),
    ...Array.from({ length: seed.expenses ?? 0 }, (_, index) =>
      db
        .prepare(
          `INSERT INTO expenses (expense_id, room_id, payer_id, amount_krw, split_type, expense_date,
             author_key_hash, created_at, updated_at)
           VALUES (?, ?, ?, 1000, 'equal', '2026-12-22', ?, ?, ?)`,
        )
        .bind(`${id}-e${index}`, id, `${id}-m0`, SECRETS.author, seed.createdAt, seed.createdAt),
    ),
  ]);
}

export interface UserSeed {
  readonly username: string;
  readonly createdAt: number;
  /** 최근에 연 순서. */
  readonly rooms?: readonly string[];
  readonly sessions?: readonly number[];
}

export async function seedUser(db: D1Database, seed: UserSeed): Promise<void> {
  const { username, createdAt, rooms = [], sessions = [] } = seed;
  await db.batch([
    db
      .prepare(
        `INSERT INTO users (user_id, username, password_salt, password_iterations, password_verifier,
           data_key, recovery_code_hash, recovery_data_key, created_at)
         VALUES (?, ?, ?, 15000, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `id-${username}`,
        username,
        SECRETS.salt,
        SECRETS.verifier,
        SECRETS.dataKey,
        SECRETS.recovery,
        SECRETS.recoveryKey,
        createdAt,
      ),
    ...rooms.map((roomId, index) =>
      db
        .prepare(
          'INSERT INTO user_rooms (user_id, room_id, sealed, visited_at) VALUES (?, ?, ?, ?)',
        )
        .bind(`id-${username}`, roomId, SECRETS.sealed, createdAt - index),
    ),
    ...sessions.map((expiresAt, index) =>
      db
        .prepare(
          `INSERT INTO user_sessions (token_hash, user_id, data_key, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(
          SECRETS.token.repeat(20) + `${username}${index}`.padEnd(24, '0').slice(0, 24),
          `id-${username}`,
          SECRETS.dataKey,
          createdAt,
          expiresAt,
        ),
    ),
  ]);
}
