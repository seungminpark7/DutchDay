/** docs/BACKEND_0C.md §1: ID 와 키는 클라이언트가 만든다. base64url 22자 = 128비트. */

/** src/worker/validate.ts 의 토큰 규칙과 같다. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,86}$/;
const MIN_DISTINCT_CHARS = 8;

export function isToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    TOKEN_PATTERN.test(value) &&
    new Set(value).size >= MIN_DISTINCT_CHARS
  );
}

/** room_id, invite_key, host_key, member_id, expense_id, op_id 에 모두 쓴다. */
export function createToken(): string {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const token = btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    // 서버가 거부할 만큼 글자 종류가 적은 값은 사실상 나오지 않지만, 나오면 다시 만든다.
    if (isToken(token)) return token;
  }
}
