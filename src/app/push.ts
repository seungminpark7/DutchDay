/** 총무 기기의 승인 요청 알림(Web Push). 받아서 띄우는 쪽은 public/push-sw.js 다. */
import { ApiError } from '../lib/api';
import type { ApiClient, RoomKeys } from '../lib/api';
import type { PushSubscriptionBody } from '../lib/api-types';
import { createToken } from '../lib/ids';
import type { PushMarks } from '../lib/push-marks';

export const PUSH_BLOCKED =
  '알림이 차단되어 있어요. 브라우저 설정에서 이 사이트의 알림을 허용한 뒤 다시 켜 주세요.';
const NOT_ALLOWED = '알림을 허용해야 켤 수 있어요. 다시 켜고 허용을 눌러 주세요.';
const NOT_READY = '이 브라우저에서 알림을 켜지 못했어요. 새로고침한 뒤 다시 해 주세요.';

/** iOS 의 일반 Safari 와 카카오톡 같은 인앱 브라우저에는 없다. iOS 는 홈 화면에 추가한 앱에만 있다. */
export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const pushBlocked = (): boolean => Notification.permission === 'denied';

/** 이 브라우저의 알림 상태. 방과 상관없다. */
export type PushPermission = 'unsupported' | 'blocked' | 'ask' | 'allowed';

export function pushPermission(): PushPermission {
  if (!pushSupported()) return 'unsupported';
  if (pushBlocked()) return 'blocked';
  return isAllowed(Notification.permission) ? 'allowed' : 'ask';
}

const toBytes = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (char) =>
    char.charCodeAt(0),
  );
const toText = (bytes: ArrayBuffer | null): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes ?? new ArrayBuffer(0))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

async function markOf(hostKey: string, endpoint: string): Promise<string> {
  const text = new TextEncoder().encode(`${hostKey}\n${endpoint}`);
  return toText(await crypto.subtle.digest('SHA-256', text));
}

/** 서버의 키가 바뀌었으면 옛 키로 만든 구독에는 알림이 오지 않는다. */
function madeWith({ options }: PushSubscription, publicKey: string): boolean {
  const key = options?.applicationServerKey;
  return !key || toText(key) === publicKey;
}

/** 서비스 워커를 등록하지 못한 브라우저에서 ready 는 끝나지 않으므로 등록부터 확인한다. */
const current = async (): Promise<PushSubscription | null> =>
  (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null;

const isAllowed = (permission: NotificationPermission): boolean => permission === 'granted';

/** 허용을 묻는다. 누른 직후에 불러야 한다. iOS 는 다른 일을 기다린 뒤에는 묻지 않는다. 안 되면 까닭을 돌려준다. */
async function askPermission(): Promise<string | null> {
  const permission = await Notification.requestPermission();
  if (isAllowed(permission)) return null;
  return permission === 'denied' ? PUSH_BLOCKED : NOT_ALLOWED;
}

/** 허용을 묻고 이 브라우저를 구독한다. 안 되면 화면에 보일 까닭을 돌려준다. */
async function subscribe(publicKey: string): Promise<PushSubscription | string> {
  try {
    const refused = await askPermission();
    if (refused !== null) return refused;
    if (!(await navigator.serviceWorker.getRegistration())) return NOT_READY;
    const { pushManager } = await navigator.serviceWorker.ready;
    const existing = await pushManager.getSubscription();
    if (existing && madeWith(existing, publicKey)) return existing;
    await existing?.unsubscribe();
    return await pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: toBytes(publicKey),
    });
  } catch {
    return NOT_READY;
  }
}

const bodyOf = (subscription: PushSubscription): PushSubscriptionBody => ({
  endpoint: subscription.endpoint,
  p256dh: toText(subscription.getKey('p256dh')),
  auth: toText(subscription.getKey('auth')),
});

export interface PushRoom {
  readonly roomId: string;
  readonly keys: RoomKeys & { readonly hostKey: string };
}

/** 서버에 물어본, 이 방에서 지금 알림을 쓸 수 있는지. */
export type PushCheck =
  | { readonly status: 'ready'; readonly publicKey: string }
  /** 서버가 알림을 보낼 수 없다(VAPID 시크릿이 없다). */
  | { readonly status: 'off' }
  /** 총무 키가 더는 맞지 않거나 방이 없다. */
  | { readonly status: 'denied' }
  /** 연결이 없는 등 확인하지 못했다. */
  | { readonly status: 'unknown' };

const DENIED_STATUS = new Set([401, 403, 404, 410]);
/** 확인한 결과를 다시 묻지 않고 쓰는 시간. */
export const CHECK_TTL_MS = 60_000;
/** 방 확인을 한 번에 보내는 수. 총무인 방이 많아도 요청 상한(분당 120회)에 몰리지 않게 한다. */
const CHECKS_AT_ONCE = 3;

/** 방 카드에 그릴 벨. publicKey 가 없으면 서버에 확인하지 못한 것이라 끄기만 할 수 있다. */
export interface Bell {
  readonly on: boolean;
  readonly publicKey?: string;
}

export interface PushTarget extends PushRoom {
  readonly publicKey?: string;
}

export interface PushChange {
  /** 바꾸지 못한 방의 수. */
  readonly failed: number;
  /** 화면에 보일 까닭. 다 바꿨으면 null. */
  readonly message: string | null;
}

export function createPushControl(api: ApiClient, marks: PushMarks) {
  /** 확인한 결과는 서버 응답이므로 메모리에만 둔다. at 이 오래됐으면 화면에는 쓰되 다시 묻는다. */
  const cache = new Map<string, { hostKey: string; result: PushCheck; at: number }>();
  const inflight = new Map<string, { hostKey: string; result: Promise<PushCheck> }>();
  const listeners = new Set<() => void>();
  let version = 0;
  /** 지금 켜거나 끄는 방. 화면을 옮겨도 남아야 겹쳐 실행되지 않는다. */
  let working: ReadonlySet<string> = new Set();
  const changed = (): void => {
    version += 1;
    for (const listener of listeners) listener();
  };
  /** 다음 확인 때 다시 묻는다. 가고 있던 확인의 응답은 적지 않는다. */
  const invalidate = (roomId: string): void => {
    inflight.delete(roomId);
    const found = cache.get(roomId);
    if (found) found.at = -Infinity;
  };

  const peek = ({ roomId, keys }: PushRoom): PushCheck | undefined => {
    const found = cache.get(roomId);
    return found?.hostKey === keys.hostKey ? found.result : undefined;
  };

  /** 총무 키만 보낸다. 초대 키가 섞이면 틀린 총무 키로도 방이 열린다. */
  const ask = async ({ roomId, keys }: PushRoom): Promise<PushCheck> => {
    try {
      const view = await api.getRoom(roomId, { hostKey: keys.hostKey });
      return view.push?.enabled
        ? { status: 'ready', publicKey: view.push.public_key }
        : { status: 'off' };
    } catch (error) {
      const denied = error instanceof ApiError && DENIED_STATUS.has(error.status);
      return { status: denied ? 'denied' : 'unknown' };
    }
  };

  /** 60초 안에 확인한 방은 다시 묻지 않고, 같은 방을 동시에 물으면 요청은 하나다. */
  const check = (room: PushRoom): Promise<PushCheck> => {
    const { roomId, keys } = room;
    const found = cache.get(roomId);
    // 총무 키가 바뀌었으면 옛 결과는 화면에도 쓰지 않는다.
    if (found && found.hostKey !== keys.hostKey) cache.delete(roomId);
    else if (found && found.result.status !== 'unknown' && Date.now() - found.at < CHECK_TTL_MS) {
      return Promise.resolve(found.result);
    }
    const running = inflight.get(roomId);
    if (running?.hostKey === keys.hostKey) return running.result;
    const result: Promise<PushCheck> = ask(room).then((value) => {
      if (inflight.get(roomId)?.result !== result) return value;
      inflight.delete(roomId);
      const before = peek(room);
      // 확인하지 못했으면 전에 확인한 것을 남긴다.
      if (value.status === 'unknown' && before) return value;
      cache.set(roomId, { hostKey: keys.hostKey, result: value, at: Date.now() });
      if (JSON.stringify(before) !== JSON.stringify(value)) changed();
      return value;
    });
    inflight.set(roomId, { hostKey: keys.hostKey, result });
    return result;
  };

  /** 이 방의 표시를 지운다. 알림을 켠 방이 더 없으면 브라우저의 구독도 끝낸다. */
  const forget = async (roomId: string): Promise<void> => {
    invalidate(roomId);
    if (!marks.has(roomId)) return;
    const left = marks.remove(roomId);
    changed();
    if (!left) await (await current())?.unsubscribe();
  };

  /** 이 기기가 지금 이 방의 알림을 받는지. 서버의 키를 모르면 키가 바뀌었는지는 보지 않는다. */
  const isOn = async ({ roomId, keys }: PushRoom, publicKey?: string): Promise<boolean> => {
    if (!marks.has(roomId) || pushPermission() !== 'allowed') return false;
    const subscription = await current().catch(() => null);
    return (
      subscription !== null &&
      (publicKey === undefined || madeWith(subscription, publicKey)) &&
      marks.matches(roomId, await markOf(keys.hostKey, subscription.endpoint))
    );
  };

  /** 누른 직후에 불러야 한다. 허용 상태가 바뀌었을 수 있어 끝나면 알린다. */
  const allow = async (publicKey: string): Promise<PushSubscription | string> => {
    const result = await subscribe(publicKey);
    changed();
    return result;
  };

  /** 서버가 받아들인 뒤에만 켠 것으로 적는다. */
  const turnOn = async (
    { roomId, keys }: PushRoom,
    subscription: PushSubscription,
  ): Promise<void> => {
    try {
      await api.putPushSubscription(roomId, keys, createToken(), bodyOf(subscription));
      marks.put(roomId, await markOf(keys.hostKey, subscription.endpoint));
    } finally {
      invalidate(roomId);
      changed();
    }
  };

  const turnOff = async ({ roomId, keys }: PushRoom): Promise<void> => {
    try {
      const subscription = await current();
      if (subscription) {
        await api.deletePushSubscription(roomId, keys, createToken(), subscription.endpoint);
      }
      await forget(roomId).catch(() => {});
    } finally {
      invalidate(roomId);
      changed();
    }
  };

  /** 방을 하나씩 바꾼다. 연결이 없거나 요청이 너무 많으면 나머지는 보내지 않는다. */
  const each = async (
    targets: readonly PushTarget[],
    change: (room: PushTarget) => Promise<void>,
  ): Promise<PushChange> => {
    let failed = 0;
    let message: string | null = null;
    for (const [index, room] of targets.entries()) {
      working = new Set(targets.slice(index).map((target) => target.roomId));
      changed();
      try {
        await change(room);
      } catch (error) {
        message = error instanceof ApiError ? error.message : '알림을 바꾸지 못했어요.';
        if (error instanceof ApiError && (error.status === 0 || error.status === 429)) {
          return { failed: failed + targets.length - index, message };
        }
        failed += 1;
        // 총무 키가 바뀌었거나 서버가 알림을 끈 것이면 벨을 거둔다.
        void check(room);
      }
    }
    return { failed, message };
  };

  /** 공개키를 아는 방을 찾는다. 연결이 없으면 나머지는 묻지 않는다. */
  const findKey = async (rooms: readonly PushRoom[]): Promise<string | undefined> => {
    for (const room of rooms) {
      const result = await check(room);
      if (result.status === 'ready') return result.publicKey;
      if (result.status === 'unknown') return undefined;
    }
    return undefined;
  };

  /** 지금 알림이 켜져 있는 방인지. 벨을 아직 그리지 못했어도 이 기기의 표시와 구독으로 안다. */
  const asRinging = async (room: PushRoom): Promise<PushTarget | null> => {
    const result = peek(room);
    if (result?.status === 'off' || result?.status === 'denied') return null;
    const publicKey = result?.status === 'ready' ? result.publicKey : undefined;
    if (!(await isOn(room, publicKey).catch(() => false))) return null;
    return { ...room, ...(publicKey !== undefined && { publicKey }) };
  };

  /** 목록에서 지운 방의 알림을 끈다. 연결이 없어 서버에 남으면 총무가 다른 기기에서 정리할 수 있다. */
  const leave = async (roomId: string, hostKey: string | undefined): Promise<void> => {
    if (!marks.has(roomId)) return;
    const subscription = await current().catch(() => null);
    if (subscription && hostKey !== undefined) {
      await api
        .deletePushSubscription(roomId, { hostKey }, createToken(), subscription.endpoint)
        .catch(() => {});
    }
    await forget(roomId).catch(() => {});
  };

  /**
   * 홈의 벨과 일괄 버튼이 쓴다. 누른 직후에 불러야 한다. 브라우저의 구독을 방들이 함께 쓰므로 한 번에
   * 하나의 작업만 하며, 이미 하는 중이면 null 이다.
   */
  const setRooms = async (
    targets: readonly PushTarget[],
    on: boolean,
  ): Promise<PushChange | null> => {
    if (working.size > 0 || targets.length === 0) return null;
    working = new Set(targets.map((target) => target.roomId));
    changed();
    try {
      if (!on) return await each(targets, turnOff);
      // 아는 공개키가 있으면 기다리지 않는다. iOS 는 누른 직후에만 허용을 묻는다.
      const publicKey =
        targets.find((target) => target.publicKey)?.publicKey ?? (await findKey(targets));
      if (publicKey === undefined) {
        return { failed: targets.length, message: '방을 확인하지 못했어요.' };
      }
      // 서버의 공개키는 하나라 구독 하나를 모든 방에 보낸다.
      const subscription = await allow(publicKey);
      if (typeof subscription === 'string') {
        return { failed: targets.length, message: subscription };
      }
      return await each(targets, (room) => turnOn(room, subscription));
    } finally {
      working = new Set();
      changed();
    }
  };

  /** 하고 있는 켜기·끄기가 끝나기를 기다린다. */
  const idle = (): Promise<void> =>
    new Promise((resolve) => {
      const settle = (): void => {
        if (working.size > 0) return;
        listeners.delete(settle);
        resolve();
      };
      listeners.add(settle);
      settle();
    });

  /** 새 방의 알림을 켜기로 해 두었고 지금 켤 수 있는지. 권한을 거두었으면 꺼진 것으로 본다. */
  const ringsNewRooms = (): boolean => marks.newRooms() && pushPermission() === 'allowed';

  return {
    isOn,
    ringsNewRooms,
    /** 브라우저의 허용과 상관없이 켜 두었는지. */
    wantsNewRooms: marks.newRooms,
    /** '이 기기에서 알림 받기'. 앞으로 만드는 방에만 쓰고 이미 켠 방은 바꾸지 않는다. */
    setNewRooms(on: boolean): void {
      marks.setNewRooms(on);
      changed();
    },
    /**
     * 방금 만든 방의 알림을 켠다. 켜기로 해 두지 않았거나 서버가 알림을 보낼 수 없으면 아무 일도 하지
     * 않는다. 켜야 하는데 켜지 못했을 때만 false 다.
     */
    async ringNewRoom(room: PushRoom): Promise<boolean> {
      if (!ringsNewRooms()) return true;
      try {
        let result = await setRooms([room], true);
        while (result === null) {
          await idle();
          result = await setRooms([room], true);
        }
        return result.failed === 0 || peek(room)?.status === 'off';
      } catch {
        return false;
      }
    },
    subscribe: allow,
    turnOn,
    turnOff,
    check,
    peek,
    /** 알림 상태가 바뀔 때마다 알린다. */
    watch(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    version: (): number => version,
    working: (): ReadonlySet<string> => working,
    async checkAll(rooms: readonly PushRoom[]): Promise<void> {
      const queue = [...rooms];
      const next = async (): Promise<void> => {
        for (let room = queue.shift(); room; room = queue.shift()) await check(room);
      };
      await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, next));
    },
    /**
     * 벨을 그릴 방. 알림을 쓸 수 없다고 확인한 방과 아직 확인하는 중인 방은 뺀다. 확인하지 못한
     * 방(오프라인)은 이 기기에 켜 둔 것만 그린다.
     */
    async bells(rooms: readonly PushRoom[]): Promise<ReadonlyMap<string, Bell>> {
      const found = await Promise.all(
        rooms.map(async (room): Promise<[string, Bell] | null> => {
          const result = peek(room);
          if (result?.status === 'ready') {
            const { publicKey } = result;
            return [room.roomId, { on: await isOn(room, publicKey), publicKey }];
          }
          if (result?.status !== 'unknown' || !(await isOn(room))) return null;
          return [room.roomId, { on: true }];
        }),
      );
      return new Map(found.filter((entry) => entry !== null));
    },
    setRooms,
    /** 이 기기의 알림 허용만 묻는다. 방의 알림은 켜지 않는다. 안 되면 화면에 보일 까닭을 돌려준다. */
    async allowDevice(): Promise<string | null> {
      try {
        return await askPermission();
      } catch {
        return NOT_READY;
      } finally {
        changed();
      }
    },
    /** 방이 이미 지워졌다. 서버의 구독은 방과 함께 사라졌다. */
    async roomDeleted(roomId: string): Promise<void> {
      await forget(roomId).catch(() => {});
    },
    leave,
    /** 목록에서 지운 방들의 알림을 끄고, 켜져 있던 방을 돌려준다. 되돌릴 때 setRooms 로 다시 켠다. */
    async leaveAll(
      gone: readonly { readonly roomId: string; readonly hostKey?: string }[],
    ): Promise<PushTarget[]> {
      // 끄면 표시가 사라지므로 먼저 본다.
      const ringing = await Promise.all(
        gone.map(({ roomId, hostKey }) =>
          hostKey === undefined ? null : asRinging({ roomId, keys: { hostKey } }),
        ),
      );
      await Promise.all(gone.map(({ roomId, hostKey }) => leave(roomId, hostKey)));
      return ringing.filter((room) => room !== null);
    },
    /** 이 기기의 데이터를 지운다. 구독을 끝내면 서버는 다음 발송 때 410 을 받고 행을 지운다. */
    async forgetDevice(): Promise<void> {
      if (!pushSupported()) return;
      cache.clear();
      inflight.clear();
      await current()
        .then((subscription) => subscription?.unsubscribe())
        .catch(() => {});
      changed();
    },
  };
}

const ROOM_HASH = /^#\/room\/[A-Za-z0-9_-]{22,86}$/;

/** 알림을 눌러 이 탭이 앞으로 왔는데 다른 화면을 보고 있으면 그 방으로 옮긴다. */
export function followNotifications(): void {
  navigator.serviceWorker?.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
    const { type, url } = (data ?? {}) as { type?: unknown; url?: unknown };
    if (type !== 'OPEN_ROOM' || typeof url !== 'string') return;
    const hash = url.replace(/^\//, '');
    if (!ROOM_HASH.test(hash) || window.location.hash.split('?')[0] === hash) return;
    window.location.hash = hash;
  });
}
