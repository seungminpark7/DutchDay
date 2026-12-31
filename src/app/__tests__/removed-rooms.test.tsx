// @vitest-environment jsdom
/** 홈에서 방을 지우고 되돌리기, 계정 시트의 지운 방 보관함. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToken } from '../../lib/ids';
import { MAX_RECENT_ROOMS } from '../../lib/recent-rooms';
import { TOAST_ACTION_MS, ToastHost } from '../components/Toast';
import { HomePage } from '../pages/HomePage';
import { account, rooms, storage } from '../services';
import { toasts } from '../toasts';

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  storage.clear();
  toasts.close();
});

const addRoom = (title: string, host = true): string => {
  const roomId = createToken();
  const keys = { inviteKey: createToken(), ...(host && { hostKey: createToken() }) };
  rooms.remember({ roomId, title, ...keys });
  return roomId;
};
const open = () =>
  render(
    <MemoryRouter>
      <ToastHost />
      <HomePage />
    </MemoryRouter>,
  );
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const link = (title: string) => screen.queryByRole('link', { name: new RegExp(title) });
const confirm = (name: string) =>
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
const removeFromHome = (title: string): void => {
  fireEvent.click(button(`${title} 목록에서 지우기`));
  confirm('목록에서 지우기');
};
const openTrash = (): HTMLElement => {
  fireEvent.click(button('로그인'));
  fireEvent.click(button(/^지운 방 보관함/));
  return screen.getByRole('dialog', { name: '지운 방 보관함' });
};

it('지우면 되돌리기 안내가 뜨고, 누르면 총무 권한 그대로 목록에 돌아온다', () => {
  const roomId = addRoom('제주 여행');
  const before = rooms.get(roomId);
  open();
  fireEvent.click(button('제주 여행 목록에서 지우기'));
  expect(screen.getByRole('alertdialog').textContent).toContain(
    '이 기기의 목록에서 지울까요? 방은 남고, 지운 방 보관함에서 30일간 복구할 수 있어요.',
  );
  confirm('목록에서 지우기');
  expect(link('제주 여행')).toBeNull();
  expect(toasts.get()?.message).toBe(
    '목록에서 지웠어요. 로그인 > 지운 방 보관함에서 30일간 복구할 수 있어요.',
  );
  // 홈에는 보관함을 두지 않는다.
  expect(screen.queryByText('지운 방 보관함')).toBeNull();
  fireEvent.click(button('되돌리기'));
  expect(link('제주 여행')?.textContent).toContain('총무');
  expect(rooms.get(roomId)).toEqual(before);
  expect(toasts.get()?.message).toBe('최근 정산 방으로 되돌렸어요.');
});

it('로그인했으면 안내가 내 계정을 가리킨다. 8초 동안 떠 있다', () => {
  addRoom('제주 여행');
  const signedIn = { ...account.getSnapshot(), username: 'jiyoung' };
  vi.spyOn(account, 'getSnapshot').mockReturnValue(signedIn);
  open();
  expect(button('내 계정 jiyoung')).toBeTruthy();
  removeFromHome('제주 여행');
  expect(toasts.get()?.message).toBe(
    '목록에서 지웠어요. 내 계정 > 지운 방 보관함에서 30일간 복구할 수 있어요.',
  );
  expect(toasts.get()?.action?.label).toBe('되돌리기');
  expect(TOAST_ACTION_MS).toBe(8000);
});

it('보관함: 건수와 남은 날, 총무 표시를 보여 주고 복구·영구 삭제·전체 비우기를 한다', () => {
  for (const [title, host] of [
    ['제주 여행', true],
    ['남의 방', false],
    ['회식', true],
    ['등산', true],
  ] as const) {
    addRoom(title, host);
  }
  open();
  for (const title of ['제주 여행', '남의 방', '회식', '등산']) removeFromHome(title);
  const sheet = openTrash();
  expect(button(/^지운 방 보관함/).textContent).toBe('지운 방 보관함4개');
  expect(sheet.textContent).toContain(
    '목록에서 지운 방은 30일간 보관돼요. 최대 30개이고, 넘치면 총무가 아닌 방부터 영구 삭제돼요. 서버에서 삭제·만료된 방은 복구해도 열리지 않아요.',
  );
  const row = (title: string) => within(sheet).queryByRole('listitem', { name: title });
  expect(row('제주 여행')?.textContent).toMatch(/\d+월 \d+일 삭제 · 30일 남음총무/);
  expect(row('남의 방')?.textContent).not.toContain('총무');

  fireEvent.click(button('제주 여행 복구'));
  expect(row('제주 여행')).toBeNull();
  expect(rooms.list().map(({ title }) => title)).toEqual(['제주 여행']);

  fireEvent.click(button('남의 방 영구 삭제'));
  expect(screen.getByRole('alertdialog').textContent).toContain('초대 링크가 필요해요');
  confirm('취소');
  expect(row('남의 방')).not.toBeNull();
  fireEvent.click(button('남의 방 영구 삭제'));
  confirm('영구 삭제하기');
  expect(row('남의 방')).toBeNull();

  fireEvent.click(button('전체 비우기'));
  expect(screen.getByRole('alertdialog').textContent).toContain('보관함의 방 2개를 모두');
  confirm('모두 영구 삭제');
  expect(sheet.textContent).toContain('보관 중인 방이 없어요.');
  expect(within(sheet).queryByRole('button', { name: '전체 비우기' })).toBeNull();
  expect(account.listRemoved()).toEqual([]);
  expect(button(/^지운 방 보관함/).textContent).toBe('지운 방 보관함');
});

it('최근 방이 가득 차면 까닭을 알리고 보관함에 남긴다', () => {
  addRoom('제주 여행');
  open();
  removeFromHome('제주 여행');
  for (let index = 0; index < MAX_RECENT_ROOMS; index += 1) addRoom(`방 ${index}`);
  openTrash();
  fireEvent.click(button('제주 여행 복구'));
  expect(toasts.get()?.message).toContain('최근 정산 방이 30개로 가득 찼어요.');
  expect(account.listRemoved()).toHaveLength(1);
});

it('전체 삭제: 방이 2개 이상일 때만 있고, 한 번 물은 뒤 모두 지우며 되돌리거나 보관함에서 복구한다', () => {
  addRoom('제주 여행');
  const { unmount } = open();
  expect(screen.queryByRole('button', { name: '전체 삭제' })).toBeNull();
  unmount();
  addRoom('남의 방', false);
  addRoom('회식');
  const before = rooms.list();
  open();
  expect(screen.getByRole('heading', { name: '최근 정산 방' })).toBeTruthy();
  // 줄마다의 지우기 아이콘은 회색 그대로다.
  expect(button('전체 삭제').className).toContain('text-send');
  expect(button('전체 삭제').querySelector('svg')).toBeNull();
  expect(button('회식 목록에서 지우기').className).toContain('text-sub');

  fireEvent.click(button('전체 삭제'));
  expect(screen.getByRole('alertdialog').textContent).toContain(
    '최근 정산 방 3개를 이 기기의 목록에서 모두 지울까요? 방은 남고, 지운 방 보관함에서 30일간, 최대 30개까지 복구할 수 있어요.',
  );
  expect(rooms.list()).toHaveLength(3);
  confirm('취소');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(document.activeElement).toBe(button('전체 삭제'));
  expect(rooms.list()).toHaveLength(3);

  fireEvent.click(button('전체 삭제'));
  confirm('모두 지우기');
  expect(rooms.list()).toEqual([]);
  expect(screen.queryByRole('heading', { name: '최근 정산 방' })).toBeNull();
  expect(toasts.get()?.message).toBe(
    '방 3개를 목록에서 지웠어요. 로그인 > 지운 방 보관함에서 30일간 복구할 수 있어요.',
  );
  fireEvent.click(button('되돌리기'));
  expect(rooms.list()).toEqual(before);
  expect(toasts.get()?.message).toBe('방 3개를 최근 정산 방으로 되돌렸어요.');

  fireEvent.click(button('전체 삭제'));
  confirm('모두 지우기');
  const sheet = openTrash();
  expect(within(sheet).getAllByRole('listitem')).toHaveLength(3);
  fireEvent.click(button('제주 여행 복구'));
  expect(link('제주 여행')?.textContent).toContain('총무');
  expect(account.listRemoved()).toHaveLength(2);
});

describe('보관함이 30개를 넘칠 때의 확인 창', () => {
  /** 보관함에 방을 채운다. */
  const fill = (count: number, host: boolean): void => {
    for (let index = 0; index < count; index += 1) {
      account.removeRoom(addRoom(`보관 ${index}`, host));
    }
  };
  const question = () => screen.getByRole('alertdialog').querySelector('p')?.textContent ?? '';

  it('딱 30개까지는 경고하지 않는다', () => {
    fill(28, true);
    addRoom('제주 여행');
    addRoom('회식');
    open();
    fireEvent.click(button('전체 삭제'));
    expect(question()).toMatch(/최대 30개까지 복구할 수 있어요\.$/);
  });

  it('밀려날 보관 방의 수와 총무 링크 유실을 알리고, 알린 만큼만 사라진다', () => {
    fill(29, true);
    addRoom('제주 여행');
    addRoom('회식');
    addRoom('등산');
    open();
    fireEvent.click(button('전체 삭제'));
    expect(question()).toContain(
      '보관함이 30개를 넘어 보관 중이던 방 2개가 바로 영구 삭제돼요. 그중 2개는 총무 방이라, 총무 링크를 따로 보관하지 않았다면 총무 권한을 되찾을 수 없어요.',
    );
    confirm('모두 지우기');
    const titles = account.listRemoved().map(({ title }) => title);
    expect(titles).toHaveLength(30);
    expect(titles).toEqual(expect.arrayContaining(['제주 여행', '회식', '등산']));
  });

  it('총무가 아닌 방부터 밀려나고, 총무 방으로 차 있으면 지금 지우는 방이 남지 않는다고 알린다', () => {
    fill(30, true);
    addRoom('남의 방', false);
    open();
    fireEvent.click(button('남의 방 목록에서 지우기'));
    expect(question()).toContain(
      '보관함이 30개를 넘어 지금 지우는 방 1개가 바로 영구 삭제돼요. 다시 들어오려면 초대 링크가 필요해요.',
    );
    confirm('목록에서 지우기');
    expect(account.listRemoved().every(({ hostKey }) => hostKey !== undefined)).toBe(true);
    expect(account.listRemoved()).toHaveLength(30);
  });
});

it('계정에 있는 방이 섞여 있으면 계정에서도 지워진다고 알린다', () => {
  const synced = addRoom('제주 여행');
  addRoom('회식');
  vi.spyOn(account, 'roomState').mockImplementation((id) => (id === synced ? 'saved' : 'local'));
  open();
  fireEvent.click(button('전체 삭제'));
  expect(screen.getByRole('alertdialog').textContent).toContain(
    '최근 정산 방 2개를 계정과 이 기기의 목록에서 모두 지울까요?',
  );
});
