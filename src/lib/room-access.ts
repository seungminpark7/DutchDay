/**
 * 방에 들어갈 때 어떤 키를 쓸지 정한다.
 *
 * 링크로 받은 키는 `GET /api/rooms/:roomId` 가 성공한 뒤에만 localStorage 에 저장한다. 그래서 틀린
 * 초대 링크를 붙여넣어도 저장해 둔 키를 덮어쓰지 않는다. 확인 전의 키는 이 탭(sessionStorage)에만
 * 두어, 연결이 끊겨 새로고침해도 주소창에서 지운 총무 키를 잃지 않는다.
 *
 * 서버는 총무 키가 틀려도 초대 키가 맞으면 200 을 주므로, 두 키는 반드시 하나씩 따로 확인한다.
 */
import type { ApiClient, RoomKeys } from './api';
import type { RoomView } from './api-types';
import { openHandover, tryKey } from './handover';
import type { HandoverStore } from './handover';
import { isToken } from './ids';
import type { RoomLink } from './links';
import type { RecentRooms } from './recent-rooms';
import type { ReissueStore } from './reissue';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

type KeyName = 'hostKey' | 'inviteKey';

export interface PendingLinks {
  get(roomId: string): RoomLink | undefined;
  put(link: RoomLink): void;
  remove(roomId: string): void;
}

export function createPendingLinks(storage: JsonStorage): PendingLinks {
  const all = (): Record<string, unknown> => {
    const value = storage.read(STORAGE_KEYS.pendingLinks);
    return isRecord(value) ? value : {};
  };
  const get = (roomId: string): RoomLink | undefined => {
    const entry = all()[roomId];
    if (!isRecord(entry)) return undefined;
    const { inviteKey, hostKey } = entry;
    return {
      roomId,
      ...(isToken(inviteKey) && { inviteKey }),
      ...(isToken(hostKey) && { hostKey }),
    };
  };
  return {
    get,
    put(link) {
      if (link.inviteKey === undefined && link.hostKey === undefined) return;
      storage.write(STORAGE_KEYS.pendingLinks, {
        ...all(),
        [link.roomId]: { ...get(link.roomId), ...link },
      });
    },
    remove(roomId) {
      const next = all();
      delete next[roomId];
      storage.write(STORAGE_KEYS.pendingLinks, next);
    },
  };
}

export interface AccessDependencies {
  readonly api: ApiClient;
  readonly rooms: RecentRooms;
  readonly pending: PendingLinks;
  readonly reissues: ReissueStore;
  readonly handovers: HandoverStore;
}

export type Access =
  | {
      readonly status: 'ok';
      readonly view: RoomView;
      /** 요청에 쓸 키. 총무 키는 서버가 확인한 경우에만 담는다. */
      readonly keys: RoomKeys;
      readonly isHost: boolean;
      /** 새로 받은 링크의 키가 맞지 않아 저장해 둔 키로 열었다. */
      readonly rejectedLink: boolean;
      /** 저장해 둔 총무 키가 더는 맞지 않는다(다른 기기에서 재발급). */
      readonly staleHostKey: boolean;
      /** 총무를 넘겼고, 새 총무 링크를 아직 전달하지 않았다. */
      readonly handingOver: boolean;
    }
  | { readonly status: 'nokey' }
  | { readonly status: 'denied' };

export async function openRoom(deps: AccessDependencies, roomId: string): Promise<Access> {
  const { api, rooms, pending, reissues, handovers } = deps;
  const before = rooms.get(roomId);
  const author = before?.authorKey === undefined ? {} : { authorKey: before.authorKey };
  // 총무를 넘기는 중이면 그 키가 먼저다. 목록의 키를 바꿀 수 있어 끝난 뒤에 목록을 다시 읽는다.
  const handover = await openHandover(deps, roomId, author);
  const stored = rooms.get(roomId);
  const link = pending.get(roomId);
  const reissue = reissues.get(roomId);
  const incoming: Record<KeyName, (string | undefined)[]> = {
    hostKey: [link?.hostKey, reissue?.body.new_host_key],
    inviteKey: [link?.inviteKey, reissue?.body.new_invite_key],
  };

  const verified: { hostKey?: string; inviteKey?: string } = {};
  const views: Partial<Record<KeyName, RoomView>> = handover ? { hostKey: handover.view } : {};
  let rejectedLink = false;
  let tried = handover !== null;

  // 1. 저장해 둔 것과 다른 새 키를 먼저 확인한다.
  for (const name of ['hostKey', 'inviteKey'] as const) {
    for (const key of incoming[name]) {
      if (key === undefined || key === stored?.[name]) continue;
      if (name === 'hostKey' && handover) {
        // 맞는 총무 키는 하나뿐이다. 내가 보낸 새 총무 링크를 눌러도 전달하는 중인 상태를 지킨다.
        rejectedLink ||= key === link?.hostKey && key !== handover.hostKey;
        continue;
      }
      tried = true;
      const view = await tryKey(api, roomId, { [name]: key, ...author });
      if (view) {
        verified[name] = key;
        views[name] = view;
        break;
      }
      if (key === link?.[name]) rejectedLink = true;
    }
  }

  // 2. 새 키가 없거나 맞지 않으면 저장해 둔 키를 쓴다.
  const hostKey = handover?.hostKey ?? verified.hostKey ?? stored?.hostKey;
  const inviteKey = verified.inviteKey ?? stored?.inviteKey;
  if (hostKey !== undefined && !views.hostKey) {
    tried = true;
    const view = await tryKey(api, roomId, { hostKey, ...author });
    if (view) views.hostKey = view;
  }
  const isHost = views.hostKey !== undefined;
  let view = views.hostKey ?? views.inviteKey;
  if (!view && inviteKey !== undefined) {
    tried = true;
    view = (await tryKey(api, roomId, { inviteKey, ...author })) ?? undefined;
  }

  // 여기까지 왔으면 모든 답이 확정이다. 확인 전 키는 더 들고 있지 않는다.
  pending.remove(roomId);
  if (!tried) return { status: 'nokey' };
  if (!view) return { status: 'denied' };

  rooms.remember({ roomId, title: view.room.title, ...verified });
  const authorKey = rooms.get(roomId)?.authorKey;
  // 재발급한 새 키가 저장됐거나, 옛 키가 아직 살아 있으면(적용되지 않음) 기록을 지운다.
  reissues.remove(roomId);
  return {
    status: 'ok',
    view,
    keys: {
      ...(inviteKey !== undefined && { inviteKey }),
      ...(isHost && { hostKey }),
      ...(authorKey !== undefined && { authorKey }),
    },
    isHost,
    rejectedLink,
    staleHostKey: hostKey !== undefined && !isHost,
    handingOver: handover !== null && handovers.get(roomId)?.hostKey === handover.hostKey,
  };
}
