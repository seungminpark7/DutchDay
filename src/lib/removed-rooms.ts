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

/** 기간이 지난 것을 버리고, 넘치면 오래전에 지운 것부터 버린다. */
export function keepRemoved<T>(
  list: readonly T[],
  removedAt: (item: T) => number,
  now: number,
): T[] {
  return list
    .filter((item) => removedAt(item) + REMOVED_ROOM_TTL_MS > now)
    .sort((a, b) => removedAt(b) - removedAt(a))
    .slice(0, MAX_REMOVED_ROOMS);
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

export function createRemovedRooms(storage: JsonStorage, now: () => number = Date.now) {
  const save = (scope: RemovedScope, rooms: readonly RemovedRoom[]): void => {
    const kept = keepRemoved(rooms, (room) => room.removedAt, now()).map(toRemoved);
    if (kept.length === 0) storage.remove(KEYS[scope]);
    else storage.write(KEYS[scope], kept);
  };

  const list = (scope: RemovedScope): RemovedRoom[] => {
    const value = storage.read(KEYS[scope]);
    if (!Array.isArray(value)) return [];
    const rooms = value.map(toRemoved).filter((room) => room !== null);
    const kept = keepRemoved(rooms, (room) => room.removedAt, now());
    // 기간이 지난 방의 키를 기기에 남기지 않는다.
    if (kept.length < value.length) save(scope, kept);
    return kept;
  };

  const put = (scope: RemovedScope, room: RemovedRoom): void => {
    const rooms = list(scope);
    const old = rooms.find(({ roomId }) => roomId === room.roomId);
    save(scope, [
      old ? mergeRemoved(old, room) : room,
      ...rooms.filter(({ roomId }) => roomId !== room.roomId),
    ]);
  };

  return {
    list,
    put,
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
