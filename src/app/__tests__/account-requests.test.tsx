// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type {
  AccountRequestDetail,
  AccountRequestsView,
  AccountRequestView,
  RoomMember,
  RoomView,
} from '../../lib/api-types';
import { putAccount } from '../../lib/saved-account';
import { AMY, BOB, FAKE_ACCOUNT, HOST, KAKAO, sampleView } from '../../lib/__tests__/view-fixture';
import { Sheet } from '../components/Sheet';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import type { RoomSession } from '../pages/room/session';
import { account, api, savedAccounts } from '../services';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  savedAccounts.reset();
});

const NONE = { bank_name: null, account_no: null, account_holder: null, kakaopay_link: null };
const OLD = {
  bank_name: '국민',
  account_no: '000-000-000000',
  account_holder: '박민수',
  kakaopay_link: null,
};
const BANK = { bank_name: '신한', account_no_masked: '****0000', account_holder: '김민수' };
const REGISTERED: Partial<RoomMember> = { bank: { ...BANK, bank_name: '국민' } };

const request = (patch: Partial<AccountRequestView> = {}): AccountRequestView => ({
  request_id: 'request-1',
  member_id: AMY,
  ...BANK,
  has_kakaopay: false,
  is_mine: false,
  created_at: 1,
  ...patch,
});

const detail = (patch: Partial<AccountRequestDetail> = {}): AccountRequestDetail => ({
  request_id: 'request-1',
  member_id: AMY,
  member_version: 7,
  created_at: 1,
  bank_name: '신한',
  account_no: FAKE_ACCOUNT,
  account_holder: '김민수',
  kakaopay_link: null,
  current: NONE,
  ...patch,
});

const roomWith = (
  requests: AccountRequestView[] | undefined,
  amy: Partial<RoomMember> = {},
  revision = 3,
): RoomView => {
  const base = sampleView();
  return {
    ...base,
    room: { ...base.room, revision },
    members: base.members.map((item) => (item.member_id === AMY ? { ...item, ...amy } : item)),
    ...(requests && { account_requests: requests }),
  };
};

const sessionOf = (view: RoomView, patch: Partial<RoomSession> = {}): RoomSession => ({
  roomId: view.room.room_id,
  view,
  keys: { inviteKey: 'i' },
  isHost: false,
  handingOver: false,
  me: AMY,
  keepMe: vi.fn(),
  refresh: vi.fn(() => Promise.resolve(view)),
  reload: vi.fn(),
  ...patch,
});

const onPickName = vi.fn();
const sheet = (session: RoomSession) => (
  <MemoryRouter>
    <SettingsSheet
      session={session}
      onClose={() => {}}
      onPickName={onPickName}
      onImport={() => {}}
    />
  </MemoryRouter>
);
const show = (view: RoomView, patch: Partial<RoomSession> = {}) =>
  render(sheet(sessionOf(view, patch)));
const asHost = { isHost: true, me: HOST, keys: { inviteKey: 'i', hostKey: 'h' } };
const originals = (requests: AccountRequestDetail[], revision = 3) =>
  vi
    .spyOn(api, 'getAccountRequests')
    .mockResolvedValue({ room_id: 'r', revision, requests } satisfies AccountRequestsView);

const row = (name: string) => screen.getByRole('listitem', { name });
const inRow = (name: string, button: string | RegExp) =>
  within(row(name)).queryByRole('button', { name: button });
const click = (element: HTMLElement | null) => {
  if (!element) throw new Error('누를 버튼이 없다');
  fireEvent.click(element);
};
const REQUEST = /계좌 (등록|변경) 요청/;
const dialog = () => within(screen.getByRole('dialog', { name: REQUEST }));
const field = (name: string | RegExp) => dialog().getByRole<HTMLInputElement>('textbox', { name });
const saveMine = () =>
  savedAccounts.change((now) =>
    putAccount(now, {
      bank: '신한',
      accountNo: FAKE_ACCOUNT,
      holder: '김민수',
      kakaopayLink: KAKAO,
    }),
  );

describe('참여자의 계좌 요청', () => {
  it('옛 서버가 항목을 보내지 않으면 아무것도 보이지 않는다', () => {
    show(roomWith(undefined));
    expect(screen.queryByRole('button', { name: REQUEST })).toBeNull();
    expect(screen.queryByText(/계좌 요청/, { selector: 'li' })).toBeNull();
    cleanup();
    show(roomWith(undefined), { me: '' });
    expect(screen.queryByRole('button', { name: '내 이름 고르기' })).toBeNull();
  });

  it('내 이름을 고르기 전에는 고르기로 이끌고, 고르면 내 줄에만 버튼이 있다', () => {
    const { rerender } = show(roomWith([]), { me: '' });
    expect(screen.queryByRole('button', { name: REQUEST })).toBeNull();
    click(screen.getByRole('button', { name: '내 이름 고르기' }));
    expect(onPickName).toHaveBeenCalled();

    rerender(sheet(sessionOf(roomWith([]))));
    expect(screen.queryByRole('button', { name: '내 이름 고르기' })).toBeNull();
    expect(inRow('민수', '계좌 등록 요청')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: REQUEST })).toHaveLength(1);

    rerender(sheet(sessionOf(roomWith([], REGISTERED))));
    expect(inRow('민수', '계좌 변경 요청')).not.toBeNull();
    // 총무 자리는 요청할 수 없다. 총무는 직접 고친다.
    rerender(sheet(sessionOf(roomWith([]), { me: HOST })));
    expect(screen.queryByRole('button', { name: REQUEST })).toBeNull();
  });

  it('저장한 계좌를 한 번 누르면 폼만 채우고, 보내기는 직접 누른다', async () => {
    await saveMine();
    const create = vi.spyOn(api, 'createAccountRequest').mockResolvedValue({} as never);
    show(roomWith([]));
    click(inRow('민수', REQUEST));
    expect(dialog().queryByRole('button', { name: /삭제|대표로/ })).toBeNull();
    click(dialog().getByRole('button', { name: /불러오기/ }));
    expect(field('계좌번호').value).toBe(FAKE_ACCOUNT);
    expect(field('예금주').value).toBe('김민수');
    expect(create).not.toHaveBeenCalled();
    click(dialog().getByRole('button', { name: '총무에게 요청 보내기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: REQUEST })).toBeNull());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[3]).toMatchObject({
      member_id: AMY,
      bank: { bank_name: '신한', account_no: FAKE_ACCOUNT, account_holder: '김민수' },
      kakaopay_link: KAKAO,
    });
  });

  it('방을 새로 읽어 참여자 version 이 바뀌어도 적던 내용이 남고, 저장소에는 쓰지 않는다', () => {
    const { rerender } = show(roomWith([]));
    click(inRow('민수', REQUEST));
    fireEvent.change(field('계좌번호'), { target: { value: FAKE_ACCOUNT } });
    rerender(sheet(sessionOf(roomWith([], { version: 2 }, 4))));
    expect(field('계좌번호').value).toBe(FAKE_ACCOUNT);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(FAKE_ACCOUNT);
  });

  it('응답을 잃고 같은 내용을 다시 보내면 같은 ID, 고치면 새 ID 를 쓴다', async () => {
    const create = vi
      .spyOn(api, 'createAccountRequest')
      .mockRejectedValue(new ApiError(0, 'NETWORK', '연결하지 못했어요.'));
    show(roomWith([]));
    click(inRow('민수', REQUEST));
    const send = async (times: number) => {
      click(dialog().getByRole('button', { name: '총무에게 요청 보내기' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(times));
      await dialog().findByRole('button', { name: '총무에게 요청 보내기' });
    };
    const link = field(/카카오페이/);
    fireEvent.change(link, { target: { value: KAKAO } });
    await send(1);
    await send(2);
    fireEvent.change(link, { target: { value: `${KAKAO}1` } });
    await send(3);
    const ids = create.mock.calls.map(([, , opId, body]) => `${opId} ${body.request_id}`);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it.each([
    ['받는 중', { loading: true, unreadable: false }, true, 'status', '불러오는 중'],
    ['받지 못함', { loading: true, unreadable: false }, false, 'alert', '직접 적어 주세요'],
    ['읽지 못함', { loading: false, unreadable: true }, false, 'alert', '직접 적어 주세요'],
  ])('로그인한 계정의 계좌를 %s: 알리고 직접 적을 수 있다', (_, state, busy, role, text) => {
    vi.spyOn(savedAccounts, 'getSnapshot').mockReturnValue({ value: [], ...state });
    const signedIn = { ...account.getSnapshot(), username: 'amy', busy };
    vi.spyOn(account, 'getSnapshot').mockReturnValue(signedIn);
    show(roomWith([]));
    click(inRow('민수', REQUEST));
    expect(dialog().getByRole(role).textContent).toContain(text);
    expect(field('계좌번호').disabled).toBe(false);
  });

  it('보낸 뒤에는 승인 대기와 취소가 보이고, 버튼은 숨는다', async () => {
    const remove = vi.spyOn(api, 'removeAccountRequest').mockResolvedValue({} as never);
    show(roomWith([request({ is_mine: true })]));
    expect(within(row('민수')).getByText('승인 대기')).not.toBeNull();
    expect(row('민수').textContent).toContain('신한 ****0000 · 김민수');
    expect(row('민수').textContent).toContain(
      '이 기기에서만 취소할 수 있어요. 안 되면 총무에게 거절을 부탁하세요.',
    );
    expect(inRow('민수', REQUEST)).toBeNull();
    click(inRow('민수', '요청 취소'));
    expect(remove).not.toHaveBeenCalled();
    click(inRow('민수', '요청 취소하기'));
    await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
    expect(remove.mock.calls[0]?.[1]).toBe('request-1');
  });
});

describe('총무의 승인', () => {
  it('원문을 받기 전에는 승인할 수 없고, 받으면 지금 계좌와 위아래로 견준다', async () => {
    let answer: (value: AccountRequestsView) => void = () => {};
    vi.spyOn(api, 'getAccountRequests').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const approve = vi.spyOn(api, 'approveAccountRequest').mockResolvedValue({} as never);
    show(roomWith([request()], REGISTERED), asHost);
    expect((inRow('민수', '승인') as HTMLButtonElement).disabled).toBe(true);
    expect(row('민수').textContent).toContain('초대 링크를 가진 누구나 보낼 수 있어요.');

    answer({ room_id: 'r', revision: 3, requests: [detail({ current: OLD })] });
    const now = await within(row('민수')).findByRole('region', { name: '지금 계좌' });
    const next = within(row('민수')).getByRole('region', { name: '새로 요청한 계좌' });
    expect(now.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(now.textContent).toContain(OLD.account_no);
    expect(now.textContent).not.toContain('변경');
    expect(next.textContent).toContain(FAKE_ACCOUNT);
    expect(within(next).getAllByText('변경')).toHaveLength(3);
    expect(row('민수').textContent).toContain('예금주가 바뀌어요: 박민수 → 김민수.');
    expect(row('민수').textContent).toContain('나머지는 그대로');

    click(inRow('민수', '승인'));
    // 묻는 동안 거절은 숨는다.
    expect(inRow('민수', '거절')).toBeNull();
    const question = within(row('민수')).getByRole('alertdialog').textContent;
    expect(question).toContain('민수');
    expect(question).toContain('0000');
    expect(question).not.toContain(FAKE_ACCOUNT);
    expect(approve).not.toHaveBeenCalled();
    click(inRow('민수', '승인하기'));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
    expect(approve.mock.calls[0]?.[1]).toBe('request-1');
    expect(approve.mock.calls[0]?.[4]).toBe(7);
  });

  it('묻는 사이 방이 바뀌면 물음을 거두고 원문을 다시 받는다', async () => {
    originals([detail()]);
    const { rerender } = show(roomWith([request()]), asHost);
    await within(row('민수')).findByRole('region', { name: '새로 요청한 계좌' });
    click(inRow('민수', '승인'));
    const again = originals([detail({ member_version: 8 })], 4);
    rerender(sheet(sessionOf(roomWith([request()], { version: 8 }, 4), asHost)));
    expect(within(row('민수')).queryByRole('alertdialog')).toBeNull();
    expect((inRow('민수', '승인') as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect((inRow('민수', '승인') as HTMLButtonElement).disabled).toBe(false));
    expect(again).toHaveBeenCalled();
  });

  it('원문을 못 받으면 까닭과 다시 불러오기를 보이고, 거절은 할 수 있다', async () => {
    const load = vi
      .spyOn(api, 'getAccountRequests')
      .mockRejectedValue(new ApiError(0, 'NETWORK', '연결하지 못했어요.'));
    show(roomWith([request()]), asHost);
    await within(row('민수')).findByText(/연결하지 못했어요/);
    expect((inRow('민수', '승인') as HTMLButtonElement).disabled).toBe(true);
    expect((inRow('민수', '거절') as HTMLButtonElement).disabled).toBe(false);
    load.mockResolvedValue({ room_id: 'r', revision: 3, requests: [detail()] });
    click(inRow('민수', '다시 불러오기'));
    await within(row('민수')).findByRole('region', { name: '새로 요청한 계좌' });
  });

  it('한 사람에게 두 건이 오면 알리고, 다른 사람 줄에는 나오지 않는다', async () => {
    originals([detail(), detail({ request_id: 'request-2', account_holder: '이민수' })]);
    show(roomWith([request(), request({ request_id: 'request-2' })]), asHost);
    expect(row('민수').textContent).toContain('요청이 2건이에요');
    await waitFor(() =>
      expect(within(row('민수')).getAllByRole('region', { name: '지금 계좌' })).toHaveLength(2),
    );
    expect(within(row('수진')).queryByRole('button', { name: '승인' })).toBeNull();
  });

  it('참여자가 먼저 취소했으면 요청이 사라진 뒤에도 그 줄에 까닭이 남는다', async () => {
    originals([detail({ member_id: BOB })]);
    const message = '이미 처리된 요청이에요.';
    vi.spyOn(api, 'removeAccountRequest').mockRejectedValue(
      new ApiError(409, 'ACCOUNT_REQUEST_CHANGED', message),
    );
    const before = roomWith([request({ member_id: BOB })]);
    const after = roomWith([], {}, 4);
    function Room() {
      const [view, setView] = useState(before);
      return sheet(
        sessionOf(view, {
          ...asHost,
          refresh: () => {
            setView(after);
            return Promise.resolve(after);
          },
        }),
      );
    }
    render(<Room />);
    click(inRow('수진', '거절'));
    click(inRow('수진', '거절하기'));
    await within(row('수진')).findByText(message);
    expect(inRow('수진', '거절')).toBeNull();
  });
});

it('겹친 시트가 함께 사라져도 뒤 화면의 스크롤이 풀린다', () => {
  const two = (
    <>
      <Sheet title="설정" onClose={() => {}}>
        가
      </Sheet>
      <Sheet title="요청" onClose={() => {}}>
        나
      </Sheet>
    </>
  );
  const { rerender } = render(two);
  expect(document.body.style.overflow).toBe('hidden');
  rerender(<p>방</p>);
  expect(document.body.style.overflow).toBe('');
});
