// @vitest-environment jsdom
/** Enter('다음')로 칸을 옮기는 규칙. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { EMPTY_ACCOUNT } from '../../lib/account-request';
import { sampleView, HOST } from '../../lib/__tests__/view-fixture';
import { AccountFields } from '../components/AccountFields';
import { AmountInput } from '../components/AmountInput';
import { focusNextOnEnter } from '../focus-next';
import { QuickPage } from '../pages/QuickPage';
import { ExpenseSheet } from '../pages/room/ExpenseSheet';
import type { RoomSession } from '../pages/room/session';
import { api } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
/** 그 칸에서 Enter 를 누른다. 기본 동작을 막았으면 true. */
const enter = (input: HTMLElement, init: object = {}): boolean => {
  input.focus();
  return !fireEvent.keyDown(input, { key: 'Enter', ...init });
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('focusNextOnEnter', () => {
  const fields = () =>
    render(
      <div onKeyDown={focusNextOnEnter}>
        <input aria-label="첫째" />
        <input aria-label="막힌 칸" disabled />
        <fieldset disabled>
          <input aria-label="막힌 묶음" />
        </fieldset>
        <details>
          <summary>접힘</summary>
          <input aria-label="접힌 칸" />
        </details>
        <input type="checkbox" aria-label="체크" />
        <details open>
          <summary>펼침</summary>
          <input aria-label="펼친 칸" />
        </details>
        <input aria-label="마지막" />
      </div>,
    );

  it('막힌 칸, 닫힌 details, 체크박스를 건너뛰고 마지막에서는 키보드만 닫는다', () => {
    fields();
    expect(enter(box('첫째'))).toBe(true);
    expect(document.activeElement).toBe(box('펼친 칸'));
    expect(enter(box('펼친 칸'))).toBe(true);
    expect(document.activeElement).toBe(box('마지막'));
    expect(enter(box('마지막'))).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['조합 중', { isComposing: true }],
    ['Safari 의 조합 확정', { keyCode: 229 }],
    ['누르고 있어 반복된', { repeat: true }],
    ['다른 키', { key: 'a' }],
  ])('%s 입력에는 옮기지 않는다', (_name, init) => {
    fields();
    expect(enter(box('첫째'), init)).toBe(false);
    expect(document.activeElement).toBe(box('첫째'));
  });

  it('시트 안의 마지막 칸이면 초점은 시트에 남아 Esc 로 닫을 수 있다', () => {
    render(
      <div role="dialog" tabIndex={-1} onKeyDown={focusNextOnEnter}>
        <input aria-label="마지막" />
      </div>,
    );
    enter(box('마지막'));
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });
});

describe('입력 칸마다의 이동', () => {
  it("금액 칸의 키보드 글자는 '완료'가 기본이고, 정한 곳만 '다음'이다", () => {
    render(
      <>
        <AmountInput label="기본" value="" onChange={() => {}} />
        <AmountInput label="이어짐" value="" enterKeyHint="next" onChange={() => {}} />
      </>,
    );
    expect(box('기본').getAttribute('enterkeyhint')).toBe('done');
    expect(box('이어짐').getAttribute('enterkeyhint')).toBe('next');
  });

  it('계좌: 번호 → 예금주 → 카카오페이로 가고 마지막은 저장하지 않는다', () => {
    function Fields() {
      const [value, setValue] = useState(EMPTY_ACCOUNT);
      return <AccountFields value={value} onChange={(patch) => setValue({ ...value, ...patch })} />;
    }
    render(<Fields />);
    fireEvent.change(screen.getByLabelText('은행'), { target: { value: 'direct' } });
    const order = ['은행 · 증권사 이름', '계좌번호', '예금주', '카카오페이 송금 링크 (선택)'];
    order.forEach((name, index) => {
      expect(box(name).getAttribute('enterkeyhint')).toBe(
        index === order.length - 1 ? 'done' : 'next',
      );
      enter(box(name));
      const next = order[index + 1];
      expect(document.activeElement).toBe(next ? box(next) : document.body);
    });
  });

  const quick = () =>
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );

  it('빠른 정산의 이름 넣기: 마지막 친구에서 시작하지 않고 키보드만 닫는다', () => {
    quick();
    click('이름 넣고 시작');
    enter(box('내 닉네임 (총무)'));
    expect(document.activeElement).toBe(box('친구 1 이름'));
    const last = screen.getAllByRole('textbox', { name: /^친구 \d+ 이름$/ }).at(-1)!;
    expect(last.getAttribute('enterkeyhint')).toBe('done');
    enter(last);
    expect(document.activeElement).toBe(document.body);
    expect(screen.getByRole('button', { name: '시작하기' })).toBeTruthy();
  });

  it('빠른 정산의 지출: 금액에서 내용으로 가고, 내용에서 넣는다', () => {
    quick();
    click('바로 시작');
    fireEvent.change(box('금액'), { target: { value: '30000' } });
    expect(enter(box('금액'))).toBe(true);
    expect(document.activeElement).toBe(box('내용'));
    // 누르고 있던 Enter 가 옮긴 칸에서 저장을 누르지 않는다.
    enter(box('내용'), { repeat: true });
    expect(useQuickStore.getState().draft.expenses).toHaveLength(0);
    enter(box('내용'));
    expect(useQuickStore.getState().draft.expenses).toHaveLength(1);
  });

  it('방의 지출: 원화와 외화 금액 모두 내용으로 가고, 내용에서 저장한다', () => {
    const view = sampleView();
    const session: RoomSession = {
      roomId: view.room.room_id,
      view,
      keys: { hostKey: 'h', inviteKey: 'i' },
      isHost: true,
      handingOver: false,
      me: HOST,
      keepMe: vi.fn(),
      refresh: vi.fn(() => Promise.resolve(view)),
      reload: vi.fn(),
    };
    const create = vi.spyOn(api, 'createExpense').mockReturnValue(new Promise(() => {}));
    render(
      <ExpenseSheet
        session={session}
        target="new"
        onClose={vi.fn()}
        onBatch={vi.fn()}
        onNotice={vi.fn()}
      />,
    );
    fireEvent.change(box('금액'), { target: { value: '30000' } });
    enter(box('금액'));
    expect(document.activeElement).toBe(box('내용'));
    expect(create).not.toHaveBeenCalled();

    click(/더 보기/);
    fireEvent.change(screen.getByLabelText('통화'), { target: { value: 'JPY' } });
    const foreign = box('현지 금액 (JPY)');
    expect(foreign.getAttribute('enterkeyhint')).toBe('next');
    enter(foreign);
    expect(document.activeElement).toBe(box('내용'));
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('통화'), { target: { value: '' } });
    fireEvent.change(box('금액'), { target: { value: '30000' } });
    fireEvent.change(box('내용'), { target: { value: '저녁' } });
    enter(box('내용'));
    expect(create).toHaveBeenCalledTimes(1);
  });
});
