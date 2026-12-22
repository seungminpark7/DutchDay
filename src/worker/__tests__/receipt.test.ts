/** 영수증 OCR. Gemini 는 모킹하며 외부로 나가지 않는다. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { CLIENT_VERSION } from '../../lib/api';
import { RECEIPT_MAX_BYTES } from '../../lib/receipt-image';
import type { Env } from '../env';
import worker from '../index';
import { MAX_RECEIPT_BYTES, OCR_LIMITS } from '../limits';
import { DEFAULT_GEMINI_MODEL } from '../routes/receipt';
import { createHarness, newId, RoomClient } from './harness';
import type { Harness, Reply } from './harness';

/** 진짜 키가 아니다. */
const KEY = 'test-key';
const GOOGLE = 'https://generativelanguage.googleapis.com/';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const WEBP = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');

const ANSWER = {
  is_receipt: true,
  total: '45,000',
  currency: 'krw',
  merchant: '제주 흑돼지',
  date: '2026-12-21',
  items: [
    { name: '흑돼지 2인분', price: '36,000' },
    { name: '공기밥', price: '2000' },
  ],
};

let h: Harness;
let env: Env;
beforeAll(async () => {
  h = await createHarness();
  env = { ...h.env, GEMINI_API_KEY: KEY };
});
afterAll(() => h.dispose());

interface Upstream {
  readonly url: string;
  readonly init: RequestInit;
}
let calls: Upstream[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sentBody = (call: Upstream | undefined): any =>
  JSON.parse(new TextDecoder().decode(call?.init.body as Uint8Array));
let respond: () => Promise<Response>;
let errors: MockInstance;

const gemini = (text: string, status = 200): Promise<Response> =>
  Promise.resolve(
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status }),
  );

beforeEach(() => {
  calls = [];
  respond = () => gemini(JSON.stringify(ANSWER));
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(GOOGLE)) return real(input, init);
    calls.push({ url, init: init ?? {} });
    return respond();
  });
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

interface ScanOptions {
  readonly image?: Uint8Array | null;
  readonly type?: string;
  readonly key?: 'invite' | 'host' | 'none';
  readonly ip?: string;
  readonly env?: Env;
  readonly method?: string;
}

let addresses = 0;
/** 테스트마다 다른 접속 주소를 써 IP 상한이 섞이지 않게 한다. */
const newIp = (): string => `198.51.100.${(addresses += 1)}`;

async function scan(
  client: RoomClient,
  {
    image = JPEG,
    type = 'image/jpeg',
    key = 'invite',
    ip = newIp(),
    env: target = env,
    method = 'POST',
  }: ScanOptions = {},
): Promise<Reply> {
  const response = await worker.fetch(
    new Request(`https://dutchday.test/api/rooms/${client.roomId}/receipt-ocr`, {
      method,
      headers: {
        'X-Client-Version': String(CLIENT_VERSION),
        'CF-Connecting-IP': ip,
        'Content-Type': type,
        ...(key === 'invite' && { 'X-Invite-Key': client.inviteKey }),
        ...(key === 'host' && { 'X-Host-Key': client.hostKey }),
      },
      body: method === 'GET' ? null : (image as BodyInit | null),
    }),
    target,
  );
  return { status: response.status, headers: response.headers, body: await response.json() };
}

const newRoom = (): Promise<RoomClient> => RoomClient.create(h.env, 2);

const count = async (sql: string, ...params: unknown[]): Promise<number> =>
  (await h.db
    .prepare(sql)
    .bind(...params)
    .first<number>('n')) ?? 0;

const ocrRows = (client: RoomClient): Promise<number> =>
  count(
    "SELECT COUNT(*) AS n FROM write_ops WHERE room_id = ? AND request_hash = 'receipt-ocr'",
    client.roomId,
  );

it('사진 상한은 화면의 압축 상한과 같다', () => {
  expect(MAX_RECEIPT_BYTES).toBe(RECEIPT_MAX_BYTES);
});

describe('키가 없는 서버', () => {
  it('방 조회가 ocr_enabled: false 를 알리고, 호출은 503 이며 외부로 나가지 않는다', async () => {
    const client = await newRoom();
    expect((await client.view()).ocr_enabled).toBe(false);
    const reply = await scan(client, { env: h.env });
    expect(reply.status).toBe(503);
    expect(reply.body.error.code).toBe('OCR_DISABLED');
    expect((await scan(client, { env: { ...h.env, GEMINI_API_KEY: '' } })).status).toBe(503);
    expect(calls).toHaveLength(0);
    expect(await ocrRows(client)).toBe(0);
  });

  it('키가 있으면 true 이고, 키 값은 응답에 없다', async () => {
    const client = await newRoom();
    const response = await worker.fetch(
      new Request(`https://dutchday.test/api/rooms/${client.roomId}`, {
        headers: { 'X-Client-Version': String(CLIENT_VERSION), 'X-Invite-Key': client.inviteKey },
      }),
      env,
    );
    const text = await response.text();
    expect(JSON.parse(text).ocr_enabled).toBe(true);
    expect(text).not.toContain(KEY);
  });
});

describe('정상 인식', () => {
  it('사진을 헤더의 키로 Gemini 에 보내고 정리한 초안을 no-store 로 돌려준다', async () => {
    const client = await newRoom();
    const reply = await scan(client);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('Cache-Control')).toBe('no-store');
    expect(reply.body).toEqual({
      draft: {
        total: '45000',
        currency: 'KRW',
        merchant: '제주 흑돼지',
        date: '2026-12-21',
        items: [
          { name: '흑돼지 2인분', price: '36000' },
          { name: '공기밥', price: '2000' },
        ],
      },
    });
    const [call] = calls;
    expect(call?.url).toBe(`${GOOGLE}v1beta/models/${DEFAULT_GEMINI_MODEL}:generateContent`);
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-2.5-flash');
    expect(new Headers(call?.init.headers).get('x-goog-api-key')).toBe(KEY);
    const sent = sentBody(call);
    expect(sent.contents[0].parts[0].inlineData).toEqual({
      mimeType: 'image/jpeg',
      data: btoa(String.fromCharCode(...JPEG)),
    });
    expect(sent.generationConfig.responseMimeType).toBe('application/json');
  });

  it.each([3000, 3001, 3002])('%i 바이트 사진을 그대로 base64 로 보낸다', async (size) => {
    const image = new Uint8Array(size).map((_, index) => (index * 131 + 7) & 255);
    image.set(JPEG);
    expect((await scan(await newRoom(), { image })).status).toBe(200);
    expect(sentBody(calls[0]).contents[0].parts[0].inlineData.data).toBe(
      btoa(String.fromCharCode(...image)),
    );
  });

  it('GEMINI_MODEL 로 모델을 바꾸고, 방장키로도 부른다', async () => {
    const reply = await scan(await newRoom(), {
      key: 'host',
      env: { ...env, GEMINI_MODEL: 'gemini-test-model' },
    });
    expect(reply.status).toBe(200);
    expect(calls[0]?.url).toContain('/models/gemini-test-model:generateContent');
  });

  it.each([
    ['image/png', PNG],
    ['image/webp', WEBP],
  ])('%s 도 받는다', async (type, image) => {
    expect((await scan(await newRoom(), { type, image })).status).toBe(200);
  });

  it('믿을 수 없는 값은 버리고 긴 숫자는 가린다', async () => {
    respond = () =>
      gemini(
        JSON.stringify({
          is_receipt: true,
          total: '-3',
          currency: '원',
          merchant: '카페\n0000-0000-0000-0000',
          date: '2026-02-30',
          items: [{ name: '', price: '1' }, { name: '커피', price: 'abc' }, null, 'x'],
        }),
      );
    const reply = await scan(await newRoom());
    expect(reply.body.draft).toEqual({
      total: null,
      currency: null,
      merchant: '카페 ***',
      date: null,
      items: [{ name: '커피', price: null }],
    });
  });
});

describe('거부', () => {
  it.each([
    ['허용하지 않는 형식', 'image/gif', new TextEncoder().encode('GIF89a')],
    ['이미지가 아닌 형식', 'application/json', new TextEncoder().encode('{}')],
    ['선언과 다른 내용', 'image/png', JPEG],
    ['빈 본문', 'image/jpeg', new Uint8Array()],
  ])('%s 은 415', async (_name, type, image) => {
    const client = await newRoom();
    const reply = await scan(client, { type, image });
    expect(reply.status).toBe(415);
    expect(calls).toHaveLength(0);
    expect(await ocrRows(client)).toBe(0);
  });

  it('상한보다 큰 사진은 413, 상한까지는 받는다', async () => {
    const client = await newRoom();
    const big = new Uint8Array(MAX_RECEIPT_BYTES + 1);
    big.set(JPEG);
    expect((await scan(client, { image: big })).status).toBe(413);
    expect(calls).toHaveLength(0);
    expect((await scan(client, { image: big.subarray(0, MAX_RECEIPT_BYTES) })).status).toBe(200);
  });

  it('키 없이는 401, 없는 방은 404, GET 은 405, 확정한 방은 409 이며 모두 부르지 않는다', async () => {
    const client = await newRoom();
    expect((await scan(client, { key: 'none' })).status).toBe(401);
    expect((await scan(new RoomClient(h.env, 1))).status).toBe(404);
    expect((await scan(client, { method: 'GET' })).status).toBe(405);
    expect((await client.lock()).status).toBe(200);
    expect((await scan(client)).body.error.code).toBe('ROOM_LOCKED');
    expect(calls).toHaveLength(0);
  });
});

describe('Gemini 의 잘못된 응답', () => {
  it.each([
    ['JSON 이 아닌 답', () => gemini('영수증입니다'), 502, 'OCR_FAILED'],
    ['빈 답', () => gemini(''), 502, 'OCR_FAILED'],
    ['후보 없음', () => Promise.resolve(new Response('{}')), 502, 'OCR_FAILED'],
    ['본문이 JSON 아님', () => Promise.resolve(new Response('<html>')), 502, 'OCR_FAILED'],
    ['서버 오류', () => gemini('{}', 500), 502, 'OCR_FAILED'],
    ['한도 초과', () => gemini('{}', 429), 429, 'OCR_QUOTA'],
    ['연결 실패', () => Promise.reject(new TypeError('offline')), 502, 'OCR_FAILED'],
    ['영수증 아님', () => gemini('{"is_receipt":false}'), 422, 'OCR_NO_RECEIPT'],
    ['읽은 것 없음', () => gemini('{"is_receipt":true,"items":[]}'), 422, 'OCR_NO_RECEIPT'],
    ['객체 아님', () => gemini('[1]'), 422, 'OCR_NO_RECEIPT'],
  ])('%s', async (_name, response, status, code) => {
    respond = response;
    const reply = await scan(await newRoom());
    expect(reply.status).toBe(status);
    expect(reply.body.error.code).toBe(code);
  });

  it('로그에는 코드만 남긴다', async () => {
    respond = () => gemini('비밀 상호 12,000원');
    await scan(await newRoom());
    expect(errors.mock.calls).toEqual([['{"event":"ocr_error","code":"BAD_JSON"}']]);
  });
});

describe('호출 상한', () => {
  const { room, client: perClient } = OCR_LIMITS;

  it('방마다, 접속 주소마다 분당 상한을 넘으면 429 이고 부르지 않는다', async () => {
    const first = await newRoom();
    const second = await newRoom();
    const ip = newIp();
    for (let i = 0; i < room.minute; i += 1) expect((await scan(first, { ip })).status).toBe(200);
    // 같은 방은 다른 주소에서도, 같은 주소는 다른 방에서도 막힌다.
    expect((await scan(first)).body.error.code).toBe('RATE_LIMITED');
    expect((await scan(second, { ip })).status).toBe(429);
    expect((await scan(second)).status).toBe(200);
    expect(calls).toHaveLength(room.minute + 1);
  });

  it('동시에 보내도 상한을 넘지 못한다', async () => {
    const client = await newRoom();
    const replies = await Promise.all(Array.from({ length: room.minute * 2 }, () => scan(client)));
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(room.minute);
    expect(await ocrRows(client)).toBe(room.minute);
  });

  it('하루 상한: 방은 최근 24시간, 접속 주소는 그날 전체', async () => {
    const first = await newRoom();
    const second = await newRoom();
    const ip = newIp();
    // 분당 상한에 걸리지 않게 61초씩 뒤로 간다. 다음 UTC 날짜의 새벽이라 중간에 날짜가 바뀌지 않는다.
    let now = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000 + 3_600_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const next = async (target: RoomClient): Promise<number> => {
      now += 61_000;
      return (await scan(target, { ip })).status;
    };
    for (let i = 0; i < room.day; i += 1) expect(await next(first)).toBe(200);
    expect(await next(first)).toBe(429);
    for (let i = room.day; i < perClient.day; i += 1) expect(await next(second)).toBe(200);
    expect(await next(second)).toBe(429);
    now += 24 * 60 * 60 * 1000;
    expect(await next(first)).toBe(200);
    clock.mockRestore();
  }, 60_000);
});

it('사진·인식 결과·접속 주소를 저장하지 않고 방의 내용도 바꾸지 않는다', async () => {
  const client = await newRoom();
  const before = await client.view();
  const image = new Uint8Array([...JPEG, ...new TextEncoder().encode(newId('pixels'))]);
  const ip = '203.0.113.77';
  expect((await scan(client, { image, ip })).status).toBe(200);

  const after = await client.view();
  expect(after.room).toEqual(before.room);
  expect(after.expenses).toEqual([]);

  const tables = await h.db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'",
    )
    .all<{ name: string }>();
  let dump = '';
  for (const { name } of tables.results.filter((t) => !t.name.startsWith('sqlite_'))) {
    dump += JSON.stringify((await h.db.prepare(`SELECT * FROM ${name}`).all()).results);
  }
  for (const secret of [ip, 'pixels', btoa(String.fromCharCode(...image)), '흑돼지', '45000']) {
    expect(dump).not.toContain(secret);
  }
  const row = await h.db
    .prepare('SELECT entity_id, request_hash FROM write_ops WHERE room_id = ? AND op_id LIKE ?')
    .bind(client.roomId, 'ocr:%')
    .first<{ entity_id: string; request_hash: string }>();
  expect(row?.entity_id).toMatch(/^ocr:[0-9a-f]{64}$/);

  // 방을 지우면 호출 기록도 함께 지워진다.
  expect((await client.call('DELETE', '', { key: 'host' })).status).toBe(200);
  expect(await ocrRows(client)).toBe(0);
});
