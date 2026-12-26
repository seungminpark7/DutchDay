/** 총무 기기의 승인 요청 알림(Web Push). 받아서 띄우는 쪽은 public/push-sw.js 다. */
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

/** 허용을 묻고 이 브라우저를 구독한다. 안 되면 화면에 보일 까닭을 돌려준다. */
async function subscribe(publicKey: string): Promise<PushSubscription | string> {
  try {
    // 누른 직후에 물어야 한다. iOS 는 다른 일을 기다린 뒤에는 묻지 않는다.
    const permission = await Notification.requestPermission();
    if (!isAllowed(permission)) return permission === 'denied' ? PUSH_BLOCKED : NOT_ALLOWED;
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

export function createPushControl(api: ApiClient, marks: PushMarks) {
  /** 이 방의 표시를 지운다. 알림을 켠 방이 더 없으면 브라우저의 구독도 끝낸다. */
  const forget = async (roomId: string): Promise<void> => {
    if (marks.has(roomId) && !marks.remove(roomId)) await (await current())?.unsubscribe();
  };

  return {
    /** 이 기기가 지금 이 방의 알림을 받는지. */
    async isOn({ roomId, keys }: PushRoom, publicKey: string): Promise<boolean> {
      if (!marks.has(roomId) || !isAllowed(Notification.permission)) return false;
      const subscription = await current().catch(() => null);
      return (
        subscription !== null &&
        madeWith(subscription, publicKey) &&
        marks.matches(roomId, await markOf(keys.hostKey, subscription.endpoint))
      );
    },
    subscribe,
    /** 서버가 받아들인 뒤에만 켠 것으로 적는다. */
    async turnOn({ roomId, keys }: PushRoom, subscription: PushSubscription): Promise<void> {
      await api.putPushSubscription(roomId, keys, createToken(), bodyOf(subscription));
      marks.put(roomId, await markOf(keys.hostKey, subscription.endpoint));
    },
    async turnOff({ roomId, keys }: PushRoom): Promise<void> {
      const subscription = await current();
      if (subscription) {
        await api.deletePushSubscription(roomId, keys, createToken(), subscription.endpoint);
      }
      await forget(roomId).catch(() => {});
    },
    /** 방이 이미 지워졌다. 서버의 구독은 방과 함께 사라졌다. */
    async roomDeleted(roomId: string): Promise<void> {
      await forget(roomId).catch(() => {});
    },
    /** 목록에서 지운 방의 알림을 끈다. 연결이 없어 서버에 남으면 총무가 다른 기기에서 정리할 수 있다. */
    async leave(roomId: string, hostKey: string | undefined): Promise<void> {
      if (!marks.has(roomId)) return;
      const subscription = await current().catch(() => null);
      if (subscription && hostKey !== undefined) {
        await api
          .deletePushSubscription(roomId, { hostKey }, createToken(), subscription.endpoint)
          .catch(() => {});
      }
      await forget(roomId).catch(() => {});
    },
    /** 이 기기의 데이터를 지운다. 구독을 끝내면 서버는 다음 발송 때 410 을 받고 행을 지운다. */
    async forgetDevice(): Promise<void> {
      if (!pushSupported()) return;
      await current()
        .then((subscription) => subscription?.unsubscribe())
        .catch(() => {});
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
