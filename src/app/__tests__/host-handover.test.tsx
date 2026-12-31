// @vitest-environment jsdom
/** 총무 넘기기: 역할과 총무 키를 함께 넘기고, 새 총무 링크를 전달하면 이 기기는 참여자가 된다. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { RoomKeys } from '../../lib/api';
import type { RoomView } from '../../lib/api-types';
import { createToken } from '../../lib/ids';
import { AMY, BOB, HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { HomePage } from '../pages/HomePage';
import { RoomPage } from '../pages/RoomPage';
import { api, handovers, rooms, storage } from '../services';
import { toasts } from '../toasts';

const CARD = '새 총무 링크를 전달해 주세요';
const copy = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  copy.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(navigator, { clipboard: { writeText: copy } }));
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
  storage.clear();
});

const handedTo = (view: RoomView, memberId: string): RoomView => ({
  ...view,
  room: { ...view.room, revision: view.room.revision + 1, version: view.room.version + 1 },
  members: view.members.map((item) => ({ ...item, is_host: item.member_id === memberId })),
});

const show = (path: string): void => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/room/:roomId" element={<RoomPage />} />
      </Routes>
    </MemoryRouter>,
  );
};

/** 총무 링크로 연 방의 설정. 서버는 키를 확인하고, 맞는 총무 키로만 총무를 바꾼다. */
async function openRoom(myMemberId?: string) {
  const base = sampleView();
  const roomId = createToken();
  let view: RoomView = { ...base, room: { ...base.room, room_id: roomId, is_locked: false } };
  const keys = { inviteKey: createToken(), hostKey: createToken() };
  let hostKey: string = keys.hostKey;
  rooms.remember({
    roomId,
    title: '제주',
    ...keys,
    ...(myMemberId !== undefined && { myMemberId }),
  });
  vi.spyOn(api, 'getRoom').mockImplementation((_id, using: RoomKeys) =>
    using.hostKey === hostKey || using.inviteKey === keys.inviteKey
      ? Promise.resolve(view)
      : Promise.reject(new ApiError(401, 'INVITE_KEY_INVALID', '초대 링크가 맞지 않아요.')),
  );
  const patch = vi.spyOn(api, 'patchRoom').mockImplementation((_id, using, _options, body) => {
    if (using.hostKey !== hostKey) {
      return Promise.reject(new ApiError(403, 'HOST_KEY_REQUIRED', '총무만 할 수 있어요.'));
    }
    if (body.new_host_key === hostKey) {
      return Promise.reject(new ApiError(400, 'INVALID_INPUT', '새 키가 필요합니다.'));
    }
    view = handedTo(view, body.host_member_id ?? '');
    hostKey = body.new_host_key ?? hostKey;
    return Promise.resolve({ revision: view.room.revision } as never);
  });
  show(`/room/${roomId}`);
  const openSettings = async (): Promise<void> => {
    fireEvent.click(await screen.findByRole('button', { name: '설정' }));
  };
  await openSettings();
  const nameOf = (id: string) => view.members.find((item) => item.member_id === id)?.name ?? '';
  const badges = (id: string) => {
    const row = within(screen.getByRole('dialog', { name: '설정' })).getByRole('listitem', {
      name: nameOf(id),
    });
    return ['총무', '나'].filter((text) => within(row).queryByText(text, { selector: 'span' }));
  };
  const handOver = (id: string, [button, confirm] = ['총무 넘기기', '넘기기']): void => {
    fireEvent.click(screen.getByRole('button', { name: `${nameOf(id)} 관리` }));
    fireEvent.click(screen.getByRole('button', { name: button }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: confirm }));
  };
  return { roomId, keys, patch, badges, handOver, openSettings, hostKey: () => hostKey };
}

const reopen = (path: string): void => {
  cleanup();
  show(path);
};

const homeBadge = async (): Promise<boolean> => {
  const link = await screen.findByRole('link', { name: /제주/ });
  return within(link).queryByText('총무') !== null;
};

it.each([
  ['고르지 않았으면', undefined],
  ['건너뛰었으면', ''],
])('내 이름을 %s 넘기기 전 총무로 정해 새 총무에게 나가 붙지 않는다', async (_label, mine) => {
  const { roomId, badges, handOver, openSettings } = await openRoom(mine);
  expect(badges(HOST)).toEqual(['총무', '나']);
  handOver(AMY);
  await screen.findByText(CARD);
  await openSettings();
  expect(badges(AMY)).toEqual(['총무']);
  expect(badges(HOST)).toEqual(['나']);
  // 다시 열어도 같다.
  expect(rooms.get(roomId)?.myMemberId).toBe(HOST);
});

it('이미 고른 이름은 바꾸지 않는다', async () => {
  const { roomId, badges, handOver, openSettings } = await openRoom(BOB);
  handOver(AMY);
  await screen.findByText(CARD);
  await openSettings();
  expect(badges(AMY)).toEqual(['총무']);
  expect(badges(BOB)).toEqual(['나']);
  expect(rooms.get(roomId)?.myMemberId).toBe(BOB);
});

it('넘기지 못하면 총무와 나가 그대로다', async () => {
  const { patch, badges, handOver } = await openRoom();
  patch.mockRejectedValue(new ApiError(0, 'NETWORK', '연결하지 못했어요.'));
  handOver(AMY);
  await screen.findByText('연결하지 못했어요.');
  expect(badges(HOST)).toEqual(['총무', '나']);
  expect(badges(AMY)).toEqual([]);
  expect(screen.queryByText(CARD)).toBeNull();
});

it('넘기면 새 총무 링크를 전달하는 카드가 뜨고, 전달했어요를 누르면 참여자가 된다', async () => {
  const { roomId, keys, patch, handOver, hostKey, openSettings } = await openRoom();
  handOver(AMY);
  await screen.findByText(CARD);
  // 설정 시트가 카드를 가리지 않는다.
  expect(screen.queryByRole('dialog', { name: '설정' })).toBeNull();
  expect(patch.mock.calls[0]?.[3]).toEqual({ host_member_id: AMY, new_host_key: hostKey() });
  expect(hostKey()).not.toBe(keys.hostKey);
  expect(rooms.get(roomId)?.hostKey).toBeUndefined();
  screen.getByText(
    /반드시 새 총무 개인에게만 보내 주세요\. 전달이 끝나면 ‘전달했어요’를 눌러 주세요\./,
  );

  // 새로고침해도 남고, 홈에서는 아직 총무다.
  reopen('/');
  expect(await homeBadge()).toBe(true);
  reopen(`/room/${roomId}`);
  await screen.findByText(CARD);
  fireEvent.click(screen.getByRole('button', { name: '새 총무 링크 복사' }));
  await screen.findByText('복사했어요.');
  expect(copy.mock.calls[0]?.[0]).toContain(
    `#/room/${roomId}?key=${keys.inviteKey}&host=${hostKey()}`,
  );

  fireEvent.click(screen.getByRole('button', { name: '전달했어요' }));
  await waitFor(() => expect(screen.queryByText(CARD)).toBeNull());
  expect(rooms.get(roomId)).toMatchObject({ myMemberId: HOST, inviteKey: keys.inviteKey });
  expect(rooms.get(roomId)?.hostKey).toBeUndefined();
  expect(handovers.get(roomId)).toBeUndefined();
  await openSettings();
  for (const name of ['방 설정 저장', '총무 링크 새로 만들기', '방 즉시 삭제', /관리$/]) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  reopen('/');
  expect(await homeBadge()).toBe(false);
});

it('복사하지 않고 전달했어요를 누르면 한 번 더 묻는다', async () => {
  const { roomId, handOver } = await openRoom();
  handOver(AMY);
  await screen.findByText(CARD);
  fireEvent.click(screen.getByRole('button', { name: '전달했어요' }));
  const ask = screen.getByRole('alertdialog');
  expect(ask.textContent).toContain('누르면 이 링크를 다시 볼 수 없어요.');
  fireEvent.click(within(ask).getByRole('button', { name: '취소' }));
  expect(handovers.get(roomId)).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '전달했어요' }));
  fireEvent.click(screen.getByRole('button', { name: '보냈어요' }));
  await waitFor(() => expect(handovers.get(roomId)).toBeUndefined());
});

it('응답을 잃으면 다시 열 때 카드가 이어진다', async () => {
  const { roomId, patch, handOver, hostKey } = await openRoom();
  const server = patch.getMockImplementation();
  patch.mockImplementationOnce(async (...args) => {
    await server?.(...args);
    throw new ApiError(0, 'NETWORK', '연결하지 못했어요.');
  });
  handOver(AMY);
  await screen.findByText('연결하지 못했어요.');
  reopen(`/room/${roomId}`);
  await screen.findByText(CARD);
  expect(handovers.get(roomId)).toEqual({ hostKey: hostKey() });
});

it('응답을 잃은 뒤 다른 사람에게 넘기려 하면, 이미 넘어간 총무의 카드로 바로 바뀐다', async () => {
  const { roomId, patch, handOver, hostKey } = await openRoom();
  const server = patch.getMockImplementation();
  patch.mockImplementationOnce(async (...args) => {
    await server?.(...args);
    throw new ApiError(0, 'NETWORK', '연결하지 못했어요.');
  });
  handOver(AMY);
  await screen.findByText('연결하지 못했어요.');
  fireEvent.click(screen.getByRole('button', { name: /닫기$/, expanded: true }));
  handOver(BOB);
  await screen.findByText(CARD);
  // 옛 키가 막혀 새 키로 다시 보냈고, 서버는 앞의 요청이 이미 그 키를 쓴다고 거절했다.
  expect(patch).toHaveBeenCalledTimes(3);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '설정' })).toBeNull());
  screen.getByText(/총무를 민수.*에게 넘겼어요/);
  expect(handovers.get(roomId)).toEqual({ hostKey: hostKey() });
  expect(rooms.get(roomId)?.hostKey).toBeUndefined();
});

it('새 키로 다시 보내다 연결이 끊기면 보던 화면에 남는다', async () => {
  const { roomId, patch, handOver } = await openRoom();
  patch
    .mockRejectedValueOnce(new ApiError(403, 'HOST_KEY_REQUIRED', '총무만 할 수 있어요.'))
    .mockRejectedValueOnce(new ApiError(0, 'NETWORK', '연결하지 못했어요.'));
  handOver(AMY);
  await screen.findByText('연결하지 못했어요.');
  screen.getByRole('dialog', { name: '설정' });
  expect(handovers.get(roomId)?.next).toBeDefined();
});

it('전달하기 전에는 내가 다시 맡을 수 있다. 앞서 만든 링크는 막힌다', async () => {
  const { roomId, handOver, hostKey, openSettings, badges } = await openRoom();
  handOver(AMY);
  await screen.findByText(CARD);
  const sent = hostKey();
  await openSettings();
  // 넘기는 중에는 총무 링크를 따로 바꾸거나 보관하지 않는다.
  expect(screen.queryByRole('button', { name: /^총무 링크/ })).toBeNull();
  handOver(HOST, ['내가 총무 맡기', '맡기']);
  await waitFor(() => expect(badges(HOST)).toEqual(['총무', '나']));
  expect(hostKey()).not.toBe(sent);
  expect(rooms.get(roomId)?.hostKey).toBe(hostKey());
  expect(handovers.get(roomId)).toBeUndefined();
  expect(screen.queryByText(CARD)).toBeNull();
});

describe('총무 넘기기 취소', () => {
  const CANCEL = '총무 넘기기 취소';
  const again = () => {
    fireEvent.click(screen.getByRole('button', { name: CANCEL }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: '내가 다시 총무 하기' }),
    );
  };
  afterEach(() => toasts.close());

  it('한 번 더 묻고, 확정하면 내가 다시 총무가 되며 보낸 링크는 막힌다', async () => {
    const { roomId, patch, handOver, hostKey } = await openRoom();
    handOver(AMY);
    await screen.findByText(CARD);
    const sent = hostKey();
    const button = screen.getByRole('button', { name: CANCEL });
    // 주 버튼과 겨루지 않게 테두리 없는 회색 글자로, 안내 바로 아래에 둔다.
    expect(button.className).toContain('text-sub');
    expect(button.className).not.toContain('border');
    expect(button.closest('.contents')?.previousElementSibling?.textContent).toContain(
      '총무 권한이 사라지고 참여자로 바뀌어요.',
    );

    fireEvent.click(button);
    const ask = screen.getByRole('alertdialog');
    expect(ask.querySelector('p')?.textContent).toBe(
      '총무 넘기기를 취소할까요? 이미 복사한 새 총무 링크는 쓸 수 없게 돼요.',
    );
    expect(
      within(ask)
        .getAllByRole('button')
        .map((item) => item.textContent),
    ).toEqual(['취소', '내가 다시 총무 하기']);
    fireEvent.click(within(ask).getByRole('button', { name: '취소' }));
    expect(patch).toHaveBeenCalledTimes(1);

    again();
    await waitFor(() => expect(screen.queryByText(CARD)).toBeNull());
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[1]?.[1].hostKey).toBe(sent);
    expect(patch.mock.calls[1]?.[3]).toEqual({ host_member_id: HOST, new_host_key: hostKey() });
    expect(hostKey()).not.toBe(sent);
    expect(rooms.get(roomId)?.hostKey).toBe(hostKey());
    expect(handovers.get(roomId)).toBeUndefined();
    expect(toasts.get()?.message).toBe('총무 넘기기를 취소했어요');
    // 다시 총무라 설정에서 총무만 하는 일을 할 수 있다.
    fireEvent.click(await screen.findByRole('button', { name: '설정' }));
    expect(screen.getByRole('button', { name: '총무 링크 새로 만들기' })).toBeTruthy();
  });

  it.each([401, 403])(
    '새 총무가 이미 링크를 바꿨으면(%d) 참여자 화면으로 새로 열고 알린다',
    async (status) => {
      const { roomId, keys, patch, handOver } = await openRoom();
      handOver(AMY);
      await screen.findByText(CARD);
      const denied = new ApiError(status, 'HOST_KEY_REQUIRED', '총무만 할 수 있어요.');
      patch.mockRejectedValue(denied);
      const load = vi.mocked(api.getRoom);
      const server = load.getMockImplementation();
      load.mockImplementation((id, using) =>
        using.hostKey === undefined ? server!(id, using) : Promise.reject(denied),
      );
      again();
      await waitFor(() => expect(screen.queryByText(CARD)).toBeNull());
      expect(toasts.get()?.message).toContain('취소하지 못했어요. 최신 상태를 불러왔어요.');
      expect(await screen.findByRole('tablist')).toBeTruthy();
      expect(handovers.get(roomId)).toBeUndefined();
      expect(rooms.get(roomId)?.hostKey).toBeUndefined();
      expect(rooms.get(roomId)?.inviteKey).toBe(keys.inviteKey);
    },
  );

  it('응답을 잃어도 카드에 남고, 다시 누르면 같은 요청으로 이어서 끝낸다', async () => {
    const { roomId, patch, handOver } = await openRoom();
    handOver(AMY);
    await screen.findByText(CARD);
    patch.mockRejectedValueOnce(new ApiError(0, 'NETWORK', '연결하지 못했어요.'));
    again();
    await screen.findByText('연결하지 못했어요.');
    expect(screen.getByText(CARD)).toBeTruthy();
    again();
    await waitFor(() => expect(screen.queryByText(CARD)).toBeNull());
    const [, first, second] = patch.mock.calls;
    expect(second?.[2]).toEqual(first?.[2]);
    expect(second?.[3]).toEqual(first?.[3]);
    expect(rooms.get(roomId)?.hostKey).toBeDefined();
  });

  it('다른 사람이 방을 먼저 바꿨으면(409) 카드를 두고 최신 버전으로 다시 할 수 있다', async () => {
    const { patch, handOver } = await openRoom();
    handOver(AMY);
    await screen.findByText(CARD);
    patch.mockRejectedValueOnce(new ApiError(409, 'VERSION_CONFLICT', '버전'));
    const loads = vi.mocked(api.getRoom).mock.calls.length;
    again();
    await screen.findByText(/다른 사람이 먼저 바꿨어요/);
    expect(screen.getByText(CARD)).toBeTruthy();
    expect(vi.mocked(api.getRoom).mock.calls.length).toBeGreaterThan(loads);
    again();
    await waitFor(() => expect(screen.queryByText(CARD)).toBeNull());
  });

  it.each([
    ['없으면', undefined],
    ['이미 총무면', HOST],
    ['방에 없는 사람이면', createToken()],
  ])("이 기기의 '나'가 %s 취소 버튼을 내지 않는다", async (_, mine) => {
    const { roomId, keys } = await openRoom(mine);
    cleanup();
    handovers.put(roomId, { hostKey: keys.hostKey });
    show(`/room/${roomId}`);
    await screen.findByText(CARD);
    expect(screen.getByRole('button', { name: '전달했어요' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: CANCEL })).toBeNull();
  });
});
