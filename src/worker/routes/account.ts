/**
 * 선택형 로그인과 동기화(docs/BACKEND_0C.md §12). 로그인하지 않아도 방의 모든 기능을 쓸 수 있다.
 *
 * 계정 테이블은 방의 내용이 아니라 commitWrite(write_ops·버전)를 거치지 않는다. 이 파일만 이 테이블에 쓴다.
 * 방 이름·방 키·계좌번호는 vault.ts 로 암호화해 저장하며, 로그에는 아이디도 남기지 않는다.
 */
import {
  normalizeUsername,
  passwordProblem,
  SIGNED_IN_COOKIE,
  USERNAME_PROBLEM,
} from '../../lib/account';
import { constantTimeEqual, sha256Hex } from '../crypto';
import { badRequest, errorResponse, HttpError, json, parseJson, readBody } from '../http';
import { LOGIN_LIMITS, MAX_SESSIONS, MAX_USER_ROOMS, SESSION_TTL_MS } from '../limits';
import {
  asArray,
  asBankAccount,
  asFields,
  asInteger,
  asKakaoPayLink,
  asText,
  asToken,
  isToken,
} from '../validate';
import {
  createPassword,
  createSession,
  deriveMaster,
  openWithPassword,
  openWithSession,
  PASSWORD_ITERATIONS,
  randomToken,
  seal,
  unseal,
} from '../vault';
import type { DataKey } from '../vault';

interface UserRow {
  readonly user_id: string;
  readonly username: string;
  readonly password_salt: string;
  readonly password_iterations: number;
  readonly password_verifier: string;
  readonly data_key: string;
}

interface Session {
  readonly userId: string;
  readonly username: string;
  readonly tokenHash: string;
  readonly key: DataKey;
}

/** 암호화해 두는 방 하나. 방 ID 와 연 시각은 정렬과 삭제에 쓰므로 따로 둔다. */
interface SyncedRoom {
  readonly title: string;
  readonly invite_key?: string;
  readonly host_key?: string;
  readonly my_member_id?: string;
}

// ─── 쿠키 ───────────────────────────────────────────────────

/** 로컬 개발(HTTP)에서만 Secure 를 뺀다. __Host- 는 Secure 와 Path=/ 를 브라우저가 강제하는 이름이다. */
function cookieKind(request: Request): { name: string; secure: string } {
  const { protocol, hostname } = new URL(request.url);
  const local =
    protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname.toLowerCase());
  return local
    ? { name: 'dutchday_session', secure: '' }
    : { name: '__Host-dutchday_session', secure: '; Secure' };
}

function sessionToken(request: Request): string | null {
  const { name } = cookieKind(request);
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    return isToken(value) ? value : null;
  }
  return null;
}

/** token 이 null 이면 두 쿠키를 지운다. */
function withCookies(request: Request, response: Response, token: string | null): Response {
  const { name, secure } = cookieKind(request);
  const age = token === null ? 0 : SESSION_TTL_MS / 1000;
  const common = `Path=/; Max-Age=${age}; SameSite=Lax${secure}`;
  response.headers.append('Set-Cookie', `${name}=${token ?? ''}; HttpOnly; ${common}`);
  response.headers.append(
    'Set-Cookie',
    `${SIGNED_IN_COOKIE}=${token === null ? '' : 1}; ${common}`,
  );
  return response;
}

// ─── 가입·로그인 ────────────────────────────────────────────

function credentials(body: unknown): { username: string; password: string } {
  const { username, password } = asFields(body, '본문', ['username', 'password']);
  const name = typeof username === 'string' ? normalizeUsername(username) : null;
  if (name === null) throw badRequest(USERNAME_PROBLEM, 'USERNAME_INVALID');
  if (typeof password !== 'string') throw badRequest('비밀번호를 입력해 주세요.');
  const problem = passwordProblem(password);
  if (problem !== null) throw badRequest(problem, 'PASSWORD_INVALID');
  return { username: name, password };
}

const usernameTaken = (): HttpError =>
  new HttpError(409, 'USERNAME_TAKEN', '이미 쓰고 있는 아이디예요. 다른 아이디를 골라 주세요.');

async function signUp(request: Request, db: D1Database, now: number, body: unknown) {
  const { username, password } = credentials(body);
  const taken = await db
    .prepare('SELECT 1 AS taken FROM users WHERE username = ?')
    .bind(username)
    .first();
  if (taken) throw usernameTaken();
  const userId = randomToken(16);
  const { record, rawKey } = await createPassword(userId, password);
  const session = await createSession(userId, rawKey);
  const [created] = await db.batch([
    db
      .prepare(
        `INSERT INTO users (user_id, username, password_salt, password_iterations,
           password_verifier, data_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (username) DO NOTHING RETURNING user_id`,
      )
      .bind(
        userId,
        username,
        record.password_salt,
        record.password_iterations,
        record.password_verifier,
        record.data_key,
        now,
      ),
    // 같은 아이디로 동시에 가입해 밀려났으면 세션도 만들지 않는다.
    insertSession(db, userId, session, now),
  ]);
  if (created?.results.length !== 1) throw usernameTaken();
  return withCookies(request, json({ username }, 201), session.token);
}

const insertSession = (
  db: D1Database,
  userId: string,
  { tokenHash, dataKey }: { tokenHash: string; dataKey: string },
  now: number,
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO user_sessions (token_hash, user_id, data_key, created_at, expires_at)
       SELECT ?, user_id, ?, ?, ? FROM users WHERE user_id = ?`,
    )
    .bind(tokenHash, dataKey, now, now + SESSION_TTL_MS, userId);

/** 아이디가 없을 때도 같은 양의 계산을 해, 걸린 시간으로 아이디가 있는지 알 수 없게 한다. */
const NOBODY = {
  password_salt: 'AAAAAAAAAAAAAAAAAAAAAA',
  password_iterations: PASSWORD_ITERATIONS,
};

const countAttempt = (db: D1Database, subject: string, now: number): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO login_attempts (subject, attempts, reset_at) VALUES (?1, 1, ?2)
       ON CONFLICT (subject) DO UPDATE SET
         attempts = CASE WHEN reset_at <= ?3 THEN 1 ELSE attempts + 1 END,
         reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END
       RETURNING attempts, reset_at`,
    )
    .bind(subject, now + LOGIN_LIMITS.windowMs, now);

async function signIn(
  request: Request,
  db: D1Database,
  now: number,
  body: unknown,
  client: string,
) {
  const { username, password } = credentials(body);
  const [byName, byClient] = await Promise.all([
    sha256Hex(`login:u:${username}`),
    sha256Hex(`login:c:${client}`),
  ]);
  // 비교하기 전에 먼저 센다. 한꺼번에 보낸 요청도 상한을 넘지 못한다.
  const [, nameCount, clientCount, found] = await db.batch<unknown>([
    db.prepare('DELETE FROM login_attempts WHERE reset_at <= ?').bind(now),
    countAttempt(db, byName, now),
    countAttempt(db, byClient, now),
    db.prepare('SELECT * FROM users WHERE username = ?').bind(username),
  ]);
  const blocked = (
    [
      [nameCount, LOGIN_LIMITS.username],
      [clientCount, LOGIN_LIMITS.client],
    ] as const
  ).flatMap(([result, max]) => {
    const row = result?.results[0] as { attempts: number; reset_at: number } | undefined;
    return row && row.attempts > max ? [row.reset_at] : [];
  });
  if (blocked.length > 0) {
    const seconds = Math.ceil((Math.max(...blocked) - now) / 1000);
    return errorResponse(
      new HttpError(
        429,
        'LOGIN_BLOCKED',
        `로그인에 여러 번 실패했어요. ${Math.ceil(seconds / 60)}분 뒤에 다시 해 주세요.`,
      ),
      { 'Retry-After': String(seconds) },
    );
  }

  const user = found?.results[0] as UserRow | undefined;
  const master = await deriveMaster(password, user ?? NOBODY);
  if (!user || !constantTimeEqual(master.verifier, user.password_verifier)) {
    throw new HttpError(401, 'LOGIN_FAILED', '아이디나 비밀번호가 맞지 않아요.');
  }
  const rawKey = await openWithPassword(user.user_id, master, user.data_key);
  const session = await createSession(user.user_id, rawKey);
  await db.batch([
    db.prepare('DELETE FROM login_attempts WHERE subject = ?').bind(byName),
    db
      .prepare('UPDATE login_attempts SET attempts = attempts - 1 WHERE subject = ?')
      .bind(byClient),
    insertSession(db, user.user_id, session, now),
    db
      .prepare(
        `DELETE FROM user_sessions WHERE user_id = ?1 AND (expires_at <= ?2 OR token_hash NOT IN
           (SELECT token_hash FROM user_sessions WHERE user_id = ?1
            ORDER BY created_at DESC, token_hash = ?3 DESC LIMIT ?4))`,
      )
      .bind(user.user_id, now, session.tokenHash, MAX_SESSIONS),
  ]);
  return withCookies(request, json({ username: user.username }), session.token);
}

async function findSession(request: Request, db: D1Database, now: number): Promise<Session | null> {
  const token = sessionToken(request);
  if (token === null) return null;
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.user_id, s.data_key, u.username FROM user_sessions s
       JOIN users u ON u.user_id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(tokenHash, now)
    .first<Pick<UserRow, 'user_id' | 'data_key' | 'username'>>();
  if (!row) return null;
  return {
    userId: row.user_id,
    username: row.username,
    tokenHash,
    key: await openWithSession(row.user_id, token, row.data_key),
  };
}

/** 이미 끝난 세션이어도 성공이다. 쿠키를 지우는 것이 목적이다. */
async function signOut(request: Request, db: D1Database): Promise<Response> {
  const token = sessionToken(request);
  if (token !== null) {
    await db
      .prepare('DELETE FROM user_sessions WHERE token_hash = ?')
      .bind(await sha256Hex(token))
      .run();
  }
  return withCookies(request, json({ ok: true }), null);
}

/** 탈퇴. 세션, 방 목록, 저장한 계좌는 외래 키로 함께 지워진다. 방은 그대로 남는다. */
async function deleteAccount(request: Request, db: D1Database, { userId, username }: Session) {
  await db.batch([
    db.prepare('DELETE FROM users WHERE user_id = ?').bind(userId),
    db
      .prepare('DELETE FROM login_attempts WHERE subject = ?')
      .bind(await sha256Hex(`login:u:${username}`)),
  ]);
  return withCookies(request, json({ ok: true }), null);
}

// ─── 동기화 ─────────────────────────────────────────────────

const roomContext = (userId: string, roomId: string): string => `room:${userId}:${roomId}`;
const accountContext = (userId: string): string => `account:${userId}`;

async function readAll(db: D1Database, { userId, username, key }: Session): Promise<Response> {
  const [rooms, saved] = await db.batch<{ room_id: string; sealed: string; visited_at: number }>([
    db
      .prepare(
        `SELECT room_id, sealed, visited_at FROM user_rooms WHERE user_id = ?
         ORDER BY visited_at DESC, room_id`,
      )
      .bind(userId),
    db.prepare('SELECT sealed FROM user_saved_accounts WHERE user_id = ?').bind(userId),
  ]);
  const account = saved?.results[0];
  return json({
    username,
    rooms: await Promise.all(
      (rooms?.results ?? []).map(async ({ room_id, sealed, visited_at }) => ({
        room_id,
        visited_at,
        ...(JSON.parse(await unseal(key, roomContext(userId, room_id), sealed)) as SyncedRoom),
      })),
    ),
    saved_account: account
      ? (JSON.parse(await unseal(key, accountContext(userId), account.sealed)) as unknown)
      : null,
  });
}

function parseRoom(value: unknown, now: number) {
  const fields = asFields(value, 'rooms[]', [
    'room_id',
    'title',
    'invite_key',
    'host_key',
    'my_member_id',
    'visited_at',
  ]);
  const { title, invite_key, host_key, my_member_id: mine } = fields;
  return {
    roomId: asToken(fields.room_id, 'room_id'),
    // 시계가 앞선 기기의 방이 늘 맨 위에 오지 않게 한다.
    visitedAt: Math.min(asInteger(fields.visited_at, 'visited_at', 0, 1e15), now),
    title: title === '' ? '' : asText(title, 'title', 60),
    ...(invite_key !== undefined && { inviteKey: asToken(invite_key, 'invite_key') }),
    ...(host_key !== undefined && { hostKey: asToken(host_key, 'host_key') }),
    // 빈 값은 '이름 고르기를 건너뛰었다'는 뜻이다.
    ...(mine !== undefined && { mine: mine === '' ? '' : asToken(mine, 'my_member_id') }),
  };
}

/**
 * 방 목록을 합친다. 지금 방에 맞는 키만 저장하므로, 재발급 전의 옛 키를 든 기기가 새 키를 덮지 못한다.
 * 없는 방이나 맞는 키가 하나도 없는 방은 저장하지 않고 넘어간다(그 기기의 목록에는 남는다).
 */
async function mergeRooms(db: D1Database, { userId, key }: Session, now: number, body: unknown) {
  const { rooms: list } = asFields(body, '본문', ['rooms']);
  const incoming = asArray(list, 'rooms', MAX_USER_ROOMS).map((item) => parseRoom(item, now));
  if (new Set(incoming.map((room) => room.roomId)).size !== incoming.length) {
    throw badRequest('같은 방이 두 번 들어 있습니다.');
  }
  const { results } = await db
    .prepare(
      `SELECT r.room_id, r.invite_key_hash, r.host_key_hash, u.sealed, u.visited_at
       FROM rooms r LEFT JOIN user_rooms u ON u.room_id = r.room_id AND u.user_id = ?
       WHERE r.expires_at > ? AND r.room_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, now, JSON.stringify(incoming.map((room) => room.roomId)))
    .all<{
      room_id: string;
      invite_key_hash: string;
      host_key_hash: string;
      sealed: string | null;
      visited_at: number | null;
    }>();
  const known = new Map(results.map((row) => [row.room_id, row]));

  const valid = async (hash: string, keys: (string | undefined)[]): Promise<string | undefined> => {
    for (const candidate of keys) {
      if (candidate !== undefined && constantTimeEqual(await sha256Hex(candidate), hash)) {
        return candidate;
      }
    }
    return undefined;
  };

  const writes = await Promise.all(
    incoming.map(async (room) => {
      const row = known.get(room.roomId);
      if (!row) return [];
      const context = roomContext(userId, room.roomId);
      const old =
        row.sealed === null
          ? null
          : (JSON.parse(await unseal(key, context, row.sealed)) as SyncedRoom);
      const inviteKey = await valid(row.invite_key_hash, [room.inviteKey, old?.invite_key]);
      const hostKey = await valid(row.host_key_hash, [room.hostKey, old?.host_key]);
      if (inviteKey === undefined && hostKey === undefined) return [];
      const newer = old === null || room.visitedAt >= (row.visited_at ?? 0);
      const title = newer ? room.title || old?.title : old.title || room.title;
      const mine = newer ? (room.mine ?? old?.my_member_id) : (old.my_member_id ?? room.mine);
      const next: SyncedRoom = {
        title: title ?? '',
        ...(inviteKey !== undefined && { invite_key: inviteKey }),
        ...(hostKey !== undefined && { host_key: hostKey }),
        ...(mine !== undefined && { my_member_id: mine }),
      };
      return [
        db
          .prepare(
            `INSERT INTO user_rooms (user_id, room_id, sealed, visited_at)
             SELECT ?1, room_id, ?3, ?4 FROM rooms WHERE room_id = ?2
             ON CONFLICT (user_id, room_id) DO UPDATE SET
               sealed = excluded.sealed, visited_at = MAX(visited_at, excluded.visited_at)`,
          )
          .bind(
            userId,
            room.roomId,
            await seal(key, context, JSON.stringify(next)),
            room.visitedAt,
          ),
      ];
    }),
  );
  const statements = writes.flat();
  if (statements.length > 0) {
    await db.batch([
      ...statements,
      db
        .prepare(
          `DELETE FROM user_rooms WHERE user_id = ?1 AND room_id IN
             (SELECT room_id FROM user_rooms WHERE user_id = ?1
              ORDER BY visited_at DESC, room_id LIMIT -1 OFFSET ?2)`,
        )
        .bind(userId, MAX_USER_ROOMS),
    ]);
  }
  return json({ ok: true, saved: statements.length });
}

async function removeRoom(db: D1Database, { userId }: Session, roomId: string): Promise<Response> {
  await db
    .prepare('DELETE FROM user_rooms WHERE user_id = ? AND room_id = ?')
    .bind(userId, roomId)
    .run();
  return json({ ok: true });
}

/** 여러 기기에서 저장했으면 나중에 저장한 것을 남긴다. */
async function saveAccount(db: D1Database, { userId, key }: Session, now: number, body: unknown) {
  const fields = asFields(body, '본문', [
    'bank_name',
    'account_no',
    'account_holder',
    'kakaopay_link',
    'saved_at',
  ]);
  const savedAt = Math.min(asInteger(fields.saved_at, 'saved_at', 0, 1e15), now);
  const account = {
    bank_name: asText(fields.bank_name, 'bank_name', 20),
    account_no: asBankAccount(fields.account_no),
    account_holder: asText(fields.account_holder, 'account_holder', 30),
    kakaopay_link: fields.kakaopay_link == null ? null : asKakaoPayLink(fields.kakaopay_link),
    saved_at: savedAt,
  };
  await db
    .prepare(
      `INSERT INTO user_saved_accounts (user_id, sealed, saved_at)
       SELECT user_id, ?2, ?3 FROM users WHERE user_id = ?1
       ON CONFLICT (user_id) DO UPDATE SET sealed = excluded.sealed, saved_at = excluded.saved_at
       WHERE excluded.saved_at >= saved_at`,
    )
    .bind(userId, await seal(key, accountContext(userId), JSON.stringify(account)), savedAt)
    .run();
  return json({ ok: true });
}

async function clearAccount(db: D1Database, { userId }: Session): Promise<Response> {
  await db.prepare('DELETE FROM user_saved_accounts WHERE user_id = ?').bind(userId).run();
  return json({ ok: true });
}

// ─── 경로 ───────────────────────────────────────────────────

type SessionRoute = (session: Session, body: unknown) => Promise<Response>;

/** 응답 또는 그 경로가 받는 메서드 목록(없는 경로면 빈 배열)을 돌려준다. */
export async function handleAccount(
  request: Request,
  db: D1Database,
  now: number,
  client: string,
): Promise<Response | readonly string[]> {
  const path = new URL(request.url).pathname.slice('/api/account'.length);
  const { method } = request;
  const readJson = async (): Promise<unknown> => parseJson(request, await readBody(request));

  if (path === '/signup' || path === '/login' || path === '/logout') {
    if (method !== 'POST') return ['POST'];
    if (path === '/logout') return signOut(request, db);
    const body = await readJson();
    return path === '/signup'
      ? signUp(request, db, now, body)
      : signIn(request, db, now, body, client);
  }

  const roomId = /^\/rooms\/([A-Za-z0-9_-]{22,86})$/.exec(path)?.[1];
  const routes: Record<string, SessionRoute> =
    path === ''
      ? {
          GET: (session) => readAll(db, session),
          DELETE: (session) => deleteAccount(request, db, session),
        }
      : path === '/rooms'
        ? { PUT: (session, body) => mergeRooms(db, session, now, body) }
        : roomId !== undefined
          ? { DELETE: (session) => removeRoom(db, session, roomId) }
          : path === '/saved-account'
            ? {
                PUT: (session, body) => saveAccount(db, session, now, body),
                DELETE: (session) => clearAccount(db, session),
              }
            : {};
  const run = routes[method];
  if (!run) return Object.keys(routes);
  const session = await findSession(request, db, now);
  if (!session) {
    // 끝난 세션의 쿠키를 지워 화면이 로그인 상태로 남지 않게 한다.
    const reply = errorResponse(
      new HttpError(401, 'LOGIN_REQUIRED', '로그인이 끝났어요. 다시 로그인해 주세요.'),
    );
    return withCookies(request, reply, null);
  }
  return run(session, method === 'PUT' ? await readJson() : undefined);
}
