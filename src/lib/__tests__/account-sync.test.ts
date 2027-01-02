import { describe, expect, it, vi } from 'vitest';
import { createAccountSync } from '../account-sync';
import { ApiError } from '../api';
import type { ApiClient } from '../api';
import type { AccountView, SyncedAccount, SyncedPeople, SyncedRoom } from '../api-types';
import { createGeminiKey } from '../gemini-key-store';
import { loadGrouping } from '../group-preference';
import { createPeople, saveGroup } from '../people';
import { MAX_SAVED_ACCOUNTS } from '../preset-limits';
import { createPushMarks } from '../push-marks';
import { MAX_RECENT_ROOMS, createRecentRooms } from '../recent-rooms';
import { MAX_REMOVED_ROOMS, REMOVED_ROOM_TTL_MS } from '../removed-rooms';
import { loadRoomDefaults, PLAIN_DEFAULTS, saveRoomDefaults } from '../room-defaults';
import { createSavedAccounts, putAccount, removeAccount } from '../saved-account';
import { COOKIE_LAG_MS, createSessionMarker } from '../session-marker';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';
import { FAKE_ACCOUNT, KAKAO } from './view-fixture';

const ACCOUNT = { bank: '국민', accountNo: FAKE_ACCOUNT, holder: '김지영', kakaopayLink: KAKAO };
const PASSWORD = 'password';

/** 계정 하나를 가진 서버. 합치기 규칙은 src/worker/__tests__/account.test.ts 가 확인한다. */
class Server {
  rooms = new Map<string, SyncedRoom>();
  accounts: { version: number; accounts: readonly SyncedAccount[]; unreadable: boolean } = {
    version: 0,
    accounts: [],
    unreadable: false,
  };
  people: SyncedPeople & { version: number; unreadable: boolean } = {
    version: 0,
    names: [],
    groups: [],
    unreadable: false,
  };
  /** undefined 면 설정이 생기기 전의 계정이다. */
  settings: AccountView['settings'];
  unreadableRooms: string[] = [];
  /** 이 방들은 저장하지 않는다(맞는 키가 없는 방). */
  refused = new Set<string>();
  /** 지운 방 보관함이 생기기 전의 서버. */
  outdated = false;
  /** 다음 요청부터 이 오류로 답한다. */
  failure: ApiError | null = null;
  calls: string[] = [];

  view(): AccountView {
    return {
      username: 'jiyoung',
      has_recovery_code: true,
      rooms: [...this.rooms.values()],
      unreadable_room_ids: this.unreadableRooms,
      saved_accounts: this.accounts,
      people: this.people,
      ...(this.settings && { settings: this.settings }),
    };
  }
}

function device(server: Server, clock = { now: 1000 }) {
  const backend = memoryStore();
  const storage = createJsonStorage(backend);
  const rooms = createRecentRooms(storage, () => clock.now);
  /** 서버가 정한 로그인 쿠키. */
  let signedIn = false;
  /** 아직 화면에 보이지 않은 쿠키의 옛 값. WebKit 은 Set-Cookie 를 document.cookie 에 늦게 옮긴다. */
  let stale: boolean | null = null;
  const call = <T>(name: string, run: () => T): Promise<T> => {
    server.calls.push(name);
    if (server.failure) return Promise.reject(server.failure);
    return new Promise((resolve, reject) => {
      try {
        resolve(run());
      } catch (error) {
        reject(error as Error);
      }
    });
  };
  const leave = (name: string) =>
    call(name, () => {
      signedIn = false;
      return { ok: true };
    });
  const versioned = (now: { version: number }, base: number): number => {
    if (now.version !== base) throw new ApiError(409, 'VERSION_CONFLICT', '');
    return base + 1;
  };
  const enter = (username: string) =>
    call('enter', () => {
      signedIn = true;
      return { username, recovery_code: 'CODE-1' };
    });
  const partial: Partial<ApiClient> = {
    signIn: enter,
    signUp: enter,
    recoverAccount: (username) => call('recover', () => ({ username, recovery_code: 'CODE-2' })),
    renewRecoveryCode: () => call('renew', () => ({ recovery_code: 'CODE-3' })),
    signOut: () => leave('signOut'),
    deleteAccount: () => leave('deleteAccount'),
    getAccount: () => call('get', () => server.view()),
    putSyncedRooms: (list) =>
      call('putRooms', () => {
        const stored = list.filter((room) => !server.refused.has(room.room_id));
        for (const room of stored) {
          server.rooms.set(room.room_id, room);
          server.unreadableRooms = server.unreadableRooms.filter((id) => id !== room.room_id);
        }
        return { savedRoomIds: stored.map((room) => room.room_id) };
      }),
    deleteSyncedRoom: (id) => call('deleteRoom', () => ({ ok: server.rooms.delete(id) })),
    putSavedAccounts: (base, accounts) =>
      call('putAccounts', () => {
        const version = versioned(server.accounts, base);
        server.accounts = { version, accounts, unreadable: false };
        return { version };
      }),
    putPeople: (base, people) =>
      call('putPeople', () => {
        const version = versioned(server.people, base);
        server.people = { version, ...people, unreadable: false };
        return { version };
      }),
    putSettings: ({ removed_rooms: removed, ...patch }) =>
      call('putSettings', () => {
        const old = server.settings;
        const version = (old?.version ?? 0) + 1;
        const empty = { room_defaults: null, gemini_api_key: null, unreadable: false };
        server.settings = { ...empty, removed_rooms: [], ...old, ...patch, version };
        if (removed) {
          // 이 항목이 생기기 전의 서버는 모르는 항목을 거절한다.
          if (server.outdated) throw new ApiError(400, 'INVALID_INPUT', '');
          const list = new Map(server.settings.removed_rooms?.map((room) => [room.room_id, room]));
          for (const id of removed.drop) list.delete(id);
          for (const room of removed.put) list.set(room.room_id, room);
          server.settings = { ...server.settings, removed_rooms: [...list.values()] };
        }
        return { version };
      }),
  };
  const api = partial as ApiClient;
  const session = createSessionMarker(
    () => stale ?? signedIn,
    () => clock.now,
  );
  const hasSession = session.has;
  const savedAccounts = createSavedAccounts(storage, api, hasSession);
  const people = createPeople(storage, api, hasSession);
  const geminiKey = createGeminiKey(storage, api, hasSession);
  const open = () =>
    createAccountSync({
      api,
      storage,
      rooms,
      savedAccounts,
      people,
      geminiKey,
      hasSession,
      noteSession: session.note,
      forgetSession: () => (signedIn = false),
      wipe: () => storage.clear(),
      now: () => clock.now,
    });
  const sync = open();
  return {
    backend,
    storage,
    rooms,
    savedAccounts,
    people,
    geminiKey,
    defaults: () => loadRoomDefaults(storage),
    ownKey: () => geminiKey.getSnapshot().value,
    /** 세션 쿠키가 사라진다: 다른 탭의 로그아웃이나 만료. */
    expire: () => (signedIn = false),
    /** 지금부터 바뀌는 쿠키가 늦게 보인다. */
    holdCookie: () => void (stale = signedIn),
    showCookie: () => void (stale = null),
    /** 앱을 닫았다가 다시 연다. */
    reopen: () => open(),
    sync,
    clock,
    accounts: () => savedAccounts.getSnapshot().value.map(({ holder }) => holder),
    save: (over: Partial<typeof ACCOUNT> = {}) =>
      savedAccounts.change((now) => putAccount(now, { ...ACCOUNT, ...over })),
  };
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const ids = (list: readonly { roomId: string }[]): string[] => list.map((room) => room.roomId);
const [A, B, C] = [token('room-a'), token('room-b'), token('room-c')];
const KEY = token('invite');
const OFFLINE = new ApiError(0, 'NETWORK', '');
const SECOND = { accountNo: '0000000000', holder: '둘째' };

describe('계정 동기화', () => {
  it('로그인하지 않으면 요청도 표시도 남기지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    expect(phone.sync.hasLocalData()).toBe(false);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.rooms.remove(A);
    await phone.save();
    await phone.people.change((now) => saveGroup(now, '등산', ['하나', '두리']));
    phone.sync.refresh();
    await settled();
    expect(server.calls).toEqual([]);
    expect(phone.backend.getItem(STORAGE_KEYS.accountSync)).toBeNull();
    expect(phone.sync.getSnapshot()).toMatchObject({ username: null, waiting: false });
    expect(phone.sync.hasLocalData()).toBe(true);
    expect(phone.sync.roomState(A)).toBeNull();
    // 로그인하지 않으면 이 기기에 남는다.
    expect(phone.backend.getItem(STORAGE_KEYS.savedAccount)).toContain(FAKE_ACCOUNT);
    expect(phone.backend.getItem(STORAGE_KEYS.people)).toContain('두리');
  });

  it('합치기를 고르면 방·계좌·참여자가 계정으로 옮겨지고 다른 기기로 이어진다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY, title: '제주', showKeyGuide: true });
    await phone.save();
    await phone.people.change((now) => saveGroup(now, '등산', ['하나', '두리']));
    expect(await phone.sync.signUp('jiyoung', PASSWORD, true)).toBe('CODE-1');
    await settled();
    expect(phone.sync.getSnapshot()).toMatchObject({
      username: 'jiyoung',
      waiting: false,
      syncedAt: 1000,
      hasRecoveryCode: true,
      heldRooms: 0,
      localPresets: false,
    });
    expect(phone.rooms.get(A)?.showKeyGuide).toBe(true);
    // 확인한 안내는 그 뒤에 계정 목록을 받아도 되살아나지 않는다.
    phone.rooms.remember({ roomId: A, showKeyGuide: false });
    await phone.sync.sync();
    expect(phone.rooms.get(A)?.showKeyGuide).toBeUndefined();
    expect(phone.sync.roomState(A)).toBe('saved');
    // 계정으로 옮긴 계좌와 참여자는 이 기기에서 지운다.
    expect(phone.accounts()).toEqual(['김지영']);
    expect(phone.backend.dump()).not.toContain(FAKE_ACCOUNT);
    expect(phone.backend.dump()).not.toContain('두리');

    const laptop = device(server, { now: 2000 });
    laptop.rooms.remember({ roomId: B, inviteKey: KEY, title: '회식' });
    await laptop.sync.signIn('jiyoung', PASSWORD, true);
    expect(ids(laptop.rooms.list())).toEqual([B, A]);
    expect(laptop.rooms.get(A)).toEqual({
      roomId: A,
      inviteKey: KEY,
      title: '제주',
      visitedAt: 1000,
      firstVisitedAt: 1000,
    });
    expect(laptop.savedAccounts.getSnapshot().value).toMatchObject([
      { ...ACCOUNT, isDefault: true },
    ]);
    expect(laptop.people.getSnapshot().value).toEqual({
      names: ['하나', '두리'],
      groups: [{ name: '등산', members: ['하나', '두리'] }],
    });
    expect(laptop.backend.dump()).not.toContain(FAKE_ACCOUNT);

    phone.sync.refresh();
    await settled();
    expect(ids(phone.rooms.list())).toEqual([B, A]);
  });

  it('합치기를 고르지 않으면 이 기기의 것을 보내지 않고, 나중에 합칠 수 있다', async () => {
    const server = new Server();
    server.rooms.set(B, { room_id: B, title: '회식', invite_key: KEY, visited_at: 1 });
    const shared = device(server);
    shared.rooms.remember({ roomId: A, inviteKey: KEY, title: '남의 방' });
    await shared.save();
    await shared.sync.signIn('jiyoung', PASSWORD, false);
    expect([...server.rooms.keys()]).toEqual([B]);
    expect(server.accounts.accounts).toEqual([]);
    // 이 기기의 계좌는 그대로 두되, 로그인한 사람에게 보여 주지 않는다.
    expect(shared.accounts()).toEqual([]);
    expect(shared.backend.dump()).toContain(FAKE_ACCOUNT);
    expect(ids(shared.rooms.list())).toEqual([A, B]);
    expect(shared.sync.getSnapshot()).toMatchObject({ heldRooms: 1, localPresets: true });
    expect([shared.sync.roomState(A), shared.sync.roomState(B)]).toEqual(['local', 'saved']);

    // 합치지 않은 방은 다시 열거나 이름이 바뀌어도 보내지 않는다. 새로 들어간 방은 보낸다.
    shared.clock.now += 2 * 60 * 60_000;
    shared.rooms.remember({ roomId: A, title: '새 이름' });
    shared.rooms.remember({ roomId: C, inviteKey: KEY });
    shared.sync.refresh();
    await settled();
    expect([...server.rooms.keys()]).toEqual([B, C]);

    await shared.sync.mergeLocal();
    expect([...server.rooms.keys()].sort()).toEqual([A, B, C].sort());
    expect(shared.accounts()).toEqual(['김지영']);
    expect(shared.backend.dump()).not.toContain(FAKE_ACCOUNT);
    expect(shared.sync.getSnapshot()).toMatchObject({ heldRooms: 0, localPresets: false });
  });

  it("'합치지 않기'는 이 기기의 것을 그대로 두고 권하지만 않는다. 다시 로그인하면 또 고를 수 있다", async () => {
    const server = new Server();
    const shared = device(server);
    shared.rooms.remember({ roomId: A, inviteKey: KEY, title: '남의 방' });
    await shared.save();
    await shared.sync.signIn('jiyoung', PASSWORD, false);
    expect(shared.sync.getSnapshot()).toMatchObject({ heldRooms: 1, keepLocal: false });
    const calls = server.calls.length;
    shared.sync.declineMerge();
    expect(shared.sync.getSnapshot()).toMatchObject({
      heldRooms: 1,
      localPresets: true,
      keepLocal: true,
    });
    expect(server.calls).toHaveLength(calls);

    // 동기화해도 남의 기록은 계정에 섞이지 않고, 숨긴 것도 그대로다.
    await shared.sync.sync();
    expect([...server.rooms.keys()]).toEqual([]);
    expect(server.accounts.accounts).toEqual([]);
    expect(ids(shared.rooms.list())).toEqual([A]);
    expect(shared.backend.dump()).toContain(FAKE_ACCOUNT);
    expect(shared.sync.getSnapshot().keepLocal).toBe(true);

    await shared.sync.signOut({ forget: false });
    expect(shared.sync.getSnapshot().keepLocal).toBe(false);
    expect(shared.sync.hasLocalData()).toBe(true);
    await shared.sync.signIn('jiyoung', PASSWORD, false);
    expect(shared.sync.getSnapshot()).toMatchObject({ heldRooms: 1, keepLocal: false });
    await shared.sync.mergeLocal();
    expect([...server.rooms.keys()]).toEqual([A]);
  });

  it('처음 연 날짜는 계정에 보내지 않고, 동기화하거나 보관함에서 되돌려도 이 기기의 것을 지킨다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY, title: '제주' });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    // 다른 기기에서 나중에 열었다.
    server.rooms.set(A, { ...server.rooms.get(A)!, visited_at: 9000 });
    await phone.sync.sync();
    expect(phone.rooms.get(A)).toMatchObject({ visitedAt: 9000, firstVisitedAt: 1000 });
    phone.sync.removeRoom(A);
    await settled();
    await phone.sync.sync();
    phone.sync.restoreRoom(A);
    await phone.sync.sync();
    expect(phone.rooms.get(A)?.firstVisitedAt).toBe(1000);
    expect(JSON.stringify(server.view())).not.toContain('irstVisited');
  });

  it('합치지 않은 방을 목록에서 지워도 계정에 알리지 않는다. 총무 권한이 이 기기에만 있으면 남겨 둔다', async () => {
    const server = new Server();
    server.rooms.set(B, { room_id: B, title: '회식', invite_key: KEY, visited_at: 1 });
    const shared = device(server);
    shared.rooms.remember({ roomId: A, inviteKey: KEY });
    shared.rooms.remember({ roomId: B, inviteKey: KEY, hostKey: token('host') });
    await shared.sync.signIn('jiyoung', PASSWORD, false);
    expect(shared.sync.getSnapshot().heldRooms).toBe(2);
    expect(shared.rooms.get(B)?.hostKey).toBe(token('host'));
    expect(server.rooms.get(B)?.host_key).toBeUndefined();
    shared.rooms.remove(A);
    await settled();
    expect(server.calls).not.toContain('deleteRoom');
  });

  it('다른 기기에서 총무를 넘기면 이 기기에 남은 옛 총무 키도 지운다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    const hostKey = token('host');
    phone.rooms.remember({ roomId: A, inviteKey: KEY, hostKey, showKeyGuide: true });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    await laptop.sync.signIn('jiyoung', PASSWORD, false);
    laptop.rooms.remember({ roomId: A, showKeyGuide: true });
    const authorKey = laptop.rooms.get(A)?.authorKey;
    expect(laptop.rooms.get(A)).toMatchObject({ hostKey, inviteKey: KEY });
    await settled();

    phone.rooms.dropHostKey(A);
    await settled();
    expect(server.rooms.get(A)?.host_key).toBeUndefined();
    await laptop.sync.sync();
    expect(laptop.rooms.get(A)).toMatchObject({ inviteKey: KEY, authorKey });
    expect(laptop.rooms.get(A)?.showKeyGuide).toBeUndefined();
    expect(laptop.backend.dump()).not.toContain(hostKey);
    // 옛 키를 다시 보내 되살리지 않는다.
    await phone.sync.sync();
    expect(server.rooms.get(A)?.host_key).toBeUndefined();
    expect(phone.rooms.get(A)?.hostKey).toBeUndefined();
  });

  it('계정이 확인한 적 없는 이 기기의 총무 키는 지우지 않고 보내 확인받는다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    const hostKey = token('host');
    await laptop.sync.signIn('jiyoung', PASSWORD, false);
    // 계정에 저장되지 않은 방을 다른 기기가 초대 링크로 넣었다.
    server.refused.add(A);
    laptop.rooms.remember({ roomId: A, inviteKey: KEY, hostKey });
    await settled();
    server.refused.clear();
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    expect(server.rooms.get(A)?.host_key).toBeUndefined();

    await laptop.sync.sync();
    expect(laptop.rooms.get(A)?.hostKey).toBe(hostKey);
    expect(server.rooms.get(A)?.host_key).toBe(hostKey);
    expect(laptop.sync.getSnapshot().waiting).toBe(false);
  });

  it('로그인한 동안 계좌와 참여자를 localStorage 에 쓰지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    const write = vi.spyOn(phone.storage, 'write');
    await phone.save();
    await phone.people.change((now) => saveGroup(now, '등산', ['하나']));
    expect(server.accounts.accounts).toHaveLength(1);
    expect(server.people.names).toEqual(['하나']);
    expect(write).not.toHaveBeenCalled();
    // 연결이 없으면 실패를 알리고 어디에도 남기지 않는다.
    server.failure = OFFLINE;
    await expect(phone.save(SECOND)).rejects.toThrow();
    expect(phone.accounts()).toEqual(['김지영']);
    expect(phone.backend.dump()).not.toContain(SECOND.accountNo);
  });

  it('다른 기기가 먼저 바꾼 계좌 목록에 다시 적용한다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    await laptop.sync.signIn('jiyoung', PASSWORD, false);
    await phone.save();
    await laptop.save(SECOND);
    expect(laptop.accounts()).toEqual(['김지영', '둘째']);
    phone.sync.refresh();
    await settled();
    expect(phone.accounts()).toEqual(['김지영', '둘째']);
    const id = phone.savedAccounts.getSnapshot().value[0]?.id ?? '';
    await phone.savedAccounts.change((now) => removeAccount(now, id));
    expect(server.accounts.accounts).toMatchObject([{ account_holder: '둘째', is_default: true }]);
  });

  it('계정이 가득 차면 넘친 계좌는 이 기기에 남긴다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    for (let index = 1; index < MAX_SAVED_ACCOUNTS; index += 1) {
      await phone.save({ accountNo: '0'.repeat(13 + index) });
    }
    const laptop = device(server);
    await laptop.save({ holder: '하나' });
    await laptop.save(SECOND);
    await laptop.sync.signIn('jiyoung', PASSWORD, true);
    expect(server.accounts.accounts).toHaveLength(MAX_SAVED_ACCOUNTS);
    expect(laptop.sync.getSnapshot()).toMatchObject({ localPresets: true, waiting: false });
    await laptop.sync.signOut({ forget: false });
    expect(laptop.accounts()).toHaveLength(1);
  });

  it('예전 화면이 로그인한 기기에 적어 둔 계좌는 계정으로 옮기고 지운다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    phone.storage.write(STORAGE_KEYS.savedAccount, { ...ACCOUNT, savedAt: 5 });
    phone.storage.write(STORAGE_KEYS.accountSync, {
      username: 'jiyoung',
      saved: [],
      removed: [],
      known: [],
      account: false,
    });
    phone.sync.refresh();
    await settled();
    expect(server.accounts.accounts).toMatchObject([
      { account_no: FAKE_ACCOUNT, is_default: true },
    ]);
    expect(phone.backend.dump()).not.toContain(FAKE_ACCOUNT);
  });

  it('서버가 저장했다고 답한 방만 계정에 저장된 것으로 본다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    server.refused.add(B);
    phone.rooms.remember({ roomId: A, hostKey: KEY });
    phone.rooms.remember({ roomId: B, hostKey: KEY });
    expect(phone.sync.roomState(A)).toBe('saving');
    await settled();
    expect([phone.sync.roomState(A), phone.sync.roomState(B)]).toEqual(['saved', 'local']);

    // 저장된 방이라도 새 키를 보내지 못했으면 저장된 것이 아니다.
    server.failure = OFFLINE;
    phone.rooms.remember({ roomId: A, hostKey: token('new-host') });
    await settled();
    expect(phone.sync.roomState(A)).toBe('local');
    server.failure = null;
    await phone.sync.sync();
    expect(phone.sync.roomState(A)).toBe('saved');
  });

  it('계정에서 깨진 방을 지운 것으로 보지 않고 다시 보내 고친다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    phone.rooms.remember({ roomId: A, hostKey: KEY });
    await settled();
    server.rooms.delete(A);
    server.unreadableRooms = [A];
    await phone.sync.sync();
    expect(phone.rooms.get(A)?.hostKey).toBe(KEY);
    expect(server.rooms.get(A)?.host_key).toBe(KEY);
    expect(phone.sync.roomState(A)).toBe('saved');
  });

  it('계정의 방이 많아도 이 기기에만 있는 총무 방을 밀어내지 않는다', async () => {
    const server = new Server();
    for (let index = 0; index < MAX_RECENT_ROOMS + 5; index += 1) {
      const id = token(`room-${index}`);
      server.rooms.set(id, { room_id: id, title: '', host_key: KEY, visited_at: 5000 + index });
    }
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.rooms.remember({ roomId: B, hostKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(ids(phone.rooms.list())).toEqual(expect.arrayContaining([A, B]));
    expect(phone.rooms.list()).toHaveLength(MAX_RECENT_ROOMS);
  });

  it('로그인한 뒤의 추가·제거를 다른 기기에 반영한다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    await laptop.sync.signIn('jiyoung', PASSWORD, false);

    laptop.rooms.remember({ roomId: C, hostKey: KEY });
    laptop.rooms.remove(A);
    await settled();
    expect([...server.rooms.keys()]).toEqual([C]);
    phone.sync.refresh();
    await settled();
    expect(ids(phone.rooms.list())).toEqual([C]);
  });

  it('연결이 끊긴 동안의 변경은 표시해 두었다가 다시 보낸다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    server.failure = OFFLINE;
    phone.rooms.remember({ roomId: B, inviteKey: KEY });
    phone.rooms.remove(A);
    await settled();
    expect(phone.sync.getSnapshot().waiting).toBe(true);
    expect([...server.rooms.keys()]).toEqual([A]);
    server.failure = null;
    phone.sync.refresh();
    await settled();
    // 지운 방이 받은 목록 때문에 되살아나지 않는다.
    expect(ids(phone.rooms.list())).toEqual([B]);
    expect([...server.rooms.keys()]).toEqual([B]);
    expect(phone.sync.getSnapshot().waiting).toBe(false);
  });

  it('서버가 거절한 방은 이 기기에 남고 계속 다시 보내지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    server.failure = new ApiError(400, 'INVALID_INPUT', '');
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await settled();
    server.failure = null;
    phone.sync.refresh();
    await settled();
    expect(ids(phone.rooms.list())).toEqual([A]);
    expect(server.calls.filter((name) => name === 'putRooms')).toHaveLength(1);
  });

  it('같은 방을 곧바로 다시 여는 것은 보내지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.rooms.remember({ roomId: A, inviteKey: KEY, title: '제주' });
    phone.clock.now += 60_000;
    phone.rooms.remember({ roomId: A, title: '제주' });
    await settled();
    expect(server.calls.filter((name) => name === 'putRooms')).toHaveLength(1);
    phone.clock.now += 2 * 60 * 60_000;
    phone.rooms.remember({ roomId: A, title: '제주' });
    await settled();
    expect(server.calls.filter((name) => name === 'putRooms')).toHaveLength(2);
  });

  it('보내는 사이에 바뀐 방은 다시 보낸다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.rooms.remember({ roomId: A, inviteKey: KEY, title: '옛 이름' });
    await Promise.resolve();
    phone.rooms.remember({ roomId: A, title: '새 이름' });
    await settled();
    expect(server.rooms.get(A)?.title).toBe('새 이름');
  });

  it('로그아웃은 방 목록을 남기고, 지우기를 고르면 이 기기를 모두 비운다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.save();
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    await phone.sync.signOut({ forget: false });
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(ids(phone.rooms.list())).toEqual([A]);
    // 계정의 계좌는 로그아웃한 기기에 남지 않는다.
    expect(phone.accounts()).toEqual([]);

    await phone.sync.signIn('jiyoung', PASSWORD, false);
    phone.storage.write(STORAGE_KEYS.ocrCode, 'code');
    phone.backend.setItem('other-app', '1');
    server.failure = OFFLINE;
    phone.rooms.remember({ roomId: B, inviteKey: KEY });
    await expect(phone.sync.signOut({ forget: true })).rejects.toThrow();
    expect(phone.rooms.list()).toHaveLength(2);
    server.failure = null;
    const { wipes } = phone.sync.getSnapshot();
    await phone.sync.signOut({ forget: true });
    expect([...phone.backend.data.keys()]).toEqual(['other-app']);
    expect(phone.sync.getSnapshot().wipes).toBe(wipes + 1);
    expect([...server.rooms.keys()].sort()).toEqual([A, B].sort());
    expect(server.accounts.accounts).toHaveLength(1);
  });

  it('연결이 없어도 이 기기의 데이터를 바로 지우고, 연결되면 서버의 세션을 끝낸다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    server.failure = OFFLINE;
    phone.sync.refresh();
    phone.sync.forgetDevice();
    expect(phone.rooms.list()).toEqual([]);
    expect(phone.sync.getSnapshot().username).toBeNull();
    await settled();
    // 기다리던 동기화가 지운 목록을 되살리지 않는다.
    expect([...phone.backend.data.keys()]).toEqual([STORAGE_KEYS.pendingSignOut]);
    server.failure = null;
    server.calls = [];
    phone.sync.refresh();
    await settled();
    expect(server.calls).toEqual(['signOut']);
    expect(phone.backend.data.size).toBe(0);
  });

  it('밀린 로그아웃은 다음 로그인보다 먼저 끝낸다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    server.failure = OFFLINE;
    phone.sync.forgetDevice();
    await settled();
    server.failure = null;
    server.calls = [];
    await phone.sync.signIn('minsu', PASSWORD, false);
    expect(server.calls.slice(0, 2)).toEqual(['signOut', 'enter']);
    expect(phone.sync.getSnapshot().username).not.toBeNull();
  });

  it('복구 코드로 재설정해도 로그인되지 않고, 재발급하면 코드가 있는 계정이 된다', async () => {
    const server = new Server();
    const phone = device(server);
    expect(await phone.sync.recover('jiyoung', 'CODE-1', PASSWORD)).toBe('CODE-2');
    expect(phone.sync.getSnapshot().username).toBeNull();
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(await phone.sync.renewRecoveryCode(PASSWORD)).toBe('CODE-3');
    expect(phone.sync.getSnapshot().hasRecoveryCode).toBe(true);
  });

  it('새 복구 코드는 확인할 때까지 표시가 남고, 다시 열어도 이어진다. 코드는 적지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    const pending = () => phone.sync.getSnapshot().recoveryUnconfirmed;
    expect(pending()).toBe(false);
    await phone.sync.signUp('jiyoung', PASSWORD, false);
    await settled();
    expect(pending()).toBe(true);
    expect(phone.backend.getItem(STORAGE_KEYS.recoveryUnconfirmed)).toBe('"jiyoung"');
    expect(phone.reopen().getSnapshot().recoveryUnconfirmed).toBe(true);
    // 다른 계정의 확인으로는 지우지 않는다.
    phone.sync.confirmRecoveryCode('minsu');
    expect(pending()).toBe(true);
    const listener = vi.fn();
    phone.sync.subscribe(listener);
    phone.sync.confirmRecoveryCode('jiyoung');
    expect(pending()).toBe(false);
    expect(listener).toHaveBeenCalled();
    expect(phone.backend.getItem(STORAGE_KEYS.recoveryUnconfirmed)).toBeNull();

    await phone.sync.renewRecoveryCode(PASSWORD);
    expect(pending()).toBe(true);
    expect(phone.backend.dump()).not.toContain('CODE');
    phone.sync.confirmRecoveryCode('jiyoung');
    // 비밀번호가 틀려 새 코드를 받지 못했으면 표시하지 않는다.
    server.failure = new ApiError(403, 'PASSWORD_WRONG', '');
    await expect(phone.sync.renewRecoveryCode('wrong')).rejects.toThrow();
    expect(pending()).toBe(false);
  });

  it('비밀번호를 다시 정하고 코드를 확인하지 않았으면 그 계정으로 로그인한 뒤 알린다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.recover('jiyoung', 'CODE-1', PASSWORD);
    expect(phone.sync.getSnapshot().recoveryUnconfirmed).toBe(false);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(phone.sync.getSnapshot().recoveryUnconfirmed).toBe(true);
  });

  it('확인하지 않은 표시는 로그아웃, 계정 삭제, 다른 계정의 로그인에서 지운다', async () => {
    const left = (phone: ReturnType<typeof device>) =>
      phone.backend.getItem(STORAGE_KEYS.recoveryUnconfirmed);
    const leave = [
      (phone: ReturnType<typeof device>) => phone.sync.signOut({ forget: false }),
      (phone: ReturnType<typeof device>) => phone.sync.signOut({ forget: true }),
      (phone: ReturnType<typeof device>) => phone.sync.deleteAccount(PASSWORD),
      (phone: ReturnType<typeof device>) => Promise.resolve(phone.sync.forgetDevice()),
    ];
    for (const out of leave) {
      const phone = device(new Server());
      await phone.sync.signUp('jiyoung', PASSWORD, false);
      await out(phone);
      expect(left(phone)).toBeNull();
      expect(phone.sync.getSnapshot().recoveryUnconfirmed).toBe(false);
    }

    // 로그인이 만료된 뒤: 같은 계정이면 이어서 알리고, 다른 계정이면 지운다.
    const phone = device(new Server());
    await phone.sync.signUp('jiyoung', PASSWORD, false);
    phone.expire();
    phone.sync.refresh();
    expect(phone.sync.getSnapshot().recoveryUnconfirmed).toBe(false);
    expect(left(phone)).not.toBeNull();
    const other = device(new Server());
    await other.sync.signUp('minsu', PASSWORD, false);
    other.expire();
    await other.sync.signIn('jiyoung', PASSWORD, false);
    expect(other.sync.getSnapshot().recoveryUnconfirmed).toBe(false);
    expect(left(other)).toBeNull();
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(phone.sync.getSnapshot().recoveryUnconfirmed).toBe(true);
  });

  it('계정을 지워도 이 기기의 목록은 남고, 계정에서 받은 계좌는 잊는다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.save();
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    await phone.sync.deleteAccount(PASSWORD);
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(ids(phone.rooms.list())).toEqual([A]);
    expect(phone.accounts()).toEqual([]);
  });

  it('계좌를 저장하다 세션이 끝난 것을 알면 로그아웃 상태가 된다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    server.failure = new ApiError(401, 'LOGIN_REQUIRED', '');
    await expect(phone.save()).rejects.toThrow();
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(phone.backend.dump()).not.toContain(FAKE_ACCOUNT);
  });

  it('세션이 끝나면 로그아웃 상태가 되고 목록은 남는다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    const listener = vi.fn();
    phone.sync.subscribe(listener);
    server.failure = new ApiError(401, 'LOGIN_REQUIRED', '');
    phone.sync.refresh();
    await settled();
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(listener).toHaveBeenCalled();
    expect(ids(phone.rooms.list())).toEqual([A]);
  });

  it('브라우저 저장소가 지워졌어도 쿠키가 남았으면 이어서 쓰되, 그사이의 것을 합치지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.backend.data.clear();
    phone.rooms.remember({ roomId: B, inviteKey: KEY });
    phone.sync.refresh();
    await settled();
    expect(phone.sync.getSnapshot().username).toBe('jiyoung');
    expect(ids(phone.rooms.list()).sort()).toEqual([A, B].sort());
    expect([...server.rooms.keys()]).toEqual([A]);
  });

  it('목록 상한 때문에 이 기기에서 빠진 방을 계정에서 지우지 않는다', async () => {
    const server = new Server();
    for (let index = 0; index < MAX_RECENT_ROOMS + 5; index += 1) {
      const id = token(`room-${index}`);
      server.rooms.set(id, { room_id: id, title: '', invite_key: KEY, visited_at: index });
    }
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.refresh();
    await settled();
    expect(phone.rooms.list()).toHaveLength(MAX_RECENT_ROOMS);
    expect(server.rooms.size).toBe(MAX_RECENT_ROOMS + 5);
  });

  it('틀린 비밀번호는 아무것도 바꾸지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    server.failure = new ApiError(401, 'LOGIN_FAILED', '');
    await expect(phone.sync.signIn('jiyoung', 'wrong', true)).rejects.toThrow();
    expect(phone.backend.getItem(STORAGE_KEYS.accountSync)).toBeNull();
  });
});

describe('새 방 기본 설정과 내 API 키', () => {
  /** 진짜 키가 아니다. */
  const OWN = `AIza${'-own-test-key'.repeat(2)}`;
  const LOCAL = { ...PLAIN_DEFAULTS, roundingUnit: 100, myName: '기기 이름' } as const;

  it('바꾼 설정과 키가 계정을 거쳐 다른 기기로 이어지고, 로그아웃하면 이 기기의 것으로 돌아온다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    saveRoomDefaults(laptop.storage, LOCAL);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    const custom = {
      roundingUnit: 1000,
      roundingMode: 'ceil',
      mergeTransfers: true,
      requireApproval: true,
      myName: '김지영',
      includePayInfo: true,
      includeItems: false,
    } as const;
    phone.sync.changeRoomDefaults(custom);
    expect(phone.defaults()).toEqual(custom);
    expect(phone.sync.getSnapshot().waiting).toBe(true);
    await phone.geminiKey.change(() => OWN);
    await phone.sync.sync();
    expect(phone.sync.getSnapshot().waiting).toBe(false);
    expect(server.settings).toMatchObject({
      room_defaults: {
        rounding_unit: 1000,
        my_name: '김지영',
        include_pay_info: true,
        include_items: false,
      },
      gemini_api_key: OWN,
    });
    expect(phone.backend.dump()).not.toContain(OWN);

    await laptop.sync.signIn('jiyoung', PASSWORD, false);
    expect(laptop.defaults()).toEqual(custom);
    expect(laptop.ownKey()).toBe(OWN);
    // 계정에 이미 설정이 있으면 합치라고 묻지 않는다.
    expect(laptop.sync.getSnapshot().localSettings).toBe(false);

    laptop.sync.changeRoomDefaults({ myName: '' });
    await laptop.geminiKey.change(() => '');
    await laptop.sync.sync();
    await phone.sync.sync();
    expect(phone.defaults()).toEqual({ ...custom, myName: '' });
    expect(phone.ownKey()).toBe('');

    await laptop.sync.signOut({ forget: false });
    expect(laptop.defaults()).toEqual(LOCAL);
    expect(laptop.ownKey()).toBe('');
  });

  it('전달 메시지 항목이 없는 예전 계정의 설정은 계좌는 끄고 지출 항목은 켠 것으로 받는다', async () => {
    const server = new Server();
    server.settings = {
      version: 1,
      room_defaults: {
        rounding_unit: 10,
        rounding_mode: 'floor',
        merge_transfers: false,
        require_approval: false,
        my_name: '',
      },
      gemini_api_key: null,
      unreadable: false,
    };
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(phone.defaults()).toMatchObject({
      roundingUnit: 10,
      includePayInfo: false,
      includeItems: true,
    });
  });

  it('설정이 없던 예전 계정은 이 기기의 설정을 이어 쓰고, 고르기 전에는 보내지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    saveRoomDefaults(phone.storage, LOCAL);
    expect(phone.sync.hasLocalData()).toBe(true);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(phone.defaults()).toEqual(LOCAL);
    expect(server.calls).not.toContain('putSettings');
    expect(phone.sync.getSnapshot().localSettings).toBe(true);

    await phone.sync.mergeLocal();
    expect(server.settings).toMatchObject({
      room_defaults: { rounding_unit: 100, my_name: '기기 이름' },
      gemini_api_key: null,
    });
    expect(phone.sync.getSnapshot()).toMatchObject({ localSettings: false, waiting: false });
  });

  it('예전 계정에 이 기기의 설정도 없으면 처음 값이고, 하나만 바꿔도 모두 저장한다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    expect(phone.defaults()).toEqual(PLAIN_DEFAULTS);
    expect(phone.ownKey()).toBe('');
    expect(server.calls).not.toContain('putSettings');
    phone.sync.changeRoomDefaults({ myName: '지영' });
    await phone.sync.sync();
    expect(server.settings?.room_defaults).toEqual({
      rounding_unit: 1,
      rounding_mode: 'nearest',
      merge_transfers: false,
      require_approval: false,
      my_name: '지영',
      include_pay_info: false,
      include_items: true,
    });
  });

  it('합쳐도 계정에 있던 설정이 먼저다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    phone.sync.changeRoomDefaults({ myName: '계정' });
    await phone.geminiKey.change(() => OWN);
    await phone.sync.sync();
    saveRoomDefaults(laptop.storage, LOCAL);
    await laptop.sync.signIn('jiyoung', PASSWORD, true);
    expect(laptop.defaults().myName).toBe('계정');
    expect([laptop.ownKey(), server.settings?.gemini_api_key]).toEqual([OWN, OWN]);
    expect(laptop.backend.dump()).not.toContain(OWN);
  });

  it('연결이 없으면 설정은 이 기기에 적어 두었다가 보내고, 받은 값으로 덮지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    phone.sync.changeRoomDefaults({ myName: '처음' });
    await phone.sync.sync();
    server.failure = OFFLINE;
    phone.sync.changeRoomDefaults({ myName: '나중' });
    await expect(phone.sync.sync()).rejects.toThrow();
    await expect(phone.geminiKey.change(() => OWN)).rejects.toThrow();
    expect(phone.defaults().myName).toBe('나중');
    expect(phone.sync.getSnapshot().waiting).toBe(true);
    server.failure = null;
    await phone.sync.sync();
    expect(phone.defaults().myName).toBe('나중');
    expect(server.settings?.room_defaults?.my_name).toBe('나중');
  });

  it('로그인하지 않으면 키를 저장할 수 없고, 로그인해도 이 기기에 적지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    await expect(phone.geminiKey.change(() => OWN)).rejects.toThrow('로그인한 뒤에');
    expect(phone.ownKey()).toBe('');
    expect(phone.backend.dump()).not.toContain(OWN);
    expect(server.calls).toEqual([]);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    await phone.geminiKey.change(() => OWN);
    expect(phone.ownKey()).toBe(OWN);
    expect(phone.backend.dump()).not.toContain(OWN);
  });

  describe('같은 금액 묶어 보기', () => {
    const grouping = (phone: ReturnType<typeof device>) => loadGrouping(phone.storage);

    it('로그인하지 않으면 이 기기에만 두고 요청하지 않는다', async () => {
      const server = new Server();
      const phone = device(server);
      expect(grouping(phone)).toBe(true);
      phone.sync.changeGrouping(false);
      await settled();
      expect(grouping(phone)).toBe(false);
      expect(phone.backend.getItem(STORAGE_KEYS.groupAmounts)).toBe('false');
      expect(server.calls).toEqual([]);
      expect(phone.sync.getSnapshot()).toMatchObject({ waiting: false, localSettings: true });
      expect(phone.sync.hasLocalData()).toBe(true);
    });

    it('로그인해 바꾸면 이 값만 보내 다른 기기로 잇고, 로그아웃하면 이 기기의 값으로 돌아간다', async () => {
      const server = new Server();
      const [phone, laptop] = [device(server), device(server)];
      // 합치지 않기로 한 이 기기의 설정은 토글을 눌러도 올라가지 않는다.
      saveRoomDefaults(phone.storage, { ...PLAIN_DEFAULTS, myName: '기기 이름' });
      await phone.sync.signIn('jiyoung', PASSWORD, false);
      phone.sync.changeGrouping(false);
      await phone.sync.sync();
      expect(server.settings).toMatchObject({ group_amounts: false, room_defaults: null });
      expect(phone.sync.getSnapshot().waiting).toBe(false);
      expect(phone.backend.getItem(STORAGE_KEYS.groupAmounts)).toBeNull();

      await laptop.sync.signIn('jiyoung', PASSWORD, false);
      expect(grouping(laptop)).toBe(false);
      await laptop.sync.signOut({ forget: false });
      expect(grouping(laptop)).toBe(true);
      expect(laptop.backend.getItem(STORAGE_KEYS.accountGroupAmounts)).toBeNull();
    });

    it('연결이 없으면 적어 두었다가 보내고, 받은 값으로 덮지 않는다', async () => {
      const server = new Server();
      const phone = device(server);
      await phone.sync.signIn('jiyoung', PASSWORD, false);
      server.failure = OFFLINE;
      phone.sync.changeGrouping(false);
      await expect(phone.sync.sync()).rejects.toThrow();
      expect(grouping(phone)).toBe(false);
      expect(phone.sync.getSnapshot().waiting).toBe(true);
      server.failure = null;
      await phone.sync.sync();
      expect(server.settings?.group_amounts).toBe(false);
      expect(phone.sync.getSnapshot().waiting).toBe(false);
    });

    it('저장한 적이 없는 계정은 이 기기의 값을 이어 쓰고, 합치기를 고르면 옮긴다', async () => {
      const server = new Server();
      const phone = device(server);
      phone.sync.changeGrouping(false);
      await phone.sync.signIn('jiyoung', PASSWORD, false);
      expect(grouping(phone)).toBe(false);
      expect(server.calls).not.toContain('putSettings');
      await phone.sync.mergeLocal();
      expect(server.settings?.group_amounts).toBe(false);
      expect(phone.sync.getSnapshot().localSettings).toBe(false);
    });

    it('계정에 저장한 값이 있으면 합쳐도 계정의 것이 먼저다', async () => {
      const server = new Server();
      const [phone, laptop] = [device(server), device(server)];
      await phone.sync.signIn('jiyoung', PASSWORD, false);
      phone.sync.changeGrouping(true);
      await phone.sync.sync();
      laptop.sync.changeGrouping(false);
      await laptop.sync.signIn('jiyoung', PASSWORD, true);
      await settled();
      expect([grouping(laptop), server.settings?.group_amounts]).toEqual([true, true]);
    });
  });

  it.each([
    ['로그아웃', (phone: ReturnType<typeof device>) => phone.sync.signOut({ forget: false })],
    ['지우고 로그아웃', (phone: ReturnType<typeof device>) => phone.sync.signOut({ forget: true })],
    ['연결 없이 지우기', (phone: ReturnType<typeof device>) => phone.sync.forgetDevice()],
    ['계정 삭제', (phone: ReturnType<typeof device>) => phone.sync.deleteAccount(PASSWORD)],
  ])('%s 하면 메모리의 키를 바로 잊는다', async (_name, leave) => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    await phone.geminiKey.change(() => OWN);
    await leave(phone);
    expect(phone.ownKey()).toBe('');
    expect(phone.backend.dump()).not.toContain(OWN);
  });

  describe("'이 기기에서 알림 받기'", () => {
    const signedIn = async () => {
      const server = new Server();
      const phone = device(server);
      const marks = createPushMarks(phone.storage);
      await phone.sync.signIn('jiyoung', PASSWORD, false);
      marks.setNewRooms(true);
      marks.put(A, 'mark');
      return { server, phone, marks };
    };

    it.each([
      ['로그아웃', (phone: ReturnType<typeof device>) => phone.sync.signOut({ forget: false })],
      ['계정 삭제', (phone: ReturnType<typeof device>) => phone.sync.deleteAccount(PASSWORD)],
    ])('%s 하면 꺼지고, 이미 켠 방의 표시는 남는다', async (_name, leave) => {
      const { phone, marks } = await signedIn();
      await leave(phone);
      expect([marks.newRooms(), marks.has(A)]).toEqual([false, true]);
      // 다시 로그인해도 저절로 켜지지 않는다.
      await phone.sync.signIn('jiyoung', PASSWORD, false);
      expect(marks.newRooms()).toBe(false);
    });

    it('로그아웃하지 못했으면 그대로다', async () => {
      const { server, phone, marks } = await signedIn();
      server.failure = OFFLINE;
      await expect(phone.sync.signOut({ forget: false })).rejects.toThrow();
      expect(marks.newRooms()).toBe(true);
    });

    it('다른 기기에서 모두 로그아웃해 401 을 받으면 꺼진다', async () => {
      const { server, phone, marks } = await signedIn();
      server.failure = new ApiError(401, 'SESSION_EXPIRED', '');
      await expect(phone.sync.sync()).rejects.toThrow();
      expect(marks.newRooms()).toBe(false);
    });

    it('다른 탭에서 로그아웃했으면 화면에 돌아올 때 꺼진다', async () => {
      const { phone, marks } = await signedIn();
      phone.expire();
      phone.sync.refresh();
      expect(marks.newRooms()).toBe(false);
    });

    it('앱을 닫은 사이 로그인이 끝났으면 다음에 열 때 꺼지고, 로그인해 있으면 남는다', async () => {
      const { phone, marks } = await signedIn();
      phone.reopen();
      expect(marks.newRooms()).toBe(true);
      phone.expire();
      phone.reopen();
      expect(marks.newRooms()).toBe(false);
    });
  });

  it('다른 탭에서 로그아웃했으면 화면에 돌아올 때 키를 잊는다', async () => {
    const server = new Server();
    const phone = device(server);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    await phone.geminiKey.change(() => OWN);
    phone.expire();
    phone.backend.removeItem(STORAGE_KEYS.accountSync);
    phone.sync.refresh();
    expect(phone.ownKey()).toBe('');
    expect(phone.sync.getSnapshot().username).toBeNull();
  });

  it('이 기기 데이터를 지우면 설정이 함께 사라지고 키는 계정에 남는다', async () => {
    const server = new Server();
    const phone = device(server);
    saveRoomDefaults(phone.storage, LOCAL);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    await phone.geminiKey.change(() => OWN);
    phone.sync.changeRoomDefaults({ myName: '계정 이름' });
    await phone.sync.signOut({ forget: true });
    expect(server.settings).toMatchObject({
      room_defaults: { my_name: '계정 이름' },
      gemini_api_key: OWN,
    });
    expect(phone.backend.data.size).toBe(0);
    expect(phone.ownKey()).toBe('');
    expect(phone.defaults()).toEqual(PLAIN_DEFAULTS);
  });
});

describe('지운 방 보관함', () => {
  const HOST = token('host');
  const kept = (phone: ReturnType<typeof device>): string[] => ids(phone.sync.listRemoved());
  const onServer = (server: Server): string[] =>
    (server.settings?.removed_rooms ?? []).map((room) => room.room_id);
  const add = (phone: ReturnType<typeof device>, roomId = A, title = '제주'): void =>
    phone.rooms.remember({ roomId, inviteKey: KEY, hostKey: HOST, title, myMemberId: token('me') });

  it('비로그인: 옮기고 되돌리면 권한·이름·내 지출 키·자리가 그대로다. 요청하지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    add(phone);
    phone.clock.now += 10;
    phone.rooms.remember({ roomId: B, inviteKey: KEY, title: '회식' });
    const before = phone.rooms.list();
    phone.sync.removeRoom(A);
    expect([ids(phone.rooms.list()), kept(phone)]).toEqual([[B], [A]]);
    expect(phone.sync.listRemoved()[0]).toMatchObject({
      title: '제주',
      inviteKey: KEY,
      hostKey: HOST,
      removedAt: phone.clock.now,
    });
    expect(phone.sync.restoreRoom(A)).toBe('restored');
    expect(phone.rooms.list()).toEqual(before);
    expect(kept(phone)).toEqual([]);
    expect(phone.sync.restoreRoom(A)).toBe('missing');
    await settled();
    expect(server.calls).toEqual([]);
  });

  it('비로그인: 영구 삭제와 전체 비우기는 키를 기기에 남기지 않는다', () => {
    const phone = device(new Server());
    for (const id of [A, B, C]) {
      add(phone, id);
      phone.sync.removeRoom(id);
    }
    phone.sync.purgeRemoved(B);
    expect(kept(phone).sort()).toEqual([A, C].sort());
    phone.sync.emptyRemoved();
    expect(kept(phone)).toEqual([]);
    expect(phone.backend.dump()).not.toContain(HOST);
  });

  it('30일이 지나면 사라지고, 30개를 넘으면 오래전에 지운 방부터 사라진다', () => {
    const phone = device(new Server());
    for (let index = 0; index <= MAX_REMOVED_ROOMS; index += 1) {
      phone.clock.now += 1;
      add(phone, token(`many${index}`));
      phone.sync.removeRoom(token(`many${index}`));
    }
    expect(kept(phone)).toHaveLength(MAX_REMOVED_ROOMS);
    expect(kept(phone)).not.toContain(token('many0'));
    phone.clock.now += REMOVED_ROOM_TTL_MS;
    expect(kept(phone)).toEqual([]);
  });

  it('최근 방이 가득 차면 다른 방을 밀어내지 않고 보관함에 남긴다', () => {
    const phone = device(new Server());
    add(phone);
    phone.sync.removeRoom(A);
    for (let index = 0; index < MAX_RECENT_ROOMS; index += 1) add(phone, token(`full${index}`));
    expect(phone.sync.restoreRoom(A)).toBe('full');
    expect(kept(phone)).toEqual([A]);
    expect(phone.rooms.list()).toHaveLength(MAX_RECENT_ROOMS);
  });

  it('초대 링크로 다시 들어온 방은 총무 키를 잃지 않게 보관함에 남고, 총무로 들어오면 숨긴다', () => {
    const phone = device(new Server());
    add(phone);
    phone.sync.removeRoom(A);
    phone.rooms.remember({ roomId: A, inviteKey: token('new-invite') });
    expect(kept(phone)).toEqual([A]);
    expect(phone.sync.restoreRoom(A)).toBe('restored');
    // 지금 목록의 초대 키가 더 새것이다.
    expect(phone.rooms.get(A)).toMatchObject({ hostKey: HOST, inviteKey: token('new-invite') });
    phone.sync.removeRoom(A);
    add(phone);
    expect(kept(phone)).toEqual([]);
  });

  it('로그인: 다른 기기의 보관함으로 이어지고, 거기서 되돌리면 총무 권한까지 돌아온다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    await laptop.sync.signIn('jiyoung', PASSWORD, false);
    const authorKey = phone.rooms.get(A)?.authorKey;
    phone.sync.removeRoom(A);
    await settled();
    expect([[...server.rooms.keys()], onServer(server)]).toEqual([[], [A]]);
    // 이 기기에서 올린 지출의 키는 계정에 보내지 않는다.
    expect(JSON.stringify(server.view())).not.toContain(authorKey);
    expect(phone.sync.getSnapshot().waiting).toBe(false);

    await laptop.sync.sync();
    expect([ids(laptop.rooms.list()), kept(laptop)]).toEqual([[], [A]]);
    expect(laptop.sync.restoreRoom(A)).toBe('restored');
    await settled();
    expect([[...server.rooms.keys()], onServer(server)]).toEqual([[A], []]);

    await phone.sync.sync();
    expect(kept(phone)).toEqual([]);
    expect(phone.rooms.get(A)).toMatchObject({ hostKey: HOST, inviteKey: KEY, authorKey });
  });

  it('로그인: 영구 삭제와 전체 비우기는 다른 기기에서도 사라진다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    for (const id of [A, B, C]) add(phone, id);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    await laptop.sync.signIn('jiyoung', PASSWORD, false);
    for (const id of [A, B, C]) phone.sync.removeRoom(id);
    await settled();
    await laptop.sync.sync();
    expect(kept(laptop)).toHaveLength(3);
    phone.sync.purgeRemoved(A);
    await settled();
    expect(onServer(server).sort()).toEqual([B, C].sort());
    laptop.sync.emptyRemoved();
    await settled();
    expect(onServer(server)).toEqual([]);
    await phone.sync.sync();
    expect(kept(phone)).toEqual([]);
    expect(phone.backend.dump()).not.toContain(HOST);
  });

  it('연결이 끊긴 동안 지운 방은 다시 보내고, 그사이 받은 목록이 되돌리지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    add(phone);
    add(phone, B);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.removeRoom(B);
    await settled();
    server.failure = OFFLINE;
    phone.sync.removeRoom(A);
    phone.sync.purgeRemoved(B);
    await settled();
    expect([kept(phone), onServer(server)]).toEqual([[A], [B]]);
    expect(phone.sync.getSnapshot().waiting).toBe(true);
    server.failure = null;
    await phone.sync.sync();
    expect([kept(phone), onServer(server), ids(phone.rooms.list())]).toEqual([[A], [A], []]);
    expect(phone.sync.getSnapshot().waiting).toBe(false);
  });

  it('지우자마자 되돌리면 계정의 목록에 남고 보관함에는 없다', async () => {
    const server = new Server();
    const phone = device(server);
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.removeRoom(A);
    phone.sync.restoreRoom(A);
    await settled();
    await phone.sync.sync();
    expect([[...server.rooms.keys()], onServer(server)]).toEqual([[A], []]);
    expect([ids(phone.rooms.list()), kept(phone)]).toEqual([[A], []]);
  });

  it('로그아웃하면 계정의 보관함을 기기에 남기지 않고, 다시 로그인하면 돌아온다', async () => {
    const server = new Server();
    const phone = device(server);
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.removeRoom(A);
    await phone.sync.signOut({ forget: false });
    expect(kept(phone)).toEqual([]);
    expect(phone.backend.dump()).not.toContain(HOST);
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(kept(phone)).toEqual([A]);
    // 다른 탭에서 로그아웃했을 때도 같다.
    phone.expire();
    phone.sync.refresh();
    expect(phone.backend.dump()).not.toContain(HOST);
  });

  it('보내기 전에 로그인이 끝나면 하나뿐인 키를 이 기기의 보관함에 남긴다', async () => {
    const server = new Server();
    const phone = device(server);
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    server.failure = new ApiError(401, 'LOGIN_REQUIRED', '');
    phone.sync.removeRoom(A);
    await settled();
    phone.expire();
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(phone.sync.listRemoved()).toMatchObject([{ roomId: A, hostKey: HOST }]);
    expect(phone.backend.getItem(STORAGE_KEYS.accountRemovedRooms)).toBeNull();
  });

  it('계정을 삭제하면 보관함도 함께 지운다', async () => {
    const server = new Server();
    const phone = device(server);
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.removeRoom(A);
    await settled();
    await phone.sync.deleteAccount(PASSWORD);
    expect(kept(phone)).toEqual([]);
    expect(phone.backend.dump()).not.toContain(HOST);
  });

  it('합치지 않은 방은 이 기기의 보관함에만 두고, 되돌려도 계정에 보내지 않는다', async () => {
    const server = new Server();
    const shared = device(server);
    add(shared);
    add(shared, B);
    shared.sync.removeRoom(B);
    await shared.sync.signIn('jiyoung', PASSWORD, false);
    shared.sync.removeRoom(A);
    await settled();
    expect(kept(shared).sort()).toEqual([A, B].sort());
    expect(shared.sync.getSnapshot().localRemoved).toBe(2);
    shared.sync.restoreRoom(A);
    await settled();
    expect(JSON.stringify(server.view())).not.toContain(HOST);
    expect(shared.sync.roomState(A)).toBe('local');

    await shared.sync.mergeLocal();
    expect([[...server.rooms.keys()], onServer(server)]).toEqual([[A], [B]]);
    expect(shared.sync.getSnapshot().localRemoved).toBe(0);
    expect(kept(shared)).toEqual([B]);
  });

  it('연결 없이 계정의 보관함에서 지운 방도, 그 뒤 이 기기의 보관함에서 합치면 남는다', async () => {
    const server = new Server();
    const [phone, shared] = [device(server), device(server)];
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.removeRoom(A);
    await settled();
    add(shared);
    await shared.sync.signIn('jiyoung', PASSWORD, false);
    server.failure = OFFLINE;
    shared.sync.purgeRemoved(A);
    // 합치지 않은 방이라 이 기기의 보관함으로 간다.
    shared.sync.removeRoom(A);
    await settled();
    expect(shared.sync.getSnapshot().localRemoved).toBe(1);
    server.failure = null;

    await shared.sync.mergeLocal();
    expect(onServer(server)).toEqual([A]);
    expect(shared.sync.listRemoved()).toMatchObject([{ roomId: A, hostKey: HOST }]);
    expect(shared.sync.getSnapshot()).toMatchObject({ localRemoved: 0, waiting: false });
  });

  it('보관함을 모르는 서버가 거절해도 이 기기의 보관함에 남는다', async () => {
    const server = new Server();
    server.outdated = true;
    const phone = device(server);
    add(phone);
    await phone.sync.signIn('jiyoung', PASSWORD, true);
    phone.sync.removeRoom(A);
    await settled();
    await phone.sync.sync();
    expect(phone.sync.listRemoved()).toMatchObject([{ roomId: A, hostKey: HOST }]);
    expect(server.calls.filter((name) => name === 'putSettings')).toHaveLength(1);
  });
});

describe('로그인 쿠키가 응답보다 늦게 보일 때(WebKit)', () => {
  it('가입하면 바로 로그인 상태가 되고 계정과 동기화한다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.holdCookie();
    await phone.sync.signUp('jiyoung', PASSWORD, true);
    expect(phone.sync.getSnapshot().username).toBe('jiyoung');
    expect(phone.savedAccounts.getSnapshot().loading).toBe(true);
    await settled();
    expect(server.calls).toContain('putRooms');
    expect(server.rooms.size).toBe(1);

    phone.showCookie();
    phone.clock.now += COOKIE_LAG_MS;
    phone.sync.refresh();
    await settled();
    expect(phone.sync.getSnapshot()).toMatchObject({ username: 'jiyoung', waiting: false });
  });

  it('로그인도 같고, 저장한 계좌를 이 기기에 쓰지 않는다', async () => {
    const phone = device(new Server());
    phone.holdCookie();
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(phone.sync.getSnapshot().username).toBe('jiyoung');
    await phone.save();
    expect(phone.savedAccounts.hasLocal()).toBe(false);
    expect(phone.accounts()).toEqual([ACCOUNT.holder]);
  });

  it('로그아웃하면 쿠키가 남아 보여도 이 기기의 계좌로 돌아온다', async () => {
    const phone = device(new Server());
    await phone.save({ holder: '이 기기' });
    await phone.sync.signIn('jiyoung', PASSWORD, false);
    expect(phone.accounts()).toEqual([]);
    phone.holdCookie();
    await phone.sync.signOut({ forget: false });
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(phone.accounts()).toEqual(['이 기기']);
  });
});
