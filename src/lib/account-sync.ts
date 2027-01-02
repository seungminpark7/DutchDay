/**
 * 로그인한 계정과 이 기기의 최근 방 목록·지운 방 보관함·저장한 계좌·자주 쓰는 참여자·새 방 기본 설정·내 Gemini API 키를
 * 맞춘다(BACKEND_0C.md §12).
 *
 * - 로그인하지 않았으면 아무 요청도 하지 않는다. 방 화면은 늘 이 기기의 목록만 읽는다.
 * - 이 기기에 있던 것은 사용자가 합치기를 고른 때에만 계정에 보낸다. 함께 쓰는 기기에서 남의 방 링크와
 *   계좌가 내 계정에 섞이지 않는다. 합치지 않은 방은 held 에 적어 두고 다시 열어도 보내지 않는다.
 * - 바뀐 방과 새 방 기본 설정의 표시를 localStorage 에 남기고 보낸다. 연결이 끊겨도 다음에 다시 보낸다.
 * - 밀린 변경을 모두 보낸 뒤에 받는다. 그래서 받은 것이 곧 최신이다.
 */
import { ApiError } from './api';
import type { ApiClient } from './api';
import type { AccountView } from './api-types';
import { remoteGeminiKey } from './gemini-key-store';
import type { GeminiKeyStore } from './gemini-key-store';
import { hasLocalGrouping, loadGrouping } from './group-preference';
import { isToken } from './ids';
import { mergePeople, remotePeople } from './people';
import type { PeopleStore } from './people';
import { createRecoveryCheck } from './recovery-check';
import {
  deviceOnly,
  fromSynced,
  MAX_RECENT_ROOMS,
  roomPriority,
  toSynced,
  withoutHostKey,
} from './recent-rooms';
import type { RecentRoom, RecentRooms } from './recent-rooms';
import {
  createRemovedRooms,
  fromSyncedRemoved,
  mergeRemoved,
  toSyncedRemoved,
} from './removed-rooms';
import type { RemovalLoss, RemovedRoom, RemovedScope } from './removed-rooms';
import {
  fromSyncedDefaults,
  hasLocalDefaults,
  loadRoomDefaults,
  saveRoomDefaults,
  toSyncedDefaults,
} from './room-defaults';
import type { RoomDefaults } from './room-defaults';
import { mergeAccounts, remoteAccounts } from './saved-account';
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
  /** 로그인하기 전부터 이 기기에 있었고 합치기를 고르지 않은 방. */
  readonly held: readonly string[];
  /** 이 기기의 기록을 합치지 않겠다고 했다. 다시 로그인할 때까지 묻지 않는다. */
  readonly keepLocal: boolean;
  /** 지운 방 보관함에서 뺐다고 알려야 하는 방. 넣을 방은 보관함에 표시(unsent)가 있다. */
  readonly dropped: readonly string[];
  /** 이 기기의 계좌, 자주 쓰는 참여자, 설정을 계정으로 옮겨야 한다. */
  readonly presets: boolean;
  /** 새 방 기본 설정을 보내야 한다. */
  readonly defaults: boolean;
  /** '같은 금액 묶어 보기'를 보내야 한다. */
  readonly grouping: boolean;
  /** 마지막으로 모두 맞춘 시각. */
  readonly syncedAt: number | null;
}

/** saved: 계정에 있다, saving: 보내는 중이다, local: 이 기기에만 있다. */
export type RoomSaveState = 'saved' | 'saving' | 'local';

export interface AccountSnapshot {
  /** 로그인하지 않았으면 null. */
  readonly username: string | null;
  /** 보내지 못한 변경이 있다. */
  readonly waiting: boolean;
  readonly busy: boolean;
  readonly syncedAt: number | null;
  /** 아직 모르면 null. */
  readonly hasRecoveryCode: boolean | null;
  /** 이 기기에서 받은 새 복구 코드의 마지막 묶음을 확인하지 않고 나갔다. */
  readonly recoveryUnconfirmed: boolean;
  /** 계정에 합치지 않은 방의 수. */
  readonly heldRooms: number;
  /** 계정에 합치지 않은, 이 기기의 지운 방 보관함에 있는 방의 수. */
  readonly localRemoved: number;
  /** 이 기기에만 있는 계좌나 자주 쓰는 참여자가 있다. */
  readonly localPresets: boolean;
  /** 이 기기에만 있는 새 방 기본 설정이 있다. */
  readonly localSettings: boolean;
  /** 이 기기에만 있는 것을 합치지 않겠다고 해서 더 권하지 않는다. */
  readonly keepLocal: boolean;
  /** 이 기기의 데이터를 지운 횟수. 바뀌면 화면을 새로 그린다. */
  readonly wipes: number;
}

export interface AccountSyncOptions {
  readonly api: ApiClient;
  readonly storage: JsonStorage;
  readonly rooms: RecentRooms;
  readonly savedAccounts: SavedAccountStore;
  readonly people: PeopleStore;
  readonly geminiKey: GeminiKeyStore;
  /** 로그인했는지. 서버가 준 표시용 쿠키로 안다(session-marker.ts). */
  readonly hasSession: () => boolean;
  /** 서버가 로그인·로그아웃을 마쳤다고 답했다. 쿠키가 늦게 보여도 hasSession 이 바로 따른다. */
  readonly noteSession: (signedIn: boolean) => void;
  /** 표시용 쿠키를 지운다. 세션 쿠키는 HttpOnly 라 서버만 지울 수 있다. */
  readonly forgetSession: () => void;
  /** 이 기기에 저장한 것을 모두 지운다. */
  readonly wipe: () => void;
  readonly now?: () => number;
}

const tokens = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isToken) : []);
const without = (list: readonly string[], id: string): string[] =>
  list.filter((item) => item !== id);

/** 다시 보내도 결과가 같은 거절. 401 은 로그인이 끝난 것이고 429 는 잠시 뒤 다시 보낸다. */
const isRejected = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 426, 429].includes(error.status);

/** 보관함에서 뺄 방을 한 번에 보내는 수. 서버의 상한(MAX_REMOVED_DROPS)과 같다. */
const MAX_DROPS = 100;

/** 이름을 입력하는 동안 글자마다 보내지 않는다. */
const DEFAULTS_DELAY_MS = 500;

export function createAccountSync({
  api,
  storage,
  rooms,
  savedAccounts,
  people,
  geminiKey,
  hasSession,
  noteSession,
  forgetSession,
  wipe,
  now = Date.now,
}: AccountSyncOptions) {
  const listeners = new Set<() => void>();
  const removedRooms = createRemovedRooms(storage, now);
  const recoveryCheck = createRecoveryCheck(storage);
  /** 시작했거나 기다리는 동기화의 수. */
  let running = 0;
  let wipes = 0;
  let hasRecoveryCode: boolean | null = null;
  let defaultsTimer: ReturnType<typeof setTimeout> | undefined;

  /** 로그인한 동안 이 기기에 적어 둔 계정의 설정과 지운 방. */
  const dropAccountSettings = (): void => {
    removedRooms.forgetAccount();
    storage.remove(STORAGE_KEYS.accountDefaults);
    storage.remove(STORAGE_KEYS.accountGroupAmounts);
  };
  /**
   * 로그인이 끝났다. '이 기기에서 알림 받기'는 로그인해야 열리는 화면에만 있다. 남겨 두면 끌 수 없는 채로
   * 새 방의 알림이 계속 켜진다.
   */
  const dropSignedInSettings = (): void => {
    dropAccountSettings();
    storage.remove(STORAGE_KEYS.pushNewRooms);
  };
  // 앱을 닫은 사이 로그인이 끝났으면 계정의 설정을 쓰지 않는다.
  if (!hasSession()) dropSignedInSettings();

  const read = (): SyncState | null => {
    if (!hasSession()) return null;
    const value = storage.read(STORAGE_KEYS.accountSync);
    if (!isRecord(value) || typeof value.username !== 'string') return null;
    return {
      username: safeText(value.username),
      saved: tokens(value.saved),
      removed: tokens(value.removed),
      known: tokens(value.known),
      held: tokens(value.held),
      keepLocal: value.keepLocal === true,
      dropped: tokens(value.dropped),
      // 예전 화면은 로그인한 기기에도 계좌를 적어 두었다(account 표시). 계정으로 옮기고 기기에서 지운다.
      presets: value.presets === true || typeof value.account === 'boolean',
      defaults: value.defaults === true,
      grouping: value.grouping === true,
      syncedAt: typeof value.syncedAt === 'number' ? value.syncedAt : null,
    };
  };

  const unsentRooms = (): RemovedRoom[] =>
    removedRooms.list('account').filter((room) => room.unsent === true);

  const takeSnapshot = (): AccountSnapshot => {
    const state = read();
    const held = state?.held ?? [];
    return {
      username: state?.username ?? null,
      waiting:
        state !== null &&
        (state.saved.length > 0 ||
          state.removed.length > 0 ||
          state.dropped.length > 0 ||
          unsentRooms().length > 0 ||
          state.presets ||
          state.defaults ||
          state.grouping),
      busy: running > 0,
      syncedAt: state?.syncedAt ?? null,
      hasRecoveryCode: state ? hasRecoveryCode : null,
      recoveryUnconfirmed: state !== null && recoveryCheck.isPending(state.username),
      heldRooms: held.length > 0 ? rooms.list().filter((r) => held.includes(r.roomId)).length : 0,
      localRemoved: state ? removedRooms.list('local').length : 0,
      localPresets: savedAccounts.hasLocal() || people.hasLocal(),
      localSettings:
        (storage.read(STORAGE_KEYS.accountDefaults) === null && hasLocalDefaults(storage)) ||
        (storage.read(STORAGE_KEYS.accountGroupAmounts) === null && hasLocalGrouping(storage)),
      keepLocal: state?.keepLocal ?? false,
      wipes,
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

  const hasLocalData = (): boolean =>
    rooms.list().length > 0 ||
    removedRooms.list('local').length > 0 ||
    savedAccounts.hasLocal() ||
    people.hasLocal() ||
    hasLocalDefaults(storage) ||
    hasLocalGrouping(storage);

  /** 다른 계정으로 바뀌거나 로그아웃했다. 계정에서 받은 값을 잊는다. */
  const forgetMemory = (): void => {
    hasRecoveryCode = null;
    savedAccounts.reset();
    people.reset();
    geminiKey.reset();
    notify();
  };

  /** 로그인한 직후. merge 면 이 기기에 있던 것을 모두 보낼 것으로, 아니면 이 기기에만 둘 것으로 적는다. */
  const begin = (username: string, merge: boolean): void => {
    const here = rooms.list().map((room) => room.roomId);
    const state: SyncState = {
      username,
      saved: merge ? here : [],
      removed: [],
      known: [],
      held: merge ? [] : here,
      keepLocal: false,
      dropped: [],
      presets: merge,
      defaults: false,
      grouping: false,
      syncedAt: null,
    };
    storage.write(STORAGE_KEYS.accountSync, state);
    recoveryCheck.keepOnly(username);
    dropAccountSettings();
    forgetMemory();
    if (merge) removedRooms.moveToAccount();
  };

  /** 이 기기의 목록은 그대로 둔다. */
  const end = (): void => {
    noteSession(false);
    storage.remove(STORAGE_KEYS.accountSync);
    dropSignedInSettings();
    forgetMemory();
  };

  /** 서버가 확실히 거절한 변경은 버린다(기기에는 남는다). 나머지 실패는 그대로 던진다. */
  const settle = async <T>(request: Promise<T>): Promise<T | null> => {
    try {
      return await request;
    } catch (error) {
      if (!isRejected(error)) throw error;
      return null;
    }
  };

  const pushRooms = async (): Promise<void> => {
    for (let state = read(); state; state = read()) {
      const removed = state.removed[0];
      if (removed !== undefined) {
        await settle(api.deleteSyncedRoom(removed));
        update((latest) => ({
          removed: without(latest.removed, removed),
          known: without(latest.known, removed),
        }));
        continue;
      }
      if (state.saved.length === 0) return;
      const { saved } = state;
      const sending = () =>
        rooms
          .list()
          .filter((room) => saved.includes(room.roomId))
          .map(toSynced);
      const before = sending();
      const reply = before.length > 0 ? await settle(api.putSyncedRooms(before)) : null;
      const stored = reply?.savedRoomIds ?? [];
      // 보내는 사이에 또 바뀐 방은 표시를 남겨 다시 보낸다.
      const same = new Set(before.map((room) => JSON.stringify(room)));
      const changed = sending()
        .filter((room) => !same.has(JSON.stringify(room)))
        .map((room) => room.room_id);
      update((latest) => ({
        saved: latest.saved.filter((id) => !saved.includes(id) || changed.includes(id)),
        // 서버가 저장했다고 답한 방만 계정에 있는 것으로 본다.
        known: [...latest.known.filter((id) => !saved.includes(id)), ...stored],
      }));
    }
  };

  /** 옛 서버가 거절하면 계정에 두지 못한 방을 이 기기의 보관함에 남긴다. */
  const pushRemoved = async (withDrops: boolean): Promise<void> => {
    for (let state = read(); state; state = read()) {
      const dropped = withDrops ? state.dropped.slice(0, MAX_DROPS) : [];
      const sent = unsentRooms();
      if (sent.length === 0 && dropped.length === 0) return;
      const reply = await settle(
        api.putSettings({ removed_rooms: { put: sent.map(toSyncedRemoved), drop: dropped } }),
      );
      const before = new Set(sent.map((room) => JSON.stringify(room)));
      for (const room of unsentRooms()) {
        // 보내는 사이에 또 바뀐 방은 표시를 남겨 다시 보낸다.
        if (!before.has(JSON.stringify(room))) continue;
        removedRooms.drop('account', [room.roomId]);
        removedRooms.put(reply ? 'account' : 'local', { ...room, unsent: false });
      }
      update((latest) => ({ dropped: latest.dropped.filter((id) => !dropped.includes(id)) }));
    }
  };

  const pushDefaults = async (): Promise<void> => {
    while (read()?.defaults === true) {
      const current = () => toSyncedDefaults(loadRoomDefaults(storage));
      const sent = current();
      await settle(api.putSettings({ room_defaults: sent }));
      // 보내는 사이에 또 바꿨으면 표시를 남겨 한 번 더 보낸다.
      if (JSON.stringify(current()) === JSON.stringify(sent)) update(() => ({ defaults: false }));
    }
  };
  const pushGrouping = async (): Promise<void> => {
    while (read()?.grouping === true) {
      const sent = loadGrouping(storage);
      await settle(api.putSettings({ group_amounts: sent }));
      if (loadGrouping(storage) === sent) update(() => ({ grouping: false }));
    }
  };
  const push = async (): Promise<void> => {
    // 도중에 끊겨도 방 키가 계정의 목록과 보관함 가운데 한 곳에는 남게, 넣기를 먼저 하고 빼기를 나중에 한다.
    await pushRemoved(false);
    await pushRooms();
    await pushRemoved(true);
    await pushDefaults();
    await pushGrouping();
  };

  /** 아직 보내지 않은 이 기기의 변경은 그대로 두고 나머지는 계정의 것을 따른다. */
  const applyRemoved = (
    { settings }: AccountView,
    before: ReadonlyMap<string, RemovedRoom>,
    local: ReadonlyMap<string, RecentRoom>,
  ): void => {
    if (!settings?.removed_rooms || settings.unreadable) return;
    const dropped = read()?.dropped ?? [];
    const unsent = unsentRooms();
    const mine = new Set([...dropped, ...unsent.map((room) => room.roomId)]);
    const remote = settings.removed_rooms
      .filter((room) => !mine.has(room.room_id))
      .map((room) => ({
        ...fromSyncedRemoved(room),
        ...deviceOnly(before.get(room.room_id) ?? local.get(room.room_id)),
      }));
    removedRooms.replace('account', [...unsent, ...remote]);
  };

  const apply = (view: AccountView): void => {
    const state = read();
    if (!state) return;
    const local = new Map(rooms.list().map((room) => [room.roomId, room]));
    // 받는 사이에 이 기기에서 바꾼 방은 이 기기의 것이 최신이다.
    const mine = new Set([...state.saved, ...state.removed]);
    // 계정의 값이 깨져 읽지 못한 방은 지운 것이 아니다. 이 기기의 키를 다시 보내 고친다.
    const broken = view.unreadable_room_ids.filter(
      (id) => local.has(id) && !mine.has(id) && !state.held.includes(id),
    );
    const remote = view.rooms.filter((room) => !mine.has(room.room_id));
    // 이 기기의 총무 키가 계정에는 없는 방. 합치지 않은 방은 그대로 둔다.
    const hostOnlyHere = remote
      .filter(
        (room) =>
          room.host_key === undefined &&
          local.get(room.room_id)?.hostKey !== undefined &&
          !state.held.includes(room.room_id),
      )
      .map((room) => room.room_id);
    // 계정에 있던 방이면 다른 기기에서 총무를 넘긴 것이라 옛 키를 버린다. 계정이 이 기기의 키를 본 적이
    // 없으면 맞는 키일 수 있으므로, 버리지 않고 보내서 서버가 가리게 한다.
    const revoked = hostOnlyHere.filter((id) => state.known.includes(id));
    const unchecked = hostOnlyHere.filter((id) => !state.known.includes(id));
    const ids = new Set(remote.map((room) => room.room_id));
    const localOnly = [...local.values()].filter(
      ({ roomId }) =>
        !ids.has(roomId) &&
        (mine.has(roomId) ||
          state.held.includes(roomId) ||
          broken.includes(roomId) ||
          !state.known.includes(roomId)),
    );
    // 계정의 방이 많아도 이 기기에만 있는 방(총무 권한)을 밀어내지 않는다.
    const merged = remote
      .map((room) => {
        const here = { ...local.get(room.room_id), ...fromSynced(room) };
        return revoked.includes(room.room_id) ? withoutHostKey(here) : here;
      })
      .sort(roomPriority)
      .slice(0, Math.max(0, MAX_RECENT_ROOMS - localOnly.length));
    const before = new Map(removedRooms.list('account').map((room) => [room.roomId, room]));
    rooms.replace(
      // 다른 기기에서 되돌린 방도 이 기기에서 올린 지출을 계속 고치고 처음 연 날짜도 그대로 보인다.
      [...merged, ...localOnly].map((room) => ({
        ...deviceOnly(before.get(room.roomId)),
        ...room,
      })),
    );
    applyRemoved(view, before, local);

    hasRecoveryCode = view.has_recovery_code;
    savedAccounts.setRemote(remoteAccounts(view));
    people.setRemote(remotePeople(view));
    geminiKey.setRemote(remoteGeminiKey(view));
    const defaults = view.settings?.room_defaults;
    if (defaults && !state.defaults) {
      storage.write(STORAGE_KEYS.accountDefaults, fromSyncedDefaults(defaults));
    }
    const grouping = view.settings?.group_amounts;
    if (typeof grouping === 'boolean' && !state.grouping) {
      storage.write(STORAGE_KEYS.accountGroupAmounts, grouping);
    }
    const hostKeys = new Map(view.rooms.map((room) => [room.room_id, room.host_key]));
    update((latest) => ({
      username: view.username,
      known: view.rooms.map((room) => room.room_id),
      saved: [...new Set([...latest.saved, ...broken, ...unchecked])],
      // 계정에도 있는 방은 더 구별하지 않는다. 이 기기에만 총무 권한이 있으면 합치기를 고를 때까지 남긴다.
      held: latest.held.filter((id) => {
        const hostKey = local.get(id)?.hostKey;
        return !hostKeys.has(id) || (hostKey !== undefined && hostKey !== hostKeys.get(id));
      }),
    }));
  };

  const movePresets = async (): Promise<void> => {
    if (read()?.presets !== true) return;
    // 읽지 못한 계정의 값을 이 기기의 값으로 덮지 않는다. 설정은 내 API 키와 한 곳에서 읽는다.
    if (!savedAccounts.getSnapshot().unreadable) await savedAccounts.moveToAccount(mergeAccounts);
    if (!people.getSnapshot().unreadable) await people.moveToAccount(mergePeople);
    if (!geminiKey.getSnapshot().unreadable) {
      // 계정에 이미 저장한 설정이 있으면 계정의 것을 쓴다.
      const moving =
        hasLocalDefaults(storage) && storage.read(STORAGE_KEYS.accountDefaults) === null;
      if (moving) {
        storage.write(STORAGE_KEYS.accountDefaults, loadRoomDefaults(storage));
        update(() => ({ defaults: true }));
      }
      if (hasLocalGrouping(storage) && storage.read(STORAGE_KEYS.accountGroupAmounts) === null) {
        storage.write(STORAGE_KEYS.accountGroupAmounts, false);
        update(() => ({ grouping: true }));
      }
    }
    update(() => ({ presets: false }));
  };

  /** 두 보관함에서 찾는다. 둘 다 있으면 계정의 것으로 보고 빠진 키를 이 기기의 것에서 채운다. */
  const findRemoved = (roomId: string) => {
    const pick = (scope: RemovedScope): RemovedRoom | undefined =>
      removedRooms.list(scope).find((room) => room.roomId === roomId);
    const [mine, here] = [read() ? pick('account') : undefined, pick('local')];
    const room = mine && here ? mergeRemoved(mine, here) : (mine ?? here);
    return room && { room, scope: mine ? ('account' as const) : ('local' as const) };
  };
  /** 두 보관함에서 뺀다. 계정에도 알린다. */
  const dropRemoved = (roomIds: readonly string[]): void => {
    const inAccount = removedRooms
      .list('account')
      .map((room) => room.roomId)
      .filter((id) => roomIds.includes(id));
    removedRooms.drop('local', roomIds);
    removedRooms.drop('account', roomIds);
    if (inAccount.length > 0) {
      update((state) => ({ dropped: [...new Set([...state.dropped, ...inAccount])] }));
    }
  };
  /** 지금 지우면 어느 보관함에 넣을지. 계정에 합치지 않은 방은 이 기기의 보관함에 둔다. */
  const scopeFor = (roomId: string): RemovedScope => {
    const state = read();
    return state && !state.held.includes(roomId) ? 'account' : 'local';
  };
  /** 최근 방 목록에 있어 보관함에서 잃어도 되는지. 목록에 총무 키가 없고 보관함에 있으면 아니다. */
  const isListed = ({ roomId, hostKey }: RemovedRoom, listed: RecentRoom | undefined): boolean =>
    listed?.roomId === roomId && (hostKey === undefined || listed.hostKey !== undefined);
  /** 목록에 다시 들어온 방은 보이지 않는다. 목록에 총무 키가 없고 보관함에 있으면 남겨 되찾게 한다. */
  const listRemoved = (): RemovedRoom[] => {
    const here = new Map(rooms.list().map((room) => [room.roomId, room]));
    const found = new Map<string, RemovedRoom>();
    for (const room of [
      ...(read() ? removedRooms.list('account') : []),
      ...removedRooms.list('local'),
    ]) {
      const other = found.get(room.roomId);
      found.set(room.roomId, other ? mergeRemoved(other, room) : room);
    }
    return [...found.values()]
      .filter((room) => !isListed(room, here.get(room.roomId)))
      .sort((a, b) => b.removedAt - a.removedAt);
  };

  /** 요청은 한 번에 하나씩. 앞선 것이 실패해도 다음 것은 한다. */
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const tracked = async (): Promise<T> => {
      try {
        return await task();
      } finally {
        running -= 1;
        notify();
      }
    };
    running += 1;
    const result = queue.then(tracked, tracked);
    queue = result.catch(() => {});
    notify();
    return result;
  };

  const run = async (pull: boolean): Promise<void> => {
    if (!hasSession()) return;
    const started = wipes;
    try {
      if (!read()) {
        // 쿠키만 남고 이 기기의 기록은 지워졌다. 묻지 않고 합치지는 않는다.
        const { username } = await api.getAccount();
        if (wipes !== started || !hasSession()) return;
        begin(username, false);
      }
      await push();
      if (pull || read()?.presets === true) {
        const view = await api.getAccount();
        if (wipes !== started) return;
        apply(view);
        await movePresets();
        // 받아 보니 다시 보내야 하는 것(계정의 값이 깨진 방, 옮긴 설정)이 있을 수 있다.
        await push();
      }
      update(() => ({ syncedAt: now() }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) end();
      throw error;
    }
  };

  /** 화면 뒤에서 돈다. 실패하면 표시가 남아 다음에 다시 보낸다. */
  const background = (pull: boolean): void => {
    if (hasSession()) void enqueue(() => run(pull)).catch(() => {});
  };

  /** 오프라인에서 지우기를 고른 기기의 세션을 연결된 뒤에 끝낸다. */
  const finishSignOut = async (): Promise<void> => {
    if (storage.read(STORAGE_KEYS.pendingSignOut) !== true) return;
    await api.signOut();
    storage.remove(STORAGE_KEYS.pendingSignOut);
  };

  rooms.onChange((roomId, change) => {
    update((state) => {
      const held = state.held.includes(roomId);
      if (change === 'saved') {
        if (held) return {};
        return {
          saved: [...without(state.saved, roomId), roomId],
          removed: without(state.removed, roomId),
        };
      }
      return {
        saved: without(state.saved, roomId),
        held: without(state.held, roomId),
        ...((!held || state.known.includes(roomId)) && {
          removed: [...without(state.removed, roomId), roomId],
        }),
      };
    });
    background(false);
  });
  savedAccounts.onExpired(end);
  people.onExpired(end);
  geminiKey.onExpired(end);
  // 로그인하지 않은 동안 저장한 것도 합칠 수 있는 데이터다.
  savedAccounts.subscribe(notify);
  people.subscribe(notify);
  geminiKey.subscribe(notify);

  const enter = <T extends { username: string }>(
    request: () => Promise<T>,
    merge: boolean,
  ): Promise<T> =>
    enqueue(async () => {
      // 남은 로그아웃이 새 세션의 쿠키를 지우지 않게 먼저 끝낸다.
      await finishSignOut();
      const reply = await request();
      noteSession(true);
      begin(reply.username, merge);
      return reply;
    });

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: (): AccountSnapshot => snapshot,
    /** 로그인 폼에서 합치기를 물어볼 것이 있는지. */
    hasLocalData,
    /** 로그인하지 않았으면 null. */
    roomState(roomId: string): RoomSaveState | null {
      const state = read();
      if (!state) return null;
      const pending = state.saved.includes(roomId);
      if (pending) return running > 0 ? 'saving' : 'local';
      return state.known.includes(roomId) && !state.held.includes(roomId) ? 'saved' : 'local';
    },
    /** 지운 방 보관함. 최근에 지운 것부터. */
    listRemoved,
    /** 이 방들을 목록에서 지우면 보관함이 넘쳐 되찾을 수 없게 되는 방. */
    removalLoss(roomIds: readonly string[]): RemovalLoss {
      const removedAt = now();
      const list = rooms.list();
      const removing = list
        .filter(({ roomId }) => roomIds.includes(roomId))
        .map((room) => ({ ...room, removedAt }));
      const lost = (['account', 'local'] as const).flatMap((scope) =>
        removedRooms.overflow(
          scope,
          removing.filter(({ roomId }) => scopeFor(roomId) === scope),
        ),
      );
      const isRemoving = ({ roomId }: RemovedRoom): boolean => roomIds.includes(roomId);
      return {
        kept: lost.filter(
          (room) =>
            !isRemoving(room) &&
            !isListed(
              room,
              list.find(({ roomId }) => roomId === room.roomId),
            ),
        ),
        removing: lost.filter(isRemoving),
      };
    },
    /** 최근 방 목록에서 보관함으로 옮긴다. */
    removeRoom(roomId: string): void {
      const room = rooms.get(roomId);
      if (!room) return;
      const removed = { ...room, removedAt: now() };
      if (scopeFor(roomId) === 'account') {
        removedRooms.put('account', { ...removed, unsent: true });
        update((latest) => ({ dropped: without(latest.dropped, roomId) }));
      } else {
        removedRooms.put('local', removed);
      }
      rooms.remove(roomId);
      notify();
    },
    /** 보관함에서 최근 방 목록으로 되돌린다. 목록이 가득 차면 다른 방이 밀려나므로 되돌리지 않는다. */
    restoreRoom(roomId: string): 'restored' | 'full' | 'missing' {
      const found = findRemoved(roomId);
      if (!found) return 'missing';
      const listed = rooms.get(roomId);
      if (!listed && rooms.list().length >= MAX_RECENT_ROOMS) return 'full';
      // 합치기를 고르지 않은 방은 되돌려도 계정에 보내지 않는다.
      if (found.scope === 'local') {
        update((state) => ({ held: [...without(state.held, roomId), roomId] }));
      }
      dropRemoved([roomId]);
      rooms.restore({ ...found.room, ...listed });
      notify();
      return 'restored';
    },
    /** 보관함에서 되돌릴 수 없게 지운다. 서버에서 삭제한 방도 여기서 뺀다. */
    purgeRemoved(roomId: string): void {
      dropRemoved([roomId]);
      background(false);
      notify();
    },
    emptyRemoved(): void {
      dropRemoved([
        ...removedRooms.list('local').map((room) => room.roomId),
        ...removedRooms.list('account').map((room) => room.roomId),
      ]);
      background(false);
      notify();
    },
    /** 로그인했으면 계정에도 저장한다. 연결이 없으면 표시가 남아 다음에 보낸다. */
    changeRoomDefaults(patch: Partial<RoomDefaults>): void {
      const next = { ...loadRoomDefaults(storage), ...patch };
      if (read()) {
        storage.write(STORAGE_KEYS.accountDefaults, next);
        update(() => ({ defaults: true }));
        clearTimeout(defaultsTimer);
        defaultsTimer = setTimeout(() => background(false), DEFAULTS_DELAY_MS);
      } else {
        storage.remove(STORAGE_KEYS.accountDefaults);
        saveRoomDefaults(storage, next);
      }
      notify();
    },
    /** '같은 금액 묶어 보기'. 로그인했으면 이 값만 계정에 보낸다. */
    changeGrouping: (grouped: boolean): void => {
      if (read()) {
        storage.write(STORAGE_KEYS.accountGroupAmounts, grouped);
        update(() => ({ grouping: true }));
        background(false);
      } else {
        storage.remove(STORAGE_KEYS.accountGroupAmounts);
        storage.write(STORAGE_KEYS.groupAmounts, grouped);
      }
      notify();
    },
    /** 앱을 열거나 다시 볼 때 부른다. */
    refresh(): void {
      // 다른 탭에서 로그아웃했거나 로그인이 끝났으면 메모리에 남은 계정의 값(API 키)을 바로 잊는다.
      if (snapshot.username !== null && snapshot.username !== read()?.username) {
        if (!hasSession()) dropSignedInSettings();
        forgetMemory();
      }
      if (storage.read(STORAGE_KEYS.pendingSignOut) === true) {
        void enqueue(finishSignOut).catch(() => {});
      }
      background(true);
    },
    /** 사용자가 누른 동기화. 실패를 알려 준다. */
    sync: (): Promise<void> => enqueue(() => run(true)),
    /** 새 계정 화면의 아이디 중복 확인. 로그인 상태나 저장한 것은 바꾸지 않는다. */
    async checkUsername(username: string): Promise<boolean> {
      return (await api.checkUsername(username)).available;
    },
    /**
     * 복구 코드를 돌려준다. 다시 볼 수 없으므로 합치기를 기다리지 않고 바로 보여 준다. 새 코드를 받는 곳은
     * 모두 확인하지 않았다고 먼저 적고, 확인하면 confirmRecoveryCode 가 지운다.
     */
    async signUp(username: string, password: string, merge: boolean): Promise<string> {
      const reply = await enter(() => api.signUp(username, password), merge);
      recoveryCheck.mark(reply.username);
      background(true);
      return reply.recovery_code;
    },
    async signIn(username: string, password: string, merge: boolean): Promise<void> {
      await enter(() => api.signIn(username, password), merge);
      // 합치기가 실패해도 로그인은 됐다. 표시가 남아 다시 보낸다.
      await enqueue(() => run(true)).catch(() => {});
    },
    /** 새 복구 코드를 돌려준다. 이 기기도 로그아웃 상태로 남는다. */
    recover: (username: string, code: string, password: string): Promise<string> =>
      enqueue(async () => {
        const reply = await api.recoverAccount(username, code, password);
        recoveryCheck.mark(reply.username);
        return reply.recovery_code;
      }),
    renewRecoveryCode: (password: string): Promise<string> =>
      enqueue(async () => {
        const { recovery_code: code } = await api.renewRecoveryCode(password);
        hasRecoveryCode = true;
        const state = read();
        if (state) recoveryCheck.mark(state.username);
        return code;
      }),
    /** 새 복구 코드의 마지막 묶음을 맞게 적었다. */
    confirmRecoveryCode(username: string): void {
      recoveryCheck.confirm(username);
      notify();
    },
    signOutOthers: (): Promise<void> =>
      enqueue(async () => {
        await api.signOutOthers();
      }),
    /** 합치지 않고 남겨 둔 방·계좌·참여자를 계정에 합친다. */
    mergeLocal: (): Promise<void> =>
      enqueue(async () => {
        // 전에 계정의 보관함에서 지웠던 방도 이제 넣는 것이 최신이다. 넣자마자 빼지 않게 한다.
        const moving = removedRooms.list('local').map((room) => room.roomId);
        update((state) => ({
          saved: [...new Set([...state.saved, ...state.held])],
          held: [],
          dropped: state.dropped.filter((id) => !moving.includes(id)),
          presets: true,
        }));
        removedRooms.moveToAccount();
        await run(true);
      }),
    /** 합치지 않기로 했다. 이 기기의 것은 지우지도 보내지도 않고, 이 로그인 동안 권하지만 않는다. */
    declineMerge(): void {
      update(() => ({ keepLocal: true }));
      notify();
    },
    /** forget 이면 이 기기의 데이터도 지운다. 계정에 모두 보낸 뒤에만 지운다. */
    signOut: ({ forget }: { forget: boolean }): Promise<void> =>
      enqueue(async () => {
        if (forget) await push();
        else await push().catch(() => {});
        await api.signOut();
        if (forget) {
          wipes += 1;
          wipe();
        }
        recoveryCheck.forget();
        end();
      }),
    /**
     * 연결이 없어도 이 기기의 데이터를 바로 지운다. 보내지 못한 변경은 사라진다.
     * 세션 쿠키는 서버만 지울 수 있으므로, 표시를 남겨 연결되면 로그아웃한다.
     */
    forgetDevice(): void {
      wipes += 1;
      wipe();
      storage.write(STORAGE_KEYS.pendingSignOut, true);
      forgetSession();
      end();
      void enqueue(finishSignOut).catch(() => {});
    },
    /** 계정을 지워도 방과 이 기기의 목록은 남는다. */
    deleteAccount: (password: string): Promise<void> =>
      enqueue(async () => {
        await api.deleteAccount(password);
        // 계정과 함께 지운다. 보내지 못한 것도 이 기기에 남기지 않는다.
        removedRooms.clearAccount();
        recoveryCheck.forget();
        end();
      }),
  };
}

export type AccountSync = ReturnType<typeof createAccountSync>;
