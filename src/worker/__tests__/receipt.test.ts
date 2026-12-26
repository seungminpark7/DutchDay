/** 영수증 OCR. Gemini 는 모킹하며 외부로 나가지 않는다. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { CLIENT_VERSION } from '../../lib/api';
import { RECEIPT_MAX_BYTES } from '../../lib/receipt-image';
import type { Env } from '../env';
import worker from '../index';
import { MAX_RECEIPT_BYTES, OCR_LIMITS } from '../limits';
import {
  DEFAULT_GEMINI_MODELS,
  modelChain,
  MODEL_BUDGET_MS,
  RETRY_WAIT_MS,
  TOTAL_BUDGET_MS,
} from '../gemini';
import { wait } from '../wait';
import { createHarness, newId, RoomClient } from './harness';
import type { Harness, Reply } from './harness';

// 재시도 대기는 기다리지 않고 횟수와 시간만 센다.
vi.mock('../wait', () => ({ wait: vi.fn(() => Promise.resolve()) }));
const waits = vi.mocked(wait);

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
  waits.mockClear();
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
  readonly code?: string;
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
    code,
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
        ...(code !== undefined && { 'X-OCR-Passcode': code }),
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
    const draft = {
      total: '45000',
      currency: 'KRW',
      merchant: '제주 흑돼지',
      date: '2026-12-21',
      time: null,
      paid_at: null,
      uncertain: false,
      items: [
        { name: '흑돼지 2인분', price: '36000' },
        { name: '공기밥', price: '2000' },
      ],
    };
    expect(reply.body).toEqual({ draft, drafts: [draft] });
    const [call] = calls;
    expect(call?.url).toBe(`${GOOGLE}v1beta/models/${DEFAULT_GEMINI_MODELS[0]}:generateContent`);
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

  const online = (merchant: unknown, names: string[]) => () =>
    gemini(
      JSON.stringify({
        is_receipt: true,
        total: '29,900',
        currency: 'KRW',
        merchant,
        date: null,
        items: names.map((name) => ({ name, price: null })),
      }),
    );
  const merchantOf = async (): Promise<unknown> =>
    (await scan(await newRoom())).body.draft.merchant;

  it('상호와 상품명 가운데 무엇을 내용으로 할지 모델에 알려 준다', async () => {
    await scan(await newRoom());
    const prompt: string = sentBody(calls[0]).contents[0].parts[1].text;
    for (const word of ['상품명', 'KG이니시스', 'NHN KCP', '토스페이먼츠', '나이스페이', '30']) {
      expect(prompt).toContain(word);
    }
  });

  it.each([null, '', '  '])('상호가 %j 이고 상품이 하나면 상품명을 쓴다', async (merchant) => {
    respond = online(merchant, ['무선 이어폰']);
    expect(await merchantOf()).toBe('무선 이어폰');
  });

  it('상품이 여럿이면 첫 품목과 나머지 건수를 쓴다', async () => {
    respond = online(null, ['생수 2L 12개', '휴지', '치약']);
    expect(await merchantOf()).toBe('생수 2L 12개 외 2건');
  });

  it('긴 품목명은 건수까지 30자 안에 넣는다', async () => {
    respond = online(null, ['가'.repeat(40), '휴지']);
    expect(await merchantOf()).toBe(`${'가'.repeat(25)} 외 1건`);
    respond = online(null, ['나'.repeat(40)]);
    expect(await merchantOf()).toBe('나'.repeat(30));
  });

  it('건수는 목록에서 잘려 나간 품목까지 센다', async () => {
    respond = online(
      null,
      Array.from({ length: 35 }, (_, index) => `품목${index}`),
    );
    expect(await merchantOf()).toBe('품목0 외 34건');
  });

  it('상호가 있으면 상호를 쓰고, 품목도 없으면 비워 둔다', async () => {
    respond = online('행복 마트', ['휴지']);
    expect(await merchantOf()).toBe('행복 마트');
    respond = online(null, []);
    expect(await merchantOf()).toBeNull();
  });

  it('믿을 수 없는 값은 버리고 긴 숫자는 가린다', async () => {
    respond = () =>
      gemini(
        JSON.stringify({
          is_receipt: true,
          total: '3만',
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
      time: null,
      paid_at: null,
      uncertain: false,
      items: [{ name: '커피', price: null }],
    });
  });
});

describe('사진 한 장의 여러 영수증', () => {
  const RECEIPTS = [
    { merchant: '고깃집', total: '120000', currency: 'KRW', time: '18:32', uncertain: false },
    { merchant: '카페', total: '24,000원', currency: 'KRW', time: '21:05:10', uncertain: true },
    { merchant: '택시', total: '9000', currency: 'KRW', time: '25:00', uncertain: 'x' },
  ];
  const read = async (text: string): Promise<Reply> => {
    respond = () => gemini(text);
    return scan(await newRoom());
  };

  it('영수증마다 따로, 순서대로 돌려주고 금액을 합치지 않는다', async () => {
    const { status, body } = await read(JSON.stringify({ receipts: RECEIPTS }));
    expect(status).toBe(200);
    expect(body.drafts).toMatchObject([
      { merchant: '고깃집', total: '120000', time: '18:32', uncertain: false },
      { merchant: '카페', total: '24000', time: '21:05', uncertain: true },
      { merchant: '택시', total: '9000', time: null, uncertain: false },
    ]);
    // 옛 화면은 첫 영수증만 읽는다.
    expect(body.draft).toEqual(body.drafts[0]);
  });

  it('나누기, 합산 금지, 확인 필요 표시를 모델에 알리고 배열로 받는다', async () => {
    await scan(await newRoom());
    const sent = sentBody(calls[0]);
    const prompt: string = sent.contents[0].parts[1].text;
    for (const rule of ['NEVER add up', 'array of length 1', 'uncertain', 'HH:MM']) {
      expect(prompt).toContain(rule);
    }
    const { receipts } = sent.generationConfig.responseSchema.properties;
    expect(receipts.type).toBe('ARRAY');
    expect(receipts.items.required).toEqual(['total', 'uncertain']);
  });

  const [one] = RECEIPTS;
  it.each([
    ['영수증이 하나인 배열', JSON.stringify({ receipts: [one] })],
    ['객체 하나', JSON.stringify(one)],
    ['receipts 에 든 객체 하나', JSON.stringify({ receipts: one })],
    ['바깥이 배열', JSON.stringify([one])],
    ['마크다운 펜스', `\`\`\`json\n${JSON.stringify({ receipts: [one] }, null, 2)}\n\`\`\``],
    ['앞뒤에 붙은 말', `Here is the result:\n${JSON.stringify([one])}\nDone.`],
  ])('%s 도 한 건으로 읽는다', async (_name, text) => {
    const { status, body } = await read(text);
    expect(status).toBe(200);
    expect(body.drafts).toHaveLength(1);
    expect(body.draft).toMatchObject({ merchant: '고깃집', total: '120000' });
  });

  it.each([
    ['빈 배열', { receipts: [] }],
    ['null', { receipts: null }],
    ['읽은 것이 없는 항목', { receipts: [{ total: null, uncertain: true }, null, 'x', 3] }],
    ['영수증이 아님', { is_receipt: false, receipts: [one] }],
  ])('%s 이면 422', async (_name, answer) => {
    const { status, body } = await read(JSON.stringify(answer));
    expect(status).toBe(422);
    expect(body.error.code).toBe('OCR_NO_RECEIPT');
  });

  it('금액을 읽지 못한 항목은 금액만 비우고, 읽을 것이 없는 항목은 뺀다', async () => {
    const totals = ['abc', '1e9', 12_000, { won: 1 }];
    const { body } = await read(
      JSON.stringify({
        receipts: [...totals.map((total) => ({ merchant: '가게', total })), { total: 'abc' }],
      }),
    );
    expect(body.drafts.map(({ total }: { total: unknown }) => total)).toEqual([
      null,
      null,
      '12000',
      null,
    ]);
  });

  it('같은 답을 되풀이해도 20장까지만 받는다', async () => {
    const receipts = Array.from({ length: 50 }, () => one);
    expect((await read(JSON.stringify({ receipts }))).body.drafts).toHaveLength(20);
  });
});

describe('카드·은행 결제내역 캡처', () => {
  const row = (merchant: string | null, total: unknown) => ({
    merchant,
    total,
    currency: 'KRW',
    uncertain: false,
    items: [],
  });
  const read = async (receipts: unknown[]): Promise<Reply> => {
    respond = () => gemini(JSON.stringify({ receipts }));
    return scan(await newRoom());
  };

  it('목록을 행마다 나누고 합계·취소를 빼라고 모델에 알린다', async () => {
    await scan(await newRoom());
    const { contents, generationConfig } = sentBody(calls[0]);
    const prompt: string = contents[0].parts[1].text;
    for (const word of [
      ...['이용내역', '결제내역', '카카오뱅크', '토스', '네이버페이', 'from top to bottom'],
      ...['총 이용금액', '이번 달 합계', '청구 예정 금액', '계좌 잔액', '포인트'],
      ...['승인취소', '결제취소', '환불', '입금', '충전', 'Date separators', 'advertisements'],
      ...['일시불', '할부', '정상'],
    ]) {
      expect(prompt).toContain(word);
    }
    // 정하지 않으면 모델의 최대치까지 쓴다. 작게 정하면 긴 목록의 JSON 이 중간에 잘린다.
    expect(generationConfig).not.toHaveProperty('maxOutputTokens');
  });

  it('마이너스를 통장에서는 출금으로, 카드 이용내역에서는 취소로 읽으라고 알린다', async () => {
    await scan(await newRoom());
    const prompt: string = sentBody(calls[0]).contents[0].parts[1].text;
    const line = (mark: string): string =>
      prompt.split('\n').find((text) => text.trim().startsWith(mark)) ?? '';
    const bank = line('(B1)');
    for (const word of ['통장 거래내역', '잔액', '체크카드', '이체 출금', 'minus sign removed']) {
      expect(bank).toContain(word);
    }
    expect(bank).toMatch(/Skip \+ rows and rows for 입금, 충전, 이자, 환불 or 취소/);
    const card = line('(B2)');
    expect(card).toContain('Skip every row whose amount has a minus sign');
    for (const word of ['승인취소', '결제취소', '취소', '환불', '취소선']) {
      expect(card).toContain(word);
    }
  });

  it('통장 출금은 모델이 양수로 바꿔 보낸 것만 받는다', async () => {
    const { body } = await read([
      row('편의점', '12000'),
      row('부호가 남은 출금', '-12,000원'),
      row('김민수', 30_000),
    ]);
    expect(body.drafts).toMatchObject([
      { merchant: '편의점', total: '12000' },
      { merchant: '김민수', total: '30000' },
    ]);
  });

  it('결제한 때를 paid_at 으로 받고, 연도 없는 날짜를 풀 오늘(한국 날짜)을 알린다', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 16));
    const client = await newRoom();
    await scan(client);
    const { contents, generationConfig } = sentBody(calls[0]);
    const prompt: string = contents[0].parts[1].text;
    expect(prompt).toContain('Today is 2026-12-26 in Korea');
    expect(prompt).toContain('- paid_at: when it was paid, as "YYYY-MM-DD HH:mm"');
    const { items } = generationConfig.responseSchema.properties.receipts;
    expect(items.properties.paid_at).toEqual({ type: 'STRING', nullable: true });
    expect(items.required).not.toContain('paid_at');
  });

  it.each([
    [{ paid_at: '2026-12-20 23:10' }, '2026-12-20 23:10', '2026-12-20', '23:10'],
    [{ paid_at: '2026-12-20T23:10:59' }, '2026-12-20 23:10', '2026-12-20', '23:10'],
    [{ paid_at: '23:10' }, '23:10', null, '23:10'],
    [{ paid_at: '23:10', date: '2026-12-20' }, '2026-12-20 23:10', '2026-12-20', '23:10'],
    [{ date: '2026-12-20', time: '19:05' }, '2026-12-20 19:05', '2026-12-20', '19:05'],
    [{ paid_at: '2026-02-30 19:05' }, '19:05', null, '19:05'],
    [{ paid_at: '2026-12-20', date: '2026-12-20' }, null, '2026-12-20', null],
    [{ paid_at: '25:00' }, null, null, null],
    [{ paid_at: '어제 저녁' }, null, null, null],
    [{ paid_at: 2310 }, null, null, null],
  ])('%j 의 결제한 때를 정리한다', async (fields, paid_at, date, time) => {
    const { body } = await read([{ ...row('회', '50000'), ...fields }]);
    expect(body.draft).toMatchObject({ paid_at, date, time });
  });

  it.each([6, 10, 20])('%i건을 화면의 순서대로 돌려준다', async (size) => {
    const rows = Array.from({ length: size }, (_, i) => row(`가게${i}`, `${i + 1},000원`));
    const { status, body } = await read(rows);
    expect(status).toBe(200);
    expect(body.drafts).toHaveLength(size);
    expect(body.drafts).toMatchObject(
      rows.map(({ merchant }, i) => ({ merchant, total: `${i + 1}000` })),
    );
  });

  it('같은 가게에서 같은 금액을 두 번 낸 것은 둘 다 남긴다', async () => {
    expect((await read([row('카페', '4500'), row('카페', '4500')])).body.drafts).toHaveLength(2);
  });

  it.each([
    ...['-5,000원', '-₩5,000', '₩-5,000', '−5000', '△5,000', '(5,000)', -5000],
    ...['0', '0원', '0.00', 0],
  ])('%s 인 행은 뺀다', async (total) => {
    const { body } = await read([
      row('식당', '30,000'),
      row('취소한 곳', total),
      row('카페', 9000),
    ]);
    expect(body.drafts.map(({ merchant }: { merchant: string }) => merchant)).toEqual([
      '식당',
      '카페',
    ]);
  });

  it('빈 행과 형식이 다른 항목을 빼고, 뺀 것은 상한에 넣지 않는다', async () => {
    const junk = [null, 'x', 3, [], {}, row(null, null), row(' ', ''), row('환불', '-100')];
    const rows = Array.from({ length: 25 }, (_, i) => row(`가게${i}`, 1000 + i));
    const { body } = await read([...junk, ...junk, ...junk, ...rows]);
    expect(body.drafts).toHaveLength(20);
    expect(body.draft.merchant).toBe('가게0');
    expect(body.drafts[19].merchant).toBe('가게19');
  });

  it('취소한 행뿐이면 422', async () => {
    const { status, body } = await read([row('카페', '-4500'), row('식당', 0)]);
    expect(status).toBe(422);
    expect(body.error.code).toBe('OCR_NO_RECEIPT');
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

  it('읽을 수 없는 답은 다른 모델로 다시 묻지 않는다', async () => {
    respond = () => gemini('영수증입니다');
    await scan(await newRoom());
    expect(calls).toHaveLength(1);
  });

  it('로그에는 코드만 남긴다', async () => {
    respond = () => gemini('비밀 상호 12,000원');
    await scan(await newRoom());
    expect(errors.mock.calls).toEqual([['{"event":"ocr_error","code":"BAD_JSON"}']]);
  });
});

describe('사용 코드', () => {
  const CODE = 'test-code 1';
  const guarded = (): Env => ({ ...env, OCR_ACCESS_CODE: ` ${CODE}\n` });
  const required = async (client: RoomClient, target: Env): Promise<unknown> => {
    const response = await worker.fetch(
      new Request(`https://dutchday.test/api/rooms/${client.roomId}`, {
        headers: { 'X-Client-Version': String(CLIENT_VERSION), 'X-Invite-Key': client.inviteKey },
      }),
      target,
    );
    const text = await response.text();
    expect(text).not.toContain(CODE);
    return (JSON.parse(text) as { ocr_requires_code: unknown }).ocr_requires_code;
  };

  it('방 조회는 키와 코드가 모두 있을 때만 ocr_requires_code: true', async () => {
    const client = await newRoom();
    expect(await required(client, guarded())).toBe(true);
    expect(await required(client, env)).toBe(false);
    expect(await required(client, { ...env, OCR_ACCESS_CODE: '' })).toBe(false);
    expect(await required(client, { ...h.env, OCR_ACCESS_CODE: CODE })).toBe(false);
  });

  it('맞는 코드는 통과하고, 설정하지 않은 서버는 코드를 보지 않는다', async () => {
    const client = await newRoom();
    expect((await scan(client, { env: guarded(), code: CODE })).status).toBe(200);
    // 화면은 퍼센트 인코딩해 보낸다.
    const encoded = encodeURIComponent(CODE);
    expect((await scan(client, { env: guarded(), code: encoded })).status).toBe(200);
    const korean = { ...env, OCR_ACCESS_CODE: '제주여행' };
    const reply = await scan(client, { env: korean, code: encodeURIComponent('제주여행') });
    expect(reply.status).toBe(200);
    expect((await scan(client, { code: 'anything' })).status).toBe(200);
  });

  it('없거나 틀린 코드는 403 이며 D1 기록과 Gemini 한도를 쓰지 않는다', async () => {
    const client = await newRoom();
    for (const code of [undefined, '', 'wrong', `${CODE}x`, CODE.toUpperCase(), '%E0%A4%A']) {
      const reply = await scan(client, { env: guarded(), ...(code !== undefined && { code }) });
      expect(reply.status).toBe(403);
      expect(reply.body.error).toEqual({
        code: 'OCR_CODE_INVALID',
        message: '코드가 맞지 않아요. 다시 확인해 주세요.',
      });
    }
    expect(calls).toHaveLength(0);
    expect(await ocrRows(client)).toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it('순서: 인증 → 방 잠금 → 코드 → 사진 형식·크기 → 호출 상한', async () => {
    const client = await newRoom();
    const target = guarded();
    const bad = { env: target, code: 'wrong' };
    const code = async (options: ScanOptions): Promise<string> =>
      (await scan(client, options)).body.error.code as string;
    expect(await code({ ...bad, key: 'none' })).toBe('INVITE_KEY_INVALID');
    expect(await code({ ...bad, type: 'image/gif' })).toBe('OCR_CODE_INVALID');
    expect(await code({ ...bad, image: new Uint8Array(MAX_RECEIPT_BYTES + 1) })).toBe(
      'OCR_CODE_INVALID',
    );
    expect(await code({ env: target, code: CODE, type: 'image/gif' })).toBe(
      'UNSUPPORTED_MEDIA_TYPE',
    );
    // 틀린 코드로 상한보다 많이 불러도 맞는 코드는 막히지 않는다.
    for (let i = 0; i <= OCR_LIMITS.room.minute; i += 1) await scan(client, bad);
    expect((await scan(client, { env: target, code: CODE })).status).toBe(200);
    await client.lock();
    expect(await code(bad)).toBe('ROOM_LOCKED');
  });
});

describe('모델 폴백', () => {
  const chain = (): Env => ({ ...env, GEMINI_MODELS: 'model-a, model-b,,model-a,model-c' });
  const models = (): (string | undefined)[] =>
    calls.map(({ url }) => /models\/([^:]+):/.exec(url)?.[1]);
  const ok = (): Promise<Response> => gemini(JSON.stringify(ANSWER));
  const fail =
    (status: number, message = '') =>
    (): Promise<Response> =>
      Promise.resolve(new Response(JSON.stringify({ error: { message } }), { status }));
  /** 앞에서부터 하나씩 답한다. 모자라면 테스트가 실패한다. */
  const queue = (...replies: (() => Promise<Response>)[]): void => {
    respond = () => {
      const next = replies.shift();
      if (!next) throw new Error('unexpected call');
      return next();
    };
  };
  const run = async (): Promise<Reply> => scan(await newRoom(), { env: chain() });

  it('GEMINI_MODELS → GEMINI_MODEL → 기본 체인 순서로 고른다', () => {
    expect(modelChain(chain())).toEqual(['model-a', 'model-b', 'model-c']);
    expect(modelChain({ GEMINI_MODELS: 'x', GEMINI_MODEL: 'y' })).toEqual(['x']);
    expect(modelChain({ GEMINI_MODELS: ' , ', GEMINI_MODEL: 'y' })).toEqual(['y']);
    expect(modelChain({})).toEqual(DEFAULT_GEMINI_MODELS);
    expect(DEFAULT_GEMINI_MODELS.length).toBeGreaterThan(1);
  });

  it.each([
    [400, 'API key not valid'],
    [401, 'Unauthenticated'],
  ])('%i 은 폴백도 재시도도 하지 않는다', async (status, message) => {
    queue(fail(status, message));
    const reply = await run();
    expect(reply.body.error.code).toBe('OCR_FAILED');
    expect(models()).toEqual(['model-a']);
    expect(waits).not.toHaveBeenCalled();
  });

  it.each([
    ['403', 403, ''],
    ['404', 404, 'model not found'],
    ['무료 등급 한도', 429, 'metric: generate_content_free_tier_requests'],
    ['한도 초과', 429, 'Quota exceeded for metric'],
    ['하루 한도', 429, 'GenerateRequestsPerDayPerProjectPerModel'],
    ['RPD', 429, 'RPD reached'],
    ['한도 0', 429, 'limit: 0, model: x'],
  ])('%s 은 기다리지 않고 바로 다음 모델로 간다', async (_name, status, message) => {
    queue(fail(status, message), ok);
    expect((await run()).status).toBe(200);
    expect(models()).toEqual(['model-a', 'model-b']);
    expect(waits).not.toHaveBeenCalled();
  });

  it.each([
    ['503', fail(503, 'overloaded')],
    ['500', fail(500)],
    ['일시적 429', fail(429, 'Resource exhausted, limit: 05')],
    ['시간 초과', () => Promise.reject(new DOMException('timeout', 'TimeoutError'))],
  ])('%s 은 한 번만 다시 부르고, 또 실패하면 다음 모델로 간다', async (_name, broken) => {
    queue(broken, ok);
    expect((await run()).status).toBe(200);
    expect(models()).toEqual(['model-a', 'model-a']);
    expect(waits.mock.calls).toEqual([[RETRY_WAIT_MS]]);
    expect(RETRY_WAIT_MS).toBeGreaterThanOrEqual(1000);
    expect(RETRY_WAIT_MS).toBeLessThanOrEqual(1500);

    calls = [];
    queue(broken, broken, ok);
    expect((await run()).status).toBe(200);
    expect(models()).toEqual(['model-a', 'model-a', 'model-b']);
  });

  it('모두 한도면 OCR_QUOTA, 과부하가 섞이면 OCR_FAILED', async () => {
    const hard = fail(429, 'Quota exceeded');
    queue(hard, fail(404), hard);
    expect((await run()).body.error.code).toBe('OCR_QUOTA');
    queue(hard, fail(503), fail(503), hard);
    expect((await run()).body.error.code).toBe('OCR_FAILED');
  });

  it('사진 본문은 한 번만 만들어 모든 시도가 같이 쓰고, 호출 상한도 한 번만 센다', async () => {
    queue(fail(503), fail(503), fail(404), ok);
    const client = await newRoom();
    expect((await scan(client, { env: chain() })).status).toBe(200);
    expect(calls).toHaveLength(4);
    expect(new Set(calls.map(({ init }) => init.body)).size).toBe(1);
    expect(await ocrRows(client)).toBe(1);
  });

  it('응답이 없으면 모델마다 12초, 모두 25초 안에서 멈춘다', async () => {
    const client = await newRoom();
    let now = Date.now();
    const started = now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const timeouts = vi.spyOn(AbortSignal, 'timeout');
    respond = () => {
      now += Number(timeouts.mock.calls.at(-1)?.[0]);
      return Promise.reject(new DOMException('timeout', 'TimeoutError'));
    };
    const reply = await scan(client, { env: chain() });
    clock.mockRestore();
    expect(reply.body.error.code).toBe('OCR_FAILED');
    // 첫 모델이 시간을 다 쓰면 같은 모델을 다시 부르지 않고 다음 모델에 남은 시간을 준다.
    expect(models()).toEqual(['model-a', 'model-b']);
    expect(timeouts.mock.calls.map(([ms]) => ms)).toEqual([MODEL_BUDGET_MS, MODEL_BUDGET_MS]);
    expect(now - started).toBeLessThanOrEqual(TOTAL_BUDGET_MS);
  });

  it('로그에는 시도마다 오류 코드만 남고 키·사용 코드·응답 원문은 없다', async () => {
    queue(fail(429, 'Quota exceeded for project-secret'), fail(503, 'secret'), ok);
    const client = await newRoom();
    const target = { ...chain(), OCR_ACCESS_CODE: 'test-code' };
    expect((await scan(client, { env: target, code: 'test-code' })).status).toBe(200);
    expect(errors.mock.calls).toEqual([
      ['{"event":"ocr_error","code":"HTTP_429"}'],
      ['{"event":"ocr_error","code":"HTTP_503"}'],
    ]);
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
  for (const secret of [ip, 'pixels', btoa(String.fromCharCode(...image)), '흑돼지']) {
    expect(dump).not.toContain(secret);
  }
  // 금액은 홀로 있을 때만 본다. 날짜로 만드는 해시와 밀리초 시각에는 같은 숫자가 우연히 들어간다.
  expect(dump).not.toMatch(/(?<![0-9a-f])45000(?![0-9a-f])/);
  const row = await h.db
    .prepare('SELECT entity_id, request_hash FROM write_ops WHERE room_id = ? AND op_id LIKE ?')
    .bind(client.roomId, 'ocr:%')
    .first<{ entity_id: string; request_hash: string }>();
  expect(row?.entity_id).toMatch(/^ocr:[0-9a-f]{64}$/);

  // 방을 지우면 호출 기록도 함께 지워진다.
  expect((await client.call('DELETE', '', { key: 'host' })).status).toBe(200);
  expect(await ocrRows(client)).toBe(0);
});

describe('사용 코드 사전 확인 (POST /api/ocr/verify)', () => {
  const PASSCODE = 'test-code';
  const verify = async (
    code: string | undefined,
    target: Env = { ...env, OCR_ACCESS_CODE: PASSCODE },
    init: { method?: string; version?: string } = {},
  ): Promise<Reply> => {
    const response = await worker.fetch(
      new Request('https://dutchday.test/api/ocr/verify', {
        method: init.method ?? 'POST',
        headers: {
          'X-Client-Version': init.version ?? String(CLIENT_VERSION),
          ...(code !== undefined && { 'X-OCR-Passcode': encodeURIComponent(code) }),
        },
      }),
      target,
    );
    return { status: response.status, headers: response.headers, body: await response.json() };
  };

  /** D1 을 건드리면 실패하는 환경. */
  const noDb = new Proxy({} as D1Database, {
    get() {
      throw new Error('D1 을 쓰면 안 된다');
    },
  });

  it('맞으면 ok, 틀리거나 없으면 ok 가 false 이고 D1 과 Gemini 를 쓰지 않는다', async () => {
    const target: Env = { ...env, DB: noDb, OCR_ACCESS_CODE: PASSCODE };
    const ok = await verify(PASSCODE, target);
    expect([ok.status, ok.body]).toEqual([200, { ok: true }]);
    for (const wrong of ['틀린 코드', `${PASSCODE}x`, '', undefined]) {
      const reply = await verify(wrong, target);
      // 묻고 답한 정상 요청이라 브라우저 콘솔에 오류가 남지 않는다.
      expect([reply.status, reply.body]).toEqual([200, { ok: false }]);
    }
    expect(calls).toEqual([]);
  });

  it('IP 대역마다 전용 상한이 있고, 인식 요청으로 코드를 짐작하는 것도 센다', async () => {
    const used = new Map<string, number>();
    const target: Env = {
      ...env,
      OCR_ACCESS_CODE: PASSCODE,
      OCR_VERIFY_RATE_LIMITER: {
        limit: ({ key }) => {
          used.set(key, (used.get(key) ?? 0) + 1);
          return Promise.resolve({ success: (used.get(key) ?? 0) <= 5 });
        },
      },
    };
    const from = async (ip: string): Promise<number> =>
      (
        await worker.fetch(
          new Request('https://dutchday.test/api/ocr/verify', {
            method: 'POST',
            headers: {
              'X-Client-Version': String(CLIENT_VERSION),
              'CF-Connecting-IP': ip,
              'X-OCR-Passcode': 'wrong',
            },
          }),
          target,
        )
      ).status;
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) statuses.push(await from(`2001:db8::${index}`));
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(await from('2001:db8:0:1::1')).toBe(200);

    const client = await RoomClient.create(h.env);
    const guesses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      const response = await worker.fetch(
        new Request(`https://dutchday.test/api/rooms/${client.roomId}/receipt-ocr`, {
          method: 'POST',
          headers: {
            'X-Client-Version': String(CLIENT_VERSION),
            'X-Invite-Key': client.inviteKey,
            'CF-Connecting-IP': '192.0.2.9',
            'X-OCR-Passcode': 'wrong',
          },
        }),
        target,
      );
      guesses.push(response.status);
    }
    expect(guesses).toEqual([403, 403, 403, 403, 403, 429]);
  });

  it('인식이 꺼진 서버는 503, 코드를 쓰지 않는 서버는 200', async () => {
    const off = await verify(PASSCODE, { ...h.env, OCR_ACCESS_CODE: PASSCODE });
    expect([off.status, off.body.error.code]).toEqual([503, 'OCR_DISABLED']);
    expect((await verify(undefined, env)).status).toBe(200);
  });

  it('POST 만 받고 옛 화면은 426', async () => {
    const get = await verify(PASSCODE, undefined, { method: 'GET' });
    expect([get.status, get.headers.get('Allow')]).toEqual([405, 'POST']);
    expect((await verify(PASSCODE, undefined, { version: '3' })).status).toBe(426);
  });
});

describe('방 없는 인식 (빠른 정산)', () => {
  const CODE = 'test-code';
  interface QuickOptions {
    readonly ip?: string;
    readonly env?: Env;
    readonly code?: string;
    readonly image?: Uint8Array;
    readonly type?: string;
    readonly method?: string;
    readonly version?: string;
  }
  const quick = async ({
    ip = newIp(),
    env: target = env,
    code,
    image = JPEG,
    type = 'image/jpeg',
    method = 'POST',
    version = String(CLIENT_VERSION),
  }: QuickOptions = {}): Promise<Reply> => {
    const response = await worker.fetch(
      new Request('https://dutchday.test/api/ocr/scan', {
        method,
        headers: {
          'X-Client-Version': version,
          'CF-Connecting-IP': ip,
          'Content-Type': type,
          ...(code !== undefined && { 'X-OCR-Passcode': code }),
        },
        body: method === 'GET' ? null : (image as BodyInit),
      }),
      target,
    );
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  const callCount = (): Promise<number> => count('SELECT COUNT(*) AS n FROM ocr_calls');

  it('방 없이 초안을 돌려주고, 주소는 해시로만 남기며 방의 데이터는 만들지 않는다', async () => {
    const before = await count('SELECT COUNT(*) AS n FROM write_ops');
    const calledBefore = await callCount();
    const reply = await quick({ ip: '203.0.113.99' });
    expect(reply.status).toBe(200);
    expect(reply.body.draft).toMatchObject({ total: '45000', merchant: '제주 흑돼지' });
    expect(await count('SELECT COUNT(*) AS n FROM write_ops')).toBe(before);
    expect(await callCount()).toBe(calledBefore + 1);
    const { results } = await h.db.prepare('SELECT * FROM ocr_calls').all();
    const dump = JSON.stringify(results);
    for (const secret of ['203.0.113.99', '흑돼지', '45000']) expect(dump).not.toContain(secret);
    expect(dump).toMatch(/"client_key":"ocr:[0-9a-f]{64}"/);
  });

  it('틀리거나 없는 코드는 403 이고 기록도 외부 호출도 없다', async () => {
    const target = { ...env, OCR_ACCESS_CODE: CODE };
    const before = await callCount();
    for (const code of [undefined, 'wrong']) {
      const reply = await quick({ env: target, ...(code !== undefined && { code }) });
      expect([reply.status, reply.body.error.code]).toEqual([403, 'OCR_CODE_INVALID']);
    }
    expect(await callCount()).toBe(before);
    expect(calls).toHaveLength(0);
    expect((await quick({ env: target, code: CODE })).status).toBe(200);
  });

  it('코드 짐작은 방의 인식과 같은 상한으로 센다', async () => {
    const used = new Map<string, number>();
    const target: Env = {
      ...env,
      OCR_ACCESS_CODE: CODE,
      OCR_VERIFY_RATE_LIMITER: {
        limit: ({ key }) => {
          used.set(key, (used.get(key) ?? 0) + 1);
          return Promise.resolve({ success: (used.get(key) ?? 0) <= 5 });
        },
      },
    };
    const ip = newIp();
    const client = await newRoom();
    for (let i = 0; i < 3; i += 1) {
      expect((await quick({ env: target, ip, code: 'wrong' })).status).toBe(403);
    }
    for (let i = 0; i < 2; i += 1) {
      expect((await scan(client, { env: target, ip, code: 'wrong' })).status).toBe(403);
    }
    expect((await quick({ env: target, ip, code: 'wrong' })).status).toBe(429);
  });

  it('접속 주소의 분당·하루 상한은 방의 인식과 합쳐 센다', async () => {
    const ip = newIp();
    const client = await newRoom();
    let now = (Math.floor(Date.now() / 86_400_000) + 3) * 86_400_000 + 3_600_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    for (let i = 0; i < 3; i += 1) expect((await quick({ ip })).status).toBe(200);
    for (let i = 3; i < OCR_LIMITS.client.minute; i += 1) {
      expect((await scan(client, { ip })).status).toBe(200);
    }
    expect((await quick({ ip })).body.error.code).toBe('RATE_LIMITED');
    expect((await scan(client, { ip })).status).toBe(429);
    for (let i = OCR_LIMITS.client.minute; i < OCR_LIMITS.client.day; i += 1) {
      now += 61_000;
      expect((await quick({ ip })).status).toBe(200);
    }
    now += 61_000;
    expect((await quick({ ip })).status).toBe(429);
    expect((await scan(client, { ip })).status).toBe(429);
    clock.mockRestore();
  }, 60_000);

  it('동시에 보내도 상한을 넘지 못한다', async () => {
    const ip = newIp();
    const replies = await Promise.all(
      Array.from({ length: OCR_LIMITS.client.minute * 2 }, () => quick({ ip })),
    );
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(OCR_LIMITS.client.minute);
  });

  it('사진 형식·크기, 메서드, 옛 화면, 꺼진 서버를 방의 인식처럼 거부한다', async () => {
    expect((await quick({ type: 'image/gif' })).status).toBe(415);
    expect((await quick({ type: 'image/png' })).status).toBe(415);
    expect((await quick({ image: new Uint8Array(MAX_RECEIPT_BYTES + 1) })).status).toBe(413);
    expect((await quick({ method: 'GET' })).status).toBe(405);
    expect((await quick({ version: '3' })).status).toBe(426);
    const off = await quick({ env: h.env });
    expect([off.status, off.body.error.code]).toEqual([503, 'OCR_DISABLED']);
    expect(calls).toHaveLength(0);
  });

  it('상태 조회는 켜짐과 코드 필요만 알리고 D1 을 쓰지 않는다', async () => {
    const status = async (target: Env): Promise<unknown> =>
      (
        await worker.fetch(
          new Request('https://dutchday.test/api/ocr/status', {
            headers: { 'X-Client-Version': String(CLIENT_VERSION) },
          }),
          { ...target, DB: undefined as unknown as D1Database },
        )
      ).json();
    expect(await status(h.env)).toEqual({
      ocr_enabled: false,
      voice_enabled: false,
      ocr_requires_code: false,
    });
    expect(await status(env)).toEqual({
      ocr_enabled: true,
      voice_enabled: true,
      ocr_requires_code: false,
    });
    expect(await status({ ...env, OCR_ACCESS_CODE: CODE })).toEqual({
      ocr_enabled: true,
      voice_enabled: true,
      ocr_requires_code: true,
    });
  });
});

describe('내 Gemini API 키 (X-Gemini-Api-Key)', () => {
  /** 진짜 키가 아니다. */
  const OWN = `AIza${'-own-test-key'.repeat(2)}`;
  const CODE = 'test-code';
  const INVALID = '등록한 Google API 키가 올바르지 않거나 권한이 없어요. 키를 확인해 주세요.';
  const QUOTA = '등록한 API 키의 호출 한도를 초과했어요. 잠시 후 다시 시도해 주세요.';

  const ask = async (
    path: string,
    {
      own = OWN,
      env: target = h.env,
      ip = newIp(),
      headers = {},
    }: { own?: string; env?: Env; ip?: string; headers?: Record<string, string> } = {},
  ): Promise<Reply> => {
    const response = await worker.fetch(
      new Request(`https://dutchday.test${path}`, {
        method: 'POST',
        headers: {
          'X-Client-Version': String(CLIENT_VERSION),
          'CF-Connecting-IP': ip,
          'Content-Type': 'image/jpeg',
          'X-Gemini-Api-Key': own,
          ...headers,
        },
        body: JPEG,
      }),
      target,
    );
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  const usage = async (): Promise<number> =>
    (await count('SELECT COUNT(*) AS n FROM ocr_calls')) +
    (await count("SELECT COUNT(*) AS n FROM write_ops WHERE request_hash = 'receipt-ocr'"));
  const sentKey = (index = 0) =>
    new Headers(calls[index]?.init.headers as Record<string, string>).get('x-goog-api-key');

  it('운영자의 키나 사용 코드가 없어도, 코드가 걸려 있어도 내 키로만 인식한다', async () => {
    for (const target of [h.env, env, { ...env, OCR_ACCESS_CODE: CODE }]) {
      calls = [];
      const reply = await ask('/api/ocr/scan', { env: target });
      expect(reply.status).toBe(200);
      expect(reply.body.draft.total).toBe('45000');
      expect(calls).toHaveLength(1);
      expect(sentKey()).toBe(OWN);
      expect(calls[0]?.url).not.toContain(OWN);
    }
  });

  it('방의 인식도 내 키로 한다. 초대키는 그대로 필요하고 확정한 방은 부르지 않는다', async () => {
    const client = await newRoom();
    const path = `/api/rooms/${client.roomId}/receipt-ocr`;
    const headers = { 'X-Invite-Key': client.inviteKey };
    expect((await ask(path)).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect((await ask(path, { headers })).status).toBe(200);
    expect(sentKey()).toBe(OWN);
    expect(await ocrRows(client)).toBe(0);
  });

  it('운영자의 분당·하루 상한과 코드 제한을 쓰지 않고, 상한이 찬 주소에서도 쓴다', async () => {
    const ip = newIp();
    const keys: string[] = [];
    const guard = { limit: ({ key }: { key: string }) => (keys.push(key), Promise.reject()) };
    const target: Env = { ...env, OCR_ACCESS_CODE: CODE, OCR_VERIFY_RATE_LIMITER: guard };
    const before = await usage();
    for (let i = 0; i <= OCR_LIMITS.client.minute; i += 1) {
      expect((await ask('/api/ocr/scan', { ip, env: target })).status).toBe(200);
    }
    expect(await usage()).toBe(before);
    expect(keys).toEqual([]);
  });

  it('모든 API 가 쓰는 접속 주소별 제한은 적용한다', async () => {
    const API_RATE_LIMITER = { limit: () => Promise.resolve({ success: false }) };
    const reply = await ask('/api/ocr/scan', { env: { ...h.env, API_RATE_LIMITER } });
    expect([reply.status, reply.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(calls).toHaveLength(0);
  });

  const invalid = JSON.stringify({ error: { message: `API key not valid. ${OWN}` } });
  it.each([
    [401, 'no', 403, 'GEMINI_KEY_INVALID', INVALID, 1],
    [403, 'no', 403, 'GEMINI_KEY_INVALID', INVALID, 1],
    // Google 은 틀린 키에 400 으로도 답한다.
    [400, invalid, 403, 'GEMINI_KEY_INVALID', INVALID, 1],
    [429, `Quota exceeded ${OWN}`, 429, 'GEMINI_KEY_QUOTA', QUOTA, DEFAULT_GEMINI_MODELS.length],
  ])(
    'Google %i 을 알아듣게 알리고 키를 응답과 로그에 남기지 않는다',
    async (status, text, expected, code, message, attempts) => {
      respond = () => Promise.resolve(new Response(text, { status }));
      const reply = await ask('/api/ocr/scan', { env });
      expect(reply.status).toBe(expected);
      expect(reply.body.error).toEqual({ code, message });
      expect(calls).toHaveLength(attempts);
      expect(calls.every((_, index) => sentKey(index) === OWN)).toBe(true);
      const seen = JSON.stringify([errors.mock.calls, reply.body, [...reply.headers]]);
      expect(seen).toContain(`HTTP_${status}`);
      expect(seen).not.toContain(OWN);
    },
  );

  it('키와 관계없는 400 과 연결 실패는 인식 실패로 알리고, 오류 원문의 키를 남기지 않는다', async () => {
    respond = () => Promise.resolve(new Response('bad image', { status: 400 }));
    expect((await ask('/api/ocr/scan')).body.error.code).toBe('OCR_FAILED');
    respond = () => Promise.reject(new TypeError(`failed ${OWN}`));
    const reply = await ask('/api/ocr/scan');
    expect([reply.status, reply.body.error.code]).toEqual([502, 'OCR_FAILED']);
    expect(JSON.stringify([errors.mock.calls, reply.body])).not.toContain(OWN);
  });

  it.each([
    ['빈 값', ''],
    ['짧은 값', 'short'],
    ['가운데 공백', `${OWN} ${OWN}`],
    ['탭', `${OWN}\t${OWN}`],
    ['너무 긴 값', 'k'.repeat(201)],
    ['ASCII 가 아닌 값', `${OWN}\u00e9`],
  ])('%s 은 운영자의 키로 넘어가지 않고 400 이다', async (_name, own) => {
    const reply = await ask('/api/ocr/scan', { own, env });
    expect(reply.status).toBe(400);
    expect(reply.body.error).toEqual({ code: 'GEMINI_KEY_INVALID', message: INVALID });
    expect(calls).toHaveLength(0);
  });

  it('DB 어디에도 키를 남기지 않는다', async () => {
    await ask('/api/ocr/scan', { env });
    for (const table of ['ocr_calls', 'write_ops', 'audit_logs', 'system_meta']) {
      const { results } = await h.db.prepare(`SELECT * FROM ${table}`).all();
      expect(JSON.stringify(results)).not.toContain(OWN);
    }
  });
});
