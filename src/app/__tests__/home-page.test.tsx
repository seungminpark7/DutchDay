// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyCreateForm, saveCreateForm } from '../../lib/create-form';
import { addMembers, createDraft, submitExpense } from '../../lib/quick';
import { HomePage } from '../pages/HomePage';
import { storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

afterEach(() => {
  cleanup();
  useQuickStore.getState().reset();
  window.localStorage.clear();
});

const open = () =>
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/quick" element={<p>빠른 정산 화면</p>} />
      </Routes>
    </MemoryRouter>,
  );

const addExpense = () =>
  useQuickStore
    .getState()
    .attempt((draft) =>
      submitExpense({ ...draft, form: { ...draft.form, amount: '12,000' } }, '2026-01-01'),
    );

const addFriends = () =>
  useQuickStore.getState().update((draft) => addMembers(draft, ['지영', '민수', '수진']).draft);

const openQuick = () => fireEvent.click(screen.getByRole('link', { name: /빠른 정산/ }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('홈의 빠른 정산 카드', () => {
  it('지출도 함께할 사람도 없으면 묻지 않고 들어간다', () => {
    open();
    openQuick();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('빠른 정산 화면')).toBeTruthy();
  });

  it('지출 없이 참여자만 2명 이상이어도 묻고, 지우고 새로 시작하면 참여자를 비운다', async () => {
    addFriends();
    open();
    expect(screen.getByRole('link', { name: /빠른 정산/ }).textContent).toContain(
      '하던 계산 이어서 하기',
    );
    openQuick();
    const sheet = screen.getByRole('dialog', { name: '하던 정산이 있어요' });
    expect(sheet.textContent).toContain('4명 · 아직 지출 없음');
    expect(sheet.textContent).not.toContain('지출 0건');
    press('지우고 새로 시작');
    expect(await screen.findByText('빠른 정산 화면')).toBeTruthy();
    expect(useQuickStore.getState().draft.members).toHaveLength(1);
  });

  it('지출이 있으면 요약을 보여 주고, 이어서 하면 초안을 남긴다', async () => {
    expect(addExpense()).toBeNull();
    open();
    openQuick();
    const sheet = screen.getByRole('dialog', { name: '하던 정산이 있어요' });
    expect(sheet.textContent).toContain('1명 · 지출 1건 · 총 12,000원');
    expect(sheet.textContent).toContain('이어서 계산할까요, 새로 시작할까요?');
    press('이어서 하기');
    expect(await screen.findByText('빠른 정산 화면')).toBeTruthy();
    expect(useQuickStore.getState().draft.expenses).toHaveLength(1);
  });

  it('지우고 새로 시작하면 초안을 비우고 들어간다', async () => {
    addExpense();
    open();
    openQuick();
    press('지우고 새로 시작');
    expect(await screen.findByText('빠른 정산 화면')).toBeTruthy();
    expect(useQuickStore.getState().draft.expenses).toEqual(createDraft().expenses);
  });

  it('방으로 옮기던 중이면 지울 수 없으므로 묻지 않는다', () => {
    addExpense();
    useQuickStore.setState(({ draft }) => ({
      draft: { ...draft, pending: {} as NonNullable<typeof draft.pending> },
    }));
    open();
    openQuick();
    expect(screen.queryByRole('dialog')).toBeNull();
    useQuickStore.setState(({ draft }) => ({ draft: { ...draft, pending: null } }));
  });
});

describe('방 만들기 닉네임 칩', () => {
  const chip = (name: string): string => {
    saveCreateForm(storage, { ...emptyCreateForm(), names: [name, '지영'] });
    open();
    return screen.getByRole('button', { name: `${name} 빼기` }).textContent ?? '';
  };

  it("총무 닉네임이 '나'면 '나'를 두 번 적지 않는다", () => {
    expect(chip('나')).toBe('나 (총무) ✕');
  });

  it('다른 닉네임이면 (나 · 총무)를 붙인다', () => {
    expect(chip('철수')).toBe('철수 (나 · 총무) ✕');
  });
});
