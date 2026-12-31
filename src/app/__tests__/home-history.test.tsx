// @vitest-environment jsdom
/** 홈으로 돌아올 때의 히스토리 정리. 실제 App 과 HashRouter 를 띄운다. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { HashRouter, Link, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { Sheet } from '../components/Sheet';
import { useGoHome } from '../go-home';
import { rooms } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({ needRefresh: [false], updateServiceWorker: vi.fn() }),
}));

/** 키가 없어 서버를 부르지 않고 '초대 링크가 필요해요' 를 그리는 방. */
const ROOM = `#/room/${'r'.repeat(22)}`;

const state = () => window.history.state as { idx?: number; dutchdaySheet?: number } | null;
const tick = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** 주소, 히스토리, 화면이 더 바뀌지 않을 때까지. 느린 CI 에서는 정해 둔 시간 안에 끝나지 않는다. */
const settle = async (): Promise<void> => {
  const look = () => JSON.stringify([window.location.hash, state(), document.body.innerHTML]);
  for (let before = '', same = 0; same < 3;) {
    await tick(10);
    const now = look();
    same = now === before ? same + 1 : 0;
    before = now;
  }
};
/**
 * 바뀌기를 기다린다. 앞 테스트에서 되감기가 취소됐으면 sheet-history 가 1초(REWIND_MS) 동안 기다린 뒤에야
 * 시트 엔트리를 쌓으므로, waitFor 의 기본값(1초)으로는 모자란다.
 */
const until = (check: () => void) => waitFor(check, { timeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });
const home = () => screen.queryByRole('button', { name: /여행·모임 정산 방/ });
const homeLink = () => screen.getByRole('link', { name: '홈으로' });
const toQuick = () => fireEvent.click(screen.getByRole('link', { name: /빠른 정산/ }));

/** 뒤로가기로 닿은 주소. 라우터가 바꾸기 전에 읽는다. */
const back = async (): Promise<string> => {
  const reached = new Promise<string>((done) =>
    window.addEventListener('popstate', () => done(window.location.hash), { once: true }),
  );
  window.history.back();
  const hash = await reached;
  await settle();
  return hash;
};

/** 앱에 들어오기 전 화면('#/before') 위에서 주어진 주소로 연다. */
const open = async (hash: string, ui = <App />) => {
  window.history.pushState(null, '', '#/before');
  window.history.pushState(null, '', hash);
  render(<StrictMode>{ui}</StrictMode>);
  await settle();
};

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(async () => {
  cleanup();
  await settle();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  rooms.list().forEach((room) => rooms.remove(room.roomId));
  window.localStorage.clear();
});

describe('홈으로 돌아오기', () => {
  it('홈에서 들어갔으면 새 엔트리를 쌓지 않고 첫 홈으로 되감는다', async () => {
    await open('#/');
    const push = vi.spyOn(window.history, 'pushState');
    toQuick();
    await until(() => expect(state()?.idx).toBe(1));
    expect(push).toHaveBeenCalledTimes(1);

    const go = vi.spyOn(window.history, 'go');
    fireEvent.click(homeLink());
    await until(() => expect(home()).toBeTruthy());
    await settle();
    expect(go.mock.calls).toEqual([[-1]]);
    expect(push).toHaveBeenCalledTimes(1);
    expect(state()?.idx).toBe(0);
    expect(await back()).toBe('#/before');
  });

  it('방 링크로 바로 들어왔으면 그 엔트리를 홈으로 바꾼다', async () => {
    await open(ROOM);
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    const go = vi.spyOn(window.history, 'go');
    fireEvent.click(homeLink());
    await until(() => expect(home()).toBeTruthy());
    await settle();
    expect(window.location.hash).toBe('#/');
    expect(replace).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(await back()).toBe('#/before');
  });

  it('바로 들어온 뒤 더 들어갔으면 첫 화면까지 되감고 홈으로 바꾼다', async () => {
    await open(ROOM);
    // 주소를 직접 바꿔 연 화면도 순번을 이어서 센다.
    window.location.hash = '#/quick';
    await until(() => expect(state()?.idx).toBe(1));
    fireEvent.click(homeLink());
    await until(() => expect(home()).toBeTruthy());
    await settle();
    expect(window.location.hash).toBe('#/');
    expect(state()?.idx).toBe(0);
    expect(await back()).toBe('#/before');
  });

  it('연달아 눌러도 한 번만 되감는다', async () => {
    await open('#/');
    toQuick();
    await settle();
    const go = vi.spyOn(window.history, 'go');
    const link = homeLink();
    fireEvent.click(link);
    fireEvent.click(link);
    await until(() => expect(home()).toBeTruthy());
    await settle();
    expect(go.mock.calls).toEqual([[-1]]);
    expect(await back()).toBe('#/before');
  });
});

/** 닫는 움직임 없이 바로 닫히게 한다. */
const reduceMotion = () =>
  vi
    .spyOn(window, 'matchMedia')
    .mockImplementation(
      (query) => ({ matches: query.includes('prefers-reduced-motion') }) as MediaQueryList,
    );

describe('화면을 옮기는 순간의 시트', () => {
  beforeEach(() => void reduceMotion());

  const dialog = () => screen.queryByRole('dialog');
  const openAccount = async () => {
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));
    await until(() => expect(state()?.dutchdaySheet).toBe(1));
  };
  const closeAccount = () =>
    fireEvent.click(dialog()!.querySelector<HTMLButtonElement>('[aria-label="닫기"]')!);

  it('빠른 정산에서 홈으로 오자마자 시트를 열고 닫아도 홈에 머문다', async () => {
    await open('#/');
    toQuick();
    await settle();
    fireEvent.click(homeLink());
    await until(() => expect(home()).toBeTruthy());
    // 화면을 옮긴 뒤의 정리를 기다리지 않는다.
    fireEvent.click(screen.getByRole('button', { name: '로그인' }));
    closeAccount();
    await settle();
    await until(() => expect(state()?.dutchdaySheet ?? 0).toBe(0));
    expect(dialog()).toBeNull();
    expect(home()).toBeTruthy();
    expect(state()?.idx).toBe(0);

    await openAccount();
    closeAccount();
    await until(() => expect(state()?.dutchdaySheet ?? 0).toBe(0));
    await settle();
    expect(home()).toBeTruthy();
    expect(await back()).toBe('#/before');
  });

  it.each([1, 5, 20])(
    '시트를 되돌리기 시작하고 %ims 뒤에 화면을 옮겨도 주소와 화면이 어긋나지 않는다',
    async (ms) => {
      await open('#/');
      await openAccount();
      const link = screen.getByRole('link', { name: /빠른 정산/ });
      const go = window.history.go.bind(window.history);
      const moved = new Promise<void>((done) => {
        vi.spyOn(window.history, 'go').mockImplementationOnce((steps) => {
          go(steps);
          setTimeout(() => {
            fireEvent.click(link);
            done();
          }, ms);
        });
      });
      closeAccount();
      await moved;
      await settle();
      await until(() => {
        expect(dialog()).toBeNull();
        expect(home() === null).toBe(window.location.hash === '#/quick');
        expect(state()?.dutchdaySheet ?? 0).toBe(0);
      });
    },
  );

  it('되돌리는 사이에 옮긴 화면이 되돌려지면 화면도 주소를 따른다', async () => {
    await open('#/');
    await openAccount();
    const link = screen.getByRole('link', { name: /빠른 정산/ });
    const go = window.history.go.bind(window.history);
    // Chromium 과 WebKit 은 부를 때의 자리에서 되돌릴 곳을 정하므로, 그 사이에 쌓은 엔트리까지 되돌린다.
    vi.spyOn(window.history, 'go').mockImplementationOnce((steps = 0) => {
      fireEvent.click(link);
      go(steps - 1);
    });
    closeAccount();
    await until(() => expect(dialog()).toBeNull());
    await settle();
    await until(() => {
      expect(window.location.hash).toBe('#/');
      expect(home()).toBeTruthy();
    });
    // 다음 이동도 제대로 된다.
    toQuick();
    await until(() => expect(home()).toBeNull());
    await settle();
    expect(window.location.hash).toBe('#/quick');
    expect(state()?.idx).toBe(1);
  });

  it('화면을 옮기면서 되돌리기가 취소돼도 다음 시트가 뒤로가기로 닫힌다', async () => {
    await open('#/');
    await openAccount();
    const link = screen.getByRole('link', { name: /빠른 정산/ });
    const go = window.history.go.bind(window.history);
    // jsdom 은 pushState 가 앞서 예약한 history.go 를 취소한다.
    vi.spyOn(window.history, 'go').mockImplementationOnce((steps) => {
      go(steps);
      fireEvent.click(link);
    });
    closeAccount();
    await until(() => expect(home()).toBeNull());
    // 취소된 되돌리기를 그만 기다릴 때까지(REWIND_MS) 둔다. 그 뒤에도 화면은 그대로다.
    await tick(1100);
    expect(window.location.hash).toBe('#/quick');
    expect(home()).toBeNull();

    fireEvent.click(homeLink());
    await until(() => expect(home()).toBeTruthy());
    await settle();
    await openAccount();
    // 시트를 닫는 popstate 는 다른 곳에 알리지 않는다.
    window.history.back();
    await until(() => expect(dialog()).toBeNull());
    await settle();
    expect(home()).toBeTruthy();
    expect(state()?.idx).toBe(0);
  });
});

function Home() {
  return <Link to={ROOM.slice(1)}>방</Link>;
}

/** 시트 안에서 홈으로 가는 화면(방 삭제). */
function Deep() {
  const goHome = useGoHome();
  const [opened, setOpened] = useState(false);
  return (
    <>
      <button onClick={() => setOpened(true)}>설정 열기</button>
      {opened && (
        <Sheet title="설정" onClose={() => setOpened(false)}>
          <button onClick={() => void goHome()}>삭제</button>
        </Sheet>
      )}
    </>
  );
}

const Demo = () => (
  <HashRouter>
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/room/:roomId" element={<Deep />} />
    </Routes>
  </HashRouter>
);

describe('시트가 열린 채 홈으로', () => {
  it('시트 엔트리를 먼저 되돌리고 첫 홈까지 되감는다', async () => {
    await open('#/', <Demo />);
    fireEvent.click(screen.getByRole('link', { name: '방' }));
    await until(() => expect(state()?.idx).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: '설정 열기' }));
    await until(() => expect(state()?.dutchdaySheet).toBe(1));

    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    await until(() => expect(screen.getByRole('link', { name: '방' })).toBeTruthy());
    await settle();
    expect(window.location.hash).toBe('#/');
    expect(state()?.idx).toBe(0);
    expect(state()?.dutchdaySheet ?? 0).toBe(0);
    expect(await back()).toBe('#/before');
  });
});
