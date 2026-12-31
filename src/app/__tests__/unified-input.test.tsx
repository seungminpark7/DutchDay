// @vitest-environment jsdom
/** 통화를 바꿀 때의 금액과 초점, 지출 시트의 버튼 자리, 입력하던 지출을 넣고 공유 방으로 저장하기, 안내 문구. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { AutoBatch } from '../../lib/expense-batch';
import type { RoomExpense, RoomView } from '../../lib/api-types';
import { HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { PLAIN_EXPENSE, token } from '../../lib/__tests__/memory';
import { ManualPage } from '../pages/ManualPage';
import { QuickPage } from '../pages/QuickPage';
import { ExpenseSheet } from '../pages/room/ExpenseSheet';
import type { RoomSession } from '../pages/room/session';
import { RoomPage } from '../pages/RoomPage';
import { api, rooms, storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

vi.mock('../image-tools', () => ({
  canvasImageTools: {
    open: () => Promise.resolve({ width: 10, height: 10 }),
    encode: () => Promise.resolve(new Blob(['x'], { type: 'image/webp' })),
    close: () => {},
  },
}));

/** jsdom 에는 scrollIntoView 가 없다. */
const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockClear();
  Element.prototype.scrollIntoView = function (this: Element, options) {
    scrolled(this, options);
  };
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  Reflect.deleteProperty(navigator, 'standalone');
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  storage.clear();
  useQuickStore.getState().cancelPublish();
  useQuickStore.getState().reset();
  storage.clear();
});

const box = (name: string | RegExp) => screen.getByRole<HTMLInputElement>('textbox', { name });
const fill = (name: string | RegExp, value: string) =>
  fireEvent.change(box(name), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const pick = (currency: string) =>
  fireEvent.change(screen.getByLabelText('통화'), { target: { value: currency } });
const RATE = /^환율/;

const FOREIGN: RoomExpense = {
  ...sampleView().expenses[0]!,
  ...PLAIN_EXPENSE,
  expense_id: token('ramen'),
  title: '라멘',
  currency: 'JPY',
  original_amount: 1000,
  fx_rate_snapshot: 9_000_000,
  amount_krw: 9000,
  shares: [{ member_id: HOST, amount_krw: 9000, weight: null, deducted_amount: 0 }],
};

const openSheet = (target = 'new', patch: Partial<RoomView> = {}) => {
  const view = sampleView(patch);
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
  render(
    <ExpenseSheet
      session={session}
      target={target}
      onClose={vi.fn()}
      onBatch={vi.fn<(batch: AutoBatch) => void>()}
      onNotice={vi.fn()}
    />,
  );
  return screen.getByRole('dialog');
};

describe('지출 시트에서 통화 바꾸기', () => {
  it('원화 금액을 비우고 환율로 초점을 옮긴다', () => {
    openSheet();
    fill('금액', '10000000');
    click(/더 보기/);
    pick('USD');
    expect(box('현지 금액 (USD)').value).toBe('');
    expect(document.activeElement).toBe(box(RATE));
    expect(screen.queryByText(/환산 금액/)).toBeNull();

    // 외화끼리 바꿔도 환율부터 적는다.
    fill('현지 금액 (USD)', '20');
    fill(RATE, '1400');
    pick('EUR');
    expect(box('현지 금액 (EUR)').value).toBe('20');
    expect(box(RATE).value).toBe('');
    expect(document.activeElement).toBe(box(RATE));
  });

  it('원화로 돌아오면 초점을 옮기지 않고, 보이던 원화 금액을 잇는다', () => {
    openSheet();
    click(/더 보기/);
    pick('USD');
    fill('현지 금액 (USD)', '20');
    fill(RATE, '1400');
    screen.getByLabelText('통화').focus();
    pick('');
    expect(box('금액').value).toBe('28,000');
    expect(screen.queryByRole('textbox', { name: RATE })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('통화'));
  });

  it('외화 지출을 고치려고 열 때는 시트에 초점을 두고, 직접 바꿀 때만 옮긴다', () => {
    const dialog = openSheet(FOREIGN.expense_id, { expenses: [FOREIGN] });
    expect(box(RATE).value).toBe('900');
    expect(document.activeElement).toBe(dialog);
    // 다른 칸을 고쳐도 그대로다.
    box('내용').focus();
    fill('내용', '라멘집');
    expect(document.activeElement).toBe(box('내용'));
    pick('USD');
    expect(document.activeElement).toBe(box(RATE));
  });

  it('영수증으로 외화를 채운 직후에는 환율로 초점을 옮기지 않는다', async () => {
    URL.createObjectURL = () => 'blob:photo';
    URL.revokeObjectURL = () => {};
    vi.spyOn(api, 'scanReceipt').mockResolvedValue({
      draft: { total: '1000', currency: 'JPY', merchant: '라멘집', date: null, items: [] },
    });
    const dialog = openSheet('new', { ocr_enabled: true });
    fireEvent.change(screen.getByLabelText('영수증 사진'), {
      target: { files: [new File(['x'], '1.jpg', { type: 'image/jpeg' })] },
    });
    await waitFor(() => expect(box('현지 금액 (JPY)').value).not.toBe(''));
    expect(box(RATE)).toBeTruthy();
    expect(document.activeElement).toBe(dialog);
  });
});

describe('지출 시트의 버튼 자리', () => {
  it('추가하기는 아래에 붙지 않고, 본문의 마지막 칸 뒤에서 함께 스크롤된다', () => {
    const dialog = openSheet();
    click(/더 보기/);
    // 제목과 본문뿐이고 붙박이 아래칸이 없다.
    expect(dialog.children).toHaveLength(2);
    const body = dialog.children[1]!;
    expect(body.className).toContain('overflow-y-auto');
    const add = screen.getByRole('button', { name: '추가하기' });
    expect(body.lastElementChild?.contains(add)).toBe(true);
    expect(box('메모').compareDocumentPosition(add)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    click('추가하기');
    expect(body.lastElementChild?.firstElementChild).toBe(screen.getByRole('alert'));
  });

  it('고칠 때는 저장하기와 삭제가 차례로 있다', () => {
    const dialog = openSheet(FOREIGN.expense_id, { expenses: [FOREIGN] });
    const last = within(dialog.children[1]!.lastElementChild as HTMLElement);
    expect(last.getAllByRole('button').map((item) => item.textContent)).toEqual([
      '저장하기',
      '이 지출 삭제',
    ]);
  });

  it('저장하지 못하면 화면 밖일 수 있는 오류 글로 데려간다', async () => {
    vi.spyOn(api, 'createExpense').mockRejectedValue(
      new ApiError(0, 'NETWORK', '연결하지 못했어요.'),
    );
    openSheet();
    fill('금액', '30000');
    fireEvent.keyDown(box('내용'), { key: 'Enter' });
    const alert = await screen.findByText('연결하지 못했어요.');
    expect(scrolled).toHaveBeenLastCalledWith(alert.parentElement, { block: 'nearest' });
  });
});

describe('빠른 정산: 입력하던 지출을 넣고 공유 방으로 저장', () => {
  const open = () => {
    render(
      <MemoryRouter initialEntries={['/quick']}>
        <Routes>
          <Route path="/quick" element={<QuickPage />} />
          <Route path="/room/:roomId" element={<p>방이 열렸다</p>} />
        </Routes>
      </MemoryRouter>,
    );
    click('바로 시작');
    const createRoom = vi.spyOn(api, 'createRoom').mockResolvedValue({} as never);
    const createExpense = vi.spyOn(api, 'createExpense').mockResolvedValue({} as never);
    return { createRoom, createExpense };
  };
  const ask = () => {
    click('공유 방으로 저장');
    return within(screen.getByRole('alertdialog'));
  };
  const expenses = () => useQuickStore.getState().draft.expenses;

  it('세 가지를 고를 수 있고, 취소와 그대로 저장은 전과 같다', async () => {
    const { createRoom, createExpense } = open();
    fill('금액', '30000');
    let asked = ask();
    expect(asked.getAllByRole('button').map((item) => item.textContent)).toEqual([
      '취소',
      '그대로 저장',
      '지출 추가 후 저장',
    ]);
    fireEvent.click(asked.getByRole('button', { name: '취소' }));
    expect(box('금액').value).toBe('30,000');
    expect(createRoom).not.toHaveBeenCalled();
    asked = ask();
    fireEvent.click(asked.getByRole('button', { name: '그대로 저장' }));
    await screen.findByText('방이 열렸다');
    expect(createExpense).not.toHaveBeenCalled();
  });

  it('지출 추가 후 저장: 목록에 넣은 지출까지 방으로 보낸다', async () => {
    const { createRoom, createExpense } = open();
    fill('금액', '30000');
    fill('내용', '저녁');
    fireEvent.click(ask().getByRole('button', { name: '지출 추가 후 저장' }));
    await screen.findByText('방이 열렸다');
    expect(createRoom).toHaveBeenCalledTimes(1);
    expect(createExpense).toHaveBeenCalledTimes(1);
    expect(createExpense.mock.calls[0]?.[3]).toMatchObject({ amount_krw: 30000, title: '저녁' });
  });

  it.each([
    ['내용', () => fill('내용', '000-000000-000'), '계좌번호'],
    ['나', () => click('직접 지정'), '나눈 금액의 합이'],
  ])('검증에 걸리면 저장하지 않고 %s 칸으로 데려간다', (name, spoil, message) => {
    const { createRoom } = open();
    fill('금액', '30000');
    spoil();
    fireEvent.click(ask().getByRole('button', { name: '지출 추가 후 저장' }));
    expect(createRoom).not.toHaveBeenCalled();
    expect(expenses()).toHaveLength(0);
    expect(useQuickStore.getState().draft.pending).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(document.activeElement).toBe(box(name));
    expect(scrolled).toHaveBeenLastCalledWith(box(name), { block: 'center' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(box('금액').value).toBe('30,000');
  });

  it('적을 칸이 없는 문제면 오류 글을 화면에 보인다', () => {
    const { createRoom } = open();
    fill('금액', '30000');
    const { members } = useQuickStore.getState().draft;
    act(() =>
      useQuickStore.getState().update((draft) => ({
        ...draft,
        form: { ...draft.form, excludedIds: members.map(({ id }) => id) },
      })),
    );
    fireEvent.click(ask().getByRole('button', { name: '지출 추가 후 저장' }));
    expect(createRoom).not.toHaveBeenCalled();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('함께한 사람을 한 명 이상 골라 주세요.');
    expect(scrolled).toHaveBeenLastCalledWith(alert, { block: 'center' });
  });

  it('고치던 지출이면 새로 더하지 않고 고친 내용으로 저장한다', async () => {
    const { createExpense } = open();
    fill('금액', '30000');
    fill('내용', '저녁');
    click('지출 추가');
    click(/수정$/);
    fill('금액', '40000');
    fireEvent.click(ask().getByRole('button', { name: '지출 수정 후 저장' }));
    await screen.findByText('방이 열렸다');
    expect(createExpense.mock.calls.map((call) => call[3].amount_krw)).toEqual([40000]);
  });
});

describe('총무 전용 링크 보관 안내', () => {
  it('특정 앱 이름 없이 안내하고 버튼 이름은 그대로다', async () => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn() });
    const view = sampleView();
    const roomId = view.room.room_id;
    rooms.remember({
      roomId,
      title: '제주',
      inviteKey: token('invite'),
      hostKey: token('hostkey'),
      showKeyGuide: true,
    });
    vi.spyOn(api, 'getRoom').mockResolvedValue(view);
    render(
      <MemoryRouter initialEntries={[`/room/${roomId}`]}>
        <Routes>
          <Route path="/room/:roomId" element={<RoomPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const title = await screen.findByRole('heading', { name: '총무 전용 링크 보관' });
    const card = title.closest('section')!;
    expect(card.querySelector('p')?.textContent.replace(/\s+/g, ' ')).toBe(
      '총무 전용 링크를 잃으면 수정·관리 권한을 되찾을 수 없어요. 메모장이나 나만의 채팅방 등에 따로 보관해 두고, 친구에게는 초대 링크만 보내세요.',
    );
    expect(card.textContent).not.toMatch(/카톡|카카오|나와의 채팅/);
    expect(
      within(card)
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual(['초대 링크 복사', '공유', '총무 링크 복사 (나만 보관)', '보관했어요']);
    Reflect.deleteProperty(navigator, 'share');
  });
});

describe('매뉴얼의 PPTX 내려받기', () => {
  const link = () => {
    window.scrollTo = vi.fn();
    render(
      <MemoryRouter>
        <ManualPage />
      </MemoryRouter>,
    );
    return screen.getByRole('link', { name: /PPTX 원본 내려받기/ });
  };

  it('브라우저와 Android 앱에서는 파일로 받는다', () => {
    const found = link();
    expect(found.getAttribute('download')).toBe('DutchDay_사용자_매뉴얼_v3.pptx');
    expect(found.hasAttribute('target')).toBe(false);
  });

  it('홈 화면에 추가한 iOS 앱에서는 앱 화면을 덮지 않게 새 창으로 연다', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS)');
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    const found = link();
    expect(found.getAttribute('target')).toBe('_blank');
    expect(found.getAttribute('rel')).toBe('noopener noreferrer');
    // download 가 있으면 iOS 가 새 창보다 먼저 그 자리에서 미리보기를 연다.
    expect(found.hasAttribute('download')).toBe(false);
  });
});
