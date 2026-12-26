import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { captureRoomLink } from '../lib/links';
import { App } from './App';
import { followNotifications } from './push';
import { account, pendingLinks } from './services';
import './styles.css';

// 라우터가 주소를 읽기 전에 총무 키를 지운다. popstate 는 라우터보다 먼저 등록해야 먼저 불린다.
// 링크의 키는 방 조회에 성공한 뒤에만 localStorage 에 남는다(lib/room-access).
const capture = (): void => captureRoomLink(window, (link) => pendingLinks.put(link));
capture();
window.addEventListener('popstate', capture);
window.addEventListener('hashchange', capture);

followNotifications();

// 로그인하지 않았으면 아무 요청도 하지 않는다. 다른 기기에서 바꾼 것은 앱을 다시 볼 때 받는다.
account.refresh();
let refreshedAt = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || Date.now() - refreshedAt < 60_000) return;
  refreshedAt = Date.now();
  account.refresh();
});
// 끊긴 동안 밀린 변경과 로그아웃을 연결되는 대로 끝낸다.
window.addEventListener('online', () => account.refresh());

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
