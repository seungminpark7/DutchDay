/**
 * 총무 넘기기(BACKEND_0C.md §3.1). 역할과 총무 키를 요청 하나로 함께 바꾸고, 새 총무 링크를 전달할 때까지
 * 새 키를 이 기기에 남긴다.
 *
 * - 새 키는 보내기 전에 적는다. 응답을 잃으면 다음에 방을 열거나 다시 누를 때 어느 키가 맞는지 확인한다.
 * - 넘기는 중인 키는 이 기록에만 둔다. 최근 방 목록에 넣으면 계정과 다른 기기로 퍼져 거둘 수 없다.
 * - 새 키를 버리는 것은 '전달했어요'를 눌렀거나, 서버가 그 키를 쓰지 않는다고 확인한 때뿐이다.
 */
import { ApiError } from './api';
import type { ApiClient, RoomKeys } from './api';
import type { RoomView } from './api-types';
import { createToken, isToken } from './ids';
import type { RecentRooms } from './recent-rooms';
import { hostId } from './room-view';
import { isRecord, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

interface HandoverRequest {
  readonly opId: string;
  readonly version: number;
  readonly memberId: string;
  readonly hostKey: string;
}

export interface Handover {
  /** 서버가 받아들인 새 총무 키. 아직 새 총무에게 전하지 않았다. */
  readonly hostKey?: string;
  /** 보냈지만 결과를 확인하지 못한 요청. */
  readonly next?: HandoverRequest;
}

export interface HandoverStore {
  get(roomId: string): Handover | undefined;
  put(roomId: string, handover: Handover): void;
  remove(roomId: string): void;
  /** 아직 전달하지 않은 새 총무 키가 이 기기에 있다. 결과를 모르는 요청의 키도 센다. */
  hasUndelivered(): boolean;
}

function toRequest(value: unknown): HandoverRequest | null {
  if (!isRecord(value)) return null;
  const { opId, version, memberId, hostKey } = value;
  return isToken(opId) && typeof version === 'number' && isToken(memberId) && isToken(hostKey)
    ? { opId, version, memberId, hostKey }
    : null;
}

export function createHandoverStore(storage: JsonStorage): HandoverStore {
  const all = (): Record<string, unknown> => {
    const value = storage.read(STORAGE_KEYS.handover);
    return isRecord(value) ? value : {};
  };
  const get = (roomId: string): Handover | undefined => {
    const entry = all()[roomId];
    if (!isRecord(entry)) return undefined;
    const { hostKey } = entry;
    const next = toRequest(entry.next);
    if (!isToken(hostKey) && !next) return undefined;
    return { ...(isToken(hostKey) && { hostKey }), ...(next && { next }) };
  };
  return {
    get,
    hasUndelivered: () => Object.keys(all()).some((roomId) => get(roomId) !== undefined),
    put(roomId, handover) {
      storage.write(STORAGE_KEYS.handover, { ...all(), [roomId]: handover });
    },
    remove(roomId) {
      const { [roomId]: found, ...rest } = all();
      if (found === undefined) return;
      if (Object.keys(rest).length === 0) storage.remove(STORAGE_KEYS.handover);
      else storage.write(STORAGE_KEYS.handover, rest);
    },
  };
}

export interface HandoverDependencies {
  readonly api: ApiClient;
  readonly rooms: RecentRooms;
  readonly handovers: HandoverStore;
}

const isRevoked = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 401 || error.status === 403);

/** 키가 거부되면 null. 그 밖의 실패(연결, 없는 방)는 그대로 던진다. */
export async function tryKey(
  api: ApiClient,
  roomId: string,
  keys: RoomKeys,
): Promise<RoomView | null> {
  try {
    return await api.getRoom(roomId, keys);
  } catch (error) {
    if (isRevoked(error)) return null;
    throw error;
  }
}

/** 새 키가 총무 키가 됐다. 총무가 나면 내 것으로 두고, 아니면 전달할 때까지 이 기록에만 둔다. */
function settle(
  { rooms, handovers }: HandoverDependencies,
  roomId: string,
  hostKey: string,
  hostMemberId: string,
): void {
  if (rooms.get(roomId)?.myMemberId === hostMemberId) {
    rooms.remember({ roomId, hostKey });
    handovers.remove(roomId);
  } else {
    handovers.put(roomId, { hostKey });
    rooms.dropHostKey(roomId);
  }
}

/** 부르기 전에 이 기기의 '나'(myMemberId)를 정해 두어야 한다. */
export async function handOver(
  deps: HandoverDependencies,
  roomId: string,
  keys: RoomKeys,
  version: number,
  memberId: string,
): Promise<void> {
  const { api, handovers } = deps;
  const before = handovers.get(roomId);
  const last = before?.next;
  const next: HandoverRequest =
    last?.version === version && last.memberId === memberId
      ? last
      : {
          opId: createToken(),
          version,
          memberId,
          // 결과를 모르는 요청이 있으면 같은 키를 쓴다. 어느 쪽이 적용돼도 키를 잃지 않는다.
          hostKey: last?.hostKey ?? createToken(),
        };
  handovers.put(roomId, { ...before, next });
  const send = (using: RoomKeys): Promise<unknown> =>
    api.patchRoom(
      roomId,
      using,
      { opId: next.opId, version: next.version },
      { host_member_id: next.memberId, new_host_key: next.hostKey },
    );
  try {
    await send(keys);
  } catch (error) {
    // 앞서 보낸 요청이 적용됐으면 옛 키가 막히고 새 키가 맞는다. 실패한 기록은 openHandover 가 정리한다.
    if (!isRevoked(error)) throw error;
    try {
      await send({ hostKey: next.hostKey });
    } catch (retry) {
      if (retry instanceof ApiError && retry.status === 0) throw retry;
      // 서버가 새 키로도 거절했다(예: 앞의 요청이 이미 이 키를 쓴다). 쓰던 키가 막힌 것은 확실하므로 그
      // 오류로 알려, 화면이 키부터 다시 확인하고 이미 넘어간 상태를 보여 주게 한다.
      throw error;
    }
  }
  settle(deps, roomId, next.hostKey, next.memberId);
}

/**
 * 방을 열 때, 넘기던 총무의 키 가운데 지금 맞는 것을 찾는다. 기록이 없거나 맞는 키가 없으면 null 이다.
 *
 * 쓰던 키를 먼저 본다. 그 키가 막힌 뒤에는 버전이 이미 올라가 늦게 도착한 요청이 적용될 수 없으므로, 새
 * 키까지 틀리면 다른 곳에서 총무 링크를 바꾼 것이다.
 */
export async function openHandover(
  deps: HandoverDependencies,
  roomId: string,
  author: Pick<RoomKeys, 'authorKey'>,
): Promise<{ readonly hostKey: string; readonly view: RoomView } | null> {
  const { api, rooms, handovers } = deps;
  const found = handovers.get(roomId);
  if (!found) return null;
  const { next } = found;
  /** 확인하는 사이에 '전달했어요'를 눌렀거나 다시 넘겼으면 그 결과를 따른다. */
  const unchanged = (): boolean => JSON.stringify(handovers.get(roomId)) === JSON.stringify(found);

  const current = found.hostKey ?? rooms.get(roomId)?.hostKey;
  const view =
    current === undefined ? null : await tryKey(api, roomId, { hostKey: current, ...author });
  if (current !== undefined && view) {
    if (!unchanged()) return null;
    // 버전이 그대로면 보낸 요청이 아직 도착하지 않은 것일 수 있어 새 키를 버리지 않는다.
    if (next && next.version !== view.room.version) {
      if (found.hostKey === undefined) handovers.remove(roomId);
      else handovers.put(roomId, { hostKey: found.hostKey });
    }
    return { hostKey: current, view };
  }
  const moved = next && (await tryKey(api, roomId, { hostKey: next.hostKey, ...author }));
  if (!unchanged()) return null;
  if (!next || !moved) {
    handovers.remove(roomId);
    return null;
  }
  settle(deps, roomId, next.hostKey, hostId(moved.members));
  return { hostKey: next.hostKey, view: moved };
}

/**
 * 새 총무 링크를 전했다. 이 기기와 계정에서 총무 키를 버린다. 다시 넘기던 요청의 결과를 몰라 화면의
 * 링크가 이미 바뀌었으면 버리지 않고 false 를 돌려준다. 그때는 방을 다시 열어 새 링크를 보여 준다.
 */
export async function finishHandover(
  { api, rooms, handovers }: HandoverDependencies,
  roomId: string,
): Promise<boolean> {
  const { hostKey, next } = handovers.get(roomId) ?? {};
  if (next && (hostKey === undefined || !(await tryKey(api, roomId, { hostKey })))) return false;
  handovers.remove(roomId);
  rooms.dropHostKey(roomId);
  return true;
}
