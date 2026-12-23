/**
 * 로그인한 계정과 이 기기의 최근 방 목록·저장한 계좌를 맞춘다(BACKEND_0C.md §12).
 *
 * - 로그인하지 않았으면 아무 요청도 하지 않는다. 화면은 늘 이 기기의 목록만 읽는다.
 * - 바뀐 항목의 표시를 localStorage 에 남기고 보낸다. 연결이 끊겨도 다음에 다시 보낸다.
 * - 밀린 변경을 모두 보낸 뒤에 받는다. 그래서 받은 것이 곧 최신이다.
 */
import { ApiError } from './api';
import type { ApiClient } from './api';
import type { AccountView, SyncedRoom } from './api-types';
import { isToken } from './ids';
import type { RecentRoom, RecentRooms } from './recent-rooms';
import type { SavedAccountStore } from './saved-account';
import { isRecord, safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

interface SyncState {
  readonly username: string;
  /** 보내야 하는 방. */
  readonly saved: readonly string[];
  /** 목록에서 지웠다고 알려야 하는 방. */
  readonly removed: readonly string[];
  /** 계정에 있다고 확인한 방. 여기 있다가 계정에서 사라졌으면 다른 기기에서 지운 것이다. */
  readonly known: readonly string[];
  /** 저장한 계좌가 바뀌었다. */
  readonly account: boolean;
}

export interface AccountSnapshot {
  /** 로그인하지 않았으면 null. */
  readonly username: string | null;
  /** 보내지 못한 변경이 있다. */
  readonly waiting: boolean;
}

export interface AccountSyncOptions {
  readonly api: ApiClient;
  readonly storage: JsonStorage;
  readonly rooms: RecentRooms;
  readonly savedAccount: SavedAccountStore;
  /** 서버가 준 표시용 쿠키가 있는지. */
  readonly hasSession: () => boolean;
}

const tokens = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isToken) : []);
const without = (list: readonly string[], id: string): string[] =>
  list.filter((item) => item !== id);

const toSynced = (room: RecentRoom): SyncedRoom => ({
  room_id: room.roomId,
  title: room.title,
  ...(room.inviteKey !== undefined && { invite_key: room.inviteKey }),
  ...(room.hostKey !== undefined && { host_key: room.hostKey }),
  ...(room.myMemberId !== undefined && { my_member_id: room.myMemberId }),
  visited_at: room.visitedAt,
});

const fromSynced = (room: SyncedRoom): RecentRoom => ({
  roomId: room.room_id,
  title: room.title,
  ...(room.invite_key !== undefined && { inviteKey: room.invite_key }),
  ...(room.host_key !== undefined && { hostKey: room.host_key }),
  ...(room.my_member_id !== undefined && { myMemberId: room.my_member_id }),
  visitedAt: room.visited_at,
});

/** 다시 보내도 결과가 같은 거절. 401 은 로그인이 끝난 것이고 429 는 잠시 뒤 다시 보낸다. */
const isRejected = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 426, 429].includes(error.status);

export function createAccountSync({
  api,
  storage,
  rooms,
  savedAccount,
  hasSession,
}: AccountSyncOptions) {
  const listeners = new Set<() => void>();

  const read = (): SyncState | null => {
    if (!hasSession()) return null;
    const value = storage.read(STORAGE_KEYS.accountSync);
    if (!isRecord(value) || typeof value.username !== 'string') return null;
    return {
      username: safeText(value.username),
      saved: tokens(value.saved),
      removed: tokens(value.removed),
      known: tokens(value.known),
      account: value.account === true,
    };
  };

  const takeSnapshot = (): AccountSnapshot => {
    const state = read();
    return {
      username: state?.username ?? null,
      waiting:
        state !== null && (state.saved.length > 0 || state.removed.length > 0 || state.account),
    };
  };
  let snapshot = takeSnapshot();
  const notify = (): void => {
    snapshot = takeSnapshot();
    for (const listener of listeners) listener();
  };

  /** 다른 요청을 기다리는 사이에 바뀌었을 수 있으므로 늘 저장된 값에 덧붙인다. */
  const update = (change: (state: SyncState) => Partial<SyncState>): void => {
    const state = read();
    if (!state) return;
    storage.write(STORAGE_KEYS.accountSync, { ...state, ...change(state) });
  };

  /** 로그인한 직후: 이 기기에 있던 것을 모두 보낼 것으로 표시한다. */
  const begin = (username: string): void => {
    const state: SyncState = {
      username,
      saved: rooms.list().map((room) => room.roomId),
      removed: [],
      known: [],
      account: savedAccount.local() !== null,
    };
    storage.write(STORAGE_KEYS.accountSync, state);
    notify();
  };

  /** 이 기기의 목록은 그대로 둔다. */
  const end = (): void => {
    storage.remove(STORAGE_KEYS.accountSync);
    savedAccount.forgetRemote();
    notify();
  };

  /** 서버가 확실히 거절한 변경은 버린다(기기에는 남는다). 나머지 실패는 그대로 던진다. */
  const settle = async (request: Promise<unknown>): Promise<void> => {
    try {
      await request;
    } catch (error) {
      if (!isRejected(error)) throw error;
    }
  };

  const push = async (): Promise<void> => {
    for (let state = read(); state; state = read()) {
      const removed = state.removed[0];
      if (removed !== undefined) {
        await settle(api.deleteSyncedRoom(removed));
        update((now) => ({
          removed: without(now.removed, removed),
          known: without(now.known, removed),
        }));
        continue;
      }
      if (state.saved.length > 0) {
        const { saved } = state;
        const sending = () =>
          rooms
            .list()
            .filter((room) => saved.includes(room.roomId))
            .map(toSynced);
        const before = sending();
        if (before.length > 0) await settle(api.putSyncedRooms(before));
        // 보내는 사이에 또 바뀐 방은 표시를 남겨 다시 보낸다.
        const same = new Set(before.map((room) => JSON.stringify(room)));
        const changed = sending()
          .filter((room) => !same.has(JSON.stringify(room)))
          .map((room) => room.room_id);
        update((now) => ({
          saved: now.saved.filter((id) => !saved.includes(id) || changed.includes(id)),
        }));
        continue;
      }
      if (!state.account) return;
      const before = savedAccount.local();
      await settle(
        before
          ? api.putSavedAccount({
              bank_name: before.bank,
              account_no: before.accountNo,
              account_holder: before.holder,
              kakaopay_link: before.kakaopayLink || null,
              saved_at: before.savedAt,
            })
          : api.deleteSavedAccount(),
      );
      if (JSON.stringify(savedAccount.local()) === JSON.stringify(before)) {
        update(() => ({ account: false }));
      }
    }
  };

  const apply = (view: AccountView): void => {
    const state = read();
    if (!state) return;
    const local = new Map(rooms.list().map((room) => [room.roomId, room]));
    // 받는 사이에 이 기기에서 바꾼 방은 이 기기의 것이 최신이다.
    const mine = new Set([...state.saved, ...state.removed]);
    const remote = view.rooms.filter((room) => !mine.has(room.room_id));
    const ids = new Set(remote.map((room) => room.room_id));
    rooms.replace([
      ...remote.map((room) => ({ ...local.get(room.room_id), ...fromSynced(room) })),
      ...[...local.values()].filter(
        ({ roomId }) => !ids.has(roomId) && (mine.has(roomId) || !state.known.includes(roomId)),
      ),
    ]);
    if (!state.account) {
      const account = view.saved_account;
      savedAccount.applyRemote(
        account && {
          bank: account.bank_name,
          accountNo: account.account_no,
          holder: account.account_holder,
          kakaopayLink: account.kakaopay_link ?? '',
          savedAt: account.saved_at,
        },
      );
    }
    update(() => ({ username: view.username, known: view.rooms.map((room) => room.room_id) }));
  };

  /** 요청은 한 번에 하나씩. 앞선 것이 실패해도 다음 것은 한다. */
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task);
    queue = result.catch(() => {});
    return result;
  };

  const run = async (pull: boolean): Promise<void> => {
    if (!hasSession()) return;
    try {
      if (!read()) {
        // 쿠키만 남고 이 기기의 기록은 지워졌다. 처음 로그인한 것처럼 합친다.
        begin((await api.getAccount()).username);
      }
      await push();
      if (pull) apply(await api.getAccount());
      notify();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) end();
      else notify();
      throw error;
    }
  };

  /** 화면 뒤에서 돈다. 실패하면 표시가 남아 다음에 다시 보낸다. */
  const background = (pull: boolean): void => {
    if (hasSession()) void enqueue(() => run(pull)).catch(() => {});
  };

  rooms.onChange((roomId, change) => {
    update((state) =>
      change === 'saved'
        ? {
            saved: [...without(state.saved, roomId), roomId],
            removed: without(state.removed, roomId),
          }
        : {
            saved: without(state.saved, roomId),
            removed: [...without(state.removed, roomId), roomId],
          },
    );
    background(false);
  });
  savedAccount.onChange(() => {
    update(() => ({ account: true }));
    background(false);
  });

  const enter = (request: () => Promise<{ username: string }>): Promise<void> =>
    enqueue(async () => {
      begin((await request()).username);
      // 합치기가 실패해도 로그인은 됐다. 표시가 남아 다시 보낸다.
      await run(true).catch(() => {});
    });

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: (): AccountSnapshot => snapshot,
    /** 앱을 열거나 다시 볼 때 부른다. */
    refresh: (): void => background(true),
    signUp: (username: string, password: string) => enter(() => api.signUp(username, password)),
    signIn: (username: string, password: string) => enter(() => api.signIn(username, password)),
    /** forget 이면 이 기기의 목록과 계좌도 지운다. 계정에 모두 보낸 뒤에만 지운다. */
    signOut: ({ forget }: { forget: boolean }): Promise<void> =>
      enqueue(async () => {
        if (forget) await push();
        else await push().catch(() => {});
        await api.signOut();
        end();
        if (!forget) return;
        rooms.replace([]);
        savedAccount.clear();
        notify();
      }),
    /** 탈퇴해도 방과 이 기기의 목록은 남는다. */
    deleteAccount: (): Promise<void> =>
      enqueue(async () => {
        await api.deleteAccount();
        end();
      }),
  };
}

export type AccountSync = ReturnType<typeof createAccountSync>;
