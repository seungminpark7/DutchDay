/** 알림 상태를 화면에 잇는다. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { RecentRoom } from '../lib/recent-rooms';
import { pushPermission } from './push';
import type { Bell, PushPermission, PushRoom } from './push';
import { push } from './services';
import { showToast, toasts } from './toasts';
import { ACCOUNT_NOT_SAVED } from './messages';

/** 총무인 방만. 알림은 총무 키가 있어야 켜고 받는다. */
const hostRooms = (list: readonly RecentRoom[]): PushRoom[] =>
  list.flatMap(({ roomId, hostKey }) =>
    hostKey === undefined ? [] : [{ roomId, keys: { hostKey } }],
  );

/** 브라우저 설정(주소창의 팝업 포함)이나 다른 탭에서 바꾸고 돌아오거나 다시 연결되면 또 본다. */
function useComeBack(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const bump = (): void => {
      if (document.visibilityState === 'visible') setCount((value) => value + 1);
    };
    document.addEventListener('visibilitychange', bump);
    window.addEventListener('focus', bump);
    window.addEventListener('online', bump);
    window.addEventListener('storage', bump);
    return () => {
      document.removeEventListener('visibilitychange', bump);
      window.removeEventListener('focus', bump);
      window.removeEventListener('online', bump);
      window.removeEventListener('storage', bump);
    };
  }, []);
  return count;
}

const NONE: ReadonlyMap<string, Bell> = new Map();

export interface RoomAlerts {
  readonly permission: PushPermission;
  /** 총무인 방. 하나도 없으면 일괄 버튼을 그리지 않는다. */
  readonly rooms: readonly PushRoom[];
  /** 벨을 그릴 방. */
  readonly bells: ReadonlyMap<string, Bell>;
  /** 지금 켜거나 끄는 방. 비어 있지 않으면 벨과 일괄 버튼을 잠근다. */
  readonly working: ReadonlySet<string>;
}

export function useRoomAlerts(list: readonly RecentRoom[]): RoomAlerts {
  const version = useSyncExternalStore(push.watch, push.version);
  const working = useSyncExternalStore(push.watch, push.working);
  const returned = useComeBack();
  const permission = pushPermission();
  const key = JSON.stringify(hostRooms(list));
  const rooms = useMemo(() => JSON.parse(key) as PushRoom[], [key]);
  const [bells, setBells] = useState(NONE);

  // 60초 안에 확인한 방은 요청하지 않는다.
  useEffect(() => {
    void push.checkAll(rooms);
  }, [rooms, returned]);

  useEffect(() => {
    let live = true;
    void push.bells(rooms).then((value) => {
      if (live) setBells(value);
    });
    return () => {
      live = false;
    };
  }, [rooms, permission, version, returned]);

  return { permission, rooms, bells, working };
}

/** 새 방 기본 설정의 '이 기기에서 알림 받기'. 허용하지 않은 브라우저에서는 늘 꺼져 있다. */
export function useNewRoomAlerts() {
  useSyncExternalStore(push.watch, push.version);
  useComeBack();
  const permission = pushPermission();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  /** 켤 수 없는데 눌렀다. 그때부터 해결 방법을 보인다. */
  const [refused, setRefused] = useState(false);

  const change = async (next: boolean): Promise<void> => {
    setError(null);
    if (!next) return push.setNewRooms(false);
    // 그린 뒤에 바뀌었을 수 있어 누른 지금의 상태를 본다.
    const now = pushPermission();
    if (now === 'blocked' || now === 'unsupported') return setRefused(true);
    if (now === 'ask') {
      setAsking(true);
      // iOS 는 누른 직후에만 허용을 묻는다. 앞에서 다른 일을 기다리지 않는다.
      const problem = await push.allowDevice();
      setAsking(false);
      if (problem !== null) {
        if (pushPermission() === 'blocked') setRefused(true);
        else setError(problem);
        return;
      }
    }
    push.setNewRooms(true);
  };
  const on = push.ringsNewRooms();
  // 켜 두었는데 나중에 브라우저에서 막았으면 누르지 않아도 왜 꺼져 보이는지 알린다.
  const guided = refused || push.wantsNewRooms();
  return { permission, on, guided, asking, error, change };
}

/**
 * 방금 만든 방의 알림을 켠다. 방으로 들어가는 것을 막거나 늦추지 않도록 기다리지 않는다. 켜지 못하면
 * 알림이 오는 줄 알고 있지 않게 알린다.
 */
export function ringNewRoom(roomId: string, hostKey: string): void {
  void push.ringNewRoom({ roomId, keys: { hostKey } }).then((done) => {
    if (done) return;
    // 계좌를 넣지 못했다는 안내를 덮지 않는다.
    const before = toasts.get()?.message === ACCOUNT_NOT_SAVED ? `${ACCOUNT_NOT_SAVED} ` : '';
    showToast(`${before}이 방의 알림을 켜지 못했어요. 홈의 ‘최근 정산 방’에서 켜 주세요.`);
  });
}

interface Writer {
  readonly busy: boolean;
  readonly setError: (message: string | null) => void;
  readonly run: (work: () => Promise<void>) => Promise<boolean>;
}

/** 방 설정의 알림 스위치를 눌렀을 때의 일. */
export function usePushToggle({ busy, setError, run }: Writer) {
  const [asking, setAsking] = useState(false);
  const toggle = async (room: PushRoom, publicKey: string, next: boolean): Promise<boolean> => {
    if (!next) return run(() => push.turnOff(room));
    setAsking(true);
    setError(null);
    const subscription = await push.subscribe(publicKey);
    setAsking(false);
    if (typeof subscription === 'string') {
      setError(subscription);
      return false;
    }
    return run(() => push.turnOn(room, subscription));
  };
  return { locked: busy || asking, toggle };
}
