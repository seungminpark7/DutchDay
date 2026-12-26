// @vitest-environment jsdom
/** 방 설정의 '승인 요청 알림'. 브라우저의 푸시 기능은 가짜로 바꾼다. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { RoomView, WriteResult } from '../../lib/api-types';
import { HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import type { RoomSession } from '../pages/room/session';
import { followNotifications, PUSH_BLOCKED } from '../push';
import { api, push, storage } from '../services';

const GUIDE = '홈 화면에 앱을 추가하면 승인 요청 알림을 받을 수 있어요.';
/** 65바이트와 16바이트의 base64url. */
const PUBLIC_KEY = `B${'A'.repeat(86)}`;
const OTHER_KEY = `B${'Q'.repeat(86)}`;
const DONE: WriteResult = {
  op_id: 'op',
  replayed: false,
  entity_id: 'id',
  entity_version: 1,
  room_version: 1,
  revision: 4,
};

const bytes = (text: string): ArrayBuffer =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
    .buffer;

let permission: NotificationPermission;
let answer: NotificationPermission;
let registered: boolean;
let browser: { endpoint: string; key: string } | null;
let counter: number;
const listeners = new Set<(event: { data: unknown }) => void>();

const subscriptionOf = ({ endpoint, key }: { endpoint: string; key: string }) => ({
  endpoint,
  options: { applicationServerKey: bytes(key) },
  getKey: (name: string) => (name === 'auth' ? new ArrayBuffer(16) : new ArrayBuffer(65)),
  unsubscribe: () => {
    browser = null;
    return Promise.resolve(true);
  },
});
const pushManager = {
  getSubscription: () => Promise.resolve(browser && subscriptionOf(browser)),
  subscribe: vi.fn(({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
    counter += 1;
    const key = btoa(String.fromCharCode(...applicationServerKey))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    browser = { endpoint: `https://push.example.com/${counter}`, key };
    return Promise.resolve(subscriptionOf(browser));
  }),
};

function support(): void {
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', {
    get permission() {
      return permission;
    },
    requestPermission: vi.fn(() => {
      permission = answer;
      return Promise.resolve(answer);
    }),
  });
  const registration = { pushManager };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: () => Promise.resolve(registered ? registration : undefined),
      ready: Promise.resolve(registration),
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) =>
        listeners.add(listener),
    },
  });
}

beforeEach(() => {
  permission = 'default';
  answer = 'granted';
  registered = true;
  browser = null;
  counter = 0;
  pushManager.subscribe.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  listeners.clear();
  storage.clear();
});

const base = sampleView();
const roomId = base.room.room_id;
const viewWith = (publicKey: string | null = PUBLIC_KEY): RoomView => ({
  ...base,
  ...(publicKey !== null && { push: { enabled: true, public_key: publicKey } }),
});
function show(view = viewWith(), patch: Partial<RoomSession> = {}) {
  const session: RoomSession = {
    roomId,
    view,
    keys: { inviteKey: 'invite', hostKey: 'host-1' },
    isHost: true,
    me: HOST,
    refresh: vi.fn(() => Promise.resolve(view)),
    reload: vi.fn(),
    ...patch,
  };
  cleanup();
  render(
    <MemoryRouter>
      <SettingsSheet
        session={session}
        onClose={() => {}}
        onPickName={() => {}}
        onImport={() => {}}
      />
    </MemoryRouter>,
  );
  return session;
}
const section = () => screen.queryByRole('region', { name: '승인 요청 알림' });
const toggle = () => screen.getByRole<HTMLButtonElement>('switch', { name: /이 기기로 알림 받기/ });
const isOn = () => toggle().getAttribute('aria-checked') === 'true';
const ready = () =>
  waitFor(() => expect(toggle().closest('fieldset')?.hasAttribute('disabled')).toBe(false));
const saved = () => vi.spyOn(api, 'putPushSubscription').mockResolvedValue(DONE);
const removed = () => vi.spyOn(api, 'deletePushSubscription').mockResolvedValue(DONE);

async function turnOn(): Promise<void> {
  await ready();
  fireEvent.click(toggle());
  await waitFor(() => expect(isOn()).toBe(true));
}

describe('보이는 조건', () => {
  it('서버가 push 를 보내지 않거나 총무가 아니면 숨긴다', () => {
    support();
    show(viewWith(null));
    expect(section()).toBeNull();
    show(viewWith(), { isHost: false, keys: { inviteKey: 'invite' } });
    expect(section()).toBeNull();
    show(viewWith());
    expect(section()).not.toBeNull();
  });

  it('푸시를 모르는 브라우저에는 홈 화면에 추가하라고 안내한다', () => {
    show();
    expect(section()?.textContent).toContain(GUIDE);
    expect(screen.queryByRole('switch', { name: /알림 받기/ })).toBeNull();
  });
});

describe('켜기와 끄기', () => {
  it('허용하면 구독을 보내고, 다시 열어도 켜져 있다. 끄면 서버와 브라우저에서 지운다', async () => {
    support();
    const put = saved();
    const remove = removed();
    const session = show();
    await ready();
    expect(isOn()).toBe(false);
    await turnOn();
    expect(put).toHaveBeenCalledExactlyOnceWith(roomId, session.keys, expect.any(String), {
      endpoint: 'https://push.example.com/1',
      p256dh: 'A'.repeat(87),
      auth: 'A'.repeat(22),
    });
    expect(session.refresh).toHaveBeenCalled();
    // 이 기기에는 키와 구독 주소를 적지 않는다.
    const stored = JSON.stringify({ ...window.localStorage });
    expect(stored).toContain('dutchday:push:v1');
    for (const secret of ['push.example.com', 'host-1']) expect(stored).not.toContain(secret);

    show();
    await waitFor(() => expect(isOn()).toBe(true));
    await ready();
    fireEvent.click(toggle());
    await waitFor(() => expect(isOn()).toBe(false));
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      roomId,
      session.keys,
      expect.any(String),
      'https://push.example.com/1',
    );
    expect(browser).toBeNull();
    expect(window.localStorage.getItem('dutchday:push:v1')).toBeNull();
  });

  it('다른 방의 알림을 켜 두었으면 꺼도 브라우저의 구독은 남긴다', async () => {
    support();
    saved();
    removed();
    show();
    await turnOn();
    const other = { roomId: 'other-room', keys: { hostKey: 'host-2' } };
    const subscription = await push.subscribe(PUBLIC_KEY);
    if (typeof subscription === 'string') throw new Error(subscription);
    await push.turnOn(other, subscription);
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1);
    await ready();
    fireEvent.click(toggle());
    await waitFor(() => expect(isOn()).toBe(false));
    expect(await push.isOn(other, PUBLIC_KEY)).toBe(true);
  });

  it('브라우저에 구독이 있어도 이 방에서 켜지 않았으면 꺼져 있다', async () => {
    support();
    permission = 'granted';
    browser = { endpoint: 'https://push.example.com/9', key: PUBLIC_KEY };
    show();
    await ready();
    expect(isOn()).toBe(false);
  });

  it('총무 링크나 서버의 키가 바뀌었거나 구독이 달라졌으면 꺼진 것으로 보인다', async () => {
    support();
    saved();
    show();
    await turnOn();
    show(viewWith(), { keys: { hostKey: 'host-new' } });
    await ready();
    expect(isOn()).toBe(false);

    show(viewWith(OTHER_KEY));
    await ready();
    expect(isOn()).toBe(false);
    // 다시 켜면 새 키로 구독을 만든다.
    await turnOn();
    expect(browser).toEqual({ endpoint: 'https://push.example.com/2', key: OTHER_KEY });

    browser = { endpoint: 'https://push.example.com/rotated', key: OTHER_KEY };
    show(viewWith(OTHER_KEY));
    await ready();
    expect(isOn()).toBe(false);
  });

  it('차단하면 브라우저 설정에서 허용하라고 안내하고 켜지 않는다', async () => {
    support();
    const put = saved();
    answer = 'denied';
    show();
    await ready();
    expect(screen.queryByText(PUSH_BLOCKED)).toBeNull();
    fireEvent.click(toggle());
    await screen.findByText(PUSH_BLOCKED);
    expect(isOn()).toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(pushManager.subscribe).not.toHaveBeenCalled();
    // 이미 차단된 채로 열어도 바로 알려 준다.
    show();
    expect(screen.getByText(PUSH_BLOCKED)).toBeTruthy();
  });

  it.each([
    ['허용 창을 그냥 닫음', () => (answer = 'default'), '알림을 허용해야 켤 수 있어요'],
    ['서비스 워커 없음', () => (registered = false), '알림을 켜지 못했어요'],
    [
      '구독 실패',
      () => pushManager.subscribe.mockRejectedValueOnce(new Error('x')),
      '알림을 켜지 못했어요',
    ],
  ])('%s: 까닭을 알리고 꺼진 채로 둔다', async (_, prepare, message) => {
    support();
    const put = saved();
    prepare();
    show();
    await ready();
    fireEvent.click(toggle());
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect(isOn()).toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it('서버가 거절하면 이유를 보이고 꺼진 채로 둔다. 끄기가 실패하면 켜진 채로 둔다', async () => {
    support();
    const put = vi
      .spyOn(api, 'putPushSubscription')
      .mockRejectedValueOnce(new ApiError(409, 'PUSH_SUBSCRIPTION_LIMIT', '기기 5대까지'));
    show();
    await ready();
    fireEvent.click(toggle());
    expect((await screen.findByRole('alert')).textContent).toBe('기기 5대까지');
    expect(isOn()).toBe(false);

    put.mockResolvedValue(DONE);
    await turnOn();
    vi.spyOn(api, 'deletePushSubscription').mockRejectedValue(
      new ApiError(0, 'NETWORK', '연결하지 못했어요.'),
    );
    await ready();
    fireEvent.click(toggle());
    await screen.findByText('연결하지 못했어요.');
    expect(isOn()).toBe(true);
  });
});

it('목록에서 지우거나 기기 데이터를 지우면 구독을 끝낸다. 켠 적이 없으면 아무 일도 하지 않는다', async () => {
  support();
  saved();
  const remove = removed();
  await push.leave(roomId, 'host-1');
  expect(remove).not.toHaveBeenCalled();
  show();
  await turnOn();
  await push.leave(roomId, 'host-1');
  expect(remove).toHaveBeenCalledTimes(1);
  expect(browser).toBeNull();

  browser = { endpoint: 'https://push.example.com/9', key: PUBLIC_KEY };
  await push.forgetDevice();
  expect(browser).toBeNull();
});

it('알림을 눌러 온 탭이 다른 화면이면 그 방으로 옮긴다', () => {
  support();
  followNotifications();
  const room = 'roomroom-abcdefghijklmnopq';
  const send = (data: unknown): void => listeners.forEach((listener) => listener({ data }));
  window.location.hash = '#/quick';
  for (const data of [
    null,
    { type: 'OPEN_ROOM' },
    { type: 'OPEN_ROOM', url: 'https://evil.test/' },
    { type: 'OPEN_ROOM', url: `/#/room/${room}?host=x` },
    { type: 'OTHER', url: `/#/room/${room}` },
  ]) {
    send(data);
    expect(window.location.hash).toBe('#/quick');
  }
  send({ type: 'OPEN_ROOM', url: `/#/room/${room}` });
  expect(window.location.hash).toBe(`#/room/${room}`);
  // 이미 그 방이면 주소를 건드리지 않는다.
  window.location.hash = `#/room/${room}?key=abc`;
  send({ type: 'OPEN_ROOM', url: `/#/room/${room}` });
  expect(window.location.hash).toBe(`#/room/${room}?key=abc`);
  window.location.hash = '';
});
