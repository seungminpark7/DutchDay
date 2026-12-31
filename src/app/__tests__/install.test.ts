import { describe, expect, it, vi } from 'vitest';
import { createInstallFlow, isIosApp } from '../install';

function browser({ standalone = false, ios = false } = {}) {
  const page = new EventTarget();
  const media = Object.assign(new EventTarget(), { matches: standalone });
  const flow = createInstallFlow({
    addEventListener: page.addEventListener.bind(page),
    matchMedia: () => media as unknown as MediaQueryList,
    navigator: { standalone: ios },
  });
  /** 브라우저가 설치할 수 있다고 알린다. */
  const offer = (prompt: () => Promise<unknown> = () => Promise.resolve()) => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: vi.fn(prompt),
    });
    page.dispatchEvent(event);
    return event;
  };
  return { flow, page, media, offer };
}

describe('홈 화면에 추가', () => {
  it('앱으로 실행 중이면 숨긴다', () => {
    expect(browser({ standalone: true }).flow.getState()).toBe('hidden');
    expect(browser({ ios: true }).flow.getState()).toBe('hidden');
    const { flow, media } = browser();
    expect(flow.getState()).toBe('guide');
    const listener = vi.fn();
    flow.subscribe(listener);
    media.matches = true;
    media.dispatchEvent(new Event('change'));
    expect(listener).toHaveBeenCalled();
    expect(flow.getState()).toBe('hidden');
  });

  it('설치 이벤트를 잡아 두었다가 누를 때 한 번만 띄운다', async () => {
    const { flow, offer } = browser();
    const event = offer();
    expect(event.defaultPrevented).toBe(true);
    expect(event.prompt).not.toHaveBeenCalled();
    expect(flow.getState()).toBe('prompt');
    expect(await flow.prompt()).toBe(true);
    expect(event.prompt).toHaveBeenCalledOnce();
    // 취소했으면 다음에는 안내를 보여 준다.
    expect(flow.getState()).toBe('guide');
    expect(await flow.prompt()).toBe(false);
  });

  it('설치하면 숨기고, 앱을 지워 이벤트가 다시 오면 보인다', () => {
    const { flow, page, offer } = browser();
    offer();
    page.dispatchEvent(new Event('appinstalled'));
    expect(flow.getState()).toBe('hidden');
    offer();
    expect(flow.getState()).toBe('prompt');
  });

  it('이벤트가 없거나 설치 창을 띄우지 못하면 안내로 넘어간다', async () => {
    const { flow, offer } = browser();
    expect(await flow.prompt()).toBe(false);
    offer(() => Promise.reject(new Error('blocked')));
    expect(await flow.prompt()).toBe(false);
  });
});

describe('홈 화면에 추가해 연 iOS 앱', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 16)';
  it.each([
    ['iPhone 앱', IPHONE, 5, true, true],
    ['iPad 앱', MAC, 5, true, true],
    ['iPhone Safari', IPHONE, 5, false, false],
    ['Mac', MAC, 0, undefined, false],
    ['Android 앱', ANDROID, 5, undefined, false],
  ])('%s', (_, userAgent, maxTouchPoints, standalone, expected) => {
    expect(
      isIosApp({ userAgent, maxTouchPoints, ...(standalone !== undefined && { standalone }) }),
    ).toBe(expected);
  });
});
