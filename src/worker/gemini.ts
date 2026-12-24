/**
 * Gemini 호출과 모델 폴백. 요청 본문은 부르는 쪽이 한 번만 만들어 넘기고 모든 시도가 같이 쓴다
 * (base64 를 다시 만들면 Workers 무료 플랜의 CPU 10ms 를 넘긴다).
 * 로그에는 오류 코드만 남긴다. 키, 요청 본문, 응답 원문은 남기지 않는다.
 */
import { GEMINI_KEY_HEADER, isGeminiKey } from '../lib/gemini-key';
import type { Env } from './env';
import { HttpError } from './http';
import { wait } from './wait';

/**
 * 앞에서부터 시도한다. 2026-12-23 공식 문서에서 종료 예정이 없는 안정 버전이며, 글자를 옮겨 적는
 * 일이라 가장 빠른 Flash-Lite 를 먼저 쓴다. 바꾸려면 GEMINI_MODELS 를 쓴다(docs/DEPLOY_0C.md §5.3).
 */
export const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
] as const;

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
/** 한 모델에 쓰는 시간. 대기와 재시도를 포함한다. */
export const MODEL_BUDGET_MS = 12_000;
export const TOTAL_BUDGET_MS = 25_000;
export const RETRY_WAIT_MS = 1_200;
/** 이보다 적게 남았으면 답을 받을 수 없으므로 부르지 않는다. */
const MIN_ATTEMPT_MS = 2_000;

/** 기다려도 풀리지 않는 429. 하루 한도, 무료 등급 한도, 한도 0. */
const HARD_QUOTA = /QUOTA EXCEEDED|FREE[_ -]?TIER|PER[_ ]?DAY|\bRPD\b|LIMIT: ?0\b/i;

export const ocrFailed = (): HttpError =>
  new HttpError(502, 'OCR_FAILED', '영수증을 인식하지 못했어요. 다시 시도하거나 직접 적어 주세요.');
const quotaExceeded = (): HttpError =>
  new HttpError(429, 'OCR_QUOTA', '오늘 쓸 수 있는 영수증 인식을 다 썼어요. 직접 적어 주세요.');

/** 사용자가 등록한 키의 문제. 화면은 이 말을 그대로 보여 준다. 키는 넣지 않는다. */
export const ownKeyInvalid = (status = 403): HttpError =>
  new HttpError(
    status,
    'GEMINI_KEY_INVALID',
    '등록한 Gemini API 키가 올바르지 않거나 권한이 없어요. 키를 확인해 주세요.',
  );
export const ownKeyQuota = (): HttpError =>
  new HttpError(
    429,
    'GEMINI_KEY_QUOTA',
    '등록한 API 키의 호출 한도를 초과했어요. 잠시 후 다시 시도해 주세요.',
  );

/** Google 에 보낼 키. own 이면 사용자가 이 요청에만 쓰라고 보낸 키다. DB 와 로그에 남기지 않는다. */
export interface GeminiSecret {
  readonly key: string;
  readonly own: boolean;
}

/** 요청에 실린 사용자의 키가 먼저다. 없으면 운영자의 키, 그것도 없으면 null. */
export function secretOf(request: Request, env: Env): GeminiSecret | null {
  const own = request.headers.get(GEMINI_KEY_HEADER);
  if (own !== null) {
    if (!isGeminiKey(own)) throw ownKeyInvalid(400);
    return { key: own, own: true };
  }
  return env.GEMINI_API_KEY ? { key: env.GEMINI_API_KEY, own: false } : null;
}

/** 틀린 키에 Google 은 401·403 말고 400(API_KEY_INVALID)으로도 답한다. 본문은 확인만 하고 버린다. */
export async function rejectsKey(response: Response): Promise<boolean> {
  if (response.status === 400)
    return /API_KEY_INVALID|API key not valid/i.test(await response.text());
  await response.body?.cancel();
  return response.status === 401 || response.status === 403;
}

export function logFailure(code: string): void {
  console.error(JSON.stringify({ event: 'ocr_error', code }));
}

/** GEMINI_MODELS(쉼표 구분) → GEMINI_MODEL → 기본 체인. */
export function modelChain({
  GEMINI_MODELS,
  GEMINI_MODEL,
}: Pick<Env, 'GEMINI_MODELS' | 'GEMINI_MODEL'>): readonly string[] {
  for (const setting of [GEMINI_MODELS, GEMINI_MODEL]) {
    const models = [...new Set((setting ?? '').split(',').map((name) => name.trim()))].filter(
      (name) => name !== '',
    );
    if (models.length > 0) return models;
  }
  return DEFAULT_GEMINI_MODELS;
}

type Outcome =
  | { readonly kind: 'ok'; readonly body: unknown }
  /** 다른 모델도 같은 이유로 실패한다. error 가 없으면 인식 실패로 알린다. */
  | { readonly kind: 'stop'; readonly error?: HttpError }
  /** 이 모델은 기다려도 소용없다. */
  | { readonly kind: 'next'; readonly quota: boolean }
  /** 잠시 뒤 될 수 있다. */
  | { readonly kind: 'retry'; readonly quota: boolean };

async function attempt(
  model: string,
  secret: GeminiSecret,
  body: Uint8Array,
  timeoutMs: number,
): Promise<Outcome> {
  try {
    const response = await fetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      // 키는 URL 이 아니라 헤더로 보낸다.
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': secret.key },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return { kind: 'ok', body: await response.json() };
    const { status } = response;
    logFailure(`HTTP_${status}`);
    if (status === 429) {
      return { kind: HARD_QUOTA.test(await response.text()) ? 'next' : 'retry', quota: true };
    }
    if (secret.own && status < 500 && status !== 404) {
      return { kind: 'stop', ...((await rejectsKey(response)) && { error: ownKeyInvalid() }) };
    }
    await response.body?.cancel();
    if (status === 403 || status === 404) return { kind: 'next', quota: false };
    // 401 은 키, 400 을 비롯한 나머지 4xx 는 요청의 문제다.
    return status >= 500 ? { kind: 'retry', quota: false } : { kind: 'stop' };
  } catch (error) {
    logFailure(error instanceof Error ? error.name : 'UNKNOWN');
    // 200 인데 본문이 JSON 이 아니다.
    if (error instanceof SyntaxError) return { kind: 'stop' };
    return { kind: 'retry', quota: false };
  }
}

/** 모델을 차례로 불러 첫 성공 응답을 돌려준다. 모두 실패하면 HttpError. */
export async function generate(env: Env, secret: GeminiSecret, body: Uint8Array): Promise<unknown> {
  const end = Date.now() + TOTAL_BUDGET_MS;
  let quota = false;
  let unstable = false;
  for (const model of modelChain(env)) {
    const modelEnd = Math.min(end, Date.now() + MODEL_BUDGET_MS);
    for (let retried = false; ; retried = true) {
      const left = modelEnd - Date.now();
      if (left < MIN_ATTEMPT_MS) break;
      const outcome = await attempt(model, secret, body, left);
      if (outcome.kind === 'ok') return outcome.body;
      if (outcome.kind === 'stop') throw outcome.error ?? ocrFailed();
      if (outcome.quota) quota = true;
      else if (outcome.kind === 'retry') unstable = true;
      if (outcome.kind === 'next' || retried) break;
      if (modelEnd - Date.now() < RETRY_WAIT_MS + MIN_ATTEMPT_MS) break;
      await wait(RETRY_WAIT_MS);
    }
  }
  // 과부하가 섞였으면 다시 시도해 볼 만하므로 한도 안내를 하지 않는다.
  if (!quota || unstable) throw ocrFailed();
  throw secret.own ? ownKeyQuota() : quotaExceeded();
}
