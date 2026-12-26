import { useEffect } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ToastHost } from './components/Toast';
import { UpdateBanner } from './components/UpdateBanner';
import { HomePage } from './pages/HomePage';
import { QuickPage } from './pages/QuickPage';
import { RoomPage } from './pages/RoomPage';
import { useAccount } from './hooks';
import { noteScreen } from './sheet-history';

/** 화면이 바뀔 때마다 히스토리 순번을 적어 둔다. */
function HistoryTracker() {
  const location = useLocation();
  useEffect(() => noteScreen(), [location]);
  return null;
}

export function App() {
  // 이 기기의 데이터를 지우면 화면에 남은 입력값도 비우도록 새로 그린다.
  const { wipes } = useAccount();
  return (
    <div className="mx-auto max-w-md px-4 pt-[env(safe-area-inset-top)] pb-[calc(env(safe-area-inset-bottom)+2rem)]">
      <UpdateBanner />
      <ToastHost />
      <HashRouter key={wipes}>
        <HistoryTracker />
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/quick" element={<QuickPage />} />
          <Route path="/room/:roomId" element={<RoomPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </div>
  );
}
