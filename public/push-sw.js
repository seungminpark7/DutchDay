/**
 * 승인 요청 알림의 표시와 누르기. generateSW 가 만든 sw.js 가 importScripts 로 읽는다(pwa.config.ts).
 * 요청을 가로채거나 캐시하지 않는다. 화면의 짝은 src/app/push.ts 다.
 */
(() => {
  const ROOM_PATH = /^\/#\/room\/[A-Za-z0-9_-]{22,86}$/;

  /** 서버(src/worker/push.ts)가 보낸 내용. 읽을 수 없어도 알림은 띄워야 구독이 끊기지 않는다. */
  const read = (data) => {
    let message;
    try {
      message = data.json();
    } catch {
      message = null;
    }
    const text = (value, fallback) =>
      typeof value === 'string' && value !== '' ? value : fallback;
    return {
      title: text(message?.title, '확인 요청'),
      body: text(message?.body, '방에서 요청을 확인해 주세요.'),
      tag: text(message?.tag, 'dutchday'),
      // 우리 방 화면이 아닌 주소는 열지 않는다.
      url: ROOM_PATH.test(message?.url) ? message.url : '/',
    };
  };

  self.addEventListener('push', (event) => {
    const { title, body, tag, url } = read(event.data);
    // 같은 방의 같은 종류는 하나로 겹친다. 여러 건을 한꺼번에 넣어도 알림이 쌓이지 않는다.
    event.waitUntil(
      self.registration.showNotification(title, {
        body,
        tag,
        icon: '/icon-192.png',
        lang: 'ko',
        data: { url },
      }),
    );
  });

  /** 그 방을 보고 있는 탭이 있으면 앞으로 가져오고, 없으면 새로 연다. */
  const open = async (url) => {
    const target = new URL(url, self.location.origin);
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tab = tabs.find((client) => {
      const { origin, hash } = new URL(client.url);
      return origin === target.origin && hash.split('?')[0] === target.hash;
    });
    if (!tab) return self.clients.openWindow(target.href);
    // 탭의 주소를 처음 연 때의 것으로 알려 주는 브라우저가 있어, 화면이 다른 곳이면 옮겨 가게 한다.
    tab.postMessage({ type: 'OPEN_ROOM', url });
    return tab.focus();
  };

  self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(open(event.notification.data?.url ?? '/'));
  });
})();
