/** 말로 적기의 일회용 토큰. Google 은 모킹하며 외부로 나가지 않는다. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { CLIENT_VERSION } from '../../lib/api';
import { MAX_RECEIPTS } from '../../lib/receipt-image';
import { VOICE_MAX_DRAFTS, VOICE_MAX_MS } from '../../lib/voice-draft';
import type { Env } from '../env';
import worker from '../index';
import { MAX_ACTIVE_MEMBERS, MAX_VOICE_EXPENSES, OCR_LIMITS } from '../limits';
import { CONNECT_TTL_MS, DEFAULT_LIVE_MODEL, liveModel, TOKEN_TTL_MS } from '../routes/voice';
import { createHarness } from './harness';
import type { Harness, Reply } from './harness';

/** 진짜 키가 아니다. */
const KEY = 'test-key';
const CODE = 'test-code';
const TOKEN = 'auth_tokens/one-time';
const GOOGLE = 'https://generativelanguage.googleapis.com/';

let h: Harness;
let env: Env;
beforeAll(async () => {
  h = await createHarness();
  env = { ...h.env, GEMINI_API_KEY: KEY };
});
afterAll(() => h.dispose());

let calls: { url: string; init: RequestInit }[];
let respond: () => Promise<Response>;
let errors: MockInstance;
beforeEach(() => {
  calls = [];
  respond = () => Promise.resolve(Response.json({ name: TOKEN }));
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

let addresses = 0;
const newIp = (): string => `192.0.2.${(addresses += 1)}`;

async function ask({
  body = { members: ['지영', '민수'] },
  code,
  ip = newIp(),
  env: target = env,
  method = 'POST',
  version = String(CLIENT_VERSION),
  own,
}: {
  body?: unknown;
  code?: string;
  ip?: string;
  env?: Env;
  method?: string;
  version?: string;
  own?: string;
} = {}): Promise<Reply> {
  const response = await worker.fetch(
    new Request('https://dutchday.test/api/voice/token', {
      method,
      headers: {
        'X-Client-Version': version,
        'CF-Connecting-IP': ip,
        'Content-Type': 'application/json',
        ...(code !== undefined && { 'X-OCR-Passcode': code }),
        ...(own !== undefined && { 'X-Gemini-Api-Key': own }),
      },
      body: method === 'GET' ? null : typeof body === 'string' ? body : JSON.stringify(body),
    }),
    target,
  );
  return { status: response.status, headers: response.headers, body: await response.json() };
}

const callCount = async (): Promise<number> =>
  (await h.db.prepare('SELECT COUNT(*) AS n FROM ocr_calls').first<number>('n')) ?? 0;

describe('토큰 발급', () => {
  it('설정을 묶은 1회용 토큰을 만들고 token·model·expiresAt 만 돌려준다', async () => {
    const before = Date.now();
    const reply = await ask();
    expect(reply.status).toBe(200);
    expect(reply.headers.get('Cache-Control')).toBe('no-store');
    expect(Object.keys(reply.body).sort()).toEqual(['expiresAt', 'model', 'token']);
    expect(reply.body).toMatchObject({ token: TOKEN, model: 'models/gemini-4-live' });
    expect(JSON.stringify(reply.body)).not.toContain(KEY);

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe('https://generativelanguage.googleapis.com/v1beta/auth_tokens');
    expect((call?.init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    const sent = JSON.parse(call?.init.body as string);
    expect(sent.uses).toBe(1);
    // fieldMask 를 보내면 묶지 않은 칸을 화면이 바꿀 수 있다.
    expect(Object.keys(sent).sort()).toEqual([
      'bidiGenerateContentSetup',
      'expireTime',
      'newSessionExpireTime',
      'uses',
    ]);
    expect(sent.expireTime).toBe(reply.body.expiresAt);
    const left = Date.parse(sent.expireTime) - before;
    expect(left).toBeGreaterThanOrEqual(120_000);
    expect(left).toBeLessThanOrEqual(TOKEN_TTL_MS + 5_000);
    expect(Date.parse(sent.newSessionExpireTime) - before).toBeLessThanOrEqual(
      CONNECT_TTL_MS + 5_000,
    );

    const setup = sent.bidiGenerateContentSetup;
    expect(setup.model).toBe('models/gemini-4-live');
    // native audio 모델은 TEXT 를 지원하지 않는다. 결과는 함수 호출로 받는다.
    expect(setup.generationConfig).toEqual({ responseModalities: ['AUDIO'] });
    expect(setup.realtimeInputConfig).toEqual({ automaticActivityDetection: { disabled: true } });
    const [tool] = setup.tools[0].functionDeclarations;
    expect(tool.name).toBe('fill_expense');
    // 한 건은 바깥 칸, 두 건부터는 같은 칸을 가진 expenses 로 받는다.
    const { expenses, ...single } = tool.parameters.properties;
    expect(expenses).toEqual({ type: 'ARRAY', items: { type: 'OBJECT', properties: single } });
    expect(Object.keys(single).sort()).toEqual(
      [
        'amountKrw',
        'exactShares',
        'excludedNames',
        'foreignAmount',
        'memo',
        'participantNames',
        'payerName',
        'payers',
        'roundLabel',
        'splitType',
        'title',
      ].sort(),
    );
    expect(tool.parameters).not.toHaveProperty('required');
    const instruction = setup.systemInstruction.parts[0].text as string;
    expect(instruction).toContain('["지영","민수"]');
    expect(instruction).toContain('call fill_expense with no fields');
    expect(instruction).toContain('Two or more expenses');
    expect(instruction).toContain(`at most ${MAX_VOICE_EXPENSES}`);
  });

  it('화면의 상한과 맞고, 가장 길게 말해도 토큰이 만료되지 않는다', () => {
    expect(VOICE_MAX_DRAFTS).toBe(MAX_VOICE_EXPENSES);
    expect(VOICE_MAX_MS).toBe(60_000);
    expect(TOKEN_TTL_MS).toBeGreaterThan(VOICE_MAX_MS + 60_000);
    expect(MAX_RECEIPTS).toBeLessThanOrEqual(OCR_LIMITS.client.minute);
  });

  it('GEMINI_LIVE_MODEL 로 모델을 바꾼다. models/ 는 없어도 된다', async () => {
    expect(liveModel({})).toBe(DEFAULT_LIVE_MODEL);
    expect(liveModel({ GEMINI_LIVE_MODEL: '  ' })).toBe(DEFAULT_LIVE_MODEL);
    expect(liveModel({ GEMINI_LIVE_MODEL: 'models/a' })).toBe('models/a');
    const reply = await ask({ env: { ...env, GEMINI_LIVE_MODEL: 'other-live' } });
    expect(reply.body.model).toBe('models/other-live');
    expect(JSON.parse(calls[0]?.init.body as string).bidiGenerateContentSetup.model).toBe(
      'models/other-live',
    );
  });

  it('이름과 접속 주소를 저장하지 않는다', async () => {
    await ask({ body: { members: ['비밀이름'] }, ip: '192.0.2.250' });
    const { results } = await h.db.prepare('SELECT * FROM ocr_calls').all();
    const dump = JSON.stringify(results);
    for (const secret of ['비밀이름', '192.0.2.250', TOKEN]) expect(dump).not.toContain(secret);
  });
});

describe('거부', () => {
  it('키가 없으면 503, POST 만 받고 옛 화면은 426', async () => {
    const off = await ask({ env: { ...h.env, OCR_ACCESS_CODE: CODE } });
    expect([off.status, off.body.error.code]).toEqual([503, 'OCR_DISABLED']);
    expect((await ask({ method: 'GET' })).status).toBe(405);
    expect((await ask({ version: '3' })).status).toBe(426);
    expect(calls).toHaveLength(0);
  });

  it('틀리거나 없는 사용 코드는 403 이고 기록도 외부 호출도 없다', async () => {
    const target = { ...env, OCR_ACCESS_CODE: CODE };
    const before = await callCount();
    for (const code of [undefined, 'wrong']) {
      const reply = await ask({ env: target, ...(code !== undefined && { code }) });
      expect([reply.status, reply.body.error.code]).toEqual([403, 'OCR_CODE_INVALID']);
    }
    expect(await callCount()).toBe(before);
    expect(calls).toHaveLength(0);
    expect((await ask({ env: target, code: CODE })).status).toBe(200);
  });

  it('코드 짐작은 영수증 인식과 같은 제한으로 센다', async () => {
    const keys: string[] = [];
    const target: Env = {
      ...env,
      OCR_ACCESS_CODE: CODE,
      OCR_VERIFY_RATE_LIMITER: {
        limit: ({ key }) => {
          keys.push(key);
          return Promise.resolve({ success: false });
        },
      },
    };
    const reply = await ask({ env: target, code: CODE, ip: '192.0.2.251' });
    expect([reply.status, reply.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(keys).toEqual(['scan:192.0.2.251']);
  });

  it('이름 목록의 개수·길이·모양을 검사하고 호출 횟수를 쓰지 않는다', async () => {
    const before = await callCount();
    const many = Array.from({ length: MAX_ACTIVE_MEMBERS + 1 }, (_, i) => `이름${i}`);
    for (const body of [
      {},
      { members: [] },
      { members: '지영' },
      { members: many },
      { members: ['가'.repeat(21)] },
      { members: [' 지영'] },
      { members: ['지영\n민수'] },
      { members: [1] },
      { members: ['지영', '지영'] },
      { members: ['지영'], model: 'models/other' },
      'not json',
    ]) {
      expect((await ask({ body })).status).toBe(400);
    }
    expect((await ask({ body: { members: many.slice(1) } })).status).toBe(200);
    expect(await callCount()).toBe(before + 1);
    expect(calls).toHaveLength(1);
  });

  it('분당 상한을 영수증 인식과 나눠 쓰고, 넘으면 429 이며 부르지 않는다', async () => {
    const ip = newIp();
    const scan = await worker.fetch(
      new Request('https://dutchday.test/api/ocr/scan', {
        method: 'POST',
        headers: {
          'X-Client-Version': String(CLIENT_VERSION),
          'CF-Connecting-IP': ip,
          'Content-Type': 'image/jpeg',
        },
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      }),
      env,
    );
    expect(scan.status).toBe(502);
    calls = [];
    for (let i = 1; i < OCR_LIMITS.client.minute; i += 1) {
      expect((await ask({ ip })).status).toBe(200);
    }
    const reply = await ask({ ip });
    expect([reply.status, reply.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(calls).toHaveLength(OCR_LIMITS.client.minute - 1);
  });
});

describe('Google 의 오류', () => {
  it.each([
    ['한도', () => Promise.resolve(new Response('quota', { status: 429 })), 429, 'OCR_QUOTA'],
    ['키 오류', () => Promise.resolve(new Response('no', { status: 403 })), 502, 'OCR_FAILED'],
    ['토큰 없음', () => Promise.resolve(Response.json({})), 502, 'OCR_FAILED'],
    ['JSON 아님', () => Promise.resolve(new Response('<html>')), 502, 'OCR_FAILED'],
    ['연결 실패', () => Promise.reject(new TypeError('secret detail')), 502, 'OCR_FAILED'],
  ])('%s', async (_, answer, status, code) => {
    respond = answer;
    const reply = await ask();
    expect([reply.status, reply.body.error.code]).toEqual([status, code]);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain('VOICE_');
    for (const secret of [KEY, '지영', 'secret detail', 'quota']) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe('내 Gemini API 키', () => {
  /** 진짜 키가 아니다. */
  const OWN = `AIza${'-own-test-key'.repeat(2)}`;

  it('운영자의 키와 사용 코드 없이 토큰을 만들고 상한을 쓰지 않는다', async () => {
    const before = await callCount();
    const ip = newIp();
    for (let i = 0; i <= OCR_LIMITS.client.minute; i += 1) {
      const target = i % 2 ? h.env : { ...env, OCR_ACCESS_CODE: CODE };
      const reply = await ask({ own: OWN, ip, env: target });
      expect(reply.status).toBe(200);
      expect(reply.body.token).toBe(TOKEN);
      expect(JSON.stringify(reply.body)).not.toContain(OWN);
      expect((calls.at(-1)?.init.headers as Record<string, string>)['x-goog-api-key']).toBe(OWN);
    }
    expect(await callCount()).toBe(before);
  });

  it.each([
    [401, '', 403, 'GEMINI_KEY_INVALID', '올바르지 않거나 권한이 없어요'],
    [403, '', 403, 'GEMINI_KEY_INVALID', '올바르지 않거나 권한이 없어요'],
    [400, 'API_KEY_INVALID', 403, 'GEMINI_KEY_INVALID', '올바르지 않거나 권한이 없어요'],
    [400, 'other', 502, 'OCR_FAILED', '음성 입력을 시작하지 못했어요'],
    [429, '', 429, 'GEMINI_KEY_QUOTA', '호출 한도를 초과했어요'],
  ])('Google %i %s → %i %s', async (status, text, expected, code, message) => {
    respond = () => Promise.resolve(new Response(`${text} ${OWN}`, { status }));
    const reply = await ask({ own: OWN });
    expect([reply.status, reply.body.error.code]).toEqual([expected, code]);
    expect(reply.body.error.message).toContain(message);
    expect(JSON.stringify([errors.mock.calls, reply.body])).not.toContain(OWN);
    expect(JSON.stringify(errors.mock.calls)).toContain(`VOICE_HTTP_${status}`);
  });

  it('형식이 틀린 키는 400 이고 부르지 않는다', async () => {
    const reply = await ask({ own: 'has space in the middle' });
    expect([reply.status, reply.body.error.code]).toEqual([400, 'GEMINI_KEY_INVALID']);
    expect(calls).toHaveLength(0);
  });
});
