import { describe, expect, it } from 'vitest';
import { COOKIE_LAG_MS, createSessionMarker } from '../session-marker';

function setup(cookie = false) {
  const browser = { cookie, now: 0 };
  const marker = createSessionMarker(
    () => browser.cookie,
    () => browser.now,
  );
  return { browser, marker };
}

describe('로그인 표시 쿠키', () => {
  it('서버의 답이 없으면 쿠키를 그대로 따른다', () => {
    const { browser, marker } = setup();
    expect(marker.has()).toBe(false);
    browser.cookie = true;
    expect(marker.has()).toBe(true);
  });

  it.each([true, false])('쿠키가 따라올 때까지 서버의 답(%s)을 믿는다', (signedIn) => {
    const { browser, marker } = setup(!signedIn);
    marker.note(signedIn);
    expect(marker.has()).toBe(signedIn);
    browser.now = COOKIE_LAG_MS - 1;
    expect(marker.has()).toBe(signedIn);
  });

  it('쿠키가 따라온 뒤에는 다른 탭의 로그아웃을 바로 안다', () => {
    const { browser, marker } = setup();
    marker.note(true);
    browser.cookie = true;
    expect(marker.has()).toBe(true);
    browser.cookie = false;
    expect(marker.has()).toBe(false);
  });

  it('쿠키가 끝내 오지 않으면(쿠키를 막은 브라우저) 쿠키를 따른다', () => {
    const { browser, marker } = setup();
    marker.note(true);
    browser.now = COOKIE_LAG_MS;
    expect(marker.has()).toBe(false);
  });

  it('로그아웃 뒤 한참 동안 읽지 않은 사이 다른 탭에서 로그인한 것을 안다', () => {
    const { browser, marker } = setup(true);
    marker.note(false);
    browser.now = COOKIE_LAG_MS * 10;
    expect(marker.has()).toBe(true);
  });
});
