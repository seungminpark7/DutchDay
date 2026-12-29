/**
 * 로그인 표시 쿠키가 있는지 읽는다.
 *
 * WebKit(Safari)은 응답의 Set-Cookie 를 화면의 document.cookie 에 늦게 옮긴다. 가입에 성공한 응답을 받은
 * 뒤에도 수십 ms 동안 쿠키가 없는 것처럼 보인다(로그아웃은 반대로 남아 있는 것처럼 보인다). 그 순간에 한 번
 * 읽고 말면 로그인했는데도 화면이 로그아웃 상태로 남으므로, 쿠키가 따라올 때까지는 서버의 답을 믿는다.
 */

/**
 * 서버의 답을 쿠키보다 먼저 믿는 시간. 지나면 쿠키만 본다. 쿠키를 막은 브라우저나 그 사이 다른 탭에서
 * 바뀐 로그인 상태를 계속 잘못 알지 않게 한다.
 */
export const COOKIE_LAG_MS = 5000;

export function createSessionMarker(readCookie: () => boolean, now: () => number = Date.now) {
  let expected: { readonly signedIn: boolean; readonly until: number } | null = null;
  return {
    has(): boolean {
      const cookie = readCookie();
      if (expected && (cookie === expected.signedIn || now() >= expected.until)) expected = null;
      return expected?.signedIn ?? cookie;
    },
    /** 서버가 로그인이나 로그아웃을 마쳤다고 답한 직후에 부른다. */
    note(signedIn: boolean): void {
      expected = { signedIn, until: now() + COOKIE_LAG_MS };
    },
  };
}
