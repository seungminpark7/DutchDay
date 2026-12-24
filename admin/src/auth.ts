/**
 * Cloudflare Access 뒤의 2차 인증. Access 를 켜지 않았거나 설정이 빠졌으면 거부한다(fail-closed).
 *
 * 믿는 것은 런타임이 채우는 ctx.access 와 서명을 확인한 JWT 뿐이다. 누구나 보낼 수 있는
 * 이메일 헤더(Cf-Access-Authenticated-User-Email)는 읽지 않는다.
 */
import type { Env } from './env';

const JWT_HEADER = 'Cf-Access-Jwt-Assertion';
const JWKS_TTL_MS = 60 * 60 * 1000;
/** 모르는 kid 가 와도 이 간격보다 자주 공개키를 다시 받지 않는다. */
const JWKS_RETRY_MS = 60 * 1000;
const JWKS_TIMEOUT_MS = 5000;
const NOT_BEFORE_SKEW_S = 60;
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

interface Jwks {
  readonly fetchedAt: number;
  readonly keys: ReadonlyMap<string, CryptoKey>;
}

const jwksCache = new Map<string, Jwks>();

/** 테스트에서 공개키 캐시를 비운다. */
export function clearJwksCache(): void {
  jwksCache.clear();
}

const normalizeEmail = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

function allowedEmails(env: Env): ReadonlySet<string> {
  return new Set((env.ADMIN_ALLOWED_EMAIL ?? '').split(',').map(normalizeEmail).filter(Boolean));
}

/** `https://` 와 끝의 `/` 는 있어도 된다. Access 도메인이 아니면 null. */
function teamHost(env: Env): string | null {
  const host = (env.CF_ACCESS_TEAM_DOMAIN ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '');
  return /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(host) ? host : null;
}

function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function decodeJson(part: string): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder().decode(decodeBase64Url(part)));
  if (typeof value !== 'object' || value === null) throw new Error('JWT_FORMAT');
  return value as Record<string, unknown>;
}

async function fetchJwks(host: string, now: number): Promise<Jwks> {
  const response = await fetch(`https://${host}/cdn-cgi/access/certs`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(JWKS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('JWKS_FETCH');
  const { keys } = await response.json<{ keys: (JsonWebKey & { kid?: string })[] }>();
  const imported = new Map<string, CryptoKey>();
  for (const { kid, kty, n, e } of keys) {
    if (!kid || kty !== 'RSA' || !n || !e) continue;
    const key = await crypto.subtle.importKey('jwk', { kty, n, e }, RS256, false, ['verify']);
    imported.set(kid, key);
  }
  return { fetchedAt: now, keys: imported };
}

async function publicKey(host: string, kid: string, now: number): Promise<CryptoKey | undefined> {
  const cached = jwksCache.get(host);
  const age = cached ? now - cached.fetchedAt : Infinity;
  if (cached && age < (cached.keys.has(kid) ? JWKS_TTL_MS : JWKS_RETRY_MS)) {
    return cached.keys.get(kid);
  }
  const fresh = await fetchJwks(host, now);
  jwksCache.set(host, fresh);
  return fresh.keys.get(kid);
}

async function emailFromJwt(request: Request, env: Env, now: number): Promise<string> {
  const host = teamHost(env);
  const aud = env.CF_ACCESS_AUD?.trim();
  const token = request.headers.get(JWT_HEADER);
  if (!host || !aud || !token) return '';

  const [head, body, signature, ...rest] = token.split('.');
  if (!head || !body || !signature || rest.length > 0) return '';
  const { alg, kid } = decodeJson(head);
  if (alg !== 'RS256' || typeof kid !== 'string') return '';
  const key = await publicKey(host, kid, now);
  if (!key) return '';
  const signed = new TextEncoder().encode(`${head}.${body}`);
  if (!(await crypto.subtle.verify(RS256, key, decodeBase64Url(signature), signed))) return '';

  const claims = decodeJson(body);
  const seconds = now / 1000;
  const audiences: unknown[] = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(aud) || claims.iss !== `https://${host}`) return '';
  if (typeof claims.exp !== 'number' || claims.exp <= seconds) return '';
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || claims.nbf > seconds + NOT_BEFORE_SKEW_S) return '';
  }
  return normalizeEmail(claims.email);
}

async function emailFromAccess(
  access: CloudflareAccessContext | undefined,
  env: Env,
): Promise<string> {
  if (!access) return '';
  const aud = env.CF_ACCESS_AUD?.trim();
  if (aud && access.aud !== aud) return '';
  return normalizeEmail((await access.getIdentity())?.email);
}

/** 허용된 관리자의 이메일. 확인하지 못했으면 이유와 상관없이 null 이다. */
export async function authenticate(
  request: Request,
  env: Env,
  access: CloudflareAccessContext | undefined,
  now: number,
): Promise<string | null> {
  const allowed = allowedEmails(env);
  if (allowed.size === 0) return null;
  try {
    const email = (await emailFromAccess(access, env)) || (await emailFromJwt(request, env, now));
    return allowed.has(email) ? email : null;
  } catch {
    return null;
  }
}
