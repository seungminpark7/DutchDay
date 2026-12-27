// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from '../../lib/storage';
import { QuickPage } from '../pages/QuickPage';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
const fill = (name: string | RegExp, value: string) =>
  fireEvent.change(box(name), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const stored = () => window.localStorage.getItem(STORAGE_KEYS.quickDraft) ?? '';

describe('빠른 정산 화면', () => {
  it('사람과 지출을 넣으면 바로 정산하고, 계좌번호는 저장하지 않는다', () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('인원 줄이기');
    click('인원 줄이기');
    click('이름 넣고 시작');
    fill('친구 1 이름', '지영');
    click('시작하기');
    fill('금액', '10000');
    fill('내용', '000-000000-000');
    expect(stored()).not.toContain('000-000000-000');
    click('지출 추가');
    expect(screen.getByRole('alert').textContent).toContain('계좌번호');

    fill('내용', '저녁');
    click('지출 추가');
    // 금액은 줄바꿈을 막는 별도 요소라 줄 전체의 글자를 본다.
    const line = (text: string) =>
      screen.getByText((_, node) => node?.tagName === 'SPAN' && node.textContent === text);
    expect(line('보낼 돈 5,000원')).toBeTruthy();
    expect(line('받을 돈 5,000원')).toBeTruthy();
    expect(screen.getByText('지영 → 나')).toBeTruthy();
    expect(stored()).toContain('저녁');
    expect(screen.getByRole('button', { name: '단톡방 메시지 만들기' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '공유 방으로 저장' })).toBeTruthy();
  });

  it('첫 진입은 인원만 고르면 시작하고, 이어서 할 것이 있으면 묻지 않는다', () => {
    const page = () =>
      render(
        <MemoryRouter>
          <QuickPage />
        </MemoryRouter>,
      );
    const first = page();
    expect(screen.getByRole('group', { name: '인원' }).textContent).toContain('4명');
    click('바로 시작');
    expect(screen.getByRole('heading', { name: '함께한 사람 4명' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '친구 3 빼기' })).toBeTruthy();
    first.unmount();
    page();
    expect(screen.queryByRole('group', { name: '인원' })).toBeNull();
    expect(screen.queryByRole('button', { name: '새로 계산' })).toBeNull();
    click('초기화');
    expect(screen.getByRole('alertdialog').textContent).toContain('초기화할까요?');
    click('모두 지우기');
    expect(screen.getByRole('button', { name: '바로 시작' })).toBeTruthy();
  });

  it('친구 이름을 누르면 그 자리에서 고치고, 빈 이름·중복 이름은 받지 않는다', () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('바로 시작');
    // 지출이 없어도 공유 방으로 저장할 수 있다.
    expect(screen.getByRole('button', { name: '공유 방으로 저장' })).toBeTruthy();
    fill('금액', '10000');
    click('지출 추가');
    const rename = (from: string, to: string, key = 'Enter') => {
      click(`${from} 이름 바꾸기`);
      const input = box(`${from} 새 이름`);
      fireEvent.change(input, { target: { value: to } });
      fireEvent.keyDown(input, { key });
    };
    const alert = () => screen.getByRole('alert').textContent;

    rename('친구 1', '친구 2');
    expect(alert()).toBe('같은 이름이 이미 있어요.');
    expect(box('친구 1 새 이름')).toBeTruthy();
    fireEvent.change(box('친구 1 새 이름'), { target: { value: '  ' } });
    fireEvent.keyDown(box('친구 1 새 이름'), { key: 'Enter' });
    expect(alert()).toBe('이름을 입력해 주세요.');
    fireEvent.keyDown(box('친구 1 새 이름'), { key: 'Escape' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: '친구 1 빼기' })).toBeTruthy();

    rename('친구 1', '지영');
    expect(screen.queryByRole('textbox', { name: '친구 1 새 이름' })).toBeNull();
    // 이미 넣은 지출의 송금 안내에도 바로 반영된다.
    expect(screen.getByText('지영 → 나')).toBeTruthy();
    expect(stored()).toContain('지영');

    // 다른 곳을 눌러도 확정하고, 받아들이지 못하면 원래 이름을 남긴다.
    click('지영 이름 바꾸기');
    fireEvent.change(box('지영 새 이름'), { target: { value: '민수' } });
    fireEvent.blur(box('지영 새 이름'));
    expect(screen.getByRole('button', { name: '민수 빼기' })).toBeTruthy();
    click('민수 이름 바꾸기');
    fireEvent.change(box('민수 새 이름'), { target: { value: '나' } });
    fireEvent.blur(box('민수 새 이름'));
    expect(screen.getByRole('button', { name: '민수 빼기' })).toBeTruthy();
    expect(alert()).toBe('같은 이름이 이미 있어요.');
  });

  it('계산 방식을 직접 바꾸면 고른 값과 직접 바꿨다는 표시를 남긴다', () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    click('바로 시작');
    const draft = () => useQuickStore.getState().draft;
    for (const choose of [
      () => click('1000원'),
      () => click('내림'),
      () => fireEvent.click(screen.getByRole('switch', { name: /^송금 횟수 줄이기/ })),
    ]) {
      useQuickStore.setState(({ draft }) => ({ draft: { ...draft, settingsTouched: false } }));
      choose();
      expect(draft().settingsTouched).toBe(true);
    }
    expect(draft()).toMatchObject({
      roundingUnit: 1000,
      roundingMode: 'floor',
      mergeTransfers: true,
    });
    expect(screen.getByText(/^1000원 미만 자투리를 내려요/)).toBeTruthy();
  });
});
