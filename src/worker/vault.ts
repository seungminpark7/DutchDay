/**
 * 계정의 비밀번호 해싱과 동기화 데이터 암호화. Web Crypto 만 쓴다.
 *
 *   비밀번호 ─PBKDF2→ master ┬ sha256('verify')  → password_verifier (로그인 확인)
 *                            └ sha256('wrap')    → 데이터 키를 감싸는 키
 *   쿠키 값(무작위 32바이트) ┬ sha256            → token_hash (세션 찾기)
 *                            └ sha256('session') → 같은 데이터 키를 감싸는 키
 *
 * 데이터 키는 계정마다 무작위다. DB 에는 감싼 값만 있으므로, DB 만으로는 방 키와 계좌번호를 읽을 수 없다.
 */
import { sha256Hex } from './crypto';

/**
 * 무료 플랜은 요청마다 CPU 10ms 까지다. PBKDF2 는 1,000회에 약 0.14ms 라 25,000회가 약 3.5ms 이고,
 * 나머지는 암호화와 JSON 처리에 남긴다. 계정마다 횟수를 저장하므로 유료 플랜에서 올릴 수 있다.
 */
export const PASSWORD_ITERATIONS = 25_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const fromBase64Url = (text: string): Uint8Array =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  );

export const randomToken = (bytes: number): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));

export type DataKey = CryptoKey;

/** 용도마다 다른 키를 만든다. secret 은 이미 256비트 무작위이거나 PBKDF2 의 결과다. */
async function wrapKey(purpose: 'wrap' | 'session', secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${purpose}:${secret}`));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** context 가 다르면 풀리지 않는다. 한 사용자의 암호문을 다른 줄에 옮겨 붙일 수 없다. */
export async function seal(key: CryptoKey, context: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
    key,
    encoder.encode(text),
  );
  const bytes = new Uint8Array(iv.length + sealed.byteLength);
  bytes.set(iv);
  bytes.set(new Uint8Array(sealed), iv.length);
  return toBase64Url(bytes);
}

export async function unseal(key: CryptoKey, context: string, sealed: string): Promise<string> {
  const bytes = fromBase64Url(sealed);
  const text = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(context) },
    key,
    bytes.subarray(12),
  );
  return decoder.decode(text);
}

const importDataKey = (raw: string): Promise<DataKey> =>
  crypto.subtle.importKey('raw', fromBase64Url(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);

export interface PasswordRecord {
  readonly password_salt: string;
  readonly password_iterations: number;
}

interface Master {
  readonly verifier: string;
  readonly secret: string;
}

/** 같은 글자를 기기마다 다르게 조합해 보내도(한글, 전각) 같은 비밀번호로 본다. */
export async function deriveMaster(
  password: string,
  { password_salt: salt, password_iterations: iterations }: PasswordRecord,
): Promise<Master> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64Url(salt), iterations },
    key,
    256,
  );
  const secret = toBase64Url(new Uint8Array(bits));
  return { verifier: await sha256Hex(`verify:${secret}`), secret };
}

export interface NewPassword extends PasswordRecord {
  readonly password_verifier: string;
  /** 감싼 데이터 키. */
  readonly data_key: string;
}

/** 새 계정의 비밀번호 기록과 새 데이터 키. */
export async function createPassword(
  userId: string,
  password: string,
): Promise<{ record: NewPassword; rawKey: string }> {
  const base = { password_salt: randomToken(16), password_iterations: PASSWORD_ITERATIONS };
  const { verifier, secret } = await deriveMaster(password, base);
  const rawKey = randomToken(32);
  return {
    record: {
      ...base,
      password_verifier: verifier,
      data_key: await seal(await wrapKey('wrap', secret), `key:${userId}`, rawKey),
    },
    rawKey,
  };
}

export const openWithPassword = async (
  userId: string,
  { secret }: Master,
  dataKey: string,
): Promise<string> => unseal(await wrapKey('wrap', secret), `key:${userId}`, dataKey);

/** 새 세션. token 은 쿠키로만 내보내고, DB 에는 해시와 감싼 키만 넣는다. */
export async function createSession(userId: string, rawKey: string) {
  const token = randomToken(32);
  return {
    token,
    tokenHash: await sha256Hex(token),
    dataKey: await seal(await wrapKey('session', token), `key:${userId}`, rawKey),
  };
}

export const openWithSession = async (
  userId: string,
  token: string,
  dataKey: string,
): Promise<DataKey> =>
  importDataKey(await unseal(await wrapKey('session', token), `key:${userId}`, dataKey));
