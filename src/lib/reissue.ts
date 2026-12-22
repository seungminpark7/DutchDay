/**
 * 키 재발급(BACKEND_0C.md §3). 응답을 잃으면 새 키를 잃을 수 있으므로 보내기 전에 저장하고,
 * 옛 키가 거부되면 새 키로 같은 요청(op_id·본문)을 다시 보낸다.
 */
import { ApiError } from './api';
import type { ApiClient, RoomKeys } from './api';
import type { ReissueKeysBody } from './api-types';
import { createToken, isToken } from './ids';
import type { RecentRooms } from './recent-rooms';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export interface PendingReissue {
  readonly opId: string;
  readonly version: number;
  readonly body: ReissueKeysBody;
}

export interface ReissueStore {
  get(roomId: string): PendingReissue | undefined;
  put(roomId: string, reissue: PendingReissue): void;
  remove(roomId: string): void;
}

export function createReissueStore(storage: JsonStorage): ReissueStore {
  const all = (): Record<string, unknown> => {
    const value = storage.read(STORAGE_KEYS.reissue);
    return isRecord(value) ? value : {};
  };
  return {
    get(roomId) {
      const entry = all()[roomId];
      if (!isRecord(entry) || !isRecord(entry.body)) return undefined;
      const { opId, version, body } = entry;
      if (!isToken(opId) || typeof version !== 'number') return undefined;
      const { new_invite_key: invite, new_host_key: host } = body;
      return {
        opId,
        version,
        body: {
          ...(isToken(invite) && { new_invite_key: invite }),
          ...(isToken(host) && { new_host_key: host }),
        },
      };
    },
    put(roomId, reissue) {
      storage.write(STORAGE_KEYS.reissue, { ...all(), [roomId]: reissue });
    },
    remove(roomId) {
      const next = all();
      if (!(roomId in next)) return;
      delete next[roomId];
      storage.write(STORAGE_KEYS.reissue, next);
    },
  };
}

export type ReissueTarget = 'invite' | 'host' | 'both';

export async function reissueKeys(
  deps: { api: ApiClient; rooms: RecentRooms; reissues: ReissueStore },
  roomId: string,
  keys: RoomKeys,
  version: number,
  target: ReissueTarget,
): Promise<void> {
  const { api, rooms, reissues } = deps;
  // 끝나지 않은 재발급이 있으면 새로 만들지 않고 그 요청을 다시 보낸다.
  const pending = reissues.get(roomId) ?? {
    opId: createToken(),
    version,
    body: {
      ...(target !== 'host' && { new_invite_key: createToken() }),
      ...(target !== 'invite' && { new_host_key: createToken() }),
    },
  };
  reissues.put(roomId, pending);
  const { new_invite_key: inviteKey, new_host_key: hostKey } = pending.body;
  const send = (using: RoomKeys): Promise<unknown> =>
    api.reissueKeys(roomId, using, { opId: pending.opId, version: pending.version }, pending.body);
  try {
    try {
      await send(keys);
    } catch (error) {
      const revoked = error instanceof ApiError && (error.status === 401 || error.status === 403);
      if (!revoked || hostKey === undefined) throw error;
      await send({ hostKey });
    }
  } catch (error) {
    // 서버가 확실히 거절한 요청만 버린다. 연결 실패·서버 오류는 적용됐을 수 있다.
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      reissues.remove(roomId);
    }
    throw error;
  }
  rooms.remember({
    roomId,
    ...(inviteKey !== undefined && { inviteKey }),
    ...(hostKey !== undefined && { hostKey }),
  });
  reissues.remove(roomId);
}
