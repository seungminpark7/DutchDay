import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLIENT_VERSION } from '../../lib/api';
import { REMOVED_ROOM_TTL_MS } from '../../lib/removed-rooms';
import worker from '../index';
import { LOGIN_LIMITS, MAX_SESSIONS, MAX_USER_ROOMS, SESSION_TTL_MS } from '../limits';
import { purgeExpired } from '../purge';
import { EXPIRED_ATTEMPTS_PER_LOGIN } from '../routes/account';
import { readAll, savePeople, saveSettings } from '../routes/account-data';
import { createRawKey, deriveMaster, PASSWORD_ITERATIONS, seal } from '../vault';
import { createHarness, FAKE_ACCOUNT, newId, RoomClient, send } from './harness';
import type { Harness, Reply } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.dispose());
beforeEach(() => h.db.exec('DELETE FROM login_attempts'));

const PASSWORD = 'correct horse';
const PAY_LINK = 'https://qr.kakaopay.com/TestLink0000';
const ACCOUNT = {
  id: newId('account'),
  alias: '모임통장',
  bank_name: '국민은행',
  account_no: FAKE_ACCOUNT,
  account_holder: '예금주0',
  kakaopay_link: PAY_LINK,
  is_default: true,
};
const PEOPLE = {
  names: ['김하나', '이두리', '박세찬'],
  groups: [{ name: '등산', members: [2, 0] }],
};

/** 헷갈리는 글자를 뺀 26자 = 130비트. */
const CODE = /^(?:[0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{6}$/;
const REMOVE = { password: PASSWORD };

let users = 0;
const newName = (): string => `user${(users += 1)}`;

/** 쿠키를 기억하는 브라우저 하나. */
class Browser {
  private readonly cookies = new Map<string, string>();
  readonly ip: string;
  constructor(ip = newId('ip')) {
    this.ip = ip;
  }

  async call(method: string, path = '', body?: unknown): Promise<Reply> {
    const reply = await send(h.env, method, `/api/account${path}`, {
      headers: {
        'CF-Connecting-IP': this.ip,
        Cookie: [...this.cookies].map((pair) => pair.join('=')).join('; '),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    for (const line of reply.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/Max-Age=0;/.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return reply;
  }
  get token(): string | undefined {
    return this.cookies.get('__Host-dutchday_session');
  }
  signUp(username: string, password = PASSWORD): Promise<Reply> {
    return this.call('POST', '/signup', { username, password });
  }
  signIn(username: string, password = PASSWORD): Promise<Reply> {
    return this.call('POST', '/login', { username, password });
  }
}

async function member(): Promise<{ browser: Browser; username: string }> {
  const browser = new Browser();
  const username = newName();
  expect((await browser.signUp(username)).status).toBe(201);
  return { browser, username };
}

const entry = (room: RoomClient, over: Record<string, unknown> = {}) => ({
  room_id: room.roomId,
  title: '제주 여행',
  invite_key: room.inviteKey,
  visited_at: 1000,
  ...over,
});

const count = (table: string, where = '1 = 1'): Promise<number | null> =>
  h.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).first<number>('n');

describe('아이디 중복 확인', () => {
  const check = (username: unknown, env = h.env) =>
    send(env, 'POST', '/api/account/check-id', {
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.7' },
      body: JSON.stringify({ username }),
    });

  it('없는 아이디는 사용 가능, 가입한 아이디는 대소문자를 가리지 않고 사용 중이다', async () => {
    const before = await count('users');
    expect(await check('freshname1')).toMatchObject({ status: 200, body: { available: true } });
    expect(await count('users')).toBe(before);

    const { username } = await member();
    for (const value of [username, ` ${username.toUpperCase()} `]) {
      expect(await check(value)).toMatchObject({ status: 200, body: { available: false } });
    }
    // 중복 확인과 관계없이 가입이 다시 검사한다.
    expect((await new Browser().signUp(username)).status).toBe(409);
  });

  it('새 아이디 규칙에 맞지 않으면 400 이다', async () => {
    for (const value of ['ab', 'a'.repeat(21), '1abc', 'a_bc', '한글아이디', '', 123]) {
      const reply = await check(value);
      expect(reply.status, String(value)).toBe(400);
      expect(reply.body.error.code).toBe('USERNAME_INVALID');
    }
  });

  it('접속 대역마다 가입과 따로 세고, 넘으면 429 다', async () => {
    const keys: string[] = [];
    const env = {
      ...h.env,
      CREATE_RATE_LIMITER: {
        limit: ({ key }: { key: string }) => {
          keys.push(key);
          return Promise.resolve({ success: keys.length <= 1 });
        },
      },
    };
    expect((await check('freshname2', env)).status).toBe(200);
    const blocked = await check('freshname2', env);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toBe('요청이 너무 많아요. 잠시 후 다시 확인해 주세요.');
    expect(keys).toEqual(['check-id:192.0.2.7', 'check-id:192.0.2.7']);
  });

  it('POST 만 받는다', async () => {
    expect((await send(h.env, 'GET', '/api/account/check-id')).status).toBe(405);
  });
});

describe('가입', () => {
  it('쿠키는 HttpOnly·Secure·SameSite=Lax 이고 비밀번호와 토큰 원문은 저장하지 않는다', async () => {
    const browser = new Browser();
    const username = newName();
    const reply = await browser.signUp(username);
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({ username, recovery_code: expect.stringMatching(CODE) });
    const [session, marker] = reply.headers.getSetCookie();
    for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
      expect(session).toContain(attribute);
    }
    expect(session).toMatch(/^__Host-dutchday_session=[A-Za-z0-9_-]{43};/);
    // 화면이 읽는 표시용 쿠키에는 비밀이 없다.
    expect(marker).toMatch(/^dutchday_signed_in=1;/);
    expect(marker).not.toContain('HttpOnly');

    const row = await h.db
      .prepare('SELECT * FROM users WHERE username = ?')
      .bind(username)
      .first<Record<string, unknown>>();
    expect(row?.password_iterations).toBe(PASSWORD_ITERATIONS);
    expect(atob(String(row?.password_salt).replaceAll('-', '+').replaceAll('_', '/'))).toHaveLength(
      16,
    );
    const { results } = await h.db.prepare('SELECT * FROM user_sessions').all();
    const dump = JSON.stringify([row, results]);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain(reply.body.recovery_code);
    expect(dump).not.toContain(reply.body.recovery_code.replaceAll('-', ''));
    expect(dump).not.toContain(browser.token);
  });

  it('로컬 HTTP 에서만 Secure 를 뺀다', async () => {
    const signUp = async (url: string): Promise<string[]> => {
      const response = await worker.fetch(
        new Request(`${url}/api/account/signup`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Client-Version': String(CLIENT_VERSION),
          },
          body: JSON.stringify({ username: newName(), password: PASSWORD }),
        }),
        h.env,
      );
      return response.headers.getSetCookie();
    };
    expect((await signUp('http://127.0.0.1:8788')).join()).not.toContain('Secure');
    expect((await signUp('http://dutchday.test'))[0]).toContain('Secure');
  });

  it('대소문자만 다른 아이디도 중복이고, 동시에 가입해도 하나만 된다', async () => {
    const { username } = await member();
    const again = await new Browser().signUp(` ${username.toUpperCase()} `);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('USERNAME_TAKEN');
    expect(again.headers.getSetCookie()).toEqual([]);

    const name = newName();
    const replies = await Promise.all([1, 2, 3].map(() => new Browser().signUp(name)));
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 409, 409]);
  });

  it('규칙에 맞지 않는 아이디와 비밀번호를 거부한다', async () => {
    for (const username of [
      'ab',
      'a'.repeat(21),
      '한글아이디',
      'a-b-c',
      'a b c',
      'user_1',
      '1user',
      '',
      1,
    ]) {
      const reply = await new Browser().signUp(username as string);
      expect(reply.body.error.code).toBe('USERNAME_INVALID');
    }
    const name = `${newName()}abcde`;
    for (const password of [
      '1234567',
      'a'.repeat(129),
      'zzzzzzzzzz',
      'Password1',
      'qwer1234',
      name.toUpperCase(),
    ]) {
      const reply = await new Browser().signUp(name, password);
      expect(reply.body.error.code).toBe('PASSWORD_INVALID');
    }
  });
});

describe('로그인과 로그아웃', () => {
  it('로그아웃하면 그 기기의 세션만 끝난다', async () => {
    const { browser, username } = await member();
    const other = new Browser();
    expect((await other.signIn(username.toUpperCase())).status).toBe(200);
    const cookieless = new Browser();
    expect((await cookieless.call('GET')).status).toBe(401);

    const stolen = { Cookie: `__Host-dutchday_session=${other.token}` };
    expect((await other.call('POST', '/logout')).status).toBe(200);
    expect(other.token).toBeUndefined();
    // 쿠키를 베껴 두었어도 서버에서 끝났다.
    const replay = await send(h.env, 'GET', '/api/account', { headers: stolen });
    expect(replay.status).toBe(401);
    expect(replay.headers.getSetCookie().join()).toContain('Max-Age=0');
    expect((await browser.call('GET')).body.username).toBe(username);
    // 이미 로그아웃했어도 성공이다.
    expect((await other.call('POST', '/logout')).status).toBe(200);
  });

  it('아이디가 없을 때와 비밀번호가 틀릴 때의 답이 같다', async () => {
    const { username } = await member();
    const wrong = await new Browser().signIn(username, 'wrong password');
    const nobody = await new Browser().signIn(newName(), 'wrong password');
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('LOGIN_FAILED');
    expect([nobody.status, nobody.body]).toEqual([wrong.status, wrong.body]);
  });

  it('유효 기간이 지난 세션은 쓸 수 없고 정리 때 지워진다', async () => {
    const { browser, username } = await member();
    await h.db
      .prepare(
        `UPDATE user_sessions SET expires_at = 1
         WHERE user_id = (SELECT user_id FROM users WHERE username = ?)`,
      )
      .bind(username)
      .run();
    expect((await browser.call('GET')).status).toBe(401);
    await new Browser().signIn(newName(), 'wrong password');
    const later = Date.now() + LOGIN_LIMITS.windowMs + 1;
    await h.db.exec("UPDATE system_meta SET lease_until = 0 WHERE key = 'purge'");
    await purgeExpired(h.db, later);
    expect(await count('user_sessions', 'expires_at = 1')).toBe(0);
    expect(await count('login_attempts')).toBe(0);
    expect(await count('users', `username = '${username}'`)).toBe(1);
    expect(SESSION_TTL_MS).toBeGreaterThan(0);
  });

  it(`로그인된 기기는 ${MAX_SESSIONS}대까지다`, async () => {
    const { browser, username } = await member();
    const id = await h.db
      .prepare('SELECT user_id FROM users WHERE username = ?')
      .bind(username)
      .first<string>('user_id');
    await h.db.batch(
      Array.from({ length: MAX_SESSIONS - 1 }, (_, index) =>
        h.db
          .prepare('INSERT INTO user_sessions VALUES (?, ?, ?, ?, ?)')
          .bind(String(index).padStart(64, 'f'), id, 'x', Date.now() + 1000, 9e15),
      ),
    );
    const latest = new Browser();
    await h.db
      .prepare('UPDATE user_sessions SET created_at = 5 WHERE user_id = ? AND created_at > ?')
      .bind(id, Date.now() + 500)
      .run();
    await h.db
      .prepare('UPDATE user_sessions SET created_at = 1 WHERE data_key != ?')
      .bind('x')
      .run();
    expect((await latest.signIn(username)).status).toBe(200);
    expect(await count('user_sessions', `user_id = '${id}'`)).toBe(MAX_SESSIONS);
    expect((await browser.call('GET')).status).toBe(401);
    expect((await latest.call('GET')).status).toBe(200);
  });
});

describe('로그인 실패 제한', () => {
  const failFrom = async (ip: string, username: string, times: number): Promise<number[]> => {
    const replies = await Promise.all(
      Array.from({ length: times }, () => new Browser(ip).signIn(username, 'wrong password')),
    );
    return replies.map((reply) => reply.status);
  };

  it('같은 아이디와 주소로 틀리면 막고, 다른 곳의 주인은 로그인할 수 있다', async () => {
    const { username } = await member();
    const statuses = await failFrom('192.0.2.1', username, LOGIN_LIMITS.pair + 5);
    expect(statuses.filter((status) => status === 401)).toHaveLength(LOGIN_LIMITS.pair);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);

    // 막힌 동안에는 맞는 비밀번호도 받지 않는다.
    const blocked = await new Browser('192.0.2.1').signIn(username);
    expect([blocked.status, blocked.body.error.code]).toEqual([429, 'LOGIN_BLOCKED']);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
    // 남이 일부러 틀려 주인의 계정을 잠글 수 없다.
    expect((await new Browser('192.0.2.2').signIn(username)).status).toBe(200);

    await h.db.exec('UPDATE login_attempts SET reset_at = 1');
    expect((await new Browser('192.0.2.1').signIn(username)).status).toBe(200);
  });

  it('IPv6 는 /64 대역을 한 주소로 센다', async () => {
    const { username } = await member();
    for (let index = 0; index < LOGIN_LIMITS.pair; index += 1) {
      await new Browser(`2001:db8:1:2::${index}`).signIn(username, 'wrong password');
    }
    expect((await new Browser('2001:db8:1:2:ffff::1').signIn(username)).status).toBe(429);
    expect((await new Browser('2001:db8:1:3::1').signIn(username)).status).toBe(200);
  });

  it('여러 주소로 나눠 틀려도 아이디 전체 상한에서 막는다', async () => {
    const { username } = await member();
    const seed = async (attempts: number): Promise<number> => {
      await h.db.exec('DELETE FROM login_attempts');
      await new Browser().signIn(username, 'wrong password');
      await h.db.exec(`UPDATE login_attempts SET attempts = ${attempts} WHERE attempts = 1`);
      // 새 주소라 주소와 조합의 기록은 없고 아이디의 기록만 이어진다.
      return (await new Browser().signIn(username)).status;
    };
    expect(await seed(LOGIN_LIMITS.username - 1)).toBe(200);
    expect(await seed(LOGIN_LIMITS.username)).toBe(429);
  });

  it('로그인 한 번은 지난 기록을 오래된 것부터 상한까지만 지우고, 남은 기록은 로그인을 막지 않는다', async () => {
    const { username } = await member();
    await h.db.exec('DELETE FROM login_attempts');
    const EXTRA = 50;
    await h.db
      .prepare(
        `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
         INSERT INTO login_attempts SELECT 'old-' || printf('%04d', i), 99, i FROM s`,
      )
      .bind(EXPIRED_ATTEMPTS_PER_LOGIN + EXTRA)
      .run();
    const old = async (): Promise<unknown> =>
      h.db
        .prepare(
          "SELECT COUNT(*) AS n, MIN(reset_at) AS first FROM login_attempts WHERE subject LIKE 'old-%'",
        )
        .first();
    expect((await new Browser().signIn(username)).status).toBe(200);
    expect(await old()).toEqual({ n: EXTRA, first: EXPIRED_ATTEMPTS_PER_LOGIN + 1 });
    expect((await new Browser().signIn(username)).status).toBe(200);
    expect(await old()).toEqual({ n: 0, first: null });
  });

  it('성공하면 조합의 기록이 지워진다', async () => {
    const { username } = await member();
    const browser = new Browser();
    for (let round = 0; round < 2; round += 1) {
      for (let index = 0; index < LOGIN_LIMITS.pair - 1; index += 1) {
        expect((await browser.signIn(username, 'wrong password')).status).toBe(401);
      }
      expect((await browser.signIn(username)).status).toBe(200);
    }
  });

  it('한 주소에서 여러 아이디를 틀려도 막고, 자기 계정으로 로그인해 되돌릴 수 없다', async () => {
    const { username } = await member();
    const browser = new Browser();
    for (let index = 0; index < LOGIN_LIMITS.client; index += 1) {
      if (index === 5) expect((await browser.signIn(username)).status).toBe(200);
      expect((await browser.signIn(newName(), 'wrong password')).status).toBe(401);
    }
    expect((await browser.signIn(username)).status).toBe(429);
    expect((await new Browser().signIn(username)).status).toBe(200);
    // 아이디와 주소는 해시로만 남는다.
    const { results } = await h.db.prepare('SELECT * FROM login_attempts').all();
    const dump = JSON.stringify(results);
    expect(results.length).toBeGreaterThan(0);
    expect(dump).not.toContain(browser.ip);
    expect(dump).not.toContain('user');
  });
});

describe('복구 코드', () => {
  const NEW_PASSWORD = 'battery staple';
  const recover = (
    browser: Browser,
    username: string,
    code: unknown,
    password = NEW_PASSWORD,
  ): Promise<Reply> =>
    browser.call('POST', '/recover', { username, recovery_code: code, new_password: password });

  const signedUp = async () => {
    const browser = new Browser();
    const username = newName();
    const { body } = await browser.signUp(username);
    return { browser, username, code: body.recovery_code as string };
  };

  it('비밀번호를 다시 정하면 데이터는 남고 모든 기기에서 로그아웃된다. 코드는 한 번만 쓴다', async () => {
    const { browser, username, code } = await signedUp();
    const room = await RoomClient.create(h.env);
    await browser.call('PUT', '/rooms', { rooms: [entry(room)] });
    await browser.call('PUT', '/people', { base_version: 0, ...PEOPLE });

    const lost = new Browser();
    // 비밀번호를 여러 번 틀려 막힌 뒤에도 복구 코드는 쓸 수 있다.
    for (let index = 0; index <= LOGIN_LIMITS.pair; index += 1) {
      await lost.signIn(username, 'wrong password');
    }
    // 소문자, 빈칸, 헷갈리는 글자로 받아 적어도 된다.
    const typed = code.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l');
    const reply = await recover(lost, username, typed);
    expect(reply.status).toBe(200);
    expect(reply.body.recovery_code).toMatch(CODE);
    expect(reply.body.recovery_code).not.toBe(code);
    expect(lost.token).toBeUndefined();

    expect((await browser.call('GET')).status).toBe(401);
    expect((await new Browser().signIn(username)).status).toBe(401);
    expect((await lost.signIn(username, NEW_PASSWORD)).status).toBe(200);
    const { body } = await lost.call('GET');
    expect(body.rooms).toEqual([entry(room)]);
    expect(body.people).toMatchObject(PEOPLE);

    const again = await recover(new Browser(), username, code);
    expect([again.status, again.body.error.code]).toEqual([401, 'RECOVERY_FAILED']);
    expect((await recover(new Browser(), username, reply.body.recovery_code)).status).toBe(200);
  });

  it('같은 코드로 동시에 요청해도 하나만 성공한다', async () => {
    const { username, code } = await signedUp();
    const replies = await Promise.all(
      [1, 2, 3].map((index) => recover(new Browser(), username, code, `new password ${index}`)),
    );
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 401, 401]);
    const winner = replies.findIndex((reply) => reply.status === 200) + 1;
    expect((await new Browser().signIn(username, `new password ${winner}`)).status).toBe(200);
  });

  it('틀린 코드, 없는 아이디, 코드가 없는 예전 계정의 답이 같고 시도 횟수를 센다', async () => {
    const { username, code } = await signedUp();
    const legacy = await signedUp();
    await h.db
      .prepare(
        'UPDATE users SET recovery_code_hash = NULL, recovery_data_key = NULL WHERE username = ?',
      )
      .bind(legacy.username)
      .run();
    expect((await legacy.browser.call('GET')).body.has_recovery_code).toBe(false);
    const replies = await Promise.all([
      recover(new Browser(), username, legacy.code),
      recover(new Browser(), username, 'short'),
      recover(new Browser(), username, 1),
      recover(new Browser(), newName(), code),
      recover(new Browser(), legacy.username, legacy.code),
    ]);
    for (const reply of replies) {
      expect([reply.status, reply.body.error.code]).toEqual([401, 'RECOVERY_FAILED']);
    }
    const browser = new Browser();
    for (let index = 0; index < LOGIN_LIMITS.pair; index += 1) {
      expect((await recover(browser, username, legacy.code)).status).toBe(401);
    }
    expect((await recover(browser, username, code)).status).toBe(429);
    expect((await browser.signIn(username)).status).toBe(200);
  });

  it('새 비밀번호도 흔하거나 아이디와 같으면 거부하고, 코드는 그대로 남는다', async () => {
    const { username, code } = await signedUp();
    for (const password of ['short', 'qwer1234', '00000000']) {
      const reply = await recover(new Browser(), username, code, password);
      expect([reply.status, reply.body.error.code]).toEqual([400, 'PASSWORD_INVALID']);
    }
    expect((await recover(new Browser(), username, code)).status).toBe(200);
  });

  it('재발급은 비밀번호를 다시 확인하고, 예전 코드는 못 쓰게 된다', async () => {
    const { browser, username, code } = await signedUp();
    const renew = (body: unknown): Promise<Reply> => browser.call('POST', '/recovery-code', body);
    expect((await renew({})).status).toBe(400);
    const wrong = await renew({ password: 'wrong password' });
    expect([wrong.status, wrong.body.error.code]).toEqual([403, 'PASSWORD_WRONG']);
    // 틀려도 로그인은 남는다.
    expect((await browser.call('GET')).status).toBe(200);
    const reply = await renew(REMOVE);
    expect(reply.body.recovery_code).toMatch(CODE);
    expect((await recover(new Browser(), username, code)).status).toBe(401);
    expect((await recover(new Browser(), username, reply.body.recovery_code)).status).toBe(200);
  });

  it('예전 횟수(25,000회)로 만든 계정도 로그인하고 복구 코드를 만들 수 있다', async () => {
    const { username } = await signedUp();
    const salt = 'AAAAAAAAAAAAAAAAAAAAAA';
    const old = { password_salt: salt, password_iterations: 25_000 };
    const row = await h.db
      .prepare('SELECT user_id FROM users WHERE username = ?')
      .bind(username)
      .first<{ user_id: string }>();
    const userId = String(row?.user_id);
    const { verifier, secret } = await deriveMaster(PASSWORD, old);
    const wrap = await crypto.subtle.importKey(
      'raw',
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`wrap:${secret}`)),
      'AES-GCM',
      false,
      ['encrypt'],
    );
    await h.db
      .prepare(
        `UPDATE users SET password_salt = ?, password_iterations = ?, password_verifier = ?,
           data_key = ?, recovery_code_hash = NULL, recovery_data_key = NULL WHERE user_id = ?`,
      )
      .bind(salt, 25_000, verifier, await seal(wrap, `key:${userId}`, createRawKey()), userId)
      .run();
    const browser = new Browser();
    expect((await browser.signIn(username)).status).toBe(200);
    const { body } = await browser.call('POST', '/recovery-code', REMOVE);
    expect((await recover(new Browser(), username, body.recovery_code)).status).toBe(200);
    const after = await h.db
      .prepare('SELECT password_iterations AS n FROM users WHERE user_id = ?')
      .bind(userId)
      .first('n');
    expect(after).toBe(15_000);
  });
});

describe('동기화', () => {
  it('한 기기에서 보낸 방과 계좌를 다른 기기에서 받는다. DB 에는 암호문만 있다', async () => {
    const { browser, username } = await member();
    const room = await RoomClient.create(h.env);
    const sent = entry(room, { host_key: room.hostKey, my_member_id: room.members[0] });
    expect((await browser.call('PUT', '/rooms', { rooms: [sent] })).body).toEqual({
      ok: true,
      saved: 1,
      savedRoomIds: [room.roomId],
    });
    const accounts = await browser.call('PUT', '/saved-accounts', {
      base_version: 0,
      accounts: [ACCOUNT],
    });
    const people = await browser.call('PUT', '/people', { base_version: 0, ...PEOPLE });
    expect([accounts.status, people.status]).toEqual([200, 200]);

    const other = new Browser();
    await other.signIn(username);
    expect((await other.call('GET')).body).toEqual({
      username,
      has_recovery_code: true,
      rooms: [sent],
      unreadable_room_ids: [],
      saved_accounts: {
        version: accounts.body.version,
        accounts: [ACCOUNT],
        unreadable: false,
      },
      people: { version: people.body.version, ...PEOPLE, unreadable: false },
      settings: {
        version: 0,
        room_defaults: null,
        group_amounts: null,
        gemini_api_key: null,
        removed_rooms: [],
        unreadable: false,
      },
    });

    const tables = ['users', 'user_sessions', 'user_rooms', 'user_saved_accounts', 'user_people'];
    const rows = await Promise.all(
      tables.map(async (table) => (await h.db.prepare(`SELECT * FROM ${table}`).all()).results),
    );
    const dump = JSON.stringify(rows);
    for (const secret of [
      room.inviteKey,
      room.hostKey,
      '제주',
      FAKE_ACCOUNT,
      PAY_LINK,
      '예금주',
      '모임통장',
      '김하나',
      '등산',
    ]) {
      expect(dump).not.toContain(secret);
    }
  });

  it('나중에 연 기기의 값이 이기고, 없는 키는 채운다', async () => {
    const { browser } = await member();
    const room = await RoomClient.create(h.env);
    const put = (over: Record<string, unknown>): Promise<Reply> =>
      browser.call('PUT', '/rooms', { rooms: [entry(room, over)] });
    await put({ title: '새 이름', visited_at: 2000 });
    await put({ title: '옛 이름', visited_at: 1000, host_key: room.hostKey, my_member_id: '' });
    expect((await browser.call('GET')).body.rooms).toEqual([
      entry(room, {
        title: '새 이름',
        visited_at: 2000,
        host_key: room.hostKey,
        my_member_id: '',
      }),
    ]);
  });

  it('재발급 전의 옛 키가 새 키를 덮지 못하고, 맞는 키가 없으면 저장하지 않는다', async () => {
    const { browser } = await member();
    const room = await RoomClient.create(h.env);
    const old = entry(room, { host_key: room.hostKey, visited_at: 9000 });
    const newInvite = newId('invite');
    const { room: before } = await room.view();
    const reissued = await room.call('POST', '/reissue-keys', {
      key: 'host',
      version: before.version,
      body: { new_invite_key: newInvite },
    });
    expect(reissued.status).toBe(200);
    await browser.call('PUT', '/rooms', { rooms: [entry(room, { invite_key: newInvite })] });
    await browser.call('PUT', '/rooms', { rooms: [old] });
    const [saved] = (await browser.call('GET')).body.rooms;
    expect([saved.invite_key, saved.host_key]).toEqual([newInvite, room.hostKey]);

    const fresh = (await member()).browser;
    const gone = new RoomClient(h.env, 1);
    const wrong = await RoomClient.create(h.env);
    const reply = await fresh.call('PUT', '/rooms', {
      rooms: [entry(gone), entry(wrong, { invite_key: newId('wrong') })],
    });
    expect([reply.status, reply.body.savedRoomIds]).toEqual([200, []]);
  });

  it('총무를 넘긴 기기가 총무 키 없이 다시 보내면 계정의 옛 총무 키가 지워진다', async () => {
    const { browser } = await member();
    const room = await RoomClient.create(h.env);
    await browser.call('PUT', '/rooms', { rooms: [entry(room, { host_key: room.hostKey })] });
    const handed = await room.call('PATCH', '', {
      key: 'host',
      version: 1,
      body: { host_member_id: room.members[1], new_host_key: newId('host') },
    });
    expect(handed.status).toBe(200);
    await browser.call('PUT', '/rooms', { rooms: [entry(room)] });
    const [saved] = (await browser.call('GET')).body.rooms;
    expect([saved.invite_key, saved.host_key]).toEqual([room.inviteKey, undefined]);
  });

  it('초대키 없이 총무 키만 있던 방을 넘기면 계정에 막힌 총무 키가 남지 않는다', async () => {
    const [{ browser }, other] = [await member(), (await member()).browser];
    const [room, kept] = [await RoomClient.create(h.env), await RoomClient.create(h.env)];
    const hostOnly = { ...entry(room, { host_key: room.hostKey }), invite_key: undefined };
    for (const each of [browser, other]) {
      await each.call('PUT', '/rooms', { rooms: [hostOnly, entry(kept)] });
    }
    expect((await browser.call('GET')).body.rooms).toHaveLength(2);
    await room.call('PATCH', '', {
      key: 'host',
      version: 1,
      body: { host_member_id: room.members[1], new_host_key: newId('host') },
    });

    const reply = await browser.call('PUT', '/rooms', {
      rooms: [{ ...hostOnly, host_key: undefined }],
    });
    expect([reply.status, reply.body.savedRoomIds]).toEqual([200, []]);
    expect((await browser.call('GET')).body.rooms).toEqual([entry(kept)]);
    // 남의 계정에 있는 같은 방은 건드리지 않는다.
    expect(await count('user_rooms', `room_id = '${room.roomId}'`)).toBe(1);
  });

  it('목록에서 지우면 다른 기기에서도 사라지고 방은 남는다. 방을 지우면 목록에서도 사라진다', async () => {
    const { browser } = await member();
    const [kept, deleted] = [await RoomClient.create(h.env), await RoomClient.create(h.env)];
    await browser.call('PUT', '/rooms', { rooms: [entry(kept), entry(deleted)] });
    await browser.call('DELETE', `/rooms/${kept.roomId}`);
    expect((await kept.call('GET', '')).status).toBe(200);
    await deleted.call('DELETE', '', { key: 'host' });
    expect((await browser.call('GET')).body.rooms).toEqual([]);
  });

  it('일부만 저장되면 저장된 방의 ID 만 돌려준다', async () => {
    const { browser } = await member();
    const [good, wrong] = [await RoomClient.create(h.env), await RoomClient.create(h.env)];
    const reply = await browser.call('PUT', '/rooms', {
      rooms: [
        entry(good),
        entry(wrong, { invite_key: newId('wrong') }),
        entry(new RoomClient(h.env, 1)),
      ],
    });
    expect(reply.body).toEqual({ ok: true, saved: 1, savedRoomIds: [good.roomId] });
  });

  it('깨진 한 줄이 나머지를 막지 않는다. 방은 다시 보내면 고쳐진다', async () => {
    const { browser, username } = await member();
    const [good, broken] = [await RoomClient.create(h.env), await RoomClient.create(h.env)];
    await browser.call('PUT', '/rooms', { rooms: [entry(good), entry(broken)] });
    await browser.call('PUT', '/saved-accounts', { base_version: 0, accounts: [ACCOUNT] });
    await browser.call('PUT', '/people', { base_version: 0, ...PEOPLE });
    const id = `(SELECT user_id FROM users WHERE username = '${username}')`;
    await h.db
      .prepare(`UPDATE user_rooms SET sealed = 'broken!' WHERE user_id = ${id} AND room_id = ?`)
      .bind(broken.roomId)
      .run();
    await h.db.exec(`UPDATE user_saved_accounts SET sealed = 'AAAA' WHERE user_id = ${id}`);
    const view = await browser.call('GET');
    expect(view.status).toBe(200);
    expect(view.body.rooms).toEqual([entry(good)]);
    expect(view.body.unreadable_room_ids).toEqual([broken.roomId]);
    expect(view.body.saved_accounts).toMatchObject({ accounts: [], unreadable: true });
    expect(view.body.people).toMatchObject({ ...PEOPLE, unreadable: false });

    const healed = await browser.call('PUT', '/rooms', { rooms: [entry(broken)] });
    expect(healed.body.savedRoomIds).toEqual([broken.roomId]);
    await browser.call('PUT', '/saved-accounts', {
      base_version: view.body.saved_accounts.version,
      accounts: [ACCOUNT],
    });
    const { body } = await browser.call('GET');
    expect(body.rooms).toHaveLength(2);
    expect(body.saved_accounts).toMatchObject({ accounts: [ACCOUNT], unreadable: false });
  });

  it('세션의 감싼 키가 깨졌으면 500 이 아니라 다시 로그인하게 한다', async () => {
    const { browser, username } = await member();
    await h.db.exec(
      `UPDATE user_sessions SET data_key = 'AAAA' WHERE user_id =
         (SELECT user_id FROM users WHERE username = '${username}')`.replaceAll('\n', ' '),
    );
    const reply = await browser.call('GET');
    expect([reply.status, reply.body.error.code]).toEqual([401, 'LOGIN_REQUIRED']);
    expect(browser.token).toBeUndefined();
  });

  it('계좌는 5개까지이고 대표는 하나다. 비울 수도 있다', async () => {
    const { browser } = await member();
    const five = Array.from({ length: 5 }, (_, index) => ({
      ...ACCOUNT,
      id: newId('account'),
      alias: index === 0 ? '' : `통장 ${index}`,
      is_default: index === 2,
    }));
    const put = (accounts: unknown[], version: number): Promise<Reply> =>
      browser.call('PUT', '/saved-accounts', { base_version: version, accounts });
    const first = await put(five, 0);
    expect((await browser.call('GET')).body.saved_accounts.accounts).toEqual(five);
    const { version } = first.body;
    const bad = [
      [...five, { ...ACCOUNT, is_default: false }],
      five.map((item) => ({ ...item, is_default: false })),
      five.map((item) => ({ ...item, is_default: true })),
      [five[2], five[2]],
      [{ ...ACCOUNT, alias: 'a'.repeat(21) }],
      [{ ...ACCOUNT, id: 'short' }],
      [{ ...ACCOUNT, account_no: '0' }],
    ];
    for (const accounts of bad) expect((await put(accounts, version)).status).toBe(400);
    expect((await put([], version)).status).toBe(200);
    expect((await browser.call('GET')).body.saved_accounts.accounts).toEqual([]);
  });

  it('증권사와 직접 적은 은행 이름을 동기화하고, 빈 값·20자 초과·제어 문자는 거부한다', async () => {
    const { browser } = await member();
    const accounts = ['토스증권', '산림조합'].map((bank_name, index) => ({
      ...ACCOUNT,
      id: newId('account'),
      bank_name,
      is_default: index === 0,
    }));
    const put = (body: unknown[], version: number): Promise<Reply> =>
      browser.call('PUT', '/saved-accounts', { base_version: version, accounts: body });
    const saved = await put(accounts, 0);
    expect(saved.status).toBe(200);
    expect((await browser.call('GET')).body.saved_accounts.accounts).toEqual(accounts);
    for (const bank_name of ['', ' 산림조합', '가'.repeat(21), '산림\u0007조합']) {
      const reply = await put([{ ...ACCOUNT, bank_name }], saved.body.version);
      expect(reply.status, JSON.stringify(bank_name)).toBe(400);
    }
  });

  it('다른 기기가 먼저 바꾼 목록을 덮어쓰지 않는다', async () => {
    const { browser } = await member();
    for (const [path, body] of [
      ['/saved-accounts', { accounts: [ACCOUNT] }],
      ['/people', PEOPLE],
    ] as const) {
      const put = (version: number): Promise<Reply> =>
        browser.call('PUT', path, { base_version: version, ...body });
      const replies = await Promise.all([put(0), put(0)]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
      const version = replies.find((reply) => reply.status === 200)?.body.version as number;
      const stale = await put(version - 1);
      expect([stale.status, stale.body.error.code]).toEqual([409, 'VERSION_CONFLICT']);
      expect((await put(version)).body.version).toBeGreaterThan(version);
    }
  });

  it('예전에 하나만 저장한 계좌는 대표 계좌로 읽는다', async () => {
    const userId = newId('user');
    const key = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    const { bank_name, account_no, account_holder, kakaopay_link } = ACCOUNT;
    const old = { bank_name, account_no, account_holder, kakaopay_link };
    await h.db
      .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)')
      .bind(userId, newName(), 'salt', 1000, 'f'.repeat(64), 'key', 1)
      .run();
    await h.db
      .prepare('INSERT INTO user_saved_accounts VALUES (?, ?, 7)')
      .bind(userId, await seal(key, `account:${userId}`, JSON.stringify({ ...old, saved_at: 7 })))
      .run();
    const reply = await readAll(h.db, { userId, username: 'x', tokenHash: '', key }, Date.now());
    const { saved_accounts: saved } = (await reply.json()) as { saved_accounts: unknown };
    expect(saved).toEqual({
      version: 7,
      accounts: [
        { ...old, id: expect.stringMatching(/^[\w-]{22,}$/), alias: '', is_default: true },
      ],
      unreadable: false,
    });
  });

  it('참여자 100명과 그룹 30개를 저장하고, 넘거나 어긋나면 거부한다', async () => {
    const { browser } = await member();
    const names = Array.from({ length: 100 }, (_, index) => `${'가'.repeat(17)}${100 + index}`);
    const groups = Array.from({ length: 30 }, (_, index) => ({
      name: `${'나'.repeat(18)}${10 + index}`,
      members: Array.from({ length: 50 }, (__, member) => member + index),
    }));
    const put = (body: object): Promise<Reply> =>
      browser.call('PUT', '/people', { base_version: 0, names, groups, ...body });
    for (const bad of [
      { names: [...names, '한 명 더'] },
      { names: ['같은 이름', '같은 이름'], groups: [] },
      { groups: [...groups, { name: '하나 더', members: [0] }] },
      { groups: [groups[0], groups[0]] },
      { groups: [{ name: '빈 그룹', members: [] }] },
      { groups: [{ name: '없는 사람', members: [100] }] },
      { groups: [{ name: '두 번', members: [1, 1] }] },
    ]) {
      expect((await put(bad)).status).toBe(400);
    }
    expect((await put({})).status).toBe(200);
    expect((await browser.call('GET')).body.people).toMatchObject({ names, groups });
  });

  it('잘못된 값은 고치지 않고 거부한다', async () => {
    const { browser } = await member();
    const room = await RoomClient.create(h.env);
    const cases: [string, unknown, string?][] = [
      ['/rooms', { rooms: [] }],
      ['/rooms', { rooms: [entry(room), entry(room)] }],
      ['/rooms', { rooms: [entry(room, { invite_key: 'short' })] }],
      ['/rooms', { rooms: [entry(room, { memo: 'x' })] }],
      ['/rooms', { rooms: Array.from({ length: MAX_USER_ROOMS + 1 }, () => entry(room)) }],
      [
        '/saved-accounts',
        { base_version: 0, accounts: [{ ...ACCOUNT, kakaopay_link: 'https://evil.test/x' }] },
        'KAKAOPAY_LINK_INVALID',
      ],
    ];
    for (const [path, body, code = 'INVALID_INPUT'] of cases) {
      const reply = await browser.call('PUT', path, body);
      expect([reply.status, reply.body.error.code]).toEqual([400, code]);
    }
  });

  it(`방은 최근 ${MAX_USER_ROOMS}개까지 남긴다`, async () => {
    const { browser, username } = await member();
    const rooms = await Promise.all(
      Array.from({ length: MAX_USER_ROOMS + 1 }, () => RoomClient.create(h.env, 1)),
    );
    const entries = rooms.map((room, index) => entry(room, { visited_at: index }));
    await browser.call('PUT', '/rooms', { rooms: entries.slice(0, MAX_USER_ROOMS) });
    await browser.call('PUT', '/rooms', { rooms: entries.slice(MAX_USER_ROOMS) });
    const id = `(SELECT user_id FROM users WHERE username = '${username}')`;
    expect(await count('user_rooms', `user_id = ${id}`)).toBe(MAX_USER_ROOMS);
    expect(await count('user_rooms', `user_id = ${id} AND room_id = '${rooms[0]?.roomId}'`)).toBe(
      0,
    );
  });
});

describe('새 방 기본 설정과 내 API 키', () => {
  /** 진짜 키가 아니다. */
  const OWN = `AIza${'-own-test-key'.repeat(2)}`;
  const DEFAULTS = {
    rounding_unit: 1000,
    rounding_mode: 'ceil',
    merge_transfers: true,
    require_approval: true,
    my_name: '김지영',
    include_pay_info: true,
    include_items: false,
  };
  const put = (browser: Browser, body: unknown): Promise<Reply> =>
    browser.call('PUT', '/settings', body);

  it('옛 화면이 전달 메시지 항목 없이 저장하면 계좌는 끄고 지출 항목은 켠 것으로 둔다', async () => {
    const { browser } = await member();
    const old: Partial<typeof DEFAULTS> = { ...DEFAULTS };
    delete old.include_pay_info;
    delete old.include_items;
    expect((await put(browser, { room_defaults: old })).status).toBe(200);
    const { body } = await browser.call('GET');
    expect(body.settings).toMatchObject({
      room_defaults: { ...old, include_pay_info: false, include_items: true },
    });
  });

  it('보낸 항목만 바꿔 다른 기기로 잇고, DB 에는 암호문만 있다', async () => {
    const { browser, username } = await member();
    const people = await browser.call('PUT', '/people', { base_version: 0, ...PEOPLE });
    expect((await put(browser, { room_defaults: DEFAULTS })).status).toBe(200);
    const saved = await put(browser, { gemini_api_key: OWN });
    const other = new Browser();
    await other.signIn(username);
    const { body } = await other.call('GET');
    expect(body.settings).toEqual({
      version: saved.body.version,
      room_defaults: DEFAULTS,
      group_amounts: null,
      gemini_api_key: OWN,
      removed_rooms: [],
      unreadable: false,
    });
    // 참여자와 한 줄을 쓰지만 참여자의 버전은 그대로라 다른 기기의 저장이 부딪히지 않는다.
    expect(body.people).toEqual({ ...PEOPLE, version: people.body.version, unreadable: false });
    const { results } = await h.db.prepare('SELECT * FROM user_people').all();
    for (const secret of [OWN, '김지영', 'ceil']) {
      expect(JSON.stringify(results)).not.toContain(secret);
    }

    expect((await put(other, { gemini_api_key: null })).status).toBe(200);
    expect((await browser.call('GET')).body.settings).toMatchObject({
      room_defaults: DEFAULTS,
      gemini_api_key: null,
    });
  });

  it('설정이 없던 예전 값도 그대로 읽고, 옛 화면이 참여자만 저장해도 설정이 남는다', async () => {
    const userId = newId('user');
    const key = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    const session = { userId, username: 'x', tokenHash: '', key };
    await h.db
      .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)')
      .bind(userId, newName(), 'salt', 1000, 'f'.repeat(64), 'key', 1)
      .run();
    await h.db
      .prepare('INSERT INTO user_people (user_id, sealed, saved_at) VALUES (?, ?, 5)')
      .bind(userId, await seal(key, `people:${userId}`, JSON.stringify(PEOPLE)))
      .run();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const view = async (): Promise<any> => (await readAll(h.db, session, Date.now())).json();
    expect(await view()).toMatchObject({
      people: { ...PEOPLE, version: 5, unreadable: false },
      settings: {
        version: 0,
        room_defaults: null,
        group_amounts: null,
        gemini_api_key: null,
        unreadable: false,
      },
    });
    await saveSettings(h.db, session, 10, { room_defaults: DEFAULTS });
    await savePeople(h.db, session, 20, { base_version: 5, names: ['하나'], groups: [] });
    expect(await view()).toMatchObject({
      people: { names: ['하나'], groups: [], version: 20 },
      settings: { room_defaults: DEFAULTS, gemini_api_key: null },
    });
  });

  it('참여자를 저장한 적 없는 계정도 쓰고, 동시에 보낸 다른 항목을 잃지 않는다', async () => {
    const { browser } = await member();
    const replies = await Promise.all([
      put(browser, { room_defaults: DEFAULTS }),
      put(browser, { gemini_api_key: OWN }),
      browser.call('PUT', '/people', { base_version: 0, ...PEOPLE }),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    expect((await browser.call('GET')).body).toMatchObject({
      people: PEOPLE,
      settings: { room_defaults: DEFAULTS, gemini_api_key: OWN },
    });
  });

  it('같은 금액 묶어 보기는 따로 저장해, 옛 화면이 새 방 설정을 저장해도 남는다', async () => {
    const { browser } = await member();
    expect((await put(browser, { group_amounts: false })).status).toBe(200);
    expect((await browser.call('GET')).body.settings).toMatchObject({
      group_amounts: false,
      room_defaults: null,
    });
    expect((await put(browser, { room_defaults: DEFAULTS })).status).toBe(200);
    expect((await browser.call('GET')).body.settings).toMatchObject({
      group_amounts: false,
      room_defaults: DEFAULTS,
    });
  });

  it('잘못된 값을 거부하고, 오류에 키를 넣지 않는다', async () => {
    const { browser } = await member();
    for (const body of [
      {},
      { memo: 1 },
      { room_defaults: null },
      { room_defaults: { ...DEFAULTS, rounding_unit: 5 } },
      { room_defaults: { ...DEFAULTS, rounding_mode: 'x' } },
      { room_defaults: { ...DEFAULTS, merge_transfers: 1 } },
      { room_defaults: { ...DEFAULTS, my_name: '가'.repeat(21) } },
      { room_defaults: { ...DEFAULTS, extra: 1 } },
      { room_defaults: { ...DEFAULTS, include_pay_info: 1 } },
      { room_defaults: { ...DEFAULTS, include_items: 'false' } },
      { room_defaults: { ...DEFAULTS, group_amounts: false } },
      { group_amounts: null },
      { group_amounts: 'false' },
      { gemini_api_key: '' },
      { gemini_api_key: `${OWN} ${OWN}` },
      { gemini_api_key: 'k'.repeat(201) },
      { gemini_api_key: 1 },
    ]) {
      const reply = await put(browser, body);
      expect([reply.status, reply.body.error.code]).toEqual([400, 'INVALID_INPUT']);
      expect(JSON.stringify(reply.body)).not.toContain(OWN);
    }
    expect((await browser.call('GET')).body.settings.version).toBe(0);
  });
});

describe('지운 방 보관함', () => {
  const HOST_KEY = newId('removed-host');
  const gone = (over: Record<string, unknown> = {}) => ({
    room_id: newId('gone'),
    title: '제주 여행',
    invite_key: newId('invite'),
    host_key: HOST_KEY,
    visited_at: 1000,
    removed_at: Date.now() - 1000,
    ...over,
  });
  const change = (browser: Browser, put: unknown[], drop: unknown[] = []): Promise<Reply> =>
    browser.call('PUT', '/settings', { removed_rooms: { put, drop } });
  const removed = async (browser: Browser): Promise<unknown> =>
    (await browser.call('GET')).body.settings.removed_rooms;

  it('넣고 뺀 것만 바꿔 다른 기기로 잇고, 참여자와 설정은 남으며 DB 에는 암호문만 있다', async () => {
    const { browser, username } = await member();
    await browser.call('PUT', '/people', { base_version: 0, ...PEOPLE });
    await browser.call('PUT', '/settings', { group_amounts: false });
    const [first, second] = [gone({ removed_at: 1 + Date.now() - 5000 }), gone()];
    expect((await change(browser, [first])).status).toBe(200);
    const other = new Browser();
    await other.signIn(username);
    // 동시에 넣어도 둘 다 남는다.
    const third = gone({ removed_at: Date.now() - 9000 });
    await Promise.all([change(browser, [second]), change(other, [third])]);
    expect(await removed(other)).toEqual([second, first, third]);
    const { results } = await h.db.prepare('SELECT * FROM user_people').all();
    expect(JSON.stringify(results)).not.toContain(HOST_KEY);

    // 옛 화면이 참여자만 저장해도 보관함이 남는다.
    const { version } = (await other.call('GET')).body.people;
    await other.call('PUT', '/people', { base_version: version, names: ['하나'], groups: [] });
    expect((await change(other, [], [first.room_id, newId('unknown')])).status).toBe(200);
    const { body } = await browser.call('GET');
    expect(body.settings).toMatchObject({ group_amounts: false, removed_rooms: [second, third] });
    expect(body.people.names).toEqual(['하나']);
  });

  it('같은 방을 다시 넣으면 늦게 지운 값을 쓰고 빠진 총무 키는 남긴다', async () => {
    const { browser } = await member();
    const first = gone();
    await change(browser, [first]);
    const again: Record<string, unknown> = { ...first, title: '새 이름', removed_at: Date.now() };
    delete again.host_key;
    await change(browser, [again]);
    expect(await removed(browser)).toEqual([{ ...again, host_key: HOST_KEY }]);
    await change(browser, [{ ...first, title: '옛 이름' }]);
    expect(await removed(browser)).toEqual([{ ...again, host_key: HOST_KEY }]);
  });

  it('30일이 지난 방은 읽을 때 암호문에서도 지우고, 최근 30개까지만 둔다', async () => {
    const userId = newId('user');
    const key = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
    const session = { userId, username: 'x', tokenHash: '', key };
    await h.db
      .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)')
      .bind(userId, newName(), 'salt', 1000, 'f'.repeat(64), 'key', 1)
      .run();
    const save = (now: number, put: unknown[]) =>
      saveSettings(h.db, session, now, { removed_rooms: { put, drop: [] } });
    const read = async (now: number): Promise<{ room_id: string }[]> => {
      const reply = await readAll(h.db, session, now);
      const { settings } = (await reply.json()) as {
        settings: { removed_rooms: { room_id: string }[] };
      };
      return settings.removed_rooms;
    };
    const sealed = () =>
      h.db.prepare('SELECT sealed FROM user_people WHERE user_id = ?').bind(userId).first('sealed');
    const [old, fresh] = [gone({ removed_at: 1000 }), gone({ removed_at: 5000 })];
    await save(5000, [old, fresh]);
    const before = await sealed();
    expect(await read(1000 + REMOVED_ROOM_TTL_MS - 1)).toEqual([fresh, old]);
    expect(await sealed()).toBe(before);
    expect(await read(1000 + REMOVED_ROOM_TTL_MS)).toEqual([fresh]);
    expect(await sealed()).not.toBe(before);
    expect(await read(5000)).toEqual([fresh]);

    const many = Array.from({ length: 30 }, (_, index) => gone({ removed_at: 6000 + index }));
    await save(7000, many);
    const ids = (await read(7000)).map((room) => room.room_id);
    expect(ids).toHaveLength(30);
    expect(ids).not.toContain(fresh.room_id);
    // 넘치면 총무 키가 없는 방부터 버린다. 가장 최근에 지웠어도 총무 방을 밀어내지 않는다.
    const guest: Record<string, unknown> = gone({ removed_at: 7500 });
    delete guest.host_key;
    await save(7500, [guest]);
    expect((await read(7500)).map((room) => room.room_id)).toEqual(ids);
    // 시계가 앞선 기기가 보낸 시각은 지금으로 줄인다.
    await save(8000, [gone({ removed_at: 9e14, visited_at: 9e14 })]);
    expect((await read(8000))[0]).toMatchObject({ removed_at: 8000, visited_at: 8000 });
  });

  it('잘못된 값을 거부하고, 계정을 삭제하면 함께 지운다', async () => {
    const { browser, username } = await member();
    const room = gone();
    for (const [put, drop] of [
      [[room, room], []],
      [[room], [room.room_id]],
      [[{ ...room, memo: 'x' }], []],
      [[{ ...room, removed_at: undefined }], []],
      [[{ ...room, host_key: 'short' }], []],
      [[], ['short']],
      [Array.from({ length: 31 }, () => gone()), []],
      [[], Array.from({ length: 101 }, () => newId('drop'))],
    ] as const) {
      const reply = await change(browser, [...put], [...drop]);
      expect([reply.status, reply.body.error.code]).toEqual([400, 'INVALID_INPUT']);
      expect(JSON.stringify(reply.body)).not.toContain(HOST_KEY);
    }
    await change(browser, [room]);
    const id = await h.db
      .prepare('SELECT user_id FROM users WHERE username = ?')
      .bind(username)
      .first<string>('user_id');
    expect(await count('user_people', `user_id = '${id}'`)).toBe(1);
    await browser.call('DELETE', '', REMOVE);
    expect(await count('user_people', `user_id = '${id}'`)).toBe(0);
  });
});

describe('탈퇴와 접근', () => {
  it('계정 삭제는 비밀번호를 다시 확인하고, 여러 번 틀리면 막는다', async () => {
    const { browser, username } = await member();
    expect((await browser.call('DELETE', '', {})).status).toBe(400);
    for (let index = 0; index < LOGIN_LIMITS.pair; index += 1) {
      const wrong = await browser.call('DELETE', '', { password: 'wrong password' });
      expect([wrong.status, wrong.body.error.code]).toEqual([403, 'PASSWORD_WRONG']);
    }
    expect((await browser.call('DELETE', '', REMOVE)).status).toBe(429);
    expect((await browser.call('GET')).status).toBe(200);
    await h.db.exec('DELETE FROM login_attempts');
    expect((await browser.call('DELETE', '', REMOVE)).status).toBe(200);
    // 지운 계정으로는 다시 로그인할 수 없다.
    expect((await new Browser().signIn(username)).status).toBe(401);
  });

  it('다른 기기를 모두 로그아웃해도 이 기기는 남고, 남의 계정에는 닿지 않는다', async () => {
    const { browser, username } = await member();
    const others = [new Browser(), new Browser()];
    for (const other of others) await other.signIn(username);
    const stranger = await member();
    expect((await browser.call('POST', '/logout-others')).status).toBe(200);
    for (const other of others) expect((await other.call('GET')).status).toBe(401);
    expect((await browser.call('GET')).status).toBe(200);
    expect((await stranger.browser.call('GET')).status).toBe(200);
  });

  it('계정·세션·동기화 데이터를 지우고 방은 남긴다. 아이디는 다시 쓸 수 있다', async () => {
    const { browser, username } = await member();
    const other = new Browser();
    await other.signIn(username);
    const room = await RoomClient.create(h.env);
    await browser.call('PUT', '/rooms', { rooms: [entry(room)] });
    await browser.call('PUT', '/saved-accounts', { base_version: 0, accounts: [ACCOUNT] });
    await browser.call('PUT', '/people', { base_version: 0, ...PEOPLE });
    const id = await h.db
      .prepare('SELECT user_id FROM users WHERE username = ?')
      .bind(username)
      .first<string>('user_id');
    expect((await browser.call('DELETE', '', REMOVE)).status).toBe(200);
    for (const table of [
      'users',
      'user_sessions',
      'user_rooms',
      'user_saved_accounts',
      'user_people',
    ]) {
      expect(await count(table, `user_id = '${id}'`)).toBe(0);
    }
    expect((await other.call('GET')).status).toBe(401);
    expect((await room.call('GET', '')).status).toBe(200);
    const again = new Browser();
    expect((await again.signUp(username)).status).toBe(201);
    expect((await again.call('GET')).body.rooms).toEqual([]);
  });

  it('세션이 없으면 어떤 데이터도 읽거나 바꿀 수 없다', async () => {
    const calls = [
      ['GET', ''],
      ['DELETE', ''],
      ['PUT', '/rooms'],
      ['DELETE', `/rooms/${newId('room')}`],
      ['PUT', '/saved-accounts'],
      ['PUT', '/people'],
      ['PUT', '/settings'],
      ['POST', '/recovery-code'],
      ['POST', '/logout-others'],
    ] as const;
    for (const [method, path] of calls) {
      const reply = await new Browser().call(method, path, method === 'PUT' ? {} : undefined);
      expect([reply.status, reply.body.error.code]).toEqual([401, 'LOGIN_REQUIRED']);
    }
  });

  it('전용 헤더가 없거나 JSON 이 아닌 요청(다른 사이트의 폼)은 막는다', async () => {
    const { browser } = await member();
    const cookie = `__Host-dutchday_session=${browser.token}`;
    const forged = await send(h.env, 'POST', '/api/account/logout', {
      headers: { Cookie: cookie, 'X-Client-Version': '' },
    });
    expect(forged.status).toBe(426);
    expect((await browser.call('GET')).status).toBe(200);
    const form = await send(h.env, 'POST', '/api/account/login', {
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    expect(form.status).toBe(415);
  });

  it('없는 경로와 메서드', async () => {
    expect((await new Browser().call('GET', '/login')).status).toBe(405);
    expect((await new Browser().call('POST', '/rooms')).headers.get('Allow')).toBe('PUT');
    expect((await new Browser().call('GET', '/nothing')).status).toBe(404);
  });
});
