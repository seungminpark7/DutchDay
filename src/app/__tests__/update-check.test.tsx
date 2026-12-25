// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RegisterSWOptions } from 'vite-plugin-pwa/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateBanner } from '../components/UpdateBanner';
import { applyUpdate } from '../update-check';

const sw = vi.hoisted(() => ({
  options: {} as RegisterSWOptions,
  showBanner: (): void => {},
  skipWaiting: vi.fn(() => Promise.resolve()),
}));

vi.mock('virtual:pwa-register/react', async () => {
  const { useState } = await import('react');
  return {
    useRegisterSW: (options: RegisterSWOptions) => {
      const [needRefresh, setNeedRefresh] = useState(false);
      sw.options = options;
      sw.showBanner = () => setNeedRefresh(true);
      return { needRefresh: [needRefresh], updateServiceWorker: sw.skipWaiting };
    },
  };
});

let visibility: DocumentVisibilityState;
let online: boolean;
const update = vi.fn(() => Promise.resolve());

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  online = true;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  update.mockReset().mockImplementation(() => Promise.resolve());
  sw.skipWaiting.mockClear();
});

/** 배너를 그리고 서비스 워커 등록까지 끝낸다. */
function register() {
  const view = render(<UpdateBanner />);
  const registration = { update, waiting: null } as unknown as ServiceWorkerRegistration;
  act(() => sw.options.onRegisteredSW?.('/sw.js', registration));
  return view;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const changeVisibility = (state: DocumentVisibilityState) => {
  visibility = state;
  fireEvent(document, new Event('visibilitychange'));
};
const reconnect = () => fireEvent(window, new Event('online'));

describe('새 버전 확인', () => {
  it('등록하고 60초 안에는 다시 확인하지 않는다', async () => {
    register();
    await wait(59_999);
    changeVisibility('visible');
    changeVisibility('visible');
    reconnect();
    expect(update).not.toHaveBeenCalled();
  });

  it('60초가 지나 다시 보이면 확인하고, 그때부터 다시 60초를 기다린다', async () => {
    register();
    await wait(60_000);
    changeVisibility('visible');
    expect(update).toHaveBeenCalledTimes(1);
    await wait(59_999);
    changeVisibility('visible');
    expect(update).toHaveBeenCalledTimes(1);
    await wait(1);
    changeVisibility('visible');
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('화면이 가려질 때는 확인하지 않는다', async () => {
    register();
    await wait(60_000);
    changeVisibility('hidden');
    expect(update).not.toHaveBeenCalled();
  });

  it('연결이 돌아오면 확인한다', async () => {
    register();
    await wait(60_000);
    reconnect();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('오프라인이면 건너뛰고 대기 시간도 쓰지 않는다', async () => {
    register();
    await wait(60_000);
    online = false;
    changeVisibility('visible');
    expect(update).not.toHaveBeenCalled();
    online = true;
    reconnect();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('확인이 실패해도 아무것도 알리지 않고 다음에 다시 확인한다', async () => {
    const error = vi.spyOn(console, 'error');
    update.mockImplementation(() => Promise.reject(new Error('network')));
    register();
    await wait(60_000);
    changeVisibility('visible');
    await wait(60_000);
    changeVisibility('visible');
    await wait(0);
    expect(update).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('새 버전 안내가 떠 있으면 확인하지 않는다', async () => {
    register();
    act(() => sw.showBanner());
    await wait(60_000);
    changeVisibility('visible');
    reconnect();
    expect(screen.getByRole('status')).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
    expect(sw.skipWaiting).not.toHaveBeenCalled();
  });

  it('다른 탭에서 적용해 안내가 떠 있어도 확인하지 않는다', async () => {
    register();
    act(() => sw.options.onNeedReload?.());
    await wait(60_000);
    changeVisibility('visible');
    expect(screen.getByRole('status')).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });

  it('화면에서 사라지면 리스너를 푼다', async () => {
    const removeFromDocument = vi.spyOn(document, 'removeEventListener');
    const removeFromWindow = vi.spyOn(window, 'removeEventListener');
    const view = register();
    view.unmount();
    expect(removeFromDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(removeFromWindow).toHaveBeenCalledWith('online', expect.any(Function));
    await wait(60_000);
    changeVisibility('visible');
    reconnect();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('업데이트 적용', () => {
  const setUp = (waiting: boolean) => {
    const worker = Object.assign(new EventTarget(), { state: 'installed' as ServiceWorkerState });
    const registration = { waiting: waiting ? (worker as unknown as ServiceWorker) : null };
    const activate = () => {
      worker.state = 'activated';
      worker.dispatchEvent(new Event('statechange'));
    };
    return { registration, activate, skipWaiting: vi.fn(), reload: vi.fn() };
  };

  it('화면을 맡은 서비스 워커가 있으면 적용만 요청한다', () => {
    const { registration, activate, skipWaiting, reload } = setUp(true);
    applyUpdate(registration, true, skipWaiting, reload);
    activate();
    expect(skipWaiting).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('첫 방문 탭은 새 버전이 적용된 뒤 직접 새로고침한다', () => {
    const { registration, activate, skipWaiting, reload } = setUp(true);
    applyUpdate(registration, false, skipWaiting, reload);
    expect(skipWaiting).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    activate();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('기다리는 서비스 워커가 없으면 바로 새로고침한다', () => {
    const { registration, skipWaiting, reload } = setUp(false);
    applyUpdate(registration, false, skipWaiting, reload);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(skipWaiting).not.toHaveBeenCalled();
  });
});
