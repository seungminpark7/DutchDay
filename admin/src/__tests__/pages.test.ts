import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { html } from '../html';
import { kst } from '../pages';
import {
  accessOf,
  ADMIN,
  createAdminHarness,
  open as openWith,
  SECRETS,
  seedRoom,
  seedUser,
} from './harness';
import type { AdminHarness } from './harness';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();
const OLD = NOW - 10 * DAY;
const LATER = NOW + 100 * DAY;
const XSS = `<script>alert("x")</script>'&`;

let h: AdminHarness;

const open = (path: string, method = 'GET') =>
  openWith(h.env, path, { method, access: accessOf(ADMIN) });

/** 태그를 뺀 글자. 줄바꿈과 빈칸은 한 칸으로 줄인다. */
const text = (body: string): string =>
  body
    .replace(/<style[\s\S]*?<\/style>/, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

/** 목록의 카드마다 나온 글자. */
const cards = (body: string): string[] => body.split('<li class="card">').slice(1).map(text);

beforeAll(async () => {
  h = await createAdminHarness();
  const { db } = h;
  await seedRoom(db, {
    id: 'jeju0001-room-full-id',
    title: '제주 여행',
    names: ['지영', '민수'],
    removed: ['떠난사람'],
    expenses: 2,
    createdAt: NOW - HOUR,
    expiresAt: LATER,
  });
  await seedRoom(db, {
    id: 'lock0002-room-full-id',
    title: '회식 100%',
    mode: 'quick',
    names: ['하늘'],
    locked: true,
    createdAt: OLD + 3,
    expiresAt: NOW + 3 * DAY,
  });
  await seedRoom(db, {
    id: 'dead0003-room-full-id',
    title: '지난 모임',
    names: ['바다'],
    createdAt: OLD + 2,
    expiresAt: NOW - 50 * HOUR,
  });
  await seedRoom(db, {
    id: 'xss00004-room-full-id',
    title: XSS,
    names: [XSS],
    createdAt: OLD + 1,
    expiresAt: LATER,
  });
  await seedUser(db, {
    username: 'jiyoung',
    createdAt: NOW,
    rooms: [
      'jeju0001-room-full-id',
      'xss00004-room-full-id',
      'lock0002-room-full-id',
      'dead0003-room-full-id',
    ],
    sessions: [LATER, LATER, OLD],
  });
  await seedUser(db, { username: 'min_su', createdAt: OLD });
}, 60_000);

afterAll(() => h.dispose());

describe('응답 공통', () => {
  it('보안 헤더: 저장·색인·프레임을 막고 스크립트를 허용하지 않는다', async () => {
    for (const path of ['/', '/no-such-page']) {
      const { headers } = await open(path);
      expect(headers.get('Cache-Control')).toBe('no-store');
      expect(headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(headers.get('X-Frame-Options')).toBe('DENY');
      expect(headers.get('Referrer-Policy')).toBe('no-referrer');
      const csp = headers.get('Content-Security-Policy') ?? '';
      expect(csp).toMatch(/^default-src 'none'; style-src 'nonce-[0-9a-f-]{36}';/);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toMatch(/script-src|unsafe|https?:/);
    }
  });

  it('PRODUCTION 배지, 관리자 이메일, 새로고침 링크, 스크립트 없음', async () => {
    const { status, headers, body } = await open('/?tab=rooms&q=%EC%A7%80%EC%98%81&page=1');
    expect(status).toBe(200);
    expect(text(body)).toContain('PRODUCTION');
    expect(body).toContain(ADMIN);
    expect(body).toMatch(/href="\/\?tab=rooms&amp;q=%EC%A7%80%EC%98%81"[^>]*>\s*새로고침/);
    const nonce = /nonce-([0-9a-f-]+)/.exec(headers.get('Content-Security-Policy') ?? '')?.[1];
    expect(body).toContain(`<style nonce="${nonce}">`);
    expect(body).not.toMatch(/<script|\sstyle=|\son\w+=/i);
  });

  it('HEAD 는 본문 없이, 없는 경로는 404', async () => {
    const head = await open('/', 'HEAD');
    expect([head.status, head.body]).toEqual([200, '']);
    expect((await open('/api/rooms')).status).toBe(404);
  });

  it('DB 오류는 원문 없이 500', async () => {
    const DB = {
      prepare() {
        throw new Error('D1_ERROR: secret detail');
      },
    } as unknown as D1Database;
    const reply = await openWith({ ...h.env, DB }, '/', { access: accessOf(ADMIN) });
    expect(reply.status).toBe(500);
    expect(reply.body).not.toMatch(/D1_ERROR|secret detail/);
  });
});

describe('운영 현황', () => {
  it('방 집계와 테이블 행 수', async () => {
    const body = text((await open('/')).body);
    for (const expected of [
      '전체 4',
      '활성 2',
      '확정 잠금 1',
      '7일 내 만료 예정 1',
      '만료 대기 1',
      '24시간 생성 1',
      '24시간 수정 1',
      'users 2',
      'user_sessions 3',
      'user_rooms 4',
      'members 6',
      'expenses 2',
      'transfers 0',
      'ocr_calls 0',
      'audit_logs 0',
      'write_ops 0',
    ]) {
      expect(body).toContain(expected);
    }
  });

  it('Cron 상태는 KST 로 보이고 48시간을 넘긴 방이 있으면 경고한다', async () => {
    const before = text((await open('/')).body);
    expect(before).toContain('마지막 성공 (KST) 없음');
    expect(before).toContain('경고: 48시간 넘게 정리 안 됨');
    expect(before).toContain('가장 오래 기다린 방 50.0시간');

    await h.db
      .prepare(
        `UPDATE system_meta SET last_started_at = ?, last_success_at = ?, last_deleted_rooms = 7,
           last_deleted_rows = 1234, last_error_code = 'SQLITE_BUSY'`,
      )
      .bind(Date.UTC(2026, 11, 23, 19, 10), Date.UTC(2026, 11, 23, 19, 11))
      .run();
    await h.db
      .prepare("UPDATE rooms SET expires_at = ? WHERE room_id LIKE 'dead%'")
      .bind(NOW - 47 * HOUR)
      .run();
    const after = text((await open('/?tab=unknown')).body);
    expect(after).toContain('마지막 시작 (KST) 2026-12-24 04:10');
    expect(after).toContain('마지막 성공 (KST) 2026-12-24 04:11');
    expect(after).toContain('지운 방 7');
    expect(after).toContain('지운 행 1,234');
    expect(after).toContain('SQLITE_BUSY');
    expect(after).not.toContain('경고: 48시간');
  });
});

describe('계정 목록', () => {
  it('최신순으로 아이디, 방 수, 활성 세션 수, 최근 방 3개와 참여자를 보여 준다', async () => {
    const { body } = await open('/?tab=accounts');
    expect(text(body)).toContain('암호화되어 조회할 수 없습니다');
    const [first = '', second = ''] = cards(body);
    expect(first).toContain('jiyoung');
    expect(first).toContain(`가입 (KST) ${kst(NOW)}`);
    expect(first).toContain('연결된 방 4');
    expect(first).toContain('활성 세션 2');
    expect(first).toMatch(/제주 여행 지영 총무 민수/);
    expect(first).toContain('회식 100%');
    expect(first).not.toContain('지난 모임');
    expect(first).not.toContain('떠난사람');
    expect(second).toContain('min_su');
    expect(second).toContain('연결된 방 0');
  });

  it('아이디 일부로 찾고 와일드카드는 글자로 본다', async () => {
    expect(cards((await open('/?tab=accounts&q=YOUNG')).body)).toHaveLength(1);
    expect(cards((await open('/?tab=accounts&q=_')).body)[0]).toContain('min_su');
    expect(cards((await open('/?tab=accounts&q=%25')).body)).toHaveLength(0);
  });
});

describe('방 및 참여자', () => {
  it('최신순으로 제목, 종류, 상태, 지출 건수, 참여자를 보여 준다', async () => {
    const { body } = await open('/?tab=rooms');
    const [jeju = '', locked = '', expired = ''] = cards(body);
    expect(jeju).toMatch(/제주 여행 활성 지영 총무 민수/);
    expect(jeju).toContain('jeju0001 jeju0001-room-full-id');
    expect(jeju).toContain('종류 trip');
    expect(jeju).toContain('지출 2건');
    expect(jeju).not.toContain('떠난사람');
    expect(locked).toMatch(/회식 100% 확정/);
    expect(locked).toContain('종류 quick');
    expect(expired).toMatch(/지난 모임 만료/);
  });

  it.each([
    ['제목', '제주', '제주 여행'],
    ['닉네임', '민수', '제주 여행'],
    ['방 ID', 'LOCK0002', '회식 100%'],
    ['와일드카드 글자', '0%', '회식 100%'],
  ])('%s 일부로 찾는다', async (_, query, title) => {
    const found = cards((await open(`/?tab=rooms&q=${encodeURIComponent(query)}`)).body);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(title);
  });

  it('나간 참여자의 이름이나 SQL 조각으로는 찾지 못한다', async () => {
    for (const query of ['떠난사람', "' OR 1=1 --"]) {
      const { status, body } = await open(`/?tab=rooms&q=${encodeURIComponent(query)}`);
      expect(status).toBe(200);
      expect(cards(body)).toHaveLength(0);
    }
  });
});

describe('XSS 이스케이프', () => {
  it('html 태그는 끼워 넣은 값과 배열을 모두 이스케이프한다', () => {
    expect(html`<p title="${'"'}">${['<b>', html`<i>${'&'}</i>`]}${null}${0}</p>`.text).toBe(
      '<p title="&quot;">&lt;b&gt;<i>&amp;</i>0</p>',
    );
  });

  it('방 제목, 닉네임, 검색어, 이메일의 태그가 그대로 나오지 않는다', async () => {
    const escaped = '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;&#39;&amp;';
    for (const path of [
      '/?tab=rooms',
      '/?tab=accounts',
      `/?tab=rooms&q=${encodeURIComponent(XSS)}`,
    ]) {
      const { body } = await open(path);
      expect(body).not.toContain('<script');
      expect(body).toContain(escaped);
    }
    const email = '"><script>@example.com';
    const reply = await openWith({ ...h.env, ADMIN_ALLOWED_EMAIL: email }, '/', {
      access: accessOf(email),
    });
    expect(reply.status).toBe(200);
    expect(reply.body).not.toContain('<script');
  });
});

describe('읽기 전용과 민감 컬럼', () => {
  const PRIVATE =
    /account_no|account_holder|bank_name|kakaopay|sealed|data_key|password|token_hash|key_hash|code_hash/i;

  it('응답에 계좌, 암호문, 키와 해시가 없다', async () => {
    for (const path of ['/', '/?tab=accounts', '/?tab=rooms', '/?tab=rooms&q=jeju']) {
      const { body } = await open(path);
      for (const [name, value] of Object.entries(SECRETS)) {
        const needle = name === 'token' ? value.repeat(20) : value;
        expect(body.includes(needle), `${path} ${name}`).toBe(false);
      }
      expect(body).not.toMatch(PRIVATE);
    }
  });

  it('실행한 SQL 은 모두 SELECT 이고 민감 컬럼과 SELECT * 를 쓰지 않는다', async () => {
    h.statements.length = 0;
    for (const tab of ['overview', 'accounts', 'rooms']) await open(`/?tab=${tab}`);
    expect(h.statements.length).toBeGreaterThan(6);
    for (const sql of h.statements) {
      expect(sql).toMatch(/^SELECT\b/);
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|PRAGMA)\b/i);
      expect(sql).not.toMatch(PRIVATE);
      expect(sql.replaceAll('COUNT(*)', '')).not.toContain('*');
    }
  });
});

// 앞의 테스트가 전체 건수를 확인하므로 행을 많이 넣는 이 묶음은 맨 뒤에 둔다.
describe('쪽 나누기', () => {
  beforeAll(async () => {
    for (let index = 0; index < 51; index += 1) {
      const id = String(index).padStart(2, '0');
      await seedUser(h.db, { username: `bulk${id}`, createdAt: OLD - index });
      await seedRoom(h.db, {
        id: `bulk${id}-room`,
        title: `묶음${id}`,
        createdAt: OLD - index,
        expiresAt: LATER,
      });
    }
  }, 60_000);

  it('계정은 50건, 방은 30건씩 나누고 검색어를 유지한다', async () => {
    const accounts = await open('/?tab=accounts&q=bulk');
    expect(cards(accounts.body)).toHaveLength(50);
    expect(accounts.body).toContain('href="/?tab=accounts&amp;q=bulk&amp;page=2"');
    expect(cards((await open('/?tab=accounts&q=bulk&page=2')).body)).toHaveLength(1);

    const rooms = await open('/?tab=rooms&q=bulk');
    expect(cards(rooms.body)).toHaveLength(30);
    expect(cards((await open('/?tab=rooms&q=bulk&page=2')).body)).toHaveLength(21);
    expect(text(rooms.body)).toContain('1 / 2');
  });

  it('범위를 벗어나거나 틀린 쪽 번호도 200 이다', async () => {
    expect(text((await open('/?tab=rooms&q=bulk&page=999')).body)).toContain('2 / 2');
    for (const page of ['0', '-1', 'x', '9999999999']) {
      expect(text((await open(`/?tab=rooms&q=bulk&page=${page}`)).body)).toContain('1 / 2');
    }
  });
});
