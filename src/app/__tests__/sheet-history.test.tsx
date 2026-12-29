// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '../components/Sheet';
import { leaveSheetHistory, noteScreen, replaceSheetUrl } from '../sheet-history';

/** jsdom 의 history.go 와 그 뒤의 정리는 다음 태스크에서 끝난다. */
const settle = () => new Promise((done) => setTimeout(done, 30));
const depth = () => (window.history.state as { dutchdaySheet?: number } | null)?.dutchdaySheet ?? 0;
const dialog = (name: string) => screen.queryByRole('dialog', { name });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const closeButton = (name: string) =>
  dialog(name)!.querySelector<HTMLButtonElement>('[aria-label="닫기"]')!;
const back = async () => {
  window.history.back();
  await settle();
};

function Demo({ refuse = false }: { refuse?: boolean }) {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button onClick={() => setOuter(true)}>열기</button>
      {outer && (
        <Sheet title="계정" onClose={() => !refuse && setOuter(false)}>
          <button onClick={() => setInner(true)}>기본 설정</button>
        </Sheet>
      )}
      {inner && (
        <Sheet title="새 방 기본 설정" onClose={() => setInner(false)}>
          내용
        </Sheet>
      )}
    </>
  );
}

const start = async (ui = <Demo />) => {
  window.history.pushState(null, '', '#/before');
  window.history.pushState({ idx: 1 }, '', '#/here');
  render(<StrictMode>{ui}</StrictMode>);
  press('열기');
  await settle();
};

/** WebKit 처럼 history.go 의 popstate 가 늦게 오게 한다. */
const delayGo = (ms: number) => {
  const go = window.history.go.bind(window.history);
  return vi
    .spyOn(window.history, 'go')
    .mockImplementation((steps) => void setTimeout(() => go(steps), ms));
};
/** 닫는 움직임 없이 바로 닫히게 한다. */
const reduceMotion = () =>
  vi
    .spyOn(window, 'matchMedia')
    .mockImplementation(
      (query) => ({ matches: query.includes('prefers-reduced-motion') }) as MediaQueryList,
    );

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  await settle();
});

describe('시트와 뒤로가기', () => {
  it('주소를 그대로 둔 채 엔트리를 하나 쌓고, 뒤로가기는 시트만 닫는다', async () => {
    const length = () => window.history.length;
    await start();
    expect(window.location.hash).toBe('#/here');
    expect(depth()).toBe(1);
    const opened = length();
    await back();
    expect(dialog('계정')).toBeNull();
    expect(window.location.hash).toBe('#/here');
    expect(depth()).toBe(0);
    expect(length()).toBe(opened);
  });

  it('겹친 시트는 맨 위부터 하나씩 닫는다', async () => {
    await start();
    press('기본 설정');
    await settle();
    expect(depth()).toBe(2);
    await back();
    expect(dialog('새 방 기본 설정')).toBeNull();
    expect(dialog('계정')).toBeTruthy();
    await back();
    expect(dialog('계정')).toBeNull();
    expect(window.location.hash).toBe('#/here');
  });

  it('화면에서 닫으면 자기 엔트리만 되돌려, 아래 시트는 남고 다음 뒤로가기는 이전 화면이다', async () => {
    await start();
    press('기본 설정');
    await settle();
    fireEvent.click(closeButton('새 방 기본 설정'));
    await waitFor(() => expect(depth()).toBe(1));
    expect(dialog('계정')).toBeTruthy();
    fireEvent.click(closeButton('계정'));
    await waitFor(() => expect(depth()).toBe(0));
    expect(window.location.hash).toBe('#/here');
    await back();
    expect(window.location.hash).toBe('#/before');
  });

  it('닫기를 거절한 시트는 엔트리를 다시 쌓는다', async () => {
    await start(<Demo refuse />);
    await back();
    expect(dialog('계정')).toBeTruthy();
    expect(depth()).toBe(1);
    expect(window.location.hash).toBe('#/here');
  });

  it('화면이 바뀐 바로 그 순간의 뒤로가기도 지금 화면의 onClose 를 부른다', async () => {
    const closed: string[] = [];
    /** 화면을 바꾼 commit 안에서, useEffect 가 돌기 전에 뒤로가기가 온다. */
    function BackNow({ view }: { view: string }) {
      useLayoutEffect(() => {
        if (view !== '복구 코드') return;
        window.history.replaceState({ idx: 1 }, '');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, [view]);
      return null;
    }
    const ui = (view: string) => (
      <>
        <Sheet title="계정" onClose={() => closed.push(view)}>
          {view}
        </Sheet>
        <BackNow view={view} />
      </>
    );
    window.history.pushState({ idx: 1 }, '', '#/here');
    const { rerender } = render(ui('가입'));
    await settle();
    expect(depth()).toBe(1);
    rerender(ui('복구 코드'));
    expect(closed).toEqual(['복구 코드']);
  });

  it('연 채로 주소를 바꾸면 아래 엔트리에도 옮긴다', async () => {
    await start();
    replaceSheetUrl('#/changed');
    await back();
    expect(window.location.hash).toBe('#/changed');
  });

  it('다른 화면으로 옮기기 전에 엔트리를 되돌린다', async () => {
    await start();
    await leaveSheetHistory();
    await settle();
    expect(depth()).toBe(0);
    expect(window.location.hash).toBe('#/here');
  });

  it('새로고침 뒤 남은 시트 엔트리는 화면을 열 때 되돌린다', async () => {
    window.history.pushState(null, '', '#/before');
    window.history.pushState({ idx: 1 }, '', '#/here');
    window.history.pushState({ idx: 1, dutchdaySheet: 1 }, '', '#/here');
    noteScreen('default');
    await settle();
    expect(depth()).toBe(0);
    await back();
    expect(window.location.hash).toBe('#/before');
  });

  it('새로고침 뒤 다시 열린 시트도 뒤로가기 한 번에 닫힌다', async () => {
    window.history.pushState({ idx: 1 }, '', '#/here');
    window.history.pushState({ idx: 1, dutchdaySheet: 1 }, '', '#/here');
    function Reopened() {
      const [opened, setOpened] = useState(true);
      return opened ? (
        <Sheet title="지출 추가" onClose={() => setOpened(false)}>
          내용
        </Sheet>
      ) : null;
    }
    render(<Reopened />);
    await settle();
    await back();
    expect(dialog('지출 추가')).toBeNull();
    expect(depth()).toBe(0);
  });
});

describe('popstate 가 늦게 올 때', () => {
  beforeEach(() => void reduceMotion());

  it('닫는 동안 여러 번 맞춰도 한 칸만 되돌린다', async () => {
    await start();
    const go = delayGo(60);
    fireEvent.click(closeButton('계정'));
    // popstate 가 오기 전에는 엔트리가 아직 시트의 것이다. 이때 또 되돌리면 이전 화면으로 나간다.
    await wait(20);
    expect(depth()).toBe(1);
    noteScreen('default');
    await wait(20);
    noteScreen('default');
    await wait(120);
    expect(go.mock.calls).toEqual([[-1]]);
    expect(depth()).toBe(0);
    expect(window.location.hash).toBe('#/here');
  });

  it('닫자마자 다시 연 시트는 엔트리를 하나만 갖고, 뒤로가기 한 번에 닫힌다', async () => {
    await start();
    const go = delayGo(40);
    fireEvent.click(closeButton('계정'));
    await wait(10);
    press('열기');
    await wait(120);
    expect(go.mock.calls).toEqual([[-1]]);
    expect(dialog('계정')).toBeTruthy();
    expect(depth()).toBe(1);
    await back();
    expect(dialog('계정')).toBeNull();
    expect(window.location.hash).toBe('#/here');
    await back();
    expect(window.location.hash).toBe('#/before');
  });

  it('연달아 열고 닫아도 마지막 상태만 남는다', async () => {
    await start();
    delayGo(15);
    for (let turn = 0; turn < 4; turn += 1) {
      fireEvent.click(closeButton('계정'));
      await wait(turn * 6);
      press('열기');
      await wait(turn * 6);
    }
    fireEvent.click(closeButton('계정'));
    await wait(150);
    expect(dialog('계정')).toBeNull();
    expect(depth()).toBe(0);
    expect(window.location.hash).toBe('#/here');
    await back();
    expect(window.location.hash).toBe('#/before');
  });

  it('겹친 시트를 함께 닫으면 두 칸을 한 번에 되돌린다', async () => {
    await start();
    press('기본 설정');
    await settle();
    const go = delayGo(40);
    fireEvent.click(closeButton('새 방 기본 설정'));
    fireEvent.click(closeButton('계정'));
    await wait(120);
    expect(go.mock.calls).toEqual([[-2]]);
    expect(depth()).toBe(0);
    expect(window.location.hash).toBe('#/here');
  });

  it('다른 화면으로 옮기기 전 정리는 늦은 popstate 까지 기다린다', async () => {
    await start();
    delayGo(40);
    let done = false;
    const left = leaveSheetHistory().then(() => (done = true));
    await wait(15);
    expect(done).toBe(false);
    await left;
    expect(depth()).toBe(0);
    expect(window.location.hash).toBe('#/here');
  });
});
