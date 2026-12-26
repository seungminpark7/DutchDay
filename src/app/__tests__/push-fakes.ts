/** 푸시 화면 테스트가 함께 쓰는 가짜 브라우저. */
import { vi } from 'vitest';

/** 65바이트와 16바이트의 base64url. */
export const PUBLIC_KEY = `B${'A'.repeat(86)}`;
export const OTHER_KEY = `B${'Q'.repeat(86)}`;

const bytes = (text: string): ArrayBuffer =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
    .buffer;

export const fake: {
  permission: NotificationPermission;
  /** 허용을 물었을 때의 대답. */
  answer: NotificationPermission;
  registered: boolean;
  browser: { endpoint: string; key: string } | null;
  counter: number;
} = { permission: 'default', answer: 'granted', registered: true, browser: null, counter: 0 };

export const listeners = new Set<(event: { data: unknown }) => void>();

const subscriptionOf = ({ endpoint, key }: { endpoint: string; key: string }) => ({
  endpoint,
  options: { applicationServerKey: bytes(key) },
  getKey: (name: string) => (name === 'auth' ? new ArrayBuffer(16) : new ArrayBuffer(65)),
  unsubscribe: () => {
    fake.browser = null;
    return Promise.resolve(true);
  },
});

export const pushManager = {
  getSubscription: () => Promise.resolve(fake.browser && subscriptionOf(fake.browser)),
  subscribe: vi.fn(({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
    fake.counter += 1;
    const key = btoa(String.fromCharCode(...applicationServerKey))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    fake.browser = { endpoint: `https://push.example.com/${fake.counter}`, key };
    return Promise.resolve(subscriptionOf(fake.browser));
  }),
};

export function resetBrowser(): void {
  Object.assign(fake, {
    permission: 'default',
    answer: 'granted',
    registered: true,
    browser: null,
    counter: 0,
  });
  pushManager.subscribe.mockClear();
}

/** 푸시를 아는 브라우저로 만든다. 부르지 않으면 지원하지 않는 브라우저다. */
export function support(): void {
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', {
    get permission() {
      return fake.permission;
    },
    requestPermission: vi.fn(() => {
      fake.permission = fake.answer;
      return Promise.resolve(fake.answer);
    }),
  });
  const registration = { pushManager };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: () => Promise.resolve(fake.registered ? registration : undefined),
      ready: Promise.resolve(registration),
      addEventListener: (_: string, listener: (event: { data: unknown }) => void) =>
        listeners.add(listener),
    },
  });
}

export function removeBrowser(): void {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  listeners.clear();
}
