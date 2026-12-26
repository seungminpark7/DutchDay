/**
 * 총무에게 보내는 Web Push. Web Crypto 만 쓴다. 설계는 docs/BACKEND_0C.md §14.
 *
 * - VAPID(RFC 8292): ES256 으로 서명한 JWT. 한 번 보내는 동안 같은 푸시 서비스에는 같은 서명을 쓴다.
 * - 본문 암호화(RFC 8291, aes128gcm): 구독마다 새 키 쌍과 솔트를 쓴다.
 *
 * 알림에는 정해진 문구와 방 ID 만 담는다. 이름, 금액, 계좌, 방 이름, 키를 넣지 않는다.
 */
import { fromBase64Url, toBase64Url } from './crypto';
import type { Env } from './env';
import { errorCode } from './http';
import { isPushEndpoint } from './validate';

const encoder = new TextEncoder();

// ─── 설정 ───────────────────────────────────────────────────

export interface Vapid {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

/** 셋 중 하나라도 없거나 모양이 틀리면 null 이고, 알림 기능 전체가 꺼진다. */
export function vapidOf(env: Env): Vapid | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim() ?? '';
  const privateKey = env.VAPID_PRIVATE_KEY?.trim() ?? '';
  const subject = env.VAPID_SUBJECT?.trim() ?? '';
  // 압축하지 않은 P-256 공개키(65바이트)와 개인키(32바이트). 첫 바이트 0x04 는 base64url 로 'BA'~'BP' 다.
  // 곡선 위의 점인지, 두 키가 한 쌍인지는 vapidSigningKey 가 확인한다.
  const valid =
    /^B[A-P][A-Za-z0-9_-]{85}$/.test(publicKey) &&
    /^[A-Za-z0-9_-]{43}$/.test(privateKey) &&
    /^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject);
  return valid ? { publicKey, privateKey, subject } : null;
}

// ─── 알림 내용 ──────────────────────────────────────────────

export type PushKind = 'expense' | 'account_request' | 'transfer';

/** iOS 의 홈 화면 앱은 제목 아래에 앱 이름을 따로 붙이므로 제목에는 앱 이름 대신 요청의 종류를 적는다. */
const TEXTS: Record<PushKind, { readonly title: string; readonly body: string }> = {
  expense: { title: '지출 승인 요청', body: '방에서 지출을 확인하고 승인해 주세요.' },
  account_request: { title: '계좌 등록 요청', body: '방에서 계좌를 확인하고 승인해 주세요.' },
  transfer: { title: '송금 확인 요청', body: '방에서 송금 기록을 확인해 주세요.' },
};

export interface PushMessage {
  readonly title: string;
  readonly body: string;
  /** 방 화면의 상대 경로. 키는 받은 기기에 저장된 것을 쓴다. */
  readonly url: string;
  /** 같은 방의 같은 종류는 알림 하나로 겹친다. */
  readonly tag: string;
}

export const messageFor = (kind: PushKind, roomId: string): PushMessage => ({
  ...TEXTS[kind],
  url: `/#/room/${roomId}`,
  tag: `${kind}:${roomId}`,
});

// ─── VAPID ──────────────────────────────────────────────────

/** 푸시 서비스는 24시간이 넘는 토큰을 거부한다. */
const JWT_TTL_SECONDS = 12 * 60 * 60;

const jsonPart = (value: unknown): string => toBase64Url(encoder.encode(JSON.stringify(value)));

function importVapidKey({ publicKey, privateKey }: Vapid): Promise<CryptoKey> {
  const point = fromBase64Url(publicKey);
  return crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(point.slice(1, 33)),
      y: toBase64Url(point.slice(33)),
      d: privateKey,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

const ES256 = { name: 'ECDSA', hash: 'SHA-256' };

/** 마지막으로 확인한 키. 요청 사이에 기다리는 일이 섞이지 않게 Promise 가 아니라 끝난 값만 둔다. */
let verified:
  { readonly publicKey: string; readonly privateKey: string; readonly key: CryptoKey } | undefined;

/**
 * 서명에 쓸 개인키. 두 키를 읽을 수 없거나 한 쌍이 아니면 DataError 를 낸다. 짝이 맞는지는 런타임마다
 * importKey 의 검사가 달라 직접 서명해 확인한다. 같은 키는 한 번만 확인한다.
 */
export async function vapidSigningKey(vapid: Vapid): Promise<CryptoKey> {
  const { publicKey, privateKey } = vapid;
  if (verified?.publicKey === publicKey && verified.privateKey === privateKey) {
    return verified.key;
  }
  const key = await importVapidKey(vapid);
  const verifier = await crypto.subtle.importKey(
    'raw',
    fromBase64Url(publicKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const probe = encoder.encode('vapid');
  const signature = await crypto.subtle.sign(ES256, key, probe);
  if (!(await crypto.subtle.verify(ES256, verifier, signature, probe))) {
    throw new DOMException('VAPID 공개키와 개인키가 한 쌍이 아닙니다.', 'DataError');
  }
  verified = { publicKey, privateKey, key };
  return key;
}

/** audience 는 푸시 서비스의 origin 이다. */
export async function vapidAuthorization(
  vapid: Vapid,
  key: CryptoKey,
  audience: string,
  now: number,
): Promise<string> {
  const unsigned = `${jsonPart({ typ: 'JWT', alg: 'ES256' })}.${jsonPart({
    aud: audience,
    exp: Math.floor(now / 1000) + JWT_TTL_SECONDS,
    sub: vapid.subject,
  })}`;
  const signature = await crypto.subtle.sign(ES256, key, encoder.encode(unsigned));
  return `vapid t=${unsigned}.${toBase64Url(new Uint8Array(signature))}, k=${vapid.publicKey}`;
}

// ─── 본문 암호화 ────────────────────────────────────────────

const RECORD_SIZE = 4096;

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

async function hkdf(
  salt: Uint8Array,
  secret: ArrayBuffer | Uint8Array,
  info: Uint8Array,
  bytes: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt, info };
  return new Uint8Array(await crypto.subtle.deriveBits(params, key, bytes * 8));
}

/** 구독의 p256dh. P-256 곡선 위의 점이 아니면 예외를 낸다. */
export const importSubscriptionKey = (p256dh: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    'raw',
    fromBase64Url(p256dh),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

/** 보낼 때마다 새로 만드는 값. RFC 의 예제로 검증할 수 있게 밖에서도 넣는다. */
export interface EncryptionSeed {
  readonly keys: CryptoKeyPair;
  readonly salt: Uint8Array;
}

const createSeed = async (): Promise<EncryptionSeed> => ({
  keys: (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ])) as CryptoKeyPair,
  salt: crypto.getRandomValues(new Uint8Array(16)),
});

/** RFC 8291 §4. 헤더(솔트, 레코드 크기, 보낸 쪽 공개키)와 암호문 한 레코드를 붙인 본문. */
export async function encryptPayload(
  text: string,
  { p256dh, auth }: { readonly p256dh: string; readonly auth: string },
  seed?: EncryptionSeed,
): Promise<Uint8Array> {
  const { keys, salt } = seed ?? (await createSeed());
  const receiver = await importSubscriptionKey(p256dh);
  const sender = new Uint8Array(
    (await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer,
  );
  const shared = await crypto.subtle.deriveBits(
    // workers-types 는 예약어를 피해 $public 으로 적지만 런타임이 읽는 이름은 표준의 public 이다.
    { name: 'ECDH', public: receiver } as unknown as SubtleCryptoDeriveKeyAlgorithm,
    keys.privateKey,
    256,
  );
  const secret = await hkdf(
    fromBase64Url(auth),
    shared,
    concat(encoder.encode('WebPush: info\0'), fromBase64Url(p256dh), sender),
    32,
  );
  const [contentKey, nonce] = await Promise.all([
    hkdf(salt, secret, encoder.encode('Content-Encoding: aes128gcm\0'), 16),
    hkdf(salt, secret, encoder.encode('Content-Encoding: nonce\0'), 12),
  ]);
  const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  // 0x02 는 마지막 레코드라는 표시다.
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    concat(encoder.encode(text), new Uint8Array([2])),
  );
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, size, new Uint8Array([sender.length]), sender, new Uint8Array(sealed));
}

// ─── 발송 ───────────────────────────────────────────────────

export interface PushEvent {
  readonly kind: PushKind;
  readonly roomId: string;
  /** 방금 만든 항목. 지출은 승인 대기로 저장됐을 때만 알린다. */
  readonly entityId: string;
}

interface Subscription {
  subscription_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

const SEND_TIMEOUT_MS = 10_000;
/** 기기가 꺼져 있으면 푸시 서비스가 하루까지 들고 있는다. */
const TTL_SECONDS = 24 * 60 * 60;

/** 방 ID 나 구독 주소는 남기지 않는다. */
export const logFailure = (code: string): void =>
  console.error(JSON.stringify({ event: 'push_error', code }));

/**
 * 방의 구독 모두에 보낸다. 커밋이 끝난 뒤 waitUntil 로만 부른다. 실패해도 예외를 내지 않는다.
 * 푸시 서비스가 404·410 으로 끝난 구독이라고 답하면 그 행을 지운다. 방의 내용은 바꾸지 않는다.
 */
export async function sendPush(
  db: D1Database,
  vapid: Vapid,
  { kind, roomId, entityId }: PushEvent,
  now: number,
): Promise<void> {
  try {
    // 승인 대기인지는 커밋 시점의 방 설정이 정하므로(routes/expenses.ts) 저장된 값을 본다.
    const { results } = await db
      .prepare(
        `SELECT subscription_id, endpoint, p256dh, auth FROM push_subscriptions
         WHERE room_id = ?1 AND (?2 <> 'expense' OR EXISTS (
           SELECT 1 FROM expenses WHERE expense_id = ?3 AND approval_status = 'pending'))`,
      )
      .bind(roomId, kind, entityId)
      .all<Subscription>();
    // 허용 목록이 생기기 전에 저장된 주소로는 보내지 않는다. 행은 방과 함께 지워진다.
    const subscriptions = results.filter(({ endpoint }) => isPushEndpoint(endpoint));
    if (subscriptions.length < results.length) logFailure('ENDPOINT_NOT_ALLOWED');
    if (subscriptions.length === 0) return;

    const text = JSON.stringify(messageFor(kind, roomId));
    const key = await vapidSigningKey(vapid);
    const authorizations = new Map<string, Promise<string>>();
    const authorize = (origin: string): Promise<string> => {
      const value = authorizations.get(origin) ?? vapidAuthorization(vapid, key, origin, now);
      authorizations.set(origin, value);
      return value;
    };

    /** 끝난 구독이면 그 ID. */
    const send = async (subscription: Subscription): Promise<string[]> => {
      try {
        const response = await fetch(subscription.endpoint, {
          method: 'POST',
          headers: {
            Authorization: await authorize(new URL(subscription.endpoint).origin),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: String(TTL_SECONDS),
            Urgency: 'normal',
          },
          body: await encryptPayload(text, subscription),
          // 검사한 주소가 아닌 곳으로 옮겨 가지 않는다.
          redirect: 'manual',
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) {
          return [subscription.subscription_id];
        }
        if (!response.ok) logFailure(`HTTP_${response.status}`);
      } catch (error) {
        logFailure(errorCode(error));
      }
      return [];
    };
    const expired = (await Promise.all(subscriptions.map(send))).flat();
    if (expired.length === 0) return;
    // 그사이 다시 켠 구독은 ID 가 바뀌어 있어 지워지지 않는다.
    await db
      .prepare(
        `DELETE FROM push_subscriptions
         WHERE room_id = ? AND subscription_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(roomId, JSON.stringify(expired))
      .run();
  } catch (error) {
    logFailure(errorCode(error));
  }
}
