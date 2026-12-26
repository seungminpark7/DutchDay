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

/** jsdom 의 history.go 와 그 뒤의 정리는 다음 태스크에서 끝난다. */
const settle = () => new Promise((done) => setTimeout(done, 30));
const state = () => window.history.state as { idx?: number; dutchdaySheet?: number } | null;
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
    await settle();
    expect(state()?.idx).toBe(1);
    expect(push).toHaveBeenCalledTimes(1);

    const go = vi.spyOn(window.history, 'go');
    fireEvent.click(homeLink());
    await waitFor(() => expect(home()).toBeTruthy());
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
    await waitFor(() => expect(home()).toBeTruthy());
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
    await settle();
    expect(state()?.idx).toBe(1);
    fireEvent.click(homeLink());
    await waitFor(() => expect(home()).toBeTruthy());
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
    await waitFor(() => expect(home()).toBeTruthy());
    await settle();
    expect(go.mock.calls).toEqual([[-1]]);
    expect(await back()).toBe('#/before');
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
    await settle();
    expect(state()?.idx).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: '설정 열기' }));
    await settle();
    expect(state()?.dutchdaySheet).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.getByRole('link', { name: '방' })).toBeTruthy());
    await settle();
    expect(window.location.hash).toBe('#/');
    expect(state()?.idx).toBe(0);
    expect(state()?.dutchdaySheet ?? 0).toBe(0);
    expect(await back()).toBe('#/before');
  });
});
