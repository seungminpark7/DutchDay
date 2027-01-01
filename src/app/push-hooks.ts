/** 알림 상태를 화면에 잇는다. */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { RecentRoom } from '../lib/recent-rooms';
import { pushPermission } from './push';
import type { Bell, PushPermission, PushRoom } from './push';
import { push } from './services';

/** 총무인 방만. 알림은 총무 키가 있어야 켜고 받는다. */
const hostRooms = (list: readonly RecentRoom[]): PushRoom[] =>
  list.flatMap(({ roomId, hostKey }) =>
    hostKey === undefined ? [] : [{ roomId, keys: { hostKey } }],
  );

/** 브라우저 설정이나 다른 탭에서 바꾸고 돌아오거나 다시 연결되면 또 본다. */
function useComeBack(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const bump = (): void => {
      if (document.visibilityState === 'visible') setCount((value) => value + 1);
    };
    document.addEventListener('visibilitychange', bump);
    window.addEventListener('online', bump);
    window.addEventListener('storage', bump);
    return () => {
      document.removeEventListener('visibilitychange', bump);
      window.removeEventListener('online', bump);
      window.removeEventListener('storage', bump);
    };
  }, []);
  return count;
}

const NONE: ReadonlyMap<string, Bell> = new Map();

export interface RoomAlerts {
  readonly permission: PushPermission;
  /** 이 기기의 알림을 직접 껐다. */
  readonly deviceOff: boolean;
  /** 총무인 방. 하나도 없으면 알림 버튼을 그리지 않는다. */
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

  return { permission, deviceOff: push.deviceOff(), rooms, bells, working };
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
