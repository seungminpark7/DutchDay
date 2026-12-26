// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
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

afterEach(async () => {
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
    noteScreen();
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
