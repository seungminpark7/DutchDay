/**
 * 지운 방 보관함. 최근 방 목록에서 지운 방을 30일 동안, 30개까지 두었다가 되돌린다.
 *
 * 이 기기의 것(local)과 로그인한 계정의 것(account)을 따로 적는다. 계정의 것은 로그아웃하면 지운다. 어느
 * 쪽에 넣고 언제 보낼지는 account-sync.ts 가 정한다. 방 키는 최근 방 목록과 같은 곳에만 있다.
 */
import type { SyncedRemovedRoom } from './api-types';
import { fromSynced, toRecord, toSynced } from './recent-rooms';
import type { RecentRoom } from './recent-rooms';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export const MAX_REMOVED_ROOMS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
export const REMOVED_ROOM_DAYS = 30;
export const REMOVED_ROOM_TTL_MS = REMOVED_ROOM_DAYS * DAY_MS;

export interface RemovedRoom extends RecentRoom {
  readonly removedAt: number;
  /** 계정에 아직 보내지 않았다. */
  readonly unsent?: boolean;
}

export type RemovedScope = 'local' | 'account';

const KEYS = {
  local: STORAGE_KEYS.removedRooms,
  account: STORAGE_KEYS.accountRemovedRooms,
} as const;

function toRemoved(value: unknown): RemovedRoom | null {
  const room = toRecord(value);
  if (!room || !isRecord(value) || typeof value.removedAt !== 'number') return null;
  return {
    ...room,
    removedAt: value.removedAt,
    ...(value.unsent === true && { unsent: true }),
  };
}

/**
 * 기간이 지난 것을 버리고, 넘치면 총무 키가 없는 방부터, 그 안에서는 오래전에 지운 것부터 버린다. 총무 키는
 * 잃으면 되찾을 수 없다(recent-rooms.ts 의 roomPriority 와 같은 규칙). 남은 것은 최근에 지운 순서다.
 */
export function keepRemoved<T>(
  list: readonly T[],
  read: (item: T) => { readonly removedAt: number; readonly isHost: boolean },
  now: number,
): T[] {
  return list
    .map((item) => ({ item, ...read(item) }))
    .filter(({ removedAt }) => removedAt + REMOVED_ROOM_TTL_MS > now)
    .sort((a, b) => Number(b.isHost) - Number(a.isHost) || b.removedAt - a.removedAt)
    .slice(0, MAX_REMOVED_ROOMS)
    .sort((a, b) => b.removedAt - a.removedAt)
    .map(({ item }) => item);
}

const keepRooms = (rooms: readonly RemovedRoom[], now: number): RemovedRoom[] =>
  keepRemoved(
    rooms,
    ({ removedAt, hostKey }) => ({ removedAt, isHost: hostKey !== undefined }),
    now,
  );

/** 방을 지우면 보관함이 넘쳐 되찾을 수 없게 되는 방. */
export interface RemovalLoss {
  /** 전부터 보관하던 방. */
  readonly kept: readonly RemovedRoom[];
  /** 지금 지우는 방. 보관함이 총무 방으로 차 있으면 넣자마자 밀려난다. */
  readonly removing: readonly RemovedRoom[];
}

/** 지우기 전에 보일 경고. 넘치지 않으면 null. */
export function lossWarning({ kept, removing }: RemovalLoss): string | null {
  const what = [
    kept.length > 0 && `보관 중이던 방 ${kept.length}개`,
    removing.length > 0 && `지금 지우는 방 ${removing.length}개`,
  ].filter((text) => text !== false);
  if (what.length === 0) return null;
  const hosts = [...kept, ...removing].filter((room) => room.hostKey !== undefined).length;
  return `보관함이 ${MAX_REMOVED_ROOMS}개를 넘어 ${what.join('와 ')}가 바로 영구 삭제돼요. ${
    hosts > 0
      ? `그중 ${hosts}개는 총무 방이라, 총무 링크를 따로 보관하지 않았다면 총무 권한을 되찾을 수 없어요.`
      : '다시 들어오려면 초대 링크가 필요해요.'
  }`;
}

/** 사라지기까지 남은 날. 마지막 날에는 1이다. */
export const daysLeft = ({ removedAt }: Pick<RemovedRoom, 'removedAt'>, now: number): number =>
  Math.min(
    REMOVED_ROOM_DAYS,
    Math.max(1, Math.ceil((removedAt + REMOVED_ROOM_TTL_MS - now) / DAY_MS)),
  );

/** 늦게 지운 것의 값을 쓰되, 거기에 없는 키는 먼저 지운 것에서 채운다. 총무 키는 잃으면 되찾을 수 없다. */
export function mergeRemoved(a: RemovedRoom, b: RemovedRoom): RemovedRoom {
  return a.removedAt > b.removedAt ? { ...b, ...a } : { ...a, ...b };
}

export const toSyncedRemoved = (room: RemovedRoom): SyncedRemovedRoom => ({
  ...toSynced(room),
  removed_at: room.removedAt,
});

export const fromSyncedRemoved = (room: SyncedRemovedRoom): RemovedRoom => ({
  ...fromSynced(room),
  removedAt: room.removed_at,
});

/** 같은 방이 있으면 합쳐서 맨 앞에 넣는다. */
const add = (rooms: readonly RemovedRoom[], room: RemovedRoom): RemovedRoom[] => {
  const old = rooms.find(({ roomId }) => roomId === room.roomId);
  return [
    old ? mergeRemoved(old, room) : room,
    ...rooms.filter(({ roomId }) => roomId !== room.roomId),
  ];
};

export function createRemovedRooms(storage: JsonStorage, now: () => number = Date.now) {
  const save = (scope: RemovedScope, rooms: readonly RemovedRoom[]): void => {
    const kept = keepRooms(rooms, now()).map(toRemoved);
    if (kept.length === 0) storage.remove(KEYS[scope]);
    else storage.write(KEYS[scope], kept);
  };

  const list = (scope: RemovedScope): RemovedRoom[] => {
    const value = storage.read(KEYS[scope]);
    if (!Array.isArray(value)) return [];
    const rooms = value.map(toRemoved).filter((room) => room !== null);
    const kept = keepRooms(rooms, now());
    // 기간이 지난 방의 키를 기기에 남기지 않는다.
    if (kept.length < value.length) save(scope, kept);
    return kept;
  };

  const put = (scope: RemovedScope, room: RemovedRoom): void => save(scope, add(list(scope), room));

  return {
    list,
    put,
    /** 이 방들을 넣으면 넘쳐서 버려질 방. 저장하지는 않는다. */
    overflow(scope: RemovedScope, rooms: readonly RemovedRoom[]): RemovedRoom[] {
      const all = rooms.reduce(add, list(scope));
      const kept = new Set(keepRooms(all, now()));
      return all.filter((room) => !kept.has(room));
    },
    /** 계정에서 받은 목록으로 통째로 바꾼다. */
    replace: save,
    drop(scope: RemovedScope, roomIds: readonly string[]): void {
      const rooms = list(scope);
      const left = rooms.filter(({ roomId }) => !roomIds.includes(roomId));
      if (left.length < rooms.length) save(scope, left);
    },
    /** 이 기기의 것을 계정으로 옮긴다. 보내야 할 것으로 적는다. */
    moveToAccount(): void {
      for (const room of list('local')) put('account', { ...room, unsent: true });
      storage.remove(KEYS.local);
    },
    /** 로그아웃했다. 계정에 보내지 못한 방은 여기에만 있으므로 이 기기의 것으로 남긴다. */
    forgetAccount(): void {
      for (const { unsent, ...room } of list('account')) if (unsent) put('local', room);
      storage.remove(KEYS.account);
    },
    clearAccount: (): void => storage.remove(KEYS.account),
  };
}

export type RemovedRooms = ReturnType<typeof createRemovedRooms>;
