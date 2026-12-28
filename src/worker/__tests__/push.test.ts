/** 총무의 승인 요청 알림(docs/BACKEND_0C.md §14). 푸시 서비스는 가짜 fetch 가 대신한다. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromBase64Url, toBase64Url } from '../crypto';
import type { Env } from '../env';
import { MAX_PUSH_SUBSCRIPTIONS } from '../limits';
import { encryptPayload, messageFor, vapidOf, vapidSigningKey } from '../push';
import type { PushKind } from '../push';
import { createHarness, FAKE_ACCOUNT, newId, RoomClient, settle, TEST_DATE } from './harness';
import type { CallOptions, Harness, Reply } from './harness';
import { isPushEndpoint } from '../validate';

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const LINK = 'https://qr.kakaopay.com/TestLink0000';

let h: Harness;
/** VAPID 키를 넣은 서버. 키는 실행할 때마다 새로 만든다. */
let env: Env;
let vapidKey: CryptoKey;
beforeAll(async () => {
  h = await createHarness();
  const pair = (await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  vapidKey = pair.publicKey;
  env = {
    ...h.env,
    VAPID_PUBLIC_KEY: toBase64Url(await rawKey(pair.publicKey)),
    VAPID_PRIVATE_KEY: jwk.d as string,
    VAPID_SUBJECT: 'mailto:push@example.com',
  };
});
afterAll(() => h.dispose());

const rawKey = async (key: CryptoKey): Promise<Uint8Array> =>
  new Uint8Array((await crypto.subtle.exportKey('raw', key)) as ArrayBuffer);

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}
let sent: Sent[] = [];
/** 주소마다 푸시 서비스가 돌려줄 상태. 없으면 201. 'down' 은 연결 실패. */
let answers: Record<string, number | 'down'> = {};
let logged: string[] = [];
beforeEach(() => {
  sent = [];
  answers = {};
  logged = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input as string);
    sent.push({ url, init: init as RequestInit });
    const status = answers[url] ?? 201;
    if (status === 'down') return Promise.reject(new TypeError(`connect ${url}`));
    return Promise.resolve(new Response(null, { status }));
  });
  vi.spyOn(console, 'error').mockImplementation((line: string) => void logged.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** 알림을 받는 브라우저 하나. */
interface Device {
  readonly body: { endpoint: string; p256dh: string; auth: string };
  read(init: RequestInit): Promise<string>;
}

async function hkdf(salt: Uint8Array, secret: Uint8Array, info: string | Uint8Array, size: number) {
  const key = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, [
    'deriveBits',
  ]);
  const bytes = typeof info === 'string' ? new TextEncoder().encode(info) : info;
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info: bytes },
      key,
      size * 8,
    ),
  );
}

/** RFC 8291 의 받는 쪽. 구현의 함수를 쓰지 않고 헤더부터 푼다. */
async function decrypt(body: Uint8Array, keys: CryptoKeyPair, auth: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16);
  expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096);
  expect(body[20]).toBe(65);
  const sender = body.slice(21, 86);
  const senderKey = await crypto.subtle.importKey('raw', sender, ECDH, false, []);
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: senderKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    keys.privateKey,
    256,
  );
  const info = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    await rawKey(keys.publicKey),
    sender,
  ]);
  const secret = await hkdf(auth, new Uint8Array(shared), info, 32);
  const key = await crypto.subtle.importKey(
    'raw',
    await hkdf(salt, secret, 'Content-Encoding: aes128gcm\0', 16),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  const iv = await hkdf(salt, secret, 'Content-Encoding: nonce\0', 12);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, body.slice(86)),
  );
  expect(plain.at(-1)).toBe(2);
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function newDevice(host = 'web.push.apple.com'): Promise<Device> {
  const keys = (await crypto.subtle.generateKey(ECDH, true, ['deriveBits'])) as CryptoKeyPair;
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    body: {
      endpoint: `https://${host}/send/${newId('endpoint')}`,
      p256dh: toBase64Url(await rawKey(keys.publicKey)),
      auth: toBase64Url(auth),
    },
    read: (init) => decrypt(init.body as Uint8Array, keys, auth),
  };
}

const subscribe = (client: RoomClient, body: unknown, options: CallOptions = {}): Promise<Reply> =>
  client.call('POST', '/push-subscriptions', { key: 'host', body, ...options });
const unsubscribe = (
  client: RoomClient,
  endpoint: string,
  options: CallOptions = {},
): Promise<Reply> =>
  client.call('DELETE', '/push-subscriptions', { key: 'host', body: { endpoint }, ...options });

const outcome = ({ status, body }: Reply): [number, string | undefined] => [
  status,
  body.error?.code,
];
const rows = async (client: RoomClient): Promise<Record<string, unknown>[]> =>
  (
    await h.db
      .prepare('SELECT * FROM push_subscriptions WHERE room_id = ? ORDER BY created_at, endpoint')
      .bind(client.roomId)
      .all()
  ).results;
const endpoints = async (client: RoomClient): Promise<unknown[]> =>
  (await rows(client)).map(({ endpoint }) => endpoint);

/** 알림을 켠 기기 하나가 있는 승인 방. */
async function roomWithDevice(settings = { require_expense_approval: true }) {
  const client = await RoomClient.create(env, 3, settings);
  const device = await newDevice();
  expect((await subscribe(client, device.body)).status).toBe(201);
  return { client, device };
}

const expenseBody = (client: RoomClient) => ({
  expense_id: newId('expense'),
  payer_id: client.members[1],
  amount_krw: 34_560,
  title: '비밀 저녁',
  memo: '비밀 메모',
  expense_date: TEST_DATE,
  split: { type: 'equal', member_ids: client.members },
});

describe('본문 암호화와 서명', () => {
  it('RFC 8291 §5 의 예제와 같은 본문을 만든다', async () => {
    const [publicKey, d] = [
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
      'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    ];
    const point = fromBase64Url(publicKey);
    const jwk = {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(point.slice(1, 33)),
      y: toBase64Url(point.slice(33)),
    };
    const keys = {
      publicKey: await crypto.subtle.importKey('jwk', jwk, ECDH, true, []),
      privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d }, ECDH, true, ['deriveBits']),
    } as CryptoKeyPair;
    const body = await encryptPayload(
      'When I grow up, I want to be a watermelon',
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      { keys, salt: fromBase64Url('DGv6ra1nlYgDCS1FRnbzlw') },
    );
    expect(toBase64Url(body)).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLoc' +
        'InmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLV' +
        'WGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('VAPID: 같은 푸시 서비스에는 같은 서명을 쓰고, 공개키로 확인된다', async () => {
    const client = await RoomClient.create(env);
    const devices = [await newDevice(), await newDevice(), await newDevice('fcm.googleapis.com')];
    for (const { body } of devices) expect((await subscribe(client, body)).status).toBe(201);
    const sign = vi.spyOn(crypto.subtle, 'sign');
    const before = Math.floor(Date.now() / 1000);
    await client.requestAccount(1);
    await settle();
    expect(sent).toHaveLength(3);
    expect(sign).toHaveBeenCalledTimes(2);

    const tokens = new Map<string, Set<string>>();
    for (const { url, init } of sent) {
      expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
      const headers = new Headers(init.headers);
      expect(headers.get('Content-Encoding')).toBe('aes128gcm');
      expect(headers.get('TTL')).toMatch(/^\d+$/);
      const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(
        headers.get('Authorization') ?? '',
      );
      const [, head = '', claims = '', signature = '', key] = match ?? [];
      expect(key).toBe(env.VAPID_PUBLIC_KEY);
      const decoded = (part: string): unknown =>
        JSON.parse(new TextDecoder().decode(fromBase64Url(part)));
      expect(decoded(head)).toEqual({ typ: 'JWT', alg: 'ES256' });
      const { origin } = new URL(url);
      const { aud, sub, exp } = decoded(claims) as { aud: string; sub: string; exp: number };
      expect({ aud, sub }).toEqual({ aud: origin, sub: env.VAPID_SUBJECT });
      expect(exp - before).toBeGreaterThan(0);
      expect(exp - before).toBeLessThan(24 * 60 * 60);
      expect(
        await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          vapidKey,
          fromBase64Url(signature),
          new TextEncoder().encode(`${head}.${claims}`),
        ),
      ).toBe(true);
      tokens.set(origin, (tokens.get(origin) ?? new Set()).add(`${head}.${claims}.${signature}`));
    }
    expect([...tokens.values()].map((set) => set.size)).toEqual([1, 1]);
    // 구독마다 솔트와 보낸 쪽 키가 다르다.
    expect(
      new Set(sent.map(({ init }) => toBase64Url((init.body as Uint8Array).slice(0, 86)))).size,
    ).toBe(3);
  });
});

describe('설정과 방 조회', () => {
  it('셋 중 하나라도 없거나 모양이 틀리면 꺼진다', () => {
    expect(vapidOf(env)).not.toBeNull();
    // 붙여넣다 딸려 온 줄바꿈은 봐준다.
    expect(vapidOf({ ...env, VAPID_SUBJECT: `${env.VAPID_SUBJECT}\n` })).toEqual(vapidOf(env));
    for (const name of ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'] as const) {
      for (const value of [undefined, '', ' ', 'abc']) {
        expect(vapidOf({ ...env, [name]: value }), `${name}=${value}`).toBeNull();
      }
    }
  });

  it('공개키의 첫 바이트가 0x04 가 아니면 꺼진다', () => {
    const point = fromBase64Url(env.VAPID_PUBLIC_KEY as string);
    // 87자이고 'B' 로 시작하는 0x05~0x07 과, 압축한 점의 0x02·0x03.
    for (const first of [0, 2, 3, 5, 6, 7]) {
      const publicKey = toBase64Url(new Uint8Array([first, ...point.slice(1)]));
      expect(vapidOf({ ...env, VAPID_PUBLIC_KEY: publicKey }), String(first)).toBeNull();
    }
  });

  it('모양만 맞는 키면 켜기는 503 이고 코드만 로그에 남으며, 방 조회와 끄기는 그대로다', async () => {
    const { client, device } = await roomWithDevice();
    const pair = (await crypto.subtle.generateKey(ECDSA, true, ['sign'])) as CryptoKeyPair;
    const otherPublic = toBase64Url(await rawKey(pair.publicKey));
    const offCurve = toBase64Url(new Uint8Array(65).fill(4));
    for (const patch of [
      { VAPID_PUBLIC_KEY: otherPublic },
      { VAPID_PUBLIC_KEY: offCurve },
      { VAPID_PRIVATE_KEY: 'A'.repeat(43) },
    ]) {
      const broken: Env = { ...env, ...patch };
      expect(vapidOf(broken)).not.toBeNull();
      const target = Object.assign(Object.create(client) as RoomClient, { env: broken });
      logged = [];
      // 틀린 키의 결과가 기억돼 다음 요청이 통과하지 않는지 두 번 본다.
      for (let round = 0; round < 2; round += 1) {
        expect(outcome(await subscribe(target, (await newDevice()).body))).toEqual([
          503,
          'PUSH_DISABLED',
        ]);
      }
      expect(logged).toEqual(Array(2).fill('{"event":"push_error","code":"DataError"}'));
      expect((await target.call('GET', '', { key: 'host' })).status).toBe(200);
    }
    expect(await rows(client)).toHaveLength(1);
    const broken = Object.assign(Object.create(client) as RoomClient, {
      env: { ...env, VAPID_PUBLIC_KEY: otherPublic },
    });
    expect((await unsubscribe(broken, device.body.endpoint)).status).toBe(200);
    // 올바른 키로 되돌리면 바로 켜진다.
    expect((await subscribe(client, device.body)).status).toBe(201);
  });

  it('같은 키는 한 번만 확인한다', async () => {
    const vapid = vapidOf(env);
    if (!vapid) throw new Error('VAPID');
    const key = await vapidSigningKey(vapid);
    const importKey = vi.spyOn(crypto.subtle, 'importKey');
    expect(await vapidSigningKey({ ...vapid })).toBe(key);
    expect(importKey).not.toHaveBeenCalled();
  });

  it('push 는 총무에게만, 켜진 서버에서만 온다. 개인키와 구독은 내보내지 않는다', async () => {
    const { client, device } = await roomWithDevice();
    const reply = await client.call('GET', '', { key: 'host' });
    expect(reply.body.push).toEqual({ enabled: true, public_key: env.VAPID_PUBLIC_KEY });
    const text = JSON.stringify(reply.body);
    for (const secret of [
      env.VAPID_PRIVATE_KEY,
      env.VAPID_SUBJECT,
      ...Object.values(device.body),
    ]) {
      expect(text).not.toContain(secret);
    }
    expect((await client.call('GET', '')).body).not.toHaveProperty('push');
    const off = await RoomClient.create(h.env);
    expect((await off.call('GET', '', { key: 'host' })).body).not.toHaveProperty('push');
  });

  it('꺼진 서버: 켜기는 503 이고, 끄기와 나머지 쓰기는 그대로 되며 아무것도 보내지 않는다', async () => {
    const { client, device } = await roomWithDevice();
    const off = Object.assign(Object.create(client) as RoomClient, { env: h.env });
    expect(outcome(await subscribe(off, (await newDevice()).body))).toEqual([503, 'PUSH_DISABLED']);
    expect((await off.requestAccount(1)).status).toBe(201);
    await settle();
    expect(sent).toEqual([]);
    expect((await unsubscribe(off, device.body.endpoint)).status).toBe(200);
    expect(await rows(client)).toEqual([]);
  });
});

describe('구독 켜기와 끄기', () => {
  it('총무만 할 수 있고 변경 이력에는 무작위 ID 만 남는다', async () => {
    const client = await RoomClient.create(env);
    const { body } = await newDevice();
    for (const key of ['invite', 'none'] as const) {
      expect(outcome(await subscribe(client, body, { key }))).toEqual([403, 'HOST_KEY_REQUIRED']);
      expect(outcome(await unsubscribe(client, body.endpoint, { key }))).toEqual([
        403,
        'HOST_KEY_REQUIRED',
      ]);
    }
    expect(await rows(client)).toEqual([]);

    const on = await subscribe(client, body);
    expect(on.status).toBe(201);
    expect(await rows(client)).toMatchObject([
      { ...body, subscription_id: on.body.entity_id as string },
    ]);
    expect((await unsubscribe(client, body.endpoint)).status).toBe(200);
    expect(await rows(client)).toEqual([]);
    // 이미 꺼진 기기를 다시 꺼도 성공이다.
    expect((await unsubscribe(client, body.endpoint)).status).toBe(200);

    const { results } = await h.db
      .prepare('SELECT * FROM audit_logs WHERE room_id = ? ORDER BY revision')
      .bind(client.roomId)
      .all();
    expect(results.map(({ action, actor }) => `${action as string}:${actor as string}`)).toEqual([
      'push_subscription.upsert:host',
      'push_subscription.delete:host',
      'push_subscription.delete:host',
    ]);
    for (const secret of Object.values(body)) {
      expect(JSON.stringify(results)).not.toContain(secret);
    }
  });

  it('같은 기기가 다시 켜면 한 줄로 두고 키와 ID 를 바꾼다. 재시도는 한 번만 적는다', async () => {
    const client = await RoomClient.create(env);
    const { body } = await newDevice();
    const opId = newId('op');
    const first = await subscribe(client, body, { opId });
    const again = await subscribe(client, body, { opId });
    expect(again).toMatchObject({ status: 200, body: { replayed: true } });
    expect(again.body.entity_id).toBe(first.body.entity_id);

    const { p256dh, auth } = (await newDevice()).body;
    const next = await subscribe(client, { endpoint: body.endpoint, p256dh, auth });
    expect(next.status).toBe(201);
    expect(await rows(client)).toMatchObject([
      { endpoint: body.endpoint, p256dh, auth, subscription_id: next.body.entity_id as string },
    ]);
    expect(next.body.entity_id).not.toBe(first.body.entity_id);
  });

  it(`방당 ${MAX_PUSH_SUBSCRIPTIONS}대까지다. 켜 둔 기기는 다시 켤 수 있고, 하나를 끄면 새 기기를 켤 수 있다`, async () => {
    const client = await RoomClient.create(env);
    const devices = await Promise.all(
      Array.from({ length: MAX_PUSH_SUBSCRIPTIONS + 1 }, () => newDevice()),
    );
    const last = devices.pop() as Device;
    for (const { body } of devices) expect((await subscribe(client, body)).status).toBe(201);
    expect(outcome(await subscribe(client, last.body))).toEqual([409, 'PUSH_SUBSCRIPTION_LIMIT']);
    expect((await subscribe(client, (devices[0] as Device).body)).status).toBe(201);
    expect(await rows(client)).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    await unsubscribe(client, (devices[1] as Device).body.endpoint);
    expect((await subscribe(client, last.body)).status).toBe(201);
    // 다른 방은 따로 센다.
    const other = await RoomClient.create(env);
    expect((await subscribe(other, last.body)).status).toBe(201);
  });

  it('동시에 켜도 상한을 넘지 않는다', async () => {
    const client = await RoomClient.create(env);
    const devices = await Promise.all(Array.from({ length: 8 }, () => newDevice()));
    const replies = await Promise.all(devices.map(({ body }) => subscribe(client, body)));
    expect(replies.filter(({ status }) => status === 201)).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
    expect(await rows(client)).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
  });

  it('확정된 방에서도 켜고 끌 수 있다', async () => {
    const client = await RoomClient.create(env);
    await client.addExpense(0, 30_000);
    expect((await client.lock()).status).toBe(200);
    const { body } = await newDevice();
    expect((await subscribe(client, body)).status).toBe(201);
    expect((await unsubscribe(client, body.endpoint)).status).toBe(200);
  });

  it.each([
    'https://push.example.com/a',
    'http://web.push.apple.com/a',
    'https://localhost/a',
    'https://localhost:8787/a',
    'https://api.localhost/a',
    'https://push/a',
    'https://127.0.0.1/a',
    'https://10.0.0.1/a',
    'https://172.16.0.1/a',
    'https://192.168.0.1/a',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/a',
    'https://0.0.0.0/a',
    'https://8.8.8.8/a',
    'https://2130706433/a',
    'https://0x7f000001/a',
    'https://0177.0.0.1/a',
    'https://127.1/a',
    'https://[::1]/a',
    'https://[fd00::1]/a',
    'https://[::ffff:127.0.0.1]/a',
    'https://printer.local/a',
    'https://db.internal/a',
    'https://router.home.arpa/a',
    'https://localhost./a',
    'https://web.push.apple.com./a',
    'https://web.push.apple.com:8443/a',
    'https://user:pw@web.push.apple.com/a',
    'https://web.push.apple.com/a#b',
    'https://WEB.push.apple.com/a',
    ' https://web.push.apple.com/a',
    'https://web.push.apple.com/a b',
    'https://web.push.apple.com/../a',
    'https:web.push.apple.com/a',
    'javascript:alert(1)',
    `https://web.push.apple.com/${'a'.repeat(2048)}`,
    '',
    null,
    1,
  ])('받지 않는 주소: %s', async (endpoint) => {
    const client = await RoomClient.create(env);
    const { body } = await newDevice();
    expect(outcome(await subscribe(client, { ...body, endpoint }))).toEqual([
      400,
      'PUSH_ENDPOINT_INVALID',
    ]);
    expect(outcome(await unsubscribe(client, endpoint as string))).toEqual([
      400,
      'PUSH_ENDPOINT_INVALID',
    ]);
    expect(await rows(client)).toEqual([]);
  });

  it.each([
    ['fcm.googleapis.com', true],
    ['jmt17.google.com', true],
    ['a.push.googleapis.com', true],
    ['updates.push.services.mozilla.com', true],
    ['web.push.apple.com', true],
    ['a.b.push.apple.com', true],
    ['wns2-par02p.notify.windows.com', true],
    // 이름표가 앞에 있어야 하는 도메인 자체.
    ['push.googleapis.com', false],
    ['push.services.mozilla.com', false],
    ['push.apple.com', false],
    ['notify.windows.com', false],
    // 정확히 같아야 하는 호스트의 하위·상위·형제.
    ['a.fcm.googleapis.com', false],
    ['googleapis.com', false],
    ['storage.googleapis.com', false],
    ['jmt18.google.com', false],
    ['www.google.com', false],
    // 앞뒤에 글자를 붙여 비슷하게 보이는 도메인.
    ['evilfcm.googleapis.com', false],
    ['webpush.apple.com', false],
    ['a.evilpush.apple.com', false],
    ['fcm.googleapis.com.evil.com', false],
    ['web.push.apple.com.evil.com', false],
    ['web.push.apple.comx', false],
    ['webxpush.apple.com', false],
    ['web.pushxapple.com', false],
    // 빈 이름표와 끝의 점.
    ['.push.apple.com', false],
    ['web.push.apple.com.', false],
    // 허용 목록에 없는 공개 도메인.
    ['push.example.com', false],
    ['attacker.com', false],
  ])('푸시 서비스 호스트 %s → %s', (host, allowed) => {
    expect(isPushEndpoint(`https://${host}/send/a`)).toBe(allowed);
    // 허용한 호스트여도 https, 기본 포트, 계정 정보 없음은 그대로 지켜야 한다.
    expect(isPushEndpoint(`http://${host}/send/a`)).toBe(false);
    expect(isPushEndpoint(`https://${host}:8443/send/a`)).toBe(false);
    expect(isPushEndpoint(`https://user@${host}/send/a`)).toBe(false);
    expect(isPushEndpoint(`https://evil.com/${host}`)).toBe(false);
    expect(isPushEndpoint(`https://evil.com?https://${host}/`)).toBe(false);
  });

  it('브라우저들의 실제 주소 모양은 받는다', async () => {
    const { p256dh, auth } = (await newDevice()).body;
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/abc123:APA91bTest_Value-000',
      'https://jmt17.google.com/fcm/send/abc123:APA91bTest',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABtest',
      'https://web.push.apple.com/QGtest_value-000',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2btest%3d%3d',
    ]) {
      const client = await RoomClient.create(env);
      expect((await subscribe(client, { endpoint, p256dh, auth })).status, endpoint).toBe(201);
    }
  });

  it('틀린 키와 모르는 필드를 거부한다', async () => {
    const client = await RoomClient.create(env);
    const { body } = await newDevice();
    const notOnCurve = toBase64Url(new Uint8Array(65).fill(4));
    for (const patch of [
      { p256dh: body.auth },
      { p256dh: `${body.p256dh}=` },
      { p256dh: notOnCurve },
      { auth: body.p256dh },
      { auth: body.auth.replace(/.$/, '+') },
      { auth: undefined },
      { room: 'x' },
    ]) {
      const reply = await subscribe(client, { ...body, ...patch });
      expect(outcome(reply), JSON.stringify(patch)).toEqual([400, 'INVALID_INPUT']);
    }
    expect(await rows(client)).toEqual([]);
  });
});

describe('총무 링크 재발급', () => {
  it.each([
    ['초대 링크만', { new_invite_key: true }, 2],
    ['총무 링크만', { new_host_key: true }, 0],
    ['둘 다', { new_invite_key: true, new_host_key: true }, 0],
  ])('%s 바꾸면 구독이 %o → %i개 남는다', async (_, which, left) => {
    const { client } = await roomWithDevice();
    await subscribe(client, (await newDevice()).body);
    const other = await roomWithDevice();
    const { room } = await client.view();
    const reply = await client.call('POST', '/reissue-keys', {
      key: 'host',
      version: room.version,
      body: Object.fromEntries(Object.keys(which).map((name) => [name, newId('new')])),
    });
    expect(reply.status).toBe(200);
    expect(await rows(client)).toHaveLength(left);
    expect(await rows(other.client)).toHaveLength(1);
  });
});

describe('총무 넘기기', () => {
  it.each([
    ['새 총무 키까지 바꾸면 구독을 모두 지운다', true, 0],
    ['역할만 바꾸는 옛 화면의 요청이면 남긴다', false, 2],
  ])('%s', async (_, rekey, left) => {
    const { client } = await roomWithDevice();
    await subscribe(client, (await newDevice()).body);
    const { room } = await client.view();
    const reply = await client.call('PATCH', '', {
      key: 'host',
      version: room.version,
      body: { host_member_id: client.members[1], ...(rekey && { new_host_key: newId('new') }) },
    });
    expect(reply.status).toBe(200);
    expect(await rows(client)).toHaveLength(left);
  });
});

describe('발송', () => {
  it('허용 목록이 생기기 전에 저장된 주소로는 보내지 않고 나머지에는 보낸다', async () => {
    const { client, device } = await roomWithDevice();
    const { p256dh, auth } = (await newDevice()).body;
    await h.db
      .prepare('INSERT INTO push_subscriptions VALUES (?, ?, ?, ?, ?, 1, 1)')
      .bind(newId('sub'), client.roomId, 'https://push.example.com/old', p256dh, auth)
      .run();
    await client.requestAccount(1);
    await settle();
    expect(sent.map(({ url }) => url)).toEqual([device.body.endpoint]);
    expect(logged).toEqual(['{"event":"push_error","code":"ENDPOINT_NOT_ALLOWED"}']);
  });

  const PENDING: [
    PushKind,
    string,
    string,
    (client: RoomClient, opId: string) => Promise<Reply>,
  ][] = [
    [
      'expense',
      '지출 승인 요청',
      '방에서 지출을 확인하고 승인해 주세요.',
      (client, opId) => client.call('POST', '/expenses', { body: expenseBody(client), opId }),
    ],
    [
      'account_request',
      '계좌 등록 요청',
      '방에서 계좌를 확인하고 승인해 주세요.',
      (client, opId) =>
        client.requestAccount(
          1,
          {
            bank: { bank_name: '국민', account_no: FAKE_ACCOUNT, account_holder: '비밀예금주' },
            kakaopay_link: LINK,
          },
          { opId },
        ),
    ],
    [
      'transfer',
      '송금 확인 요청',
      '방에서 송금 기록을 확인해 주세요.',
      async (client, opId) =>
        client.call('POST', '/transfers', {
          opId,
          revision: (await client.view()).room.revision,
          body: {
            transfer_id: newId('transfer'),
            from_member_id: client.members[1],
            to_member_id: client.members[0],
            amount_krw: 34_560,
            transfer_type: 'advance',
          },
        }),
    ],
  ];

  it.each(PENDING)(
    '%s: 참여자가 올리면 정해진 문구와 방 ID 만 보낸다',
    async (kind, title, text, act) => {
      const { client, device } = await roomWithDevice();
      expect((await act(client, newId('op'))).status).toBe(201);
      await settle();
      expect(sent.map(({ url }) => url)).toEqual([device.body.endpoint]);
      const payload = await device.read((sent[0] as Sent).init);
      expect(JSON.parse(payload)).toEqual({
        title,
        body: text,
        url: `/#/room/${client.roomId}`,
        tag: `${kind}:${client.roomId}`,
      });
      for (const secret of [
        '제주 여행',
        '멤버',
        '비밀',
        '34560',
        '34,560',
        FAKE_ACCOUNT,
        '국민',
        LINK,
        client.inviteKey,
        client.hostKey,
        ...client.members,
      ]) {
        expect(payload).not.toContain(secret);
      }
      // 푸시 서비스가 볼 수 있는 헤더와 암호문에도 방 ID 와 키가 없다.
      const { url, init } = sent[0] as Sent;
      const visible = `${url}${JSON.stringify(init.headers)}${Buffer.from(init.body as Uint8Array).toString('latin1')}`;
      for (const secret of [client.roomId, client.inviteKey, client.hostKey]) {
        expect(visible).not.toContain(secret);
      }
    },
  );

  it.each(PENDING)('%s: 같은 op_id 의 재시도에는 다시 보내지 않는다', async (_, __, ___, act) => {
    const { client } = await roomWithDevice();
    // 같은 본문을 두 번 보내도록 첫 요청을 붙잡아 둔다.
    const call = vi.spyOn(client, 'call');
    await act(client, newId('op'));
    const post = call.mock.calls.find(([method]) => method === 'POST') as Parameters<
      RoomClient['call']
    >;
    call.mockRestore();
    await settle();
    expect(sent).toHaveLength(1);
    const [first, second] = await Promise.all([client.call(...post), client.call(...post)]);
    for (const reply of [first, second]) {
      expect(reply).toMatchObject({ status: 200, body: { replayed: true } });
    }
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('동시에 두 번 들어온 같은 요청도 한 번만 보낸다', async () => {
    const { client } = await roomWithDevice();
    const options = { body: expenseBody(client), opId: newId('op') };
    const replies = await Promise.all(
      [1, 2, 3].map(() => client.call('POST', '/expenses', options)),
    );
    expect(replies.map(({ body }) => body.replayed as boolean).sort()).toEqual([false, true, true]);
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('총무가 직접 적은 것, 승인이 필요 없는 지출, 거부된 요청에는 보내지 않는다', async () => {
    const { client } = await roomWithDevice();
    const [host, amy] = client.members as [string, string];
    expect(
      (await client.call('POST', '/expenses', { key: 'host', body: expenseBody(client) })).status,
    ).toBe(201);
    expect((await client.addTransfer(amy, host, 1000)).status).toBe(201);
    const { room } = await client.view();
    const pending = await client.call('POST', '/transfers', {
      key: 'host',
      revision: room.revision,
      body: {
        transfer_id: newId('transfer'),
        from_member_id: amy,
        to_member_id: host,
        amount_krw: 1000,
        transfer_type: 'settlement',
      },
    });
    expect(pending.status).toBe(201);
    const rejected = await client.call('POST', '/expenses', {
      body: { ...expenseBody(client), payer_id: newId('nobody') },
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);

    const open = await roomWithDevice({ require_expense_approval: false });
    await open.client.addExpense(1, 30_000);
    await settle();
    expect(sent).toEqual([]);
  });

  it('승인을 켠 방에서 적은 지출은 저장된 상태로 판단한다', async () => {
    const { client } = await roomWithDevice({ require_expense_approval: false });
    const { room } = await client.view();
    await client.call('PATCH', '', {
      key: 'host',
      version: room.version,
      body: { require_expense_approval: true },
    });
    await client.addExpense(1, 30_000);
    await settle();
    expect(sent).toHaveLength(1);
  });

  it('그 방의 구독에만 보낸다', async () => {
    const { client, device } = await roomWithDevice();
    await roomWithDevice();
    await client.requestAccount(1);
    await settle();
    expect(sent.map(({ url }) => url)).toEqual([device.body.endpoint]);
  });

  it('404·410 이면 그 구독만 지우고, 다른 실패는 남기며 응답에 영향이 없다', async () => {
    const client = await RoomClient.create(env);
    const other = await RoomClient.create(env);
    const devices = await Promise.all(Array.from({ length: 5 }, () => newDevice()));
    const [gone, missing, busy, down, fine] = devices.map(({ body }) => body.endpoint) as [
      string,
      string,
      string,
      string,
      string,
    ];
    for (const { body } of devices) await subscribe(client, body);
    await subscribe(other, (devices[0] as Device).body);
    answers = { [gone]: 410, [missing]: 404, [busy]: 503, [down]: 'down' };
    const { room } = await client.view();
    expect((await client.requestAccount(1)).status).toBe(201);
    await settle();
    expect(sent).toHaveLength(5);
    expect([...(await endpoints(client))].sort()).toEqual([busy, down, fine].sort());
    // 다른 방의 같은 기기는 그 방에서 보낼 때 정리한다.
    expect(await endpoints(other)).toEqual([gone]);
    // 정리는 방의 버전을 바꾸지 않는다.
    expect((await client.view()).room.revision).toBe((room.revision as number) + 1);
    // 로그에는 코드만 남는다.
    expect(logged.map((line) => JSON.parse(line) as unknown)).toEqual(
      expect.arrayContaining([
        { event: 'push_error', code: 'HTTP_503' },
        { event: 'push_error', code: 'TypeError' },
      ]),
    );
    expect(logged).toHaveLength(2);
  });

  it('보내는 사이 다시 켠 구독은 만료 정리에 지워지지 않는다', async () => {
    const { client, device } = await roomWithDevice();
    let release = (): void => {};
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return new Response(null, { status: 410 });
    });
    await client.requestAccount(1);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await subscribe(client, device.body);
    release();
    await settle();
    expect(await endpoints(client)).toEqual([device.body.endpoint]);
  });

  it('응답은 푸시 서비스를 기다리지 않는다', async () => {
    const { client } = await roomWithDevice();
    let release = (): void => {};
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return new Response(null, { status: 201 });
    });
    expect((await client.requestAccount(1)).status).toBe(201);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    release();
    await settle();
  });
});

it('알림 문구에는 자리 표시가 없고 방 ID 만 바뀐다', () => {
  for (const kind of ['expense', 'account_request', 'transfer'] as const) {
    const [a, b] = [messageFor(kind, 'A'), messageFor(kind, 'B')];
    expect([a.title, a.body]).toEqual([b.title, b.body]);
    expect(a.url).toBe('/#/room/A');
    // iOS 가 붙이는 앱 이름과 겹치지 않는다.
    expect(`${a.title} ${a.body}`).not.toContain('DutchDay');
  }
});
