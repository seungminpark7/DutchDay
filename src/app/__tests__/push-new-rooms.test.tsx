// @vitest-environment jsdom
/** '이 기기에서 알림 받기'와 새 방의 자동 알림. 브라우저의 푸시 기능은 가짜로 바꾼다. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import type { WriteResult } from '../../lib/api-types';
import { createToken } from '../../lib/ids';
import { addMembers } from '../../lib/quick';
import { STORAGE_KEYS } from '../../lib/storage';
import { HOST, sampleView } from '../../lib/__tests__/view-fixture';
import { ACCOUNT_NOT_SAVED } from '../messages';
import { HomePage } from '../pages/HomePage';
import { SettingsSheet } from '../pages/room/SettingsSheet';
import { RoomDefaultsSheet } from '../pages/RoomDefaultsSheet';
import { ShareCard } from '../pages/quick/ShareCard';
import { PUSH_BLOCKED } from '../push';
import { ringNewRoom } from '../push-hooks';
import { account, api, push, rooms, storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';
import { showToast, toasts } from '../toasts';
import { fake, PUBLIC_KEY, pushManager, removeBrowser, resetBrowser, support } from './push-fakes';

const DONE: WriteResult = {
  op_id: 'op',
  replayed: false,
  entity_id: 'id',
  entity_version: 1,
  room_version: 1,
  revision: 4,
};
const FAILED = '이 방의 알림을 켜지 못했어요. 홈의 ‘최근 정산 방’에서 켜 주세요.';

/** VAPID 시크릿이 있는 서버인지. */
let serverReady = true;

beforeEach(() => {
  resetBrowser();
  serverReady = true;
  vi.spyOn(api, 'createRoom').mockResolvedValue(DONE);
  vi.spyOn(api, 'getRoom').mockImplementation(() =>
    Promise.resolve({
      ...sampleView(),
      ...(serverReady && { push: { enabled: true as const, public_key: PUBLIC_KEY } }),
    }),
  );
  vi.spyOn(api, 'putPushSubscription').mockResolvedValue(DONE);
  vi.spyOn(api, 'deletePushSubscription').mockResolvedValue(DONE);
});
afterEach(() => {
  cleanup();
  useQuickStore.getState().reset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  removeBrowser();
  storage.clear();
  toasts.close();
});

const openDefaults = () => {
  cleanup();
  render(<RoomDefaultsSheet onClose={() => {}} />);
};
const toggle = () => screen.getByRole('switch', { name: /^이 기기에서 알림 받기/ });
const isOn = () => toggle().getAttribute('aria-checked') === 'true';
const stored = () => window.localStorage.getItem(STORAGE_KEYS.pushNewRooms);
const guide = () => screen.queryByRole('region', { name: '알림 안내' });
const allowed = () => {
  support();
  fake.permission = 'granted';
};

describe("새 방 기본 설정의 '이 기기에서 알림 받기'", () => {
  it("'참여자 지출 총무 승인' 바로 아래, '전달 메시지 기본값' 바로 위에 있다", () => {
    openDefaults();
    const names = screen
      .getAllByRole('switch')
      .map((item) => item.querySelector('.font-semibold')?.textContent);
    const at = names.indexOf('이 기기에서 알림 받기');
    expect(names[at - 1]).toBe('참여자 지출 총무 승인');
    expect(toggle().closest('section')).toBeNull();
    expect(toggle().closest('fieldset')?.nextElementSibling?.textContent).toContain(
      '전달 메시지 기본값',
    );
    expect(toggle().textContent).toContain(
      '켜면 새 방을 만들 때 승인·송금 알림을 이 기기에서 바로 받아요. 지금 기기에만 적용돼요.',
    );
    expect(isOn()).toBe(false);
  });

  it('허용된 브라우저: 바로 켜고, 이 기기에만 저장하며 계정의 설정은 건드리지 않는다', () => {
    allowed();
    const change = vi.spyOn(account, 'changeRoomDefaults');
    const send = vi.spyOn(api, 'putSettings');
    openDefaults();
    fireEvent.click(toggle());
    expect(isOn()).toBe(true);
    expect(stored()).toBe('true');
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    openDefaults();
    expect(isOn()).toBe(true);
    for (const key of [STORAGE_KEYS.roomDefaults, STORAGE_KEYS.accountDefaults]) {
      expect(window.localStorage.getItem(key)).toBeNull();
    }
    expect(change).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    // 켜는 것만으로는 구독하지 않는다.
    expect(pushManager.subscribe).not.toHaveBeenCalled();
  });

  it('미설정: 누른 즉시 묻고, 허용하면 켠다', async () => {
    support();
    openDefaults();
    fireEvent.click(toggle());
    // iOS 는 누른 직후에만 묻는다.
    expect(Notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(isOn()).toBe(false);
    await waitFor(() => expect(isOn()).toBe(true));
    expect(stored()).toBe('true');
    expect(guide()).toBeNull();
  });

  it('미설정: 묻는 창을 그냥 닫으면 까닭을, 차단하면 푸는 방법을 보이고 꺼진 채로 둔다', async () => {
    support();
    fake.answer = 'default';
    openDefaults();
    fireEvent.click(toggle());
    expect((await screen.findByRole('alert')).textContent).toContain('알림을 허용해야');
    expect([isOn(), stored(), guide()]).toEqual([false, null, null]);
    fake.answer = 'denied';
    fireEvent.click(toggle());
    await waitFor(() => expect(guide()?.textContent).toContain(PUSH_BLOCKED));
    expect(screen.queryByRole('alert')).toBeNull();
    expect([isOn(), stored()]).toEqual([false, null]);
  });

  it('차단됨: 묻지 않고 토글 바로 아래에 푸는 방법을 보인다', () => {
    support();
    fake.permission = 'denied';
    openDefaults();
    expect(guide()).toBeNull();
    fireEvent.click(toggle());
    expect(toggle().closest('fieldset')?.nextElementSibling).toBe(guide());
    expect(guide()?.textContent).toContain(PUSH_BLOCKED);
    expect(Notification.requestPermission).not.toHaveBeenCalled();
    expect([isOn(), stored()]).toEqual([false, null]);
  });

  it('지원하지 않음: 아이폰이면 홈 화면에 추가하라고 안내한다', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone)');
    openDefaults();
    fireEvent.click(toggle());
    expect(guide()?.textContent).toContain('홈 화면에 추가한 앱으로 열어야');
    expect([isOn(), stored()]).toEqual([false, null]);
  });

  it.each(['denied', 'default'] as const)(
    '켠 뒤 브라우저에서 허용을 거두면(%s) 꺼진 것으로 보이고, 다시 허용하면 돌아온다',
    async (permission) => {
      allowed();
      openDefaults();
      fireEvent.click(toggle());
      expect(isOn()).toBe(true);
      fake.permission = permission;
      fireEvent.focus(window);
      await waitFor(() => expect(isOn()).toBe(false));
      // 막았으면 왜 꺼졌는지 바로 알린다.
      expect(guide() !== null).toBe(permission === 'denied');
      fake.permission = 'granted';
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(isOn()).toBe(true));
      expect(guide()).toBeNull();
    },
  );

  it('꺼도 이미 켜 둔 방의 알림은 그대로다', async () => {
    allowed();
    const room = { roomId: createToken(), keys: { hostKey: createToken() } };
    await push.setRooms([room], true);
    push.setNewRooms(true);
    openDefaults();
    fireEvent.click(toggle());
    expect([isOn(), stored()]).toEqual([false, null]);
    expect(api.deletePushSubscription).not.toHaveBeenCalled();
    expect(await push.isOn(room, PUBLIC_KEY)).toBe(true);
  });
});

describe('새 방을 만들 때', () => {
  const show = (home: React.ReactNode) =>
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={home} />
          <Route path="/room/:roomId" element={<p>방 화면</p>} />
        </Routes>
      </MemoryRouter>,
    );
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

  const ways: [string, () => void][] = [
    [
      '홈의 방 만들기',
      () => {
        storage.write(STORAGE_KEYS.createForm, {
          title: '제주',
          names: ['지영', '민수'],
          input: '',
          pending: null,
        });
        show(<HomePage />);
        click('방 만들기');
      },
    ],
    [
      '빠른 정산의 공유 방으로 저장',
      () => {
        useQuickStore.getState().update((draft) => addMembers(draft, ['민수']).draft);
        show(<ShareCard fallbackTitle="N빵" submitForm={() => true} />);
        click('공유 방으로 저장');
      },
    ],
    [
      '방 설정의 새 방으로 복사',
      () => {
        const view = sampleView();
        show(
          <SettingsSheet
            session={{
              roomId: view.room.room_id,
              view,
              keys: { hostKey: 'h', inviteKey: 'i' },
              isHost: true,
              handingOver: false,
              me: HOST,
              keepMe: () => {},
              refresh: () => Promise.resolve(view),
              reload: () => Promise.resolve(),
            }}
            onClose={() => {}}
            onPickName={() => {}}
            onImport={() => {}}
          />,
        );
        click('새 방으로 복사');
      },
    ],
  ];

  describe.each(ways)('%s', (_, create) => {
    it('켜 두었으면 새 방의 알림을 총무 키로 켠다. 허용을 다시 묻지 않는다', async () => {
      allowed();
      push.setNewRooms(true);
      create();
      await screen.findByText('방 화면');
      await waitFor(() => expect(api.putPushSubscription).toHaveBeenCalledTimes(1));
      const [room] = rooms.list();
      expect(vi.mocked(api.putPushSubscription).mock.calls[0]?.slice(0, 2)).toEqual([
        room?.roomId,
        { hostKey: room?.hostKey },
      ]);
      await waitFor(async () =>
        expect(
          await push.isOn({ roomId: room!.roomId, keys: { hostKey: room!.hostKey! } }, PUBLIC_KEY),
        ).toBe(true),
      );
      expect(toasts.get()).toBeNull();
    });

    it.each<[string, () => void]>([
      ['꺼 두었으면', allowed],
      [
        '켜 두었어도 그 뒤에 차단했으면',
        () => {
          support();
          fake.permission = 'denied';
          push.setNewRooms(true);
        },
      ],
      [
        '켜 두었어도 허용이 초기화됐으면',
        () => {
          support();
          push.setNewRooms(true);
        },
      ],
      ['지원하지 않으면', () => push.setNewRooms(true)],
    ])('%s 허용을 묻거나 구독을 보내지 않는다', async (_, prepare) => {
      prepare();
      create();
      await screen.findByText('방 화면');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(api.putPushSubscription).not.toHaveBeenCalled();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      if ('Notification' in window) {
        expect(Notification.requestPermission).not.toHaveBeenCalled();
      }
      expect(toasts.get()).toBeNull();
    });

    it('서버가 답하지 않아도 기다리지 않고 방으로 들어간다', async () => {
      allowed();
      push.setNewRooms(true);
      let answer: (result: WriteResult) => void = () => {};
      vi.mocked(api.putPushSubscription).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      create();
      await screen.findByText('방 화면');
      await waitFor(() => expect(push.working().size).toBe(1));
      answer(DONE);
      await waitFor(() => expect(push.working().size).toBe(0));
    });

    it('연결이 끊기면 방으로 들어간 뒤 켜지 못했다고 알린다', async () => {
      allowed();
      push.setNewRooms(true);
      vi.mocked(api.putPushSubscription).mockRejectedValue(new ApiError(0, 'NETWORK', 'x'));
      create();
      await screen.findByText('방 화면');
      await waitFor(() => expect(toasts.get()?.message).toBe(FAILED));
      expect(rooms.list()).toHaveLength(1);
    });

    it('서버에 VAPID 시크릿이 없으면 조용히 넘어간다', async () => {
      allowed();
      push.setNewRooms(true);
      serverReady = false;
      create();
      await screen.findByText('방 화면');
      await waitFor(() => expect(api.getRoom).toHaveBeenCalled());
      await waitFor(() => expect(push.working().size).toBe(0));
      expect(api.putPushSubscription).not.toHaveBeenCalled();
      expect(toasts.get()).toBeNull();
    });
  });

  it('다른 방을 켜는 중이면 끝난 뒤에 켠다', async () => {
    allowed();
    push.setNewRooms(true);
    const other = { roomId: createToken(), keys: { hostKey: createToken() } };
    const added = { roomId: createToken(), keys: { hostKey: createToken() } };
    const first = push.setRooms([other], true);
    expect(await push.ringNewRoom(added)).toBe(true);
    await first;
    expect(vi.mocked(api.putPushSubscription).mock.calls.map(([id]) => id)).toEqual([
      other.roomId,
      added.roomId,
    ]);
  });

  it('계좌를 넣지 못했다는 안내를 덮지 않는다', async () => {
    allowed();
    push.setNewRooms(true);
    vi.mocked(api.getRoom).mockRejectedValue(new ApiError(0, 'NETWORK', 'x'));
    showToast(ACCOUNT_NOT_SAVED);
    ringNewRoom(createToken(), createToken());
    await waitFor(() => expect(toasts.get()?.message).toBe(`${ACCOUNT_NOT_SAVED} ${FAILED}`));
  });
});
