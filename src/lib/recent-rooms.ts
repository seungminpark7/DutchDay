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
function toRecord(value: unknown): RecentRoom | null {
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
    remove(roomId: string): void {
      save(list().filter((room) => room.roomId !== roomId));
      onChange(roomId, 'removed');
    },
  };
}

export type RecentRooms = ReturnType<typeof createRecentRooms>;
