/** public/push-sw.js. 실제 sw.js 에서 도는 것은 e2e/push.spec.ts 가 확인한다. */
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

const ORIGIN = 'https://dutchday.test';
const ROOM = 'roomroom-abcdefghijklmnopq';
const source = readFileSync('public/push-sw.js', 'utf8');

type Handler = (event: Record<string, unknown>) => void;

function load(urls: string[] = []) {
  const handlers: Record<string, Handler> = {};
  const showNotification = vi.fn(() => Promise.resolve());
  const openWindow = vi.fn(() => Promise.resolve(null));
  const tabs = urls.map((url) => ({
    url,
    postMessage: vi.fn(),
    focus: vi.fn(() => Promise.resolve()),
  }));
  const self = {
    location: { origin: ORIGIN },
    registration: { showNotification },
    clients: { matchAll: vi.fn(() => Promise.resolve(tabs)), openWindow },
    addEventListener: (type: string, handler: Handler) => (handlers[type] = handler),
  };
  (new Function('self', source) as (scope: unknown) => void)(self);
  const fire = async (type: string, event: Record<string, unknown>): Promise<void> => {
    const work: unknown[] = [];
    handlers[type]?.({ ...event, waitUntil: (item: unknown) => work.push(item) });
    await Promise.all(work);
  };
  const push = (text: string | null) =>
    fire('push', { data: text === null ? null : { json: () => JSON.parse(text) as unknown } });
  const close = vi.fn();
  const click = (url: unknown) =>
    fire('notificationclick', { notification: { close, data: { url } } });
  return { handlers, showNotification, openWindow, tabs, push, click, close };
}

it('요청을 가로채거나 캐시하지 않는다', () => {
  expect(Object.keys(load().handlers).sort()).toEqual(['notificationclick', 'push']);
  expect(source).not.toMatch(/\bcaches\b|\bfetch\b|localStorage|indexedDB/);
});

it('서버가 보낸 문구를 그대로 띄우고, 주소는 방 ID 만 담는다', async () => {
  const sw = load();
  // src/worker/__tests__/push.test.ts 가 확인하는 발송 내용과 같은 모양이다.
  const message = {
    title: '지출 승인 요청',
    body: '방에서 지출을 확인하고 승인해 주세요.',
    url: `/#/room/${ROOM}`,
    tag: `expense:${ROOM}`,
  };
  await sw.push(JSON.stringify(message));
  expect(sw.showNotification).toHaveBeenCalledExactlyOnceWith('지출 승인 요청', {
    body: '방에서 지출을 확인하고 승인해 주세요.',
    tag: message.tag,
    icon: '/icon-192.png',
    lang: 'ko',
    data: { url: `/#/room/${ROOM}` },
  });
});

it.each([
  ['내용 없음', null],
  ['JSON 아님', 'oops'],
  ['null', 'null'],
  ['다른 주소', JSON.stringify({ title: 1, body: '', url: 'https://evil.test/#/room/x' })],
  ['키가 든 주소', JSON.stringify({ url: `/#/room/${ROOM}?host=abc` })],
])('읽을 수 없는 내용이어도 기본 문구로 띄운다: %s', async (_, text) => {
  const sw = load();
  await sw.push(text);
  expect(sw.showNotification).toHaveBeenCalledExactlyOnceWith(
    '확인 요청',
    expect.objectContaining({ body: '방에서 요청을 확인해 주세요.', data: { url: '/' } }),
  );
});

it('누르면 알림을 닫고, 그 방을 보고 있는 탭을 앞으로 가져온다', async () => {
  const sw = load([`${ORIGIN}/#/`, `${ORIGIN}/#/room/${ROOM}?key=abc`]);
  await sw.click(`/#/room/${ROOM}`);
  expect(sw.close).toHaveBeenCalled();
  expect(sw.tabs[0]?.focus).not.toHaveBeenCalled();
  expect(sw.tabs[1]?.focus).toHaveBeenCalled();
  expect(sw.tabs[1]?.postMessage).toHaveBeenCalledWith({
    type: 'OPEN_ROOM',
    url: `/#/room/${ROOM}`,
  });
  expect(sw.openWindow).not.toHaveBeenCalled();
});

it('그 방을 보는 탭이 없으면 방 주소를 연다. 입력하던 다른 화면은 옮기지 않는다', async () => {
  const sw = load([`${ORIGIN}/#/quick`, `${ORIGIN}/#/room/${ROOM}-other`]);
  await sw.click(`/#/room/${ROOM}`);
  expect(sw.openWindow).toHaveBeenCalledExactlyOnceWith(`${ORIGIN}/#/room/${ROOM}`);
  for (const tab of sw.tabs) expect(tab.focus).not.toHaveBeenCalled();
  await sw.click(undefined);
  expect(sw.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/`);
});
