/** 아이디·비밀번호 규칙. 화면과 서버(src/worker/routes/account.ts)가 함께 쓴다. */

export const USERNAME_MAX = 20;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

/** 서버가 함께 주는 표시용 쿠키. 비밀은 없으며, 화면이 로그인 상태인지 미리 아는 데만 쓴다. */
export const SIGNED_IN_COOKIE = 'dutchday_signed_in';

/** 대소문자를 가리지 않는다. 규칙에 맞지 않으면 null. */
export function normalizeUsername(value: string): string | null {
  const name = value.trim().toLowerCase();
  return /^[a-z0-9_]{3,20}$/.test(name) ? name : null;
}

export const USERNAME_PROBLEM = '아이디는 영문 소문자, 숫자, 밑줄(_)로 3~20자여야 해요.';

/** 문제가 없으면 null. */
export function passwordProblem(value: string): string | null {
  const { length } = [...value];
  if (length < PASSWORD_MIN) return `비밀번호는 ${PASSWORD_MIN}자 이상이어야 해요.`;
  return length > PASSWORD_MAX ? `비밀번호는 ${PASSWORD_MAX}자까지 쓸 수 있어요.` : null;
}
