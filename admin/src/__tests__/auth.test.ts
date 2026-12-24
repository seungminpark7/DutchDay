import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticate, clearJwksCache } from '../auth';
import type { Env } from '../env';
import { accessOf, ADMIN, AUD, open, TEAM } from './harness';

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const NOW = Date.UTC(2026, 11, 24);
const SECONDS = NOW / 1000;

/** 인증을 통과하기 전에는 DB 를 건드리지 않아야 한다. */
const NO_DB = {
  prepare() {
    throw new Error('DB 를 읽으면 안 됩니다.');
  },
} as unknown as D1Database;
const base: Env = { DB: NO_DB, ADMIN_ALLOWED_EMAIL: ADMIN };
const jwtEnv: Env = { ...base, CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };

const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const encodeJson = (value: unknown): string =>
  encode(new TextEncoder().encode(JSON.stringify(value)));

async function newKeys(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
}

const CLAIMS = {
  aud: [AUD],
  iss: `https://${TEAM}`,
  email: ADMIN,
  iat: SECONDS - 10,
  nbf: SECONDS - 10,
  exp: SECONDS + 3600,
};

let keys: CryptoKeyPair;
let otherKeys: CryptoKeyPair;
const certs = vi.fn<(url: string) => Promise<Response>>();

async function sign(
  claims: Record<string, unknown> = CLAIMS,
  { kid = 'k1', alg = 'RS256', key = keys.privateKey } = {},
): Promise<string> {
  const signed = `${encodeJson({ alg, kid, typ: 'JWT' })}.${encodeJson(claims)}`;
  const signature = await crypto.subtle.sign(RS256, key, new TextEncoder().encode(signed));
  return `${signed}.${encode(new Uint8Array(signature))}`;
}

const check = (
  env: Env,
  headers: Record<string, string> = {},
  access?: CloudflareAccessContext,
  now = NOW,
): Promise<string | null> =>
  authenticate(new Request('https://dutchday-admin.test/', { headers }), env, access, now);

const withJwt = (token: string): Record<string, string> => ({ 'Cf-Access-Jwt-Assertion': token });

beforeAll(async () => {
  [keys, otherKeys] = await Promise.all([newKeys(), newKeys()]);
});

beforeEach(async () => {
  clearJwksCache();
  const jwk = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as JsonWebKey;
  certs.mockReset();
  certs.mockImplementation(() =>
    Promise.resolve(Response.json({ keys: [{ ...jwk, kid: 'k1', use: 'sig' }] })),
  );
  vi.stubGlobal('fetch', certs);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fail-closed', () => {
  it.each([undefined, '', '  ', ' , ,'])(
    'ADMIN_ALLOWED_EMAIL 이 %j 면 인증된 요청도 403',
    async (allowed) => {
      const env: Env = {
        DB: NO_DB,
        ...(allowed !== undefined && { ADMIN_ALLOWED_EMAIL: allowed }),
      };
      expect((await open(env, '/', { access: accessOf(ADMIN) })).status).toBe(403);
      expect((await open(env, '/', { access: accessOf('') })).status).toBe(403);
    },
  );

  it('Access 정보가 없으면 403', async () => {
    expect((await open(base)).status).toBe(403);
    expect((await open(jwtEnv)).status).toBe(403);
  });

  it('이메일 헤더만으로는 들어올 수 없다', async () => {
    const headers = { 'Cf-Access-Authenticated-User-Email': ADMIN };
    for (const env of [base, jwtEnv]) {
      const reply = await open(env, '/', { headers });
      expect(reply.status).toBe(403);
      expect(reply.body).not.toContain(ADMIN);
    }
  });

  it('403 은 모든 경로에서 같고 이유를 알리지 않는다', async () => {
    const reply = await open(base, '/no-such-page?tab=rooms');
    expect(reply.status).toBe(403);
    expect(reply.body).toContain('접근 권한이 없습니다.');
    expect(reply.headers.get('Cache-Control')).toBe('no-store');
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])('%s 는 405', async (method) => {
    const reply = await open(base, '/', { method, access: accessOf(ADMIN) });
    expect(reply.status).toBe(405);
    expect(reply.headers.get('Allow')).toBe('GET, HEAD');
  });
});

describe('ctx.access', () => {
  it('허용 이메일만 통과하고 대소문자와 공백은 가리지 않는다', async () => {
    const env = { ...base, ADMIN_ALLOWED_EMAIL: ` other@example.com, ${ADMIN.toUpperCase()} ` };
    expect(await check(env, {}, accessOf('Owner@Example.com'))).toBe(ADMIN);
    expect(await check(env, {}, accessOf('other@example.com'))).toBe('other@example.com');
    expect(await check(env, {}, accessOf('stranger@example.com'))).toBeNull();
    expect(await check(env, {}, accessOf('owner@example.com.evil.test'))).toBeNull();
    expect(await check(env, {}, accessOf(undefined))).toBeNull();
  });

  it('CF_ACCESS_AUD 가 있으면 다른 애플리케이션의 로그인을 거부한다', async () => {
    const env = { ...base, CF_ACCESS_AUD: AUD };
    expect(await check(env, {}, accessOf(ADMIN))).toBe(ADMIN);
    expect(await check(env, {}, accessOf(ADMIN, 'other-aud'))).toBeNull();
  });

  it('신원 조회가 실패하면 거부한다', async () => {
    const access: CloudflareAccessContext = {
      aud: AUD,
      getIdentity: () => Promise.reject(new Error('internal detail')),
    };
    const reply = await open(base, '/', { access });
    expect(reply.status).toBe(403);
    expect(reply.body).not.toContain('internal detail');
  });
});

describe('Cf-Access-Jwt-Assertion', () => {
  it('유효한 JWT 는 통과하고 공개키를 캐시한다', async () => {
    const token = await sign();
    expect(await check(jwtEnv, withJwt(token))).toBe(ADMIN);
    expect(await check(jwtEnv, withJwt(token))).toBe(ADMIN);
    expect(certs).toHaveBeenCalledTimes(1);
    expect(certs.mock.calls[0]?.[0]).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    const url = { ...jwtEnv, CF_ACCESS_TEAM_DOMAIN: `https://${TEAM}/` };
    expect(await check(url, withJwt(token))).toBe(ADMIN);
  });

  it('허용하지 않은 이메일은 거부한다', async () => {
    const token = await sign({ ...CLAIMS, email: 'stranger@example.com' });
    expect(await check(jwtEnv, withJwt(token))).toBeNull();
  });

  it.each([
    ['다른 aud', { aud: ['other'] }],
    ['aud 없음', { aud: undefined }],
    ['다른 iss', { iss: 'https://evil.cloudflareaccess.com' }],
    ['만료', { exp: SECONDS }],
    ['exp 없음', { exp: undefined }],
    ['문자열 exp', { exp: String(SECONDS + 3600) }],
    ['아직 유효하지 않음', { nbf: SECONDS + 3600 }],
    ['email 없음(서비스 토큰)', { email: undefined }],
  ])('%s 는 거부한다', async (_, change) => {
    expect(await check(jwtEnv, withJwt(await sign({ ...CLAIMS, ...change })))).toBeNull();
  });

  it('서명이 다르거나 내용을 바꾼 JWT 는 거부한다', async () => {
    const forged = await sign(CLAIMS, { key: otherKeys.privateKey });
    expect(await check(jwtEnv, withJwt(forged))).toBeNull();
    const stranger = await sign({ ...CLAIMS, email: 'stranger@example.com' });
    const [head, , signature] = stranger.split('.');
    const swapped = `${head}.${encodeJson(CLAIMS)}.${signature}`;
    expect(await check(jwtEnv, withJwt(swapped))).toBeNull();
  });

  it('RS256 이 아니거나 형식이 틀리면 공개키도 받지 않고 거부한다', async () => {
    const tokens = [
      await sign(CLAIMS, { alg: 'HS256' }),
      `${encodeJson({ alg: 'none', kid: 'k1' })}.${encodeJson(CLAIMS)}.`,
      `${encodeJson({ alg: 'none', kid: 'k1' })}.${encodeJson(CLAIMS)}.AA`,
      'a.b.c',
      'not-a-jwt',
    ];
    for (const token of tokens) expect(await check(jwtEnv, withJwt(token))).toBeNull();
    expect(certs).not.toHaveBeenCalled();
  });

  it('모르는 kid 는 거부하고 1분에 한 번만 공개키를 다시 받는다', async () => {
    expect(await check(jwtEnv, withJwt(await sign()))).toBe(ADMIN);
    const unknown = withJwt(await sign(CLAIMS, { kid: 'k2' }));
    expect(await check(jwtEnv, unknown)).toBeNull();
    expect(certs).toHaveBeenCalledTimes(1);
    expect(await check(jwtEnv, unknown, undefined, NOW + 61_000)).toBeNull();
    expect(await check(jwtEnv, unknown, undefined, NOW + 62_000)).toBeNull();
    expect(certs).toHaveBeenCalledTimes(2);
  });

  it('공개키를 받지 못하면 거부한다', async () => {
    certs.mockImplementation(() => Promise.resolve(new Response('', { status: 500 })));
    expect(await check(jwtEnv, withJwt(await sign()))).toBeNull();
    certs.mockImplementation(() => Promise.reject(new Error('network')));
    expect(await check(jwtEnv, withJwt(await sign()))).toBeNull();
  });

  it.each([
    ['팀 도메인 없음', { CF_ACCESS_TEAM_DOMAIN: '' }],
    ['AUD 없음', { CF_ACCESS_AUD: '' }],
    ['Access 가 아닌 도메인', { CF_ACCESS_TEAM_DOMAIN: 'evil.test' }],
    ['경로가 섞인 도메인', { CF_ACCESS_TEAM_DOMAIN: 'evil.test/x.cloudflareaccess.com' }],
  ])('%s 이면 JWT 를 믿지 않는다', async (_, change) => {
    expect(await check({ ...jwtEnv, ...change }, withJwt(await sign()))).toBeNull();
    expect(certs).not.toHaveBeenCalled();
  });
});
