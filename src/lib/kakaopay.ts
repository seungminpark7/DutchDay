/** 카카오페이 개인 송금 링크. 서버(routes/members.ts)와 화면이 이 규칙 하나를 함께 쓴다. */

/**
 * 도메인이 정확히 qr.kakaopay.com 인 https 주소만 받는다. URL 파서로 고쳐 읽지 않고 글자 그대로
 * 맞춰 보므로 `qr.kakaopay.com.evil.test`, `qr.kakaopay.com@evil.test`, 포트, 쿼리, 공백이 모두 걸린다.
 */
const LINK = /^https:\/\/qr\.kakaopay\.com\/[A-Za-z0-9_-]{4,100}$/;

export const KAKAO_LINK_PROBLEM = 'https://qr.kakaopay.com/ 으로 시작하는 링크만 넣을 수 있어요.';

export const isKakaoPayLink = (value: unknown): value is string =>
  typeof value === 'string' && LINK.test(value);
