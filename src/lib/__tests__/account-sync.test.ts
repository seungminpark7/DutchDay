import { describe, expect, it, vi } from 'vitest';
import { createAccountSync } from '../account-sync';
import { ApiError } from '../api';
import type { ApiClient } from '../api';
import type { SyncedAccount, SyncedRoom } from '../api-types';
import { MAX_RECENT_ROOMS, createRecentRooms } from '../recent-rooms';
import { createSavedAccount } from '../saved-account';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';
import { FAKE_ACCOUNT, KAKAO } from './view-fixture';

const ACCOUNT = { bank: '국민', accountNo: FAKE_ACCOUNT, holder: '김지영', kakaopayLink: KAKAO };

/** 계정 하나를 가진 서버. 합치기 규칙은 src/worker/__tests__/account.test.ts 가 확인한다. */
class Server {
  rooms = new Map<string, SyncedRoom>();
  account: SyncedAccount | null = null;
  /** 다음 요청부터 이 오류로 답한다. */
  failure: ApiError | null = null;
  calls: string[] = [];
}

function device(server: Server, clock = { now: 1000 }) {
  const backend = memoryStore();
  const storage = createJsonStorage(backend);
  const rooms = createRecentRooms(storage, () => clock.now);
  const savedAccount = createSavedAccount(storage, () => clock.now);
  let signedIn = false;
  const call = <T>(name: string, run: () => T): Promise<T> => {
    server.calls.push(name);
    if (server.failure) return Promise.reject(server.failure);
    return Promise.resolve(run());
  };
  const enter = (username: string) =>
    call('enter', () => {
      signedIn = true;
      return { username };
    });
  const leave = (name: string) =>
    call(name, () => {
      signedIn = false;
      return { ok: true };
    });
  const api: Partial<ApiClient> = {
    signIn: enter,
    signUp: enter,
    signOut: () => leave('signOut'),
    deleteAccount: () => leave('deleteAccount'),
    getAccount: () =>
      call('get', () => ({
        username: 'jiyoung',
        rooms: [...server.rooms.values()],
        saved_account: server.account,
      })),
    putSyncedRooms: (list) =>
      call('putRooms', () => {
        for (const room of list) server.rooms.set(room.room_id, room);
        return { ok: true };
      }),
    deleteSyncedRoom: (id) => call('deleteRoom', () => ({ ok: server.rooms.delete(id) })),
    putSavedAccount: (account) =>
      call('putAccount', () => {
        server.account = account;
        return { ok: true };
      }),
    deleteSavedAccount: () =>
      call('deleteAccount', () => {
        server.account = null;
        return { ok: true };
      }),
  };
  const sync = createAccountSync({
    api: api as ApiClient,
    storage,
    rooms,
    savedAccount,
    hasSession: () => signedIn,
  });
  return {
    backend,
    rooms,
    savedAccount,
    sync,
    clock,
    endSession: () => (signedIn = false),
    resume: () => (signedIn = true),
  };
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const ids = (list: readonly { roomId: string }[]): string[] => list.map((room) => room.roomId);
const [A, B, C] = [token('room-a'), token('room-b'), token('room-c')];
const KEY = token('invite');
const OFFLINE = new ApiError(0, 'NETWORK', '');

describe('계정 동기화', () => {
  it('로그인하지 않으면 요청도 표시도 남기지 않는다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.rooms.remove(A);
    phone.savedAccount.save(ACCOUNT);
    phone.sync.refresh();
    await settled();
    expect(server.calls).toEqual([]);
    expect(phone.backend.getItem(STORAGE_KEYS.accountSync)).toBeNull();
    expect(phone.sync.getSnapshot()).toEqual({ username: null, waiting: false });
  });

  it('로그인하면 이 기기의 방과 계좌를 합치고, 다른 기기로 이어진다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY, title: '제주', showKeyGuide: true });
    phone.savedAccount.save(ACCOUNT);
    await phone.sync.signUp('jiyoung', 'password');
    expect(phone.sync.getSnapshot()).toEqual({ username: 'jiyoung', waiting: false });
    expect(phone.rooms.get(A)?.showKeyGuide).toBe(true);

    const laptop = device(server, { now: 2000 });
    laptop.rooms.remember({ roomId: B, inviteKey: KEY, title: '회식' });
    await laptop.sync.signIn('jiyoung', 'password');
    expect(ids(laptop.rooms.list())).toEqual([B, A]);
    expect(laptop.rooms.get(A)).toEqual({
      roomId: A,
      inviteKey: KEY,
      title: '제주',
      visitedAt: 1000,
    });
    // 기억하기를 켜지 않은 기기에는 계좌번호를 적지 않는다.
    expect(laptop.savedAccount.get()).toEqual(ACCOUNT);
    expect(laptop.backend.dump()).not.toContain(FAKE_ACCOUNT);

    phone.sync.refresh();
    await settled();
    expect(ids(phone.rooms.list())).toEqual([B, A]);
  });

  it('로그인한 뒤의 추가·제거·계좌 변경을 다른 기기에 반영한다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.savedAccount.save(ACCOUNT);
    await phone.sync.signIn('jiyoung', 'password');
    await laptop.sync.signIn('jiyoung', 'password');

    laptop.rooms.remember({ roomId: C, hostKey: KEY });
    laptop.rooms.remove(A);
    laptop.savedAccount.clear();
    await settled();
    expect([...server.rooms.keys()]).toEqual([C]);
    phone.sync.refresh();
    await settled();
    expect(ids(phone.rooms.list())).toEqual([C]);
    expect(phone.savedAccount.get()).toBeNull();
    expect(phone.backend.dump()).not.toContain(FAKE_ACCOUNT);
  });

  it('연결이 끊긴 동안의 변경은 표시해 두었다가 다시 보낸다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', 'password');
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
    await phone.sync.signIn('jiyoung', 'password');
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
    await phone.sync.signIn('jiyoung', 'password');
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
    await phone.sync.signIn('jiyoung', 'password');
    phone.rooms.remember({ roomId: A, inviteKey: KEY, title: '옛 이름' });
    await Promise.resolve();
    phone.rooms.remember({ roomId: A, title: '새 이름' });
    await settled();
    expect(server.rooms.get(A)?.title).toBe('새 이름');
  });

  it('로그아웃은 목록을 남기고, 지우기를 고르면 이 기기만 비운다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.savedAccount.save(ACCOUNT);
    await phone.sync.signIn('jiyoung', 'password');
    await phone.sync.signOut({ forget: false });
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(ids(phone.rooms.list())).toEqual([A]);
    expect(phone.savedAccount.get()).toEqual(ACCOUNT);

    await phone.sync.signIn('jiyoung', 'password');
    server.failure = OFFLINE;
    phone.rooms.remember({ roomId: B, inviteKey: KEY });
    await expect(phone.sync.signOut({ forget: true })).rejects.toThrow();
    expect(phone.rooms.list()).toHaveLength(2);
    server.failure = null;
    await phone.sync.signOut({ forget: true });
    expect(phone.rooms.list()).toEqual([]);
    expect(phone.savedAccount.get()).toBeNull();
    expect([...server.rooms.keys()].sort()).toEqual([A, B].sort());
    expect(server.account).not.toBeNull();
  });

  it('탈퇴해도 이 기기의 목록은 남고, 계정에서 받은 계좌는 잊는다', async () => {
    const server = new Server();
    const [phone, laptop] = [device(server), device(server)];
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    phone.savedAccount.save(ACCOUNT);
    await phone.sync.signIn('jiyoung', 'password');
    await laptop.sync.signIn('jiyoung', 'password');
    await laptop.sync.deleteAccount();
    expect(laptop.sync.getSnapshot().username).toBeNull();
    expect(ids(laptop.rooms.list())).toEqual([A]);
    expect(laptop.savedAccount.get()).toBeNull();
  });

  it('세션이 끝나면 로그아웃 상태가 되고 목록은 남는다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', 'password');
    const listener = vi.fn();
    phone.sync.subscribe(listener);
    server.failure = new ApiError(401, 'LOGIN_REQUIRED', '');
    phone.sync.refresh();
    await settled();
    expect(phone.sync.getSnapshot().username).toBeNull();
    expect(listener).toHaveBeenCalled();
    expect(ids(phone.rooms.list())).toEqual([A]);
  });

  it('브라우저 저장소가 지워졌어도 쿠키가 남았으면 이어서 쓴다', async () => {
    const server = new Server();
    const phone = device(server);
    phone.rooms.remember({ roomId: A, inviteKey: KEY });
    await phone.sync.signIn('jiyoung', 'password');
    phone.backend.data.clear();
    phone.sync.refresh();
    await settled();
    expect(phone.sync.getSnapshot().username).toBe('jiyoung');
    expect(ids(phone.rooms.list())).toEqual([A]);
  });

  it('목록 상한 때문에 이 기기에서 빠진 방을 계정에서 지우지 않는다', async () => {
    const server = new Server();
    for (let index = 0; index < MAX_RECENT_ROOMS + 5; index += 1) {
      const id = token(`room-${index}`);
      server.rooms.set(id, { room_id: id, title: '', invite_key: KEY, visited_at: index });
    }
    const phone = device(server);
    await phone.sync.signIn('jiyoung', 'password');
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
    await expect(phone.sync.signIn('jiyoung', 'wrong')).rejects.toThrow();
    expect(phone.backend.getItem(STORAGE_KEYS.accountSync)).toBeNull();
  });
});
