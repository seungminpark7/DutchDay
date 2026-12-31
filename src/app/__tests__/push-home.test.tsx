// @vitest-environment jsdom
/** 홈의 알림 버튼·일괄 모달과 방 목록의 벨. 브라우저의 푸시 기능은 가짜로 바꾼다. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { RoomView, WriteResult } from '../../lib/api-types';
import { sampleView } from '../../lib/__tests__/view-fixture';
import { createToken } from '../../lib/ids';
import { HomePage } from '../pages/HomePage';
import { CHECK_TTL_MS, PUSH_BLOCKED } from '../push';
import { account, api, push, rooms, storage } from '../services';
import { toasts } from '../toasts';
import {
  fake,
  OTHER_KEY,
  PUBLIC_KEY,
  pushManager,
  removeBrowser,
  resetBrowser,
  support,
} from './push-fakes';

const DONE: WriteResult = {
  op_id: 'op',
  replayed: false,
  entity_id: 'id',
  entity_version: 1,
  room_version: 1,
  revision: 4,
};

/** 방마다 서버가 어떻게 답할지. */
type Answer = 'ready' | 'off' | 'denied' | 'offline' | 'rotated';
const answers = new Map<string, Answer>();

beforeEach(() => {
  resetBrowser();
  answers.clear();
  vi.spyOn(api, 'getRoom').mockImplementation((roomId) => {
    const answer = answers.get(roomId) ?? 'ready';
    if (answer === 'denied') return Promise.reject(new ApiError(403, 'HOST_KEY_REQUIRED', 'x'));
    if (answer === 'offline') return Promise.reject(new ApiError(0, 'NETWORK', 'x'));
    const view: RoomView = {
      ...sampleView(),
      ...(answer !== 'off' && {
        push: { enabled: true, public_key: answer === 'rotated' ? OTHER_KEY : PUBLIC_KEY },
      }),
    };
    return Promise.resolve(view);
  });
  vi.spyOn(api, 'putPushSubscription').mockResolvedValue(DONE);
  vi.spyOn(api, 'deletePushSubscription').mockResolvedValue(DONE);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  removeBrowser();
  storage.clear();
  toasts.close();
});

/** 최근 목록의 방. 총무 키가 없으면 참여한 방이다. */
function addRoom(title: string, { host = true } = {}) {
  const roomId = createToken();
  const hostKey = createToken();
  rooms.remember({
    roomId,
    title,
    inviteKey: createToken(),
    ...(host && { hostKey }),
  });
  return { roomId, keys: { hostKey } };
}

/** 방 안에서 켠 것과 같다. */
async function turnOn(room: ReturnType<typeof addRoom>): Promise<void> {
  fake.permission = 'granted';
  const subscription = await push.subscribe(PUBLIC_KEY);
  if (typeof subscription === 'string') throw new Error(subscription);
  await push.turnOn(room, subscription);
}

const open = () => {
  cleanup();
  return render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/room/:roomId" element={<p>방 화면</p>} />
      </Routes>
    </MemoryRouter>,
  );
};
const entry = () => screen.queryByRole('button', { name: /^알림 설정/ });
const bell = (title: string) =>
  screen.queryByRole<HTMLButtonElement>('button', { name: `${title} 알림` });
const findBell = (title: string) =>
  screen.findByRole<HTMLButtonElement>('button', { name: `${title} 알림` });
const pressed = (title: string) => bell(title)?.getAttribute('aria-pressed');
const openSheet = () => {
  const button = entry();
  if (!button) throw new Error('entry');
  fireEvent.click(button);
  return screen.getByRole('dialog', { name: '알림 설정' });
};
const inSheet = (sheet: HTMLElement, name: string) =>
  within(sheet).queryByRole<HTMLButtonElement>('button', { name });
const press = (sheet: HTMLElement, name: string) =>
  fireEvent.click(within(sheet).getByRole('button', { name }));
/** nth 번째 요청부터는 release 할 때까지 답하지 않는다. */
function holdFrom(
  request: { mockImplementation: (fn: () => Promise<WriteResult>) => unknown },
  nth: number,
) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  request.mockImplementation(async () => {
    calls += 1;
    if (calls >= nth) await gate;
    return DONE;
  });
  return { release };
}
/** 켜거나 끄기가 끝난 벨의 수. */
const flipped = (on: boolean) =>
  document.querySelectorAll(`button[aria-label$=" 알림"][aria-pressed="${on}"]`).length;
const lookups = (roomId: string) =>
  vi.mocked(api.getRoom).mock.calls.filter(([id]) => id === roomId).length;

describe('헤더 버튼', () => {
  it('총무인 방이 없으면 그리지 않고 아무것도 조회하지 않는다', () => {
    support();
    addRoom('남의 방', { host: false });
    open();
    expect(entry()).toBeNull();
    expect(bell('남의 방')).toBeNull();
    expect(api.getRoom).not.toHaveBeenCalled();
  });

  it.each([
    ['미지원', () => {}],
    ['미설정', () => support()],
    [
      '차단됨',
      () => {
        support();
        fake.permission = 'denied';
      },
    ],
    [
      '꺼짐',
      () => {
        support();
        fake.permission = 'granted';
      },
    ],
  ])('%s: 벨은 꺼진 채로 남긴다', async (word, prepare) => {
    prepare();
    addRoom('제주 여행');
    open();
    await findBell('제주 여행');
    expect(entry()?.textContent).toBe(word);
    expect(entry()?.getAttribute('aria-label')).toBe(`알림 설정, ${word}`);
    expect(pressed('제주 여행')).not.toBe('true');
  });
});

describe('방 카드의 벨', () => {
  it('한 번 눌러 켜고 끄며, 방으로 들어가지 않는다. 총무 키만 보내 확인한다', async () => {
    support();
    const room = addRoom('제주 여행');
    addRoom('남의 방', { host: false });
    open();
    await findBell('제주 여행');
    expect(bell('남의 방')).toBeNull();
    expect(pressed('제주 여행')).toBe('false');
    expect(api.getRoom).toHaveBeenCalledExactlyOnceWith(room.roomId, room.keys);
    // 벨은 지우기 버튼 바로 앞에 있다.
    expect(bell('제주 여행')?.nextElementSibling?.getAttribute('aria-label')).toBe(
      '제주 여행 목록에서 지우기',
    );

    fireEvent.click(bell('제주 여행')!);
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    expect(api.putPushSubscription).toHaveBeenCalledExactlyOnceWith(
      room.roomId,
      room.keys,
      expect.any(String),
      expect.objectContaining({ endpoint: 'https://push.example.com/1' }),
    );
    expect(toasts.get()?.message).toBe('알림을 켰어요.');
    expect(entry()?.textContent).toBe('켜짐');

    fireEvent.click(bell('제주 여행')!);
    await waitFor(() => expect(pressed('제주 여행')).toBe('false'));
    expect(api.deletePushSubscription).toHaveBeenCalledTimes(1);
    expect(toasts.get()?.message).toBe('알림을 껐어요.');
    expect(fake.browser).toBeNull();
    expect(screen.queryByText('방 화면')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('방을 지우면 알림을 끄고, 되돌리면 켜져 있던 알림도 다시 켠다', async () => {
    support();
    const room = addRoom('제주 여행');
    await turnOn(room);
    open();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: '제주 여행 목록에서 지우기' }));
    fireEvent.click(screen.getByRole('button', { name: '목록에서 지우기' }));
    expect(bell('제주 여행')).toBeNull();
    await waitFor(() => expect(api.deletePushSubscription).toHaveBeenCalledTimes(1));
    toasts.get()?.action?.run();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    expect(api.putPushSubscription).toHaveBeenCalledTimes(2);
  });

  it('처리하는 동안에는 모든 벨을 잠근다. 화면을 다시 열어도 겹쳐 보내지 않는다', async () => {
    support();
    addRoom('제주 여행');
    addRoom('동창회');
    let finish: (result: WriteResult) => void = () => {};
    vi.mocked(api.putPushSubscription).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    open();
    await findBell('제주 여행');
    await findBell('동창회');
    fireEvent.click(bell('제주 여행')!);
    await waitFor(() => expect(api.putPushSubscription).toHaveBeenCalled());
    expect(bell('제주 여행')?.disabled).toBe(true);
    expect(bell('제주 여행')?.getAttribute('aria-busy')).toBe('true');
    expect(bell('동창회')?.disabled).toBe(true);

    open();
    await findBell('동창회');
    expect(bell('동창회')?.disabled).toBe(true);
    expect(await push.setRooms([addRoom('셋째')], false)).toBeNull();
    finish(DONE);
    await waitFor(() => expect(bell('동창회')?.disabled).toBe(false));
    expect(api.putPushSubscription).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Answer]>([
    ['서버가 알림을 끔', 'off'],
    ['총무 링크가 바뀜', 'denied'],
  ])('%s: 켠 적이 있어도 벨을 그리지 않는다', async (_, answer) => {
    support();
    const room = addRoom('제주 여행');
    addRoom('동창회');
    await turnOn(room);
    answers.set(room.roomId, answer);
    open();
    await findBell('동창회');
    expect(bell('제주 여행')).toBeNull();
    // 서버의 응답은 이 기기에 적지 않는다.
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(PUBLIC_KEY);
  });

  it('서버의 키가 바뀌었으면 꺼진 벨로 보인다', async () => {
    support();
    const room = addRoom('제주 여행');
    await turnOn(room);
    answers.set(room.roomId, 'rotated');
    open();
    await findBell('제주 여행');
    expect(pressed('제주 여행')).toBe('false');
  });

  it('확인하지 못하면 켜 둔 방만 그리고, 권한을 거두면 돌아올 때 꺼진 벨이 된다', async () => {
    support();
    const on = addRoom('제주 여행');
    const never = addRoom('동창회');
    await turnOn(on);
    answers.set(on.roomId, 'offline');
    answers.set(never.roomId, 'offline');
    open();
    await findBell('제주 여행');
    expect(pressed('제주 여행')).toBe('true');
    expect(bell('동창회')).toBeNull();
    fake.permission = 'denied';
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(bell('제주 여행')).toBeNull());
    expect(entry()?.textContent).toBe('차단됨');
  });

  it('서버가 거절하면 까닭을 알리고 방을 다시 확인한다', async () => {
    support();
    const room = addRoom('제주 여행');
    vi.mocked(api.putPushSubscription).mockImplementationOnce(() => {
      answers.set(room.roomId, 'off');
      return Promise.reject(new ApiError(503, 'PUSH_DISABLED', '지금은 쓸 수 없어요.'));
    });
    open();
    await findBell('제주 여행');
    fireEvent.click(bell('제주 여행')!);
    await waitFor(() => expect(bell('제주 여행')).toBeNull());
    expect(toasts.get()?.message).toBe('지금은 쓸 수 없어요.');
    expect(lookups(room.roomId)).toBe(2);
  });

  it('차단했거나 지원하지 않으면 누를 때 해결 방법을 연다', async () => {
    addRoom('제주 여행');
    support();
    fake.permission = 'denied';
    open();
    fireEvent.click(await findBell('제주 여행'));
    let sheet = screen.getByRole('dialog', { name: '알림 설정' });
    expect(sheet.textContent).toContain(PUSH_BLOCKED);
    expect(inSheet(sheet, '전체 켜기')).toBeNull();

    vi.unstubAllGlobals();
    removeBrowser();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone)');
    open();
    fireEvent.click(await findBell('제주 여행'));
    sheet = screen.getByRole('dialog', { name: '알림 설정' });
    expect(sheet.textContent).toContain('홈 화면에 추가한 앱으로 열어야');
    expect(api.putPushSubscription).not.toHaveBeenCalled();
  });

  it('허용 창에서 차단하면 바로 해결 방법을 연다', async () => {
    support();
    fake.answer = 'denied';
    addRoom('제주 여행');
    open();
    fireEvent.click(await findBell('제주 여행'));
    const sheet = await screen.findByRole('dialog', { name: '알림 설정' });
    expect(sheet.textContent).toContain(PUSH_BLOCKED);
    expect(api.putPushSubscription).not.toHaveBeenCalled();
  });
});

describe('최근 정산 방의 전체 켜기·끄기', () => {
  const bulk = () =>
    screen.queryByRole<HTMLButtonElement>('button', {
      name: /^전체 (켜기|끄기), 총무인 방의 알림$/,
    });
  const dialog = () => screen.queryByRole('dialog', { name: '알림 설정' });

  it('총무인 방이 없으면 없고, 하나라도 있으면 있다', async () => {
    support();
    addRoom('남의 방', { host: false });
    addRoom('다른 방', { host: false });
    open();
    expect(bulk()).toBeNull();
    expect(screen.getByRole('button', { name: '전체 삭제' })).toBeTruthy();
    addRoom('제주 여행');
    open();
    await findBell('제주 여행');
    expect(bulk()?.textContent).toBe('전체 켜기');
  });

  it('모두 꺼져 있으면 모두 켜고, 하나라도 켜져 있으면 켜진 방만 끈다', async () => {
    support();
    fake.permission = 'granted';
    addRoom('제주 여행');
    addRoom('동창회');
    addRoom('남의 방', { host: false });
    const put = vi.mocked(api.putPushSubscription);
    const { release } = holdFrom(put, 2);
    open();
    await findBell('제주 여행');
    await findBell('동창회');
    fireEvent.click(bulk()!);
    // 첫 방만 켜진 중간에도 말이 뒤집히지 않고, 다시 누를 수 없다.
    await waitFor(() => expect(flipped(true)).toBe(1));
    expect(bulk()?.textContent).toBe('전체 켜기');
    expect(bulk()?.disabled).toBe(true);
    release();
    await waitFor(() => expect(flipped(true)).toBe(2));
    await waitFor(() => expect(bulk()?.textContent).toBe('전체 끄기'));
    expect(put).toHaveBeenCalledTimes(2);
    expect(toasts.get()?.message).toBe('전체 방 알림을 켰어요.');
    expect(entry()?.textContent).toBe('켜짐');

    fireEvent.click(bell('제주 여행')!);
    await waitFor(() => expect(pressed('제주 여행')).toBe('false'));
    expect(bulk()?.textContent).toBe('전체 끄기');
    await waitFor(() => expect(bulk()?.disabled).toBe(false));
    fireEvent.click(bulk()!);
    await waitFor(() => expect(bulk()?.textContent).toBe('전체 켜기'));
    expect(flipped(true)).toBe(0);
    expect(api.deletePushSubscription).toHaveBeenCalledTimes(2);
    expect(toasts.get()?.message).toBe('전체 방 알림을 껐어요.');
    expect(dialog()).toBeNull();
  });

  it.each<[string, NotificationPermission, string]>([
    ['미설정', 'default', '전체 방 알림을 켤까요?'],
    ['차단', 'denied', PUSH_BLOCKED],
  ])('기기 알림이 %s 상태면 알림 설정 시트를 연다', async (_, permission, text) => {
    support();
    fake.permission = permission;
    addRoom('제주 여행');
    open();
    await findBell('제주 여행');
    fireEvent.click(bulk()!);
    expect(dialog()?.textContent).toContain(text);
    expect(api.putPushSubscription).not.toHaveBeenCalled();
  });

  it('확인하지 못한 방이 있으면 켜지 않고 시트에서 알린다', async () => {
    support();
    fake.permission = 'granted';
    addRoom('제주 여행');
    answers.set(addRoom('동창회').roomId, 'offline');
    open();
    await findBell('제주 여행');
    fireEvent.click(bulk()!);
    await within(dialog()!).findByText('확인하지 못한 방이 있어요. 연결을 확인해 주세요.');
    expect(api.putPushSubscription).not.toHaveBeenCalled();
  });

  it('일부가 실패하면 남은 수와 까닭을 알린다', async () => {
    support();
    fake.permission = 'granted';
    addRoom('제주 여행');
    addRoom('동창회');
    vi.mocked(api.putPushSubscription).mockRejectedValueOnce(
      new ApiError(409, 'PUSH_SUBSCRIPTION_LIMIT', '기기 5대까지'),
    );
    open();
    await findBell('제주 여행');
    await findBell('동창회');
    fireEvent.click(bulk()!);
    await waitFor(() =>
      expect(toasts.get()?.message).toBe('1개 방은 바꾸지 못했어요. 기기 5대까지'),
    );
  });

  it('전체 삭제는 켜 둔 알림을 끄고, 되돌리면 켜져 있던 방만 다시 켠다', async () => {
    support();
    const on = addRoom('제주 여행');
    addRoom('동창회');
    await turnOn(on);
    vi.mocked(api.putPushSubscription).mockClear();
    open();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    fireEvent.click(screen.getByRole('button', { name: '전체 삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
    expect(rooms.list()).toEqual([]);
    await waitFor(() => expect(fake.browser).toBeNull());
    expect(api.deletePushSubscription).toHaveBeenCalledTimes(1);
    toasts.get()?.action?.run();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    expect(pressed('동창회')).toBe('false');
    expect(api.putPushSubscription).toHaveBeenCalledTimes(1);
  });
});

describe('지운 방을 되돌릴 때의 알림', () => {
  const removeOne = (title: string) => {
    fireEvent.click(screen.getByRole('button', { name: `${title} 목록에서 지우기` }));
    fireEvent.click(screen.getByRole('button', { name: '목록에서 지우기' }));
  };
  const removeEvery = () => {
    fireEvent.click(screen.getByRole('button', { name: '전체 삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '모두 지우기' }));
  };
  /** 알림을 켠 '제주 여행'과 끈 '동창회'를 두고 홈을 연다. */
  const start = async () => {
    support();
    const on = addRoom('제주 여행');
    addRoom('동창회');
    await turnOn(on);
    vi.mocked(api.putPushSubscription).mockClear();
    return on;
  };
  const undo = () => toasts.get()?.action?.run();
  const FAILED = '방은 되돌렸지만 알림을 다시 켜지 못했어요.';

  it.each([
    ['전체 삭제', removeEvery],
    ['한 개 지우기', () => removeOne('제주 여행')],
  ])('%s: 벨을 그리기 전에 지워도 켜져 있던 방을 다시 켠다', async (_, remove) => {
    const on = await start();
    open();
    expect(bell('제주 여행')).toBeNull();
    remove();
    await waitFor(() => expect(fake.browser).toBeNull());
    undo();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    await waitFor(() => expect(pressed('동창회')).toBe('false'));
    expect(vi.mocked(api.putPushSubscription).mock.calls.map(([id]) => id)).toEqual([on.roomId]);
    expect(toasts.get()?.message).toContain('되돌렸어요.');
  });

  it('표시만 남고 이 브라우저의 구독이 없던 방은 켜려 하지 않는다', async () => {
    await start();
    fake.browser = null;
    open();
    removeEvery();
    undo();
    await waitFor(() => expect(pressed('제주 여행')).toBe('false'));
    expect(api.putPushSubscription).not.toHaveBeenCalled();
    expect(toasts.get()?.message).toBe('방 2개를 최근 정산 방으로 되돌렸어요.');
  });

  it.each([
    ['연결이 없으면', new ApiError(0, 'NETWORK', '연결을 확인해 주세요.')],
    ['요청이 많으면', new ApiError(429, 'RATE_LIMITED', '잠시 뒤에 다시 해 주세요.')],
  ])('%s 방은 되돌리고 알림을 켜지 못했다고 알린다', async (_, error) => {
    await start();
    open();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    removeEvery();
    vi.mocked(api.putPushSubscription).mockRejectedValue(error);
    undo();
    await waitFor(() => expect(toasts.get()?.message).toBe(`${FAILED} ${error.message}`));
    expect(rooms.list()).toHaveLength(2);
  });

  it('허용을 다시 받지 못하거나 다른 작업이 먼저면(null) 그것도 알린다', async () => {
    await start();
    open();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    removeOne('제주 여행');
    fake.answer = 'denied';
    undo();
    await waitFor(() => expect(toasts.get()?.message).toBe(`${FAILED} ${PUSH_BLOCKED}`));

    fake.permission = 'granted';
    fake.answer = 'granted';
    await turnOn({ roomId: rooms.list()[0]!.roomId, keys: { hostKey: rooms.list()[0]!.hostKey! } });
    open();
    await waitFor(() => expect(flipped(true)).toBe(1));
    removeEvery();
    vi.spyOn(push, 'setRooms').mockResolvedValue(null);
    undo();
    await waitFor(() => expect(toasts.get()?.message).toBe(FAILED));
  });

  it('일부만 켜지 못하면 그 수를 알린다', async () => {
    await start();
    await turnOn(addRoom('등산'));
    open();
    await waitFor(() => expect(flipped(true)).toBe(2));
    removeEvery();
    vi.mocked(api.putPushSubscription).mockRejectedValueOnce(
      new ApiError(409, 'X', '기기 5대까지'),
    );
    undo();
    await waitFor(() =>
      expect(toasts.get()?.message).toBe(
        '방은 되돌렸지만 1개 방의 알림을 다시 켜지 못했어요. 기기 5대까지',
      ),
    );
  });

  it('되돌리지 못한 방의 알림은 켜지 않는다', async () => {
    const on = await start();
    open();
    await waitFor(() => expect(pressed('제주 여행')).toBe('true'));
    removeOne('제주 여행');
    const { action } = toasts.get()!;
    account.purgeRemoved(on.roomId);
    action?.run();
    expect(toasts.get()?.message).toBe('보관함에 없는 방이에요.');
    await waitFor(() => expect(fake.browser).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.putPushSubscription).not.toHaveBeenCalled();
    expect(toasts.get()?.message).toBe('보관함에 없는 방이에요.');
  });

  it.each([
    ['한 개 지우기', '동창회 목록에서 지우기', '목록에서 지우기'],
    ['전체 삭제', '전체 삭제', '모두 지우기'],
  ])('%s: 알림을 켜는 동안에는 지울 수 없다', async (_, opener, label) => {
    support();
    fake.permission = 'granted';
    addRoom('제주 여행');
    addRoom('동창회');
    const { release } = holdFrom(vi.mocked(api.putPushSubscription), 1);
    open();
    fireEvent.click(await findBell('제주 여행'));
    await waitFor(() => expect(api.putPushSubscription).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: opener }));
    const confirm = () => screen.getByRole<HTMLButtonElement>('button', { name: label });
    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    expect(rooms.list()).toHaveLength(2);
    release();
    await waitFor(() => expect(confirm().disabled).toBe(false));
  });
});

describe('일괄 모달', () => {
  it('모두 꺼져 있으면 전체 켜기만, 모두 켜지면 전체 끄기만 있다', async () => {
    support();
    addRoom('제주 여행');
    addRoom('동창회');
    addRoom('남의 방', { host: false });
    open();
    await findBell('동창회');
    let sheet = openSheet();
    expect(sheet.textContent).toContain('전체 방 알림을 켤까요?');
    expect(within(sheet).queryByRole('switch')).toBeNull();
    expect(inSheet(sheet, '전체 끄기')).toBeNull();
    press(sheet, '전체 켜기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.putPushSubscription).toHaveBeenCalledTimes(2);
    // 서버의 공개키가 하나라 구독도 하나다.
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(pressed('동창회')).toBe('true'));
    expect(pressed('제주 여행')).toBe('true');
    expect(toasts.get()?.message).toBe('전체 방 알림을 켰어요.');

    sheet = openSheet();
    expect(sheet.textContent).toContain('전체 방 알림을 끌까요?');
    expect(inSheet(sheet, '전체 켜기')).toBeNull();
    press(sheet, '전체 끄기');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.deletePushSubscription).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(pressed('동창회')).toBe('false'));
    expect(fake.browser).toBeNull();
  });

  it('섞여 있으면 둘 다 있고, 전체 켜기는 꺼진 방만 순서대로 보낸다', async () => {
    support();
    const on = addRoom('제주 여행');
    addRoom('동창회');
    addRoom('등산');
    await turnOn(on);
    vi.mocked(api.putPushSubscription).mockClear();
    let running = 0;
    let most = 0;
    vi.mocked(api.putPushSubscription).mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return DONE;
    });
    open();
    await findBell('등산');
    await findBell('제주 여행');
    const sheet = openSheet();
    await waitFor(() => expect(sheet.textContent).toContain('3개 방 중 1개 방의 알림이'));
    expect(inSheet(sheet, '전체 끄기')).not.toBeNull();
    press(sheet, '전체 켜기');
    // 하는 동안에는 다시 누를 수 없고, 누른 쪽의 버튼만 남는다.
    await waitFor(() => expect(inSheet(sheet, '전체 켜기')?.disabled).toBe(true));
    expect(inSheet(sheet, '전체 끄기')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.putPushSubscription).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });

  it.each([
    { name: '전체 켜기', other: '전체 끄기', title: '켤까요?', doing: '켜는 중…', on: true },
    { name: '전체 끄기', other: '전체 켜기', title: '끌까요?', doing: '끄는 중…', on: false },
  ])(
    '$name: 첫 방만 끝난 중간에도 부분 개수나 반대편 버튼이 나오지 않는다',
    async ({ name, other, title, doing, on }) => {
      support();
      const added = [addRoom('제주 여행'), addRoom('동창회'), addRoom('등산')];
      if (!on) for (const room of added) await turnOn(room);
      const request = on
        ? vi.mocked(api.putPushSubscription)
        : vi.mocked(api.deletePushSubscription);
      request.mockClear();
      const { release } = holdFrom(request, 2);
      open();
      for (const room of ['제주 여행', '동창회', '등산']) await findBell(room);
      const sheet = openSheet();
      press(sheet, name);
      // 첫 방의 벨이 바뀌고 둘째 방의 요청이 가고 있는 때다.
      await waitFor(() => expect(flipped(on)).toBe(1));
      expect(request).toHaveBeenCalledTimes(2);
      expect(sheet.textContent).toContain(`전체 방 알림을 ${title}`);
      expect(sheet.textContent).not.toContain('개 방 중');
      expect(inSheet(sheet, name)?.disabled).toBe(true);
      expect(inSheet(sheet, other)).toBeNull();
      expect(within(sheet).getByRole('status').textContent).toBe(`전체 방 알림을 ${doing}`);
      release();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(request).toHaveBeenCalledTimes(3);
    },
  );

  it('벨을 누른 직후에 연 시트는 끝날 때까지 그대로이고, 끝나면 최신 개수가 된다', async () => {
    support();
    addRoom('제주 여행');
    addRoom('동창회');
    await turnOn(addRoom('등산'));
    const request = vi.mocked(api.putPushSubscription);
    request.mockClear();
    const { release } = holdFrom(request, 1);
    open();
    await findBell('제주 여행');
    await waitFor(() => expect(entry()?.textContent).toBe('켜짐'));
    fireEvent.click(bell('제주 여행')!);
    await waitFor(() => expect(request).toHaveBeenCalled());
    const sheet = openSheet();
    expect(sheet.textContent).toContain('3개 방 중 1개 방의 알림이');
    expect(within(sheet).getByRole('status').textContent).toBe('바꾸는 중…');
    expect(inSheet(sheet, '전체 켜기')?.disabled).toBe(true);
    expect(inSheet(sheet, '전체 끄기')?.disabled).toBe(true);
    release();
    await waitFor(() => expect(sheet.textContent).toContain('3개 방 중 2개 방의 알림이'));
    expect(within(sheet).queryByRole('status')).toBeNull();
    expect(inSheet(sheet, '전체 끄기')?.disabled).toBe(false);
  });

  it('일부가 실패하면 남은 수와 까닭을 알리고, 요청이 너무 많으면 멈춘다', async () => {
    support();
    addRoom('제주 여행');
    addRoom('동창회');
    addRoom('등산');
    vi.mocked(api.putPushSubscription).mockRejectedValueOnce(
      new ApiError(409, 'PUSH_SUBSCRIPTION_LIMIT', '기기 5대까지'),
    );
    open();
    await findBell('제주 여행');
    await findBell('등산');
    const sheet = openSheet();
    press(sheet, '전체 켜기');
    await within(sheet).findByText('1개 방은 바꾸지 못했어요. 기기 5대까지');
    await within(sheet).findByText('3개 방 중 2개 방의 알림이 켜져 있어요.');
    expect(api.putPushSubscription).toHaveBeenCalledTimes(3);

    vi.mocked(api.putPushSubscription).mockClear();
    vi.mocked(api.deletePushSubscription).mockRejectedValue(
      new ApiError(429, 'RATE_LIMITED', '잠시 뒤에 다시 해 주세요.'),
    );
    await waitFor(() => expect(inSheet(sheet, '전체 끄기')?.disabled).toBe(false));
    press(sheet, '전체 끄기');
    await within(sheet).findByText('잠시 뒤에 다시 해 주세요.');
    expect(api.deletePushSubscription).toHaveBeenCalledTimes(1);
  });

  it('서버가 알림을 보낼 수 없으면 버튼 없이 알린다', async () => {
    support();
    const room = addRoom('제주 여행');
    answers.set(room.roomId, 'off');
    open();
    const sheet = openSheet();
    await within(sheet).findByText('지금은 서버에서 알림을 쓸 수 없어요.');
    expect(inSheet(sheet, '전체 켜기')).toBeNull();
    expect(bell('제주 여행')).toBeNull();
  });

  it('확인하지 못한 방은 다시 확인할 수 있다', async () => {
    support();
    const room = addRoom('제주 여행');
    answers.set(room.roomId, 'offline');
    open();
    const sheet = openSheet();
    await within(sheet).findByText('확인하지 못한 방이 있어요. 연결을 확인해 주세요.');
    answers.set(room.roomId, 'ready');
    press(sheet, '다시 확인');
    await within(sheet).findByRole('button', { name: '전체 켜기' });
  });
});

describe('서버 확인의 캐시', () => {
  const room = () => ({ roomId: createToken(), keys: { hostKey: createToken() } });
  const clock = () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    return (ms: number) => (now += ms);
  };

  it('동시에 물으면 요청은 하나이고, 60초 동안 다시 묻지 않는다', async () => {
    const pass = clock();
    const target = room();
    const [first, second] = await Promise.all([push.check(target), push.check(target)]);
    expect(first).toEqual(second);
    expect(lookups(target.roomId)).toBe(1);
    pass(CHECK_TTL_MS - 1);
    await push.check(target);
    expect(lookups(target.roomId)).toBe(1);
    pass(1);
    await push.check(target);
    expect(lookups(target.roomId)).toBe(2);
  });

  it('켜거나 끄면, 그리고 총무 키가 바뀌면 곧바로 다시 묻는다', async () => {
    support();
    const target = room();
    await push.check(target);
    await turnOn(target);
    await push.check(target);
    expect(lookups(target.roomId)).toBe(2);
    await push.turnOff(target);
    await push.check(target);
    expect(lookups(target.roomId)).toBe(3);
    const reissued = { roomId: target.roomId, keys: { hostKey: createToken() } };
    expect(push.peek(reissued)).toBeUndefined();
    await push.check(reissued);
    expect(lookups(target.roomId)).toBe(4);
    expect(push.peek(target)).toBeUndefined();
  });

  it('가는 중에 무효화한 응답은 남기지 않고, 확인하지 못한 것은 다시 묻는다', async () => {
    const target = room();
    let answer: (view: RoomView) => void = () => {};
    vi.mocked(api.getRoom).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const late = push.check(target);
    await push.roomDeleted(target.roomId);
    await push.turnOff(target).catch(() => {});
    answer(sampleView());
    await late;
    expect(push.peek(target)).toBeUndefined();

    answers.set(target.roomId, 'offline');
    await push.check(target);
    await push.check(target);
    expect(lookups(target.roomId)).toBe(3);
  });

  it('한 번에 3개까지만 묻는다', async () => {
    let running = 0;
    let most = 0;
    vi.mocked(api.getRoom).mockImplementation(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      return sampleView();
    });
    await push.checkAll(Array.from({ length: 10 }, room));
    expect(api.getRoom).toHaveBeenCalledTimes(10);
    expect(most).toBe(3);
  });
});
