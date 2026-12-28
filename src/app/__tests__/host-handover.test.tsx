// @vitest-environment jsdom
/** 총무 넘기기: 정산의 총무 역할만 옮기고, '나'는 넘기기 전 사람에 남는다. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { RoomView } from '../../lib/api-types';
import { createToken } from '../../lib/ids';
import { AMY, BOB, HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { RoomPage } from '../pages/RoomPage';
import { api, rooms, storage } from '../services';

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

/** 총무 링크로 연 방의 설정. */
async function openRoom(myMemberId?: string) {
  const base = sampleView();
  const roomId = createToken();
  let view: RoomView = { ...base, room: { ...base.room, room_id: roomId, is_locked: false } };
  const keys = { inviteKey: createToken(), hostKey: createToken() };
  rooms.remember({
    roomId,
    title: '제주',
    ...keys,
    ...(myMemberId !== undefined && { myMemberId }),
  });
  vi.spyOn(api, 'getRoom').mockImplementation(() => Promise.resolve(view));
  const patch = vi.spyOn(api, 'patchRoom').mockImplementation((_id, _keys, _options, body) => {
    view = handedTo(view, body.host_member_id ?? '');
    return Promise.resolve({ revision: view.room.revision } as never);
  });
  render(
    <MemoryRouter initialEntries={[`/room/${roomId}`]}>
      <Routes>
        <Route path="/room/:roomId" element={<RoomPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '설정' }));
  const nameOf = (id: string) => view.members.find((item) => item.member_id === id)?.name ?? '';
  const badges = (id: string) => {
    const row = within(screen.getByRole('dialog', { name: '설정' })).getByRole('listitem', {
      name: nameOf(id),
    });
    return ['총무', '나'].filter((text) => within(row).queryByText(text, { selector: 'span' }));
  };
  const handOver = (id: string): string => {
    fireEvent.click(screen.getByRole('button', { name: `${nameOf(id)} 관리` }));
    fireEvent.click(screen.getByRole('button', { name: '총무 넘기기' }));
    const ask = screen.getByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('button', { name: '넘기기' }));
    return ask.textContent ?? '';
  };
  return { roomId, keys, patch, badges, handOver };
}

it.each([
  ['고르지 않았으면', undefined],
  ['건너뛰었으면', ''],
])('내 이름을 %s 넘기기 전 총무로 정해 새 총무에게 나가 붙지 않는다', async (_label, mine) => {
  const { roomId, keys, badges, handOver } = await openRoom(mine);
  expect(badges(HOST)).toEqual(['총무', '나']);
  const question = handOver(AMY);
  expect(question).toContain('정산의 총무 역할만 옮기고, 총무 링크 권한은 그대로 유지돼요.');
  expect(question).toContain('권한까지 넘기려면 총무 링크를 새로 만들어 전해 주세요.');
  await waitFor(() => expect(badges(AMY)).toEqual(['총무']));
  expect(badges(HOST)).toEqual(['나']);
  // 다시 열어도 같고, 총무 링크 권한도 그대로다.
  expect(rooms.get(roomId)).toMatchObject({ myMemberId: HOST, ...keys });
});

it('이미 고른 이름은 바꾸지 않는다', async () => {
  const { roomId, badges, handOver } = await openRoom(BOB);
  handOver(AMY);
  await waitFor(() => expect(badges(AMY)).toEqual(['총무']));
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
});
