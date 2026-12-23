import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLIENT_VERSION } from '../../lib/api';
import worker from '../index';
import { LOGIN_LIMITS, MAX_SESSIONS, MAX_USER_ROOMS, SESSION_TTL_MS } from '../limits';
import { purgeExpired } from '../purge';
import { PASSWORD_ITERATIONS } from '../vault';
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
  bank_name: '국민은행',
  account_no: FAKE_ACCOUNT,
  account_holder: '예금주0',
  kakaopay_link: PAY_LINK,
};

let users = 0;
const newName = (): string => `user_${(users += 1)}`;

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

describe('가입', () => {
  it('쿠키는 HttpOnly·Secure·SameSite=Lax 이고 비밀번호와 토큰 원문은 저장하지 않는다', async () => {
    const browser = new Browser();
    const username = newName();
    const reply = await browser.signUp(username);
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({ username });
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
    for (const username of ['ab', 'a'.repeat(21), '한글아이디', 'a-b-c', 'a b c', '', 1]) {
      const reply = await new Browser().signUp(username as string);
      expect(reply.body.error.code).toBe('USERNAME_INVALID');
    }
    for (const password of ['1234567', 'a'.repeat(129)]) {
      const reply = await new Browser().signUp(newName(), password);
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
  it('한 아이디를 여러 곳에서 틀려도 막고, 시간이 지나면 풀린다', async () => {
    const { username } = await member();
    const tries = await Promise.all(
      Array.from({ length: LOGIN_LIMITS.username + 5 }, () =>
        new Browser().signIn(username, 'wrong password'),
      ),
    );
    const statuses = tries.map((reply) => reply.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(LOGIN_LIMITS.username);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);

    // 막힌 동안에는 맞는 비밀번호도 받지 않는다.
    const blocked = await new Browser().signIn(username);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('LOGIN_BLOCKED');
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);

    await h.db.exec('UPDATE login_attempts SET reset_at = 1');
    expect((await new Browser().signIn(username)).status).toBe(200);
  });

  it('성공하면 아이디의 기록이 지워진다', async () => {
    const { username } = await member();
    const browser = new Browser();
    for (let round = 0; round < 2; round += 1) {
      for (let index = 0; index < LOGIN_LIMITS.username - 1; index += 1) {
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
    expect(dump).not.toContain('user_');
  });
});

describe('동기화', () => {
  it('한 기기에서 보낸 방과 계좌를 다른 기기에서 받는다. DB 에는 암호문만 있다', async () => {
    const { browser, username } = await member();
    const room = await RoomClient.create(h.env);
    const sent = entry(room, { host_key: room.hostKey, my_member_id: room.members[0] });
    expect((await browser.call('PUT', '/rooms', { rooms: [sent] })).body.saved).toBe(1);
    expect(
      (await browser.call('PUT', '/saved-account', { ...ACCOUNT, saved_at: 1000 })).status,
    ).toBe(200);

    const other = new Browser();
    await other.signIn(username);
    expect((await other.call('GET')).body).toEqual({
      username,
      rooms: [sent],
      saved_account: { ...ACCOUNT, saved_at: 1000 },
    });

    const tables = ['users', 'user_sessions', 'user_rooms', 'user_saved_accounts'];
    const rows = await Promise.all(
      tables.map(async (table) => (await h.db.prepare(`SELECT * FROM ${table}`).all()).results),
    );
    const dump = JSON.stringify(rows);
    for (const secret of [room.inviteKey, room.hostKey, '제주', FAKE_ACCOUNT, PAY_LINK, '예금주']) {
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
    expect([reply.status, reply.body.saved]).toEqual([200, 0]);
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

  it('저장한 계좌는 나중 것이 이기고 지울 수 있다', async () => {
    const { browser } = await member();
    const put = (holder: string, savedAt: number): Promise<Reply> =>
      browser.call('PUT', '/saved-account', {
        ...ACCOUNT,
        account_holder: holder,
        kakaopay_link: null,
        saved_at: savedAt,
      });
    await put('나중', 2000);
    await put('먼저', 1000);
    expect((await browser.call('GET')).body.saved_account.account_holder).toBe('나중');
    await browser.call('DELETE', '/saved-account');
    expect((await browser.call('GET')).body.saved_account).toBeNull();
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
      ['/saved-account', { ...ACCOUNT, saved_at: 1, account_no: '0' }],
      [
        '/saved-account',
        { ...ACCOUNT, saved_at: 1, kakaopay_link: 'https://evil.test/x' },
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

describe('탈퇴와 접근', () => {
  it('계정·세션·동기화 데이터를 지우고 방은 남긴다. 아이디는 다시 쓸 수 있다', async () => {
    const { browser, username } = await member();
    const other = new Browser();
    await other.signIn(username);
    const room = await RoomClient.create(h.env);
    await browser.call('PUT', '/rooms', { rooms: [entry(room)] });
    await browser.call('PUT', '/saved-account', { ...ACCOUNT, saved_at: 1 });
    const id = await h.db
      .prepare('SELECT user_id FROM users WHERE username = ?')
      .bind(username)
      .first<string>('user_id');
    expect((await browser.call('DELETE')).status).toBe(200);
    for (const table of ['users', 'user_sessions', 'user_rooms', 'user_saved_accounts']) {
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
      ['PUT', '/saved-account'],
      ['DELETE', '/saved-account'],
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
