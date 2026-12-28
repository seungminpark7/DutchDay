import type { SyncedRoom } from './api-types';
import { createToken, isToken } from './ids';
import type { RoomLink } from './links';
import { isRecord, safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export interface RecentRoom {
  readonly roomId: string;
  readonly inviteKey?: string;
  readonly hostKey?: string;
  readonly title: string;
  readonly visitedAt: number;
  /** 새로 만든 방: 총무 링크 보관 안내를 보여 준다. */
  readonly showKeyGuide?: boolean;
  /** 이 기기 사용자가 고른 내 멤버. 빈 값은 '건너뛰기'. */
  readonly myMemberId?: string;
  /** 이 기기에서 올린 지출을 알아보는 무작위 키. 링크와 계정에 넣지 않는다. */
  readonly authorKey?: string;
}

export const MAX_RECENT_ROOMS = 30;

/** 저장하는 필드를 하나씩 적는다. 여기 없는 값은 들어가지 않는다. */
export function toRecord(value: unknown): RecentRoom | null {
  if (!isRecord(value) || !isToken(value.roomId)) return null;
  const { roomId, inviteKey, hostKey, title, visitedAt, showKeyGuide, myMemberId, authorKey } =
    value;
  return {
    roomId,
    ...(isToken(inviteKey) && { inviteKey }),
    ...(isToken(hostKey) && { hostKey }),
    title: safeText(title),
    visitedAt: typeof visitedAt === 'number' ? visitedAt : 0,
    ...(showKeyGuide === true && { showKeyGuide }),
    ...((myMemberId === '' || isToken(myMemberId)) && { myMemberId }),
    ...(isToken(authorKey) && { authorKey }),
  };
}

/** 총무 키와 그 키의 보관 안내를 뺀다. */
export function withoutHostKey(room: RecentRoom): RecentRoom {
  const rest: { -readonly [Name in keyof RecentRoom]: RecentRoom[Name] } = { ...room };
  delete rest.hostKey;
  delete rest.showKeyGuide;
  return rest;
}

export const toSynced = (room: RecentRoom): SyncedRoom => ({
  room_id: room.roomId,
  title: room.title,
  ...(room.inviteKey !== undefined && { invite_key: room.inviteKey }),
  ...(room.hostKey !== undefined && { host_key: room.hostKey }),
  ...(room.myMemberId !== undefined && { my_member_id: room.myMemberId }),
  visited_at: room.visitedAt,
});

export const fromSynced = (room: SyncedRoom): RecentRoom => ({
  roomId: room.room_id,
  title: room.title,
  ...(room.invite_key !== undefined && { inviteKey: room.invite_key }),
  ...(room.host_key !== undefined && { hostKey: room.host_key }),
  ...(room.my_member_id !== undefined && { myMemberId: room.my_member_id }),
  visitedAt: room.visited_at,
});

/** 계정에 보낼 만한 변경인지. 같은 방을 다시 여는 것은 한 시간에 한 번만 센다. */
const REVISIT_MS = 60 * 60 * 1000;
const worthSyncing = (before: RecentRoom | undefined, after: RecentRoom): boolean =>
  !before ||
  after.visitedAt - before.visitedAt > REVISIT_MS ||
  (['title', 'inviteKey', 'hostKey', 'myMemberId'] as const).some(
    (name) => before[name] !== after[name],
  );

/** 넘치면 총무 키가 없는 방부터 버린다. 총무 키는 잃으면 되찾을 수 없다. */
export const roomPriority = (a: RecentRoom, b: RecentRoom): number =>
  Number(!!b.hostKey) - Number(!!a.hostKey) || b.visitedAt - a.visitedAt;

/**
 * 최근 방 목록에서 이름이 같은 방을 구별할 방문 날짜('12월 23일'). 이름과 날짜가 모두 같은 방이 있으면
 * 시각도 붙인다('12월 23일 16:30'). 방문 시각을 모르는 방은 넣지 않는다.
 */
export function visitLabels(
  rooms: readonly Pick<RecentRoom, 'roomId' | 'title' | 'visitedAt'>[],
): ReadonlyMap<string, string> {
  const visited = rooms.flatMap(({ roomId, title, visitedAt }) => {
    const at = new Date(visitedAt > 0 ? visitedAt : NaN);
    if (Number.isNaN(at.getTime())) return [];
    const day = `${at.getMonth() + 1}월 ${at.getDate()}일`;
    const pad = (value: number): string => String(value).padStart(2, '0');
    const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    return [{ roomId, day, clock, key: JSON.stringify([title, day]) }];
  });
  const same = Map.groupBy(visited, (room) => room.key);
  return new Map(
    visited.map(({ roomId, day, clock, key }) => [
      roomId,
      (same.get(key)?.length ?? 0) > 1 ? `${day} ${clock}` : day,
    ]),
  );
}

export type RoomChange = 'saved' | 'removed';

export function createRecentRooms(storage: JsonStorage, now: () => number = Date.now) {
  const list = (): RecentRoom[] => {
    const value = storage.read(STORAGE_KEYS.rooms);
    if (!Array.isArray(value)) return [];
    return value
      .map(toRecord)
      .filter((room): room is RecentRoom => room !== null)
      .sort((a, b) => b.visitedAt - a.visitedAt);
  };

  const save = (rooms: readonly RecentRoom[]): void => {
    const kept = [...rooms].sort(roomPriority).slice(0, MAX_RECENT_ROOMS);
    storage.write(STORAGE_KEYS.rooms, kept.map(toRecord));
  };

  let onChange: (roomId: string, change: RoomChange) => void = () => {};

  const get = (roomId: string): RecentRoom | undefined =>
    list().find((room) => room.roomId === roomId);

  return {
    list,
    get,
    /** 사용자가 바꾼 것만 알린다. replace 는 알리지 않는다. */
    onChange(listener: (roomId: string, change: RoomChange) => void): void {
      onChange = listener;
    },
    /** 계정에서 받은 목록으로 통째로 바꾼다. */
    replace: save,
    /** 링크에 없는 키와 값은 저장된 것을 유지한다. */
    remember(
      room: RoomLink & { title?: string; showKeyGuide?: boolean; myMemberId?: string },
    ): void {
      const previous = get(room.roomId);
      const merged = {
        title: '',
        authorKey: createToken(),
        ...previous,
        ...room,
        visitedAt: now(),
      };
      save([merged, ...list().filter((item) => item.roomId !== room.roomId)]);
      if (worthSyncing(previous, merged)) onChange(room.roomId, 'saved');
    },
    /** 총무 키를 버린다. 계정에도 다시 보내, 서버가 이미 무효인 옛 키를 지우게 한다. */
    dropHostKey(roomId: string): void {
      const room = get(roomId);
      if (room?.hostKey === undefined) return;
      save([withoutHostKey(room), ...list().filter((item) => item.roomId !== roomId)]);
      onChange(roomId, 'saved');
    },
    /** 지운 방을 되돌린다. 연 시각도 그대로 두어 있던 자리로 돌아간다. */
    restore(room: RecentRoom): void {
      save([room, ...list().filter((item) => item.roomId !== room.roomId)]);
      onChange(room.roomId, 'saved');
    },
    remove(roomId: string): void {
      save(list().filter((room) => room.roomId !== roomId));
      onChange(roomId, 'removed');
    },
  };
}

export type RecentRooms = ReturnType<typeof createRecentRooms>;
