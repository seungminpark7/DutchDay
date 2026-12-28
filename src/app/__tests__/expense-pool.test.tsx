// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomView } from '../../lib/api-types';
import { NEW_EXPENSE } from '../../lib/expense-form';
import { localDate } from '../../lib/format';
import { AMY, HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { ExpenseSheet } from '../pages/room/ExpenseSheet';
import { api } from '../services';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const deposit: RoomView['transfers'][number] = {
  transfer_id: 'deposit',
  from_member_id: AMY,
  to_member_id: HOST,
  amount_krw: 50000,
  transfer_type: 'pool_deposit',
  status: 'confirmed',
  snapshot_id: null,
  version: 1,
  created_at: 1,
  updated_at: 1,
};

const open = (view: RoomView, target: string = NEW_EXPENSE) =>
  render(
    <ExpenseSheet
      session={{
        roomId: view.room.room_id,
        view,
        keys: { hostKey: 'h', inviteKey: 'i' },
        isHost: true,
        handingOver: false,
        me: HOST,
        keepMe: vi.fn(),
        refresh: vi.fn(() => Promise.resolve(view)),
        reload: vi.fn(),
      }}
      target={target}
      onClose={vi.fn()}
      onBatch={vi.fn()}
      onNotice={vi.fn()}
    />,
  );

const payers = () => within(screen.getByRole('group', { name: '결제한 사람' }));
const chip = (name: string) => payers().getByRole('button', { name });
const pressed = (name: string) => chip(name).getAttribute('aria-pressed');
const save = async () => {
  const create = vi.spyOn(api, 'createExpense').mockResolvedValue(undefined as never);
  fireEvent.click(screen.getByRole('button', { name: '추가하기' }));
  await waitFor(() => expect(create).toHaveBeenCalled());
  return create.mock.calls[0]?.[3];
};
const fillAmount = () =>
  fireEvent.change(screen.getByRole('textbox', { name: '금액' }), { target: { value: '9000' } });

describe('결제한 사람의 회비 칩', () => {
  it('모은 회비가 없거나 확인 전이면 보이지 않는다', () => {
    open(sampleView());
    expect(payers().queryByRole('button', { name: '회비' })).toBeNull();
    cleanup();
    open(sampleView({ transfers: [{ ...deposit, status: 'pending' }] }));
    expect(payers().queryByRole('button', { name: '회비' })).toBeNull();
  });

  it("'더 보기'를 열지 않고 한 번 누르면 총무가 회비에서 낸 지출로 저장한다", async () => {
    open(sampleView({ transfers: [deposit] }));
    fillAmount();
    fireEvent.click(chip('민수'));
    fireEvent.click(chip('회비'));
    expect(pressed('회비')).toBe('true');
    expect(['지영', '민수', '수진'].map(pressed)).toEqual(['false', 'false', 'false']);
    expect(payers().getByRole('status').textContent).toBe(
      '회비에서 냈어요. 결제자는 총무(지영)로 기록돼요.',
    );
    expect(screen.queryByText(/적용 중/)).toBeNull();
    expect(await save()).toMatchObject({ paid_from_pool: true, payer_id: HOST, amount_krw: 9000 });
  });

  it('총무를 포함해 사람을 누르면 회비에서 낸 것이 아니다', async () => {
    open(sampleView({ transfers: [deposit] }));
    fillAmount();
    fireEvent.click(chip('회비'));
    fireEvent.click(chip('지영'));
    expect(pressed('지영')).toBe('true');
    expect(pressed('회비')).toBe('false');
    expect(payers().queryByRole('status')).toBeNull();
    expect(await save()).toMatchObject({ paid_from_pool: false, payer_id: HOST });
  });

  it('분할 결제 중에 회비를 고르면 분할 결제를 푼다', async () => {
    open(sampleView({ transfers: [deposit] }));
    fillAmount();
    fireEvent.click(chip('분할 결제'));
    fireEvent.click(chip('민수'));
    fireEvent.click(chip('회비'));
    expect(chip('분할 결제').hasAttribute('disabled')).toBe(true);
    expect(payers().getByText('회비에서 낸 지출은 분할 결제할 수 없어요.')).toBeTruthy();
    const body = await save();
    expect(body).toMatchObject({ paid_from_pool: true, payer_id: HOST });
    expect(body?.payers ?? null).toBeNull();
  });

  it("회비 지출을 고칠 때는 회비 칩이 선택돼 있고 '더 보기'는 접혀 있다", () => {
    const view = sampleView();
    const [first, ...rest] = view.expenses;
    // 지난 날짜면 그 까닭으로 '더 보기'가 펼쳐진다.
    const pooled = { ...first!, paid_from_pool: true, expense_date: localDate(new Date()) };
    open({ ...view, expenses: [pooled, ...rest] }, pooled.expense_id);
    expect(pressed('회비')).toBe('true');
    expect(pressed('지영')).toBe('false');
    expect(screen.getByRole('button', { name: /더 보기/ }).getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(screen.queryByText(/적용 중/)).toBeNull();
  });
});
