import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { captureRoomLink } from '../lib/links';
import { App } from './App';
import { pendingLinks } from './services';
import './styles.css';

// 라우터가 주소를 읽기 전에 총무 키를 지운다. popstate 는 라우터보다 먼저 등록해야 먼저 불린다.
// 링크의 키는 방 조회에 성공한 뒤에만 localStorage 에 남는다(lib/room-access).
const capture = (): void => captureRoomLink(window, (link) => pendingLinks.put(link));
capture();
window.addEventListener('popstate', capture);
window.addEventListener('hashchange', capture);

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
