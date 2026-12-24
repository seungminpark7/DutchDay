// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isIos } from '../install';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile Safari/537.36';

let InstallGuide: typeof import('../pages/InstallGuide').InstallGuide;
beforeAll(async () => {
  // jsdom 에는 matchMedia 가 없어 services 를 읽기 전에 채운다.
  vi.stubGlobal(
    'matchMedia',
    Object.assign(() => Object.assign(new EventTarget(), { matches: false }), {}),
  );
  ({ InstallGuide } = await import('../pages/InstallGuide'));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function headings(userAgent: string, touches: number): Promise<(string | null)[]> {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touches });
  render(<InstallGuide />);
  fireEvent.click(screen.getByRole('button', { name: '홈 화면에 앱처럼 추가하기' }));
  await waitFor(() => screen.getByRole('dialog'));
  return screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
}

describe('홈 화면 추가 안내', () => {
  it('iPhone·iPad 를 알아본다', () => {
    expect(isIos({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: IPAD, maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: IPAD, maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: ANDROID, maxTouchPoints: 5 })).toBe(false);
  });

  it.each([
    ['iPhone', IPHONE, 5],
    ['iPad', IPAD, 5],
  ])('%s 에서는 Safari 안내가 맨 위다', async (_, userAgent, touches) => {
    expect(await headings(userAgent, touches)).toEqual(['아이폰 Safari', 'Chrome', '삼성 인터넷']);
  });

  it.each([
    ['Android', ANDROID, 5],
    ['데스크톱', IPAD, 0],
  ])('%s 에서는 기존 순서다', async (_, userAgent, touches) => {
    expect(await headings(userAgent, touches)).toEqual(['Chrome', '삼성 인터넷', '아이폰 Safari']);
  });

  it('Safari 의 최신 단계를 안내한다', async () => {
    await headings(IPHONE, 5);
    for (const step of [
      'Safari 하단(또는 ‘⋯’ 메뉴)의 공유 버튼(□↑)을 눌러요',
      '공유 메뉴에서 ‘더 보기(∨)’를 누르거나 위로 올려 ‘홈 화면에 추가’를 눌러요',
      '‘웹 앱으로 열기’가 켜져 있는지 확인하고 오른쪽 위 ‘추가’를 눌러요',
    ]) {
      expect(screen.getByText(step)).toBeTruthy();
    }
  });
});
