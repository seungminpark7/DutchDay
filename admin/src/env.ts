export interface Env {
  readonly DB: D1Database;
  /** 허용할 이메일. 쉼표로 여러 개를 적는다. 비어 있으면 아무도 들어올 수 없다. */
  readonly ADMIN_ALLOWED_EMAIL?: string;
  /** 예: `team.cloudflareaccess.com`. CF_ACCESS_AUD 와 함께 있을 때만 JWT 를 검증한다. */
  readonly CF_ACCESS_TEAM_DOMAIN?: string;
  /** Access 애플리케이션의 AUD 태그. 있으면 ctx.access 의 aud 도 같아야 한다. */
  readonly CF_ACCESS_AUD?: string;
}
