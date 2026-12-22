/** Cloudflare Rate Limiting 바인딩의 최소 형태. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  readonly DB: D1Database;
  /** 로컬 개발·테스트에는 없을 수 있다. 없으면 제한하지 않는다. */
  readonly API_RATE_LIMITER?: RateLimiter;
  readonly CREATE_RATE_LIMITER?: RateLimiter;
}
