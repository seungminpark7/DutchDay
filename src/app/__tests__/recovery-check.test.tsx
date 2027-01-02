// @vitest-environment jsdom
/** 새 복구 코드의 마지막 묶음을 적어 확인하고, 확인하지 않고 나갔으면 계정 시트가 알린다. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SIGNED_IN_COOKIE } from '../../lib/account';
import type { AccountView } from '../../lib/api-types';
import { useAccount } from '../hooks';
import { AccountSheet } from '../pages/AccountSheet';
import { account, api, storage } from '../services';
import { toasts } from '../toasts';

const FIRST = '01234-56789-ABCDE-FGHJK-MNPQRS';
const SECOND = 'ZYXWV-TSRQP-NMKJH-GFEDC-BA9876';
const NOTICE = '복구 코드를 저장했는지 확인하지 않았어요. 새 코드를 받아 저장해 주세요.';
const view = (username: string): AccountView => ({
  username,
  has_recovery_code: true,
  rooms: [],
  unreadable_room_ids: [],
  saved_accounts: { version: 0, accounts: [], unreadable: false },
  people: { version: 0, names: [], groups: [], unreadable: false },
});

const closed = vi.fn();
function Opened() {
  return <AccountSheet account={useAccount()} onClose={closed} />;
}
/** 시트를 새로 연다. */
const open = (): void => {
  cleanup();
  closed.mockClear();
  render(<Opened />);
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const tail = () => screen.getByLabelText<HTMLInputElement>('저장한 코드의 마지막 6글자');
const typeTail = (value: string) => fireEvent.change(tail(), { target: { value } });
const notice = () => screen.queryByText(NOTICE);
const dump = (): string => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);

const signUp = async (): Promise<void> => {
  open();
  fireEvent.click(button('새 계정'));
  type('아이디', 'JiYoung');
  type('비밀번호', 'correct horse');
  type('비밀번호 확인', 'correct horse');
  fireEvent.click(button('새 계정 만들기'));
  await screen.findByRole('region', { name: '복구 코드' });
};
const renew = async (): Promise<void> => {
  fireEvent.click(button('복구 코드 다시 만들기'));
  type('비밀번호 다시 입력', 'correct horse');
  fireEvent.click(button('새로 만들기'));
  await screen.findByRole('region', { name: '복구 코드' });
};

const cookie = (signedIn: boolean): void => {
  document.cookie = `${SIGNED_IN_COOKIE}=1; Path=/${signedIn ? '' : '; Max-Age=0'}`;
};
beforeEach(() => {
  let name = '';
  const enter = (username: string) => {
    name = username;
    cookie(true);
  };
  vi.spyOn(api, 'signUp').mockImplementation((username) => {
    enter(username);
    return Promise.resolve({ username, recovery_code: FIRST });
  });
  vi.spyOn(api, 'signIn').mockImplementation((username) => {
    enter(username);
    return Promise.resolve({ username });
  });
  vi.spyOn(api, 'signOut').mockImplementation(() => {
    cookie(false);
    return Promise.resolve({ ok: true });
  });
  vi.spyOn(api, 'renewRecoveryCode').mockResolvedValue({ recovery_code: SECOND });
  vi.spyOn(api, 'getAccount').mockImplementation(() => Promise.resolve(view(name)));
});
afterEach(async () => {
  cleanup();
  await account.signOut({ forget: true });
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  vi.restoreAllMocks();
  storage.clear();
  toasts.close();
});

it('마지막 묶음이 맞을 때만 완료할 수 있고, 틀리면 알린다', async () => {
  await signUp();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(button('복구 코드 복사')).toBeTruthy();
  const input = tail();
  expect(
    ['autocapitalize', 'autocorrect', 'spellcheck', 'enterkeyhint'].map((name) =>
      input.getAttribute(name),
    ),
  ).toEqual(['characters', 'off', 'false', 'done']);
  expect(button('완료').disabled).toBe(true);
  typeTail('MNPQR');
  expect(button('완료').disabled).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
  for (const wrong of ['MNPQRT', '012345', FIRST]) {
    typeTail(wrong);
    expect(button('완료').disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('마지막 6글자와 달라요');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    // 틀린 채로 Enter 를 눌러도 끝나지 않는다.
    fireEvent.submit(input);
    expect(closed).not.toHaveBeenCalled();
  }
  expect(account.getSnapshot().recoveryUnconfirmed).toBe(true);
  typeTail('MNPQRS');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(button('완료'));
  expect(closed).toHaveBeenCalledTimes(1);
  expect(account.getSnapshot().recoveryUnconfirmed).toBe(false);
});

it('소문자·빈칸·줄표를 섞어 적어도 맞고 Enter 로 완료한다', async () => {
  await signUp();
  typeTail(' -mnp qrs ');
  expect(button('완료').disabled).toBe(false);
  fireEvent.submit(tail());
  expect(closed).toHaveBeenCalledTimes(1);
  open();
  expect(screen.getByRole('dialog', { name: 'jiyoung' })).toBeTruthy();
  expect(notice()).toBeNull();
});

it('맞게 적고 닫기를 눌러도 확인한 것으로 본다', async () => {
  await signUp();
  typeTail('MNPQRS');
  fireEvent.click(button('닫기'));
  await waitFor(() => expect(closed).toHaveBeenCalled());
  expect(account.getSnapshot().recoveryUnconfirmed).toBe(false);
});

it('확인하지 않고 닫으면 계정 시트가 알리고, 새 코드를 확인하면 사라진다', async () => {
  await signUp();
  expect(screen.queryByRole('button', { name: '확인하지 않고 닫기' })).toBeNull();
  fireEvent.click(button('닫기'));
  expect(closed).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('아직 확인하지 않았어요');
  fireEvent.click(button('확인하지 않고 닫기'));
  expect(closed).toHaveBeenCalledTimes(1);

  open();
  expect(notice()?.getAttribute('role')).toBe('alert');
  // 내 설정보다 위, 계정 영역의 맨 앞에 보인다.
  const menu = screen.getByRole('region', { name: '내 설정' });
  expect(notice()!.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  // 새 코드를 받기만 하고 나가면 그대로 남는다.
  await renew();
  open();
  expect(notice()).toBeTruthy();

  await renew();
  // 지난 코드의 끝자리로는 확인되지 않는다.
  typeTail('MNPQRS');
  expect(button('완료').disabled).toBe(true);
  typeTail('ba9876');
  fireEvent.click(button('완료'));
  expect(screen.getByRole('region', { name: '내 설정' })).toBeTruthy();
  expect(notice()).toBeNull();
  open();
  expect(notice()).toBeNull();
});

it('코드는 저장소에 남기지 않고, 로그아웃하거나 다른 계정으로 들어가면 알리지 않는다', async () => {
  await signUp();
  typeTail('MNPQR');
  for (const group of FIRST.split('-')) expect(dump()).not.toContain(group);
  expect(storage.read('dutchday:recovery-unconfirmed:v1')).toBe('jiyoung');

  await account.signOut({ forget: false });
  expect(dump()).not.toContain('recovery-unconfirmed');
  open();
  expect(notice()).toBeNull();
  await account.signIn('minsu', 'correct horse', false);
  open();
  expect(screen.getByRole('dialog', { name: 'minsu' })).toBeTruthy();
  expect(notice()).toBeNull();
});
