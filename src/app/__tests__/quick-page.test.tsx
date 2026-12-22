// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from '../../lib/storage';
import { QuickPage } from '../pages/QuickPage';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
const fill = (name: string | RegExp, value: string) =>
  fireEvent.change(box(name), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const stored = () => window.localStorage.getItem(STORAGE_KEYS.quickDraft) ?? '';

describe('빠른 N빵 화면', () => {
  it('사람과 지출을 넣으면 바로 정산하고, 계좌번호는 저장하지 않는다', () => {
    render(
      <MemoryRouter>
        <QuickPage />
      </MemoryRouter>,
    );
    fill('사람 추가', '지영');
    click('추가');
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
    expect(screen.getByRole('button', { name: '카톡 정산 요약 복사' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '공유 방으로 저장' })).toBeTruthy();
  });
});
