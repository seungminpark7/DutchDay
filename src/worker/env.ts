/** Cloudflare Rate Limiting 바인딩의 최소 형태. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** 이번 요청을 받아도 되면 true. 바인딩이 없으면(로컬·테스트) 제한하지 않는다. */
export async function limit(limiter: RateLimiter | undefined, key: string): Promise<boolean> {
  return !limiter || (await limiter.limit({ key })).success;
}

export interface Env {
  readonly DB: D1Database;
  /** 로컬 개발·테스트에는 없을 수 있다. 없으면 제한하지 않는다. */
  readonly API_RATE_LIMITER?: RateLimiter;
  readonly CREATE_RATE_LIMITER?: RateLimiter;
  /** 영수증 사용 코드를 짐작해 보는 것을 막는다. */
  readonly OCR_VERIFY_RATE_LIMITER?: RateLimiter;
  /** 영수증 OCR 과 말로 적기용 Worker 시크릿. 없으면 둘만 꺼지고 나머지는 그대로 동작한다. */
  readonly GEMINI_API_KEY?: string;
  /** 있으면 이 사용 코드를 아는 사람만 영수증 인식을 쓴다. Worker 시크릿. 없으면 누구나 쓴다. */
  readonly OCR_ACCESS_CODE?: string;
  /** 쉼표로 구분한 모델 이름. 앞에서부터 시도한다. GEMINI_MODEL 보다 먼저 본다. */
  readonly GEMINI_MODELS?: string;
  /** 둘 다 비우면 src/worker/gemini.ts 의 기본 체인. */
  readonly GEMINI_MODEL?: string;
  /** '말로 적기'의 Live API 모델. 비우면 src/worker/routes/voice.ts 의 기본값. */
  readonly GEMINI_LIVE_MODEL?: string;
}
