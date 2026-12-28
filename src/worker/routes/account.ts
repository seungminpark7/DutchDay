/**
 * 선택형 로그인과 동기화(docs/BACKEND_0C.md §12). 로그인하지 않아도 방의 모든 기능을 쓸 수 있다.
 *
 * 계정 테이블은 방의 내용이 아니라 commitWrite(write_ops·버전)를 거치지 않는다. 이 파일과 account-data.ts 만
 * 이 테이블에 쓴다. 이 파일은 계정과 세션, account-data.ts 는 동기화 데이터를 맡는다.
 * 로그에는 아이디도 남기지 않는다.
 */
import {
  isNewUsername,
  NEW_USERNAME_PROBLEM,
  newPasswordProblem,
  normalizeRecoveryCode,
  normalizeUsername,
  passwordProblem,
  SIGNED_IN_COOKIE,
  USERNAME_PROBLEM,
} from '../../lib/account';
import { constantTimeEqual, sha256Hex } from '../crypto';
import { badRequest, errorResponse, HttpError, json, parseJson, readBody } from '../http';
import { LOGIN_LIMITS, MAX_SESSIONS, SESSION_TTL_MS } from '../limits';
import { asFields, isToken } from '../validate';
import {
  createPassword,
  createRawKey,
  createRecovery,
  createSession,
  deriveMaster,
  openWithPassword,
  openWithRecovery,
  openWithSession,
  PASSWORD_ITERATIONS,
  randomToken,
  recoveryHash,
} from '../vault';
import type { DataKey } from '../vault';
import {
  mergeRooms,
  readAll,
  removeRoom,
  saveAccounts,
  savePeople,
  saveSettings,
} from './account-data';

interface UserRow {
  readonly user_id: string;
  readonly username: string;
  readonly password_salt: string;
  readonly password_iterations: number;
  readonly password_verifier: string;
  readonly data_key: string;
  readonly recovery_code_hash: string | null;
  readonly recovery_data_key: string | null;
}

export interface Session {
  readonly userId: string;
  readonly username: string;
  readonly tokenHash: string;
  readonly key: DataKey;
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

function asUsername(value: unknown): string {
  const name = typeof value === 'string' ? normalizeUsername(value) : null;
  if (name === null) throw badRequest(USERNAME_PROBLEM, 'USERNAME_INVALID');
  return name;
}

/** problem 은 로그인이면 길이만, 새로 정할 때면 흔한 비밀번호까지 본다. */
function asPassword(value: unknown, problemOf: (password: string) => string | null): string {
  if (typeof value !== 'string') throw badRequest('비밀번호를 입력해 주세요.');
  const problem = problemOf(value);
  if (problem !== null) throw badRequest(problem, 'PASSWORD_INVALID');
  return value;
}

/** 새 계정에 쓸 아이디. 가입과 중복 확인이 같은 규칙을 쓴다. */
function asNewUsername(value: unknown): string {
  const name = asUsername(value);
  if (!isNewUsername(name)) throw badRequest(NEW_USERNAME_PROBLEM, 'USERNAME_INVALID');
  return name;
}

const findUsername = (db: D1Database, username: string) =>
  db.prepare('SELECT 1 AS taken FROM users WHERE username = ?').bind(username).first();

/** 가입 전에 누르는 중복 확인. 아이디를 잡아 두지 않으며 가입이 다시 검사한다. */
async function checkId(db: D1Database, body: unknown): Promise<Response> {
  const username = asNewUsername(asFields(body, '본문', ['username']).username);
  return json({ available: !(await findUsername(db, username)) });
}

const usernameTaken = (): HttpError =>
  new HttpError(409, 'USERNAME_TAKEN', '이미 쓰고 있는 아이디예요. 다른 아이디를 골라 주세요.');

async function signUp(request: Request, db: D1Database, now: number, body: unknown) {
  const fields = asFields(body, '본문', ['username', 'password']);
  const username = asNewUsername(fields.username);
  const password = asPassword(fields.password, (value) => newPasswordProblem(value, username));
  if (await findUsername(db, username)) throw usernameTaken();
  const userId = randomToken(16);
  const rawKey = createRawKey();
  const record = await createPassword(userId, password, rawKey);
  const recovery = await createRecovery(userId, rawKey);
  const session = await createSession(userId, rawKey);
  const [created] = await db.batch([
    db
      .prepare(
        `INSERT INTO users (user_id, username, password_salt, password_iterations,
           password_verifier, data_key, recovery_code_hash, recovery_data_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (username) DO NOTHING RETURNING user_id`,
      )
      .bind(
        userId,
        username,
        record.password_salt,
        record.password_iterations,
        record.password_verifier,
        record.data_key,
        recovery.hash,
        recovery.dataKey,
        now,
      ),
    // 같은 아이디로 동시에 가입해 밀려났으면 세션도 만들지 않는다.
    insertSession(db, userId, record.password_verifier, session, now),
  ]);
  if (created?.results.length !== 1) throw usernameTaken();
  return withCookies(request, json({ username, recovery_code: recovery.code }, 201), session.token);
}

/** 확인한 비밀번호가 그사이 바뀌었으면(복구 코드로 재설정) 만들지 않는다. */
const insertSession = (
  db: D1Database,
  userId: string,
  verifier: string,
  { tokenHash, dataKey }: { tokenHash: string; dataKey: string },
  now: number,
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO user_sessions (token_hash, user_id, data_key, created_at, expires_at)
       SELECT ?, user_id, ?, ?, ? FROM users WHERE user_id = ? AND password_verifier = ?
       RETURNING token_hash`,
    )
    .bind(tokenHash, dataKey, now, now + SESSION_TTL_MS, userId, verifier);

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

/** 로그인 요청 하나가 함께 지우는 지난 시도 기록의 상한. */
export const EXPIRED_ATTEMPTS_PER_LOGIN = 100;

/** 비밀번호와 복구 코드는 따로 센다. 비밀번호를 여러 번 틀린 사람이 복구 코드를 바로 쓸 수 있다. */
type Proof = 'login' | 'recover';

const attemptSubject = (proof: Proof, scope: 'u' | 'c' | 'p', value: string): Promise<string> =>
  sha256Hex(`${proof}:${scope}:${value}`);

/**
 * 확인하기 전에 먼저 센다. 한꺼번에 보낸 요청도 상한을 넘지 못한다. 상한을 넘었으면 429 를 던진다.
 * 맞았을 때 passed 를 함께 실행하면 이번 시도를 세지 않은 것으로 되돌린다.
 */
async function attempt(
  db: D1Database,
  now: number,
  { proof, username, client }: { proof: Proof; username: string; client: string },
): Promise<{ user: UserRow | undefined; passed: D1PreparedStatement[] }> {
  const [byPair, byName, byClient] = await Promise.all([
    attemptSubject(proof, 'p', `${username}|${client}`),
    attemptSubject(proof, 'u', username),
    attemptSubject(proof, 'c', client),
  ]);
  const [, pairCount, nameCount, clientCount, found] = await db.batch<unknown>([
    // 지난 기록이 쌓였어도 로그인 한 번이 지우는 양을 묶는다. 나머지는 만료 정리가 지운다.
    db
      .prepare(
        `DELETE FROM login_attempts WHERE subject IN
           (SELECT subject FROM login_attempts WHERE reset_at <= ? ORDER BY reset_at LIMIT ?)`,
      )
      .bind(now, EXPIRED_ATTEMPTS_PER_LOGIN),
    countAttempt(db, byPair, now),
    countAttempt(db, byName, now),
    countAttempt(db, byClient, now),
    db.prepare('SELECT * FROM users WHERE username = ?').bind(username),
  ]);
  const blocked = (
    [
      [pairCount, LOGIN_LIMITS.pair],
      [nameCount, LOGIN_LIMITS.username],
      [clientCount, LOGIN_LIMITS.client],
    ] as const
  ).flatMap(([result, max]) => {
    const row = result?.results[0] as { attempts: number; reset_at: number } | undefined;
    return row && row.attempts > max ? [row.reset_at] : [];
  });
  if (blocked.length > 0) {
    const seconds = Math.ceil((Math.max(...blocked) - now) / 1000);
    throw new HttpError(
      429,
      'LOGIN_BLOCKED',
      `여러 번 틀렸어요. ${Math.ceil(seconds / 60)}분 뒤에 다시 해 주세요.`,
      { 'Retry-After': String(seconds) },
    );
  }
  const undo = 'UPDATE login_attempts SET attempts = attempts - 1 WHERE subject = ?';
  return {
    user: found?.results[0] as UserRow | undefined,
    passed: [
      db.prepare('DELETE FROM login_attempts WHERE subject = ?').bind(byPair),
      db.prepare(undo).bind(byName),
      db.prepare(undo).bind(byClient),
    ],
  };
}

/** 비밀번호를 확인하고 데이터 키를 연다. 아이디가 없거나 비밀번호가 틀리면 null. */
async function checkPassword(user: UserRow | undefined, password: string): Promise<string | null> {
  const master = await deriveMaster(password, user ?? NOBODY);
  if (!user || !constantTimeEqual(master.verifier, user.password_verifier)) return null;
  return openWithPassword(user.user_id, master, user.data_key);
}

const loginFailed = (): HttpError =>
  new HttpError(401, 'LOGIN_FAILED', '아이디나 비밀번호가 맞지 않아요.');

async function signIn(
  request: Request,
  db: D1Database,
  now: number,
  body: unknown,
  client: string,
) {
  const fields = asFields(body, '본문', ['username', 'password']);
  const username = asUsername(fields.username);
  const password = asPassword(fields.password, passwordProblem);
  const { user, passed } = await attempt(db, now, { proof: 'login', username, client });
  const rawKey = await checkPassword(user, password);
  if (!user || rawKey === null) throw loginFailed();
  const session = await createSession(user.user_id, rawKey);
  const [inserted] = await db.batch([
    insertSession(db, user.user_id, user.password_verifier, session, now),
    ...passed,
    db
      .prepare(
        `DELETE FROM user_sessions WHERE user_id = ?1 AND (expires_at <= ?2 OR token_hash NOT IN
           (SELECT token_hash FROM user_sessions WHERE user_id = ?1
            ORDER BY created_at DESC, token_hash = ?3 DESC LIMIT ?4))`,
      )
      .bind(user.user_id, now, session.tokenHash, MAX_SESSIONS),
  ]);
  if (inserted?.results.length !== 1) throw loginFailed();
  return withCookies(request, json({ username: user.username }), session.token);
}

const recoveryFailed = (): HttpError =>
  new HttpError(401, 'RECOVERY_FAILED', '아이디나 복구 코드가 맞지 않아요.');

/**
 * 복구 코드로 비밀번호를 다시 정한다. 복구 코드는 한 번만 쓸 수 있어 새 코드를 돌려준다.
 * 데이터 키는 그대로 다시 감싸므로 동기화한 데이터가 남는다. 모든 기기의 세션을 지우며, 새 비밀번호로
 * 다시 로그인한다.
 */
async function recover(
  request: Request,
  db: D1Database,
  now: number,
  body: unknown,
  client: string,
) {
  const fields = asFields(body, '본문', ['username', 'recovery_code', 'new_password']);
  const username = asUsername(fields.username);
  const password = asPassword(fields.new_password, (value) => newPasswordProblem(value, username));
  const { user, passed } = await attempt(db, now, { proof: 'recover', username, client });
  const code =
    typeof fields.recovery_code === 'string' ? normalizeRecoveryCode(fields.recovery_code) : null;
  const oldHash = user?.recovery_code_hash ?? null;
  const oldKey = user?.recovery_data_key ?? null;
  if (!user || code === null || oldHash === null || oldKey === null) throw recoveryFailed();
  if (!constantTimeEqual(await recoveryHash(code), oldHash)) throw recoveryFailed();

  const rawKey = await openWithRecovery(user.user_id, code, oldKey);
  const record = await createPassword(user.user_id, password, rawKey);
  const recovery = await createRecovery(user.user_id, rawKey);
  const [updated] = await db.batch([
    // 같은 코드로 동시에 요청해도 하나만 성공한다.
    db
      .prepare(
        `UPDATE users SET password_salt = ?, password_iterations = ?, password_verifier = ?,
           data_key = ?, recovery_code_hash = ?, recovery_data_key = ?
         WHERE user_id = ? AND recovery_code_hash = ? RETURNING user_id`,
      )
      .bind(
        record.password_salt,
        record.password_iterations,
        record.password_verifier,
        record.data_key,
        recovery.hash,
        recovery.dataKey,
        user.user_id,
        oldHash,
      ),
    db
      .prepare(
        `DELETE FROM user_sessions WHERE user_id = ?1 AND EXISTS
           (SELECT 1 FROM users WHERE user_id = ?1 AND password_verifier = ?2)`,
      )
      .bind(user.user_id, record.password_verifier),
    ...passed,
    // 비밀번호를 여러 번 틀려 막힌 이 기기에서 새 비밀번호로 바로 로그인할 수 있게 한다.
    db
      .prepare('DELETE FROM login_attempts WHERE subject = ?')
      .bind(await attemptSubject('login', 'p', `${username}|${client}`)),
  ]);
  if (updated?.results.length !== 1) throw recoveryFailed();
  return withCookies(request, json({ username, recovery_code: recovery.code }), null);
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
  try {
    const key = await openWithSession(row.user_id, token, row.data_key);
    return { userId: row.user_id, username: row.username, tokenHash, key };
  } catch {
    // 감싼 키가 깨진 세션은 쓸 수 없다. 끝난 세션으로 보고 다시 로그인하게 한다.
    return null;
  }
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

/** 로그인된 기기를 잠깐 빌린 사람이 되돌릴 수 없는 일을 하지 못하게 비밀번호를 다시 받는다. */
async function reauthenticate(
  db: D1Database,
  now: number,
  { username }: Session,
  body: unknown,
  client: string,
): Promise<{ user: UserRow; rawKey: string; passed: D1PreparedStatement[] }> {
  const password = asPassword(asFields(body, '본문', ['password']).password, passwordProblem);
  const { user, passed } = await attempt(db, now, { proof: 'login', username, client });
  const rawKey = await checkPassword(user, password);
  if (!user || rawKey === null) {
    // 세션이 끝난 401 과 구별한다. 로그인은 그대로 남는다.
    throw new HttpError(403, 'PASSWORD_WRONG', '비밀번호가 맞지 않아요.');
  }
  return { user, rawKey, passed };
}

/** 탈퇴. 세션, 방 목록, 저장한 계좌, 자주 쓰는 참여자와 설정은 외래 키로 함께 지워진다. 방은 그대로 남는다. */
async function deleteAccount(
  request: Request,
  db: D1Database,
  now: number,
  session: Session,
  body: unknown,
  client: string,
) {
  const { user, passed } = await reauthenticate(db, now, session, body, client);
  await db.batch([
    db.prepare('DELETE FROM users WHERE user_id = ?').bind(user.user_id),
    ...passed,
    db
      .prepare('DELETE FROM login_attempts WHERE subject = ?')
      .bind(await attemptSubject('login', 'u', user.username)),
  ]);
  return withCookies(request, json({ ok: true }), null);
}

/** 복구 코드를 새로 만든다. 예전 코드는 바로 못 쓰게 된다. */
async function renewRecovery(
  db: D1Database,
  now: number,
  session: Session,
  body: unknown,
  client: string,
) {
  const { user, rawKey, passed } = await reauthenticate(db, now, session, body, client);
  const recovery = await createRecovery(user.user_id, rawKey);
  const [updated] = await db.batch([
    db
      .prepare(
        `UPDATE users SET recovery_code_hash = ?, recovery_data_key = ?
         WHERE user_id = ? AND password_verifier = ? RETURNING user_id`,
      )
      .bind(recovery.hash, recovery.dataKey, user.user_id, user.password_verifier),
    ...passed,
  ]);
  if (updated?.results.length !== 1) throw loginRequired();
  return json({ recovery_code: recovery.code });
}

async function signOutOthers(db: D1Database, { userId, tokenHash }: Session): Promise<Response> {
  await db
    .prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash <> ?')
    .bind(userId, tokenHash)
    .run();
  return json({ ok: true });
}

const loginRequired = (): HttpError =>
  new HttpError(401, 'LOGIN_REQUIRED', '로그인이 끝났어요. 다시 로그인해 주세요.');

// ─── 경로 ───────────────────────────────────────────────────

type SessionRoute = (session: Session, readJson: () => Promise<unknown>) => Promise<Response>;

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

  if (['/check-id', '/signup', '/login', '/logout', '/recover'].includes(path)) {
    if (method !== 'POST') return ['POST'];
    if (path === '/logout') return signOut(request, db);
    const body = await readJson();
    if (path === '/check-id') return checkId(db, body);
    if (path === '/signup') return signUp(request, db, now, body);
    return path === '/login'
      ? signIn(request, db, now, body, client)
      : recover(request, db, now, body, client);
  }

  const roomId = /^\/rooms\/([A-Za-z0-9_-]{22,86})$/.exec(path)?.[1];
  const routes: Record<string, Record<string, SessionRoute>> = {
    '': {
      GET: (session) => readAll(db, session, now),
      DELETE: async (session, read) =>
        deleteAccount(request, db, now, session, await read(), client),
    },
    '/recovery-code': {
      POST: async (session, read) => renewRecovery(db, now, session, await read(), client),
    },
    '/logout-others': { POST: (session) => signOutOthers(db, session) },
    '/rooms': { PUT: async (session, read) => mergeRooms(db, session, now, await read()) },
    '/saved-accounts': {
      PUT: async (session, read) => saveAccounts(db, session, now, await read()),
    },
    '/people': { PUT: async (session, read) => savePeople(db, session, now, await read()) },
    '/settings': { PUT: async (session, read) => saveSettings(db, session, now, await read()) },
    ...(roomId !== undefined && {
      [path]: { DELETE: (session: Session) => removeRoom(db, session, roomId) },
    }),
  };
  const methods = Object.hasOwn(routes, path) ? (routes[path] ?? {}) : {};
  const run = methods[method];
  if (!run) return Object.keys(methods);
  const session = await findSession(request, db, now);
  // 끝난 세션의 쿠키를 지워 화면이 로그인 상태로 남지 않게 한다.
  if (!session) return withCookies(request, errorResponse(loginRequired()), null);
  return run(session, readJson);
}
