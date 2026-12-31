// @vitest-environment jsdom
/** 로그인할 때 합치지 않은 이 기기 기록의 안내: 합치거나, 그대로 두고 치운다. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SIGNED_IN_COOKIE } from '../../lib/account';
import type { AccountView } from '../../lib/api-types';
import { createToken } from '../../lib/ids';
import { useAccount } from '../hooks';
import { AccountSheet } from '../pages/AccountSheet';
import { account, api, rooms, storage } from '../services';
import { toasts } from '../toasts';

const NOTICE = /계정에 합치지 않은 최근 방 1개 항목이 이 기기에 있어요/;
const EMPTY: AccountView = {
  username: 'jiyoung',
  has_recovery_code: true,
  rooms: [],
  unreadable_room_ids: [],
  saved_accounts: { version: 0, accounts: [], unreadable: false },
  people: { version: 0, names: [], groups: [], unreadable: false },
};

function Opened() {
  return <AccountSheet account={useAccount()} onClose={() => {}} />;
}
const open = () => {
  cleanup();
  render(<Opened />);
};
const button = (name: string) => screen.queryByRole('button', { name });

let roomId = '';
beforeEach(async () => {
  roomId = createToken();
  rooms.remember({ roomId, inviteKey: createToken(), title: '남의 방' });
  vi.spyOn(api, 'signIn').mockResolvedValue({ username: 'jiyoung' });
  vi.spyOn(api, 'signOut').mockResolvedValue({ ok: true });
  vi.spyOn(api, 'getAccount').mockResolvedValue(EMPTY);
  vi.spyOn(api, 'putSyncedRooms').mockImplementation((list) =>
    Promise.resolve({ savedRoomIds: list.map((room) => room.room_id) }),
  );
  document.cookie = `${SIGNED_IN_COOKIE}=1; Path=/`;
  await account.signIn('jiyoung', 'password', false);
});

afterEach(async () => {
  cleanup();
  document.cookie = `${SIGNED_IN_COOKIE}=; Path=/; Max-Age=0`;
  await account.signOut({ forget: false });
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
  storage.clear();
  toasts.close();
});

it("'합치지 않기'는 안내만 치우고, 이 기기의 방을 지우거나 계정에 보내지 않는다", async () => {
  open();
  expect(screen.getByText(NOTICE)).toBeTruthy();
  expect(button('계정에 합치기')).toBeTruthy();
  fireEvent.click(button('합치지 않기')!);
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(button('계정에 합치기')).toBeNull();
  expect(button('합치지 않기')).toBeNull();
  expect(toasts.get()?.message).toBe(
    '이 기기에만 그대로 둘게요. 합치려면 다시 로그인할 때 고를 수 있어요.',
  );
  // 누른 버튼이 사라져도 초점은 시트에 남아 Esc 로 닫을 수 있다.
  expect(document.activeElement).toBe(screen.getByRole('dialog'));
  expect(rooms.get(roomId)?.title).toBe('남의 방');

  // 시트를 다시 열거나 동기화해도 다시 권하지 않는다.
  open();
  await account.sync();
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(api.putSyncedRooms).not.toHaveBeenCalled();
  expect(rooms.get(roomId)).toBeDefined();
});

it('안내를 치워도 이 기기 데이터를 지우기 전의 경고는 그대로 알린다', () => {
  open();
  fireEvent.click(button('합치지 않기')!);
  fireEvent.click(button('로그아웃하고 이 기기 데이터 지우기')!);
  expect(screen.getByRole('alertdialog').textContent).toContain(
    '계정에 합치지 않은 방 1개는 링크를 따로 보관하지 않았다면 다시 들어갈 수 없어요.',
  );
});

it("'계정에 합치기'는 전처럼 이 기기의 방을 보내고 안내를 치운다", async () => {
  open();
  fireEvent.click(button('계정에 합치기')!);
  await waitFor(() => expect(toasts.get()?.message).toBe('계정에 합쳤어요.'));
  expect(vi.mocked(api.putSyncedRooms).mock.calls[0]?.[0]).toMatchObject([{ room_id: roomId }]);
  expect(screen.queryByText(NOTICE)).toBeNull();
});
