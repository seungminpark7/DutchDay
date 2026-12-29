import { lazy, Suspense, useEffect } from 'react';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ToastHost } from './components/Toast';
import { UpdateBanner } from './components/UpdateBanner';
import { HomeLink } from './components/HomeLink';
import { Button } from './components/ui';
import { HomePage } from './pages/HomePage';
import { QuickPage } from './pages/QuickPage';
import { RoomPage } from './pages/RoomPage';
import { useAccount } from './hooks';
import { noteScreen } from './sheet-history';

/** 새 버전이 올라가 옛 청크가 없어졌거나 연결이 끊겨 매뉴얼을 받지 못했다. */
function ManualFailed() {
  return (
    <main className="flex flex-col gap-3">
      <header className="flex items-center gap-1 py-2">
        <HomeLink />
        <h1 className="text-xl font-bold">사용자 매뉴얼</h1>
      </header>
      <p role="alert">매뉴얼을 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.</p>
      <Button onClick={() => window.location.reload()}>다시 불러오기</Button>
    </main>
  );
}

/** 거의 열지 않는 화면이라 처음 받는 파일에서 뺀다. */
const ManualPage = lazy(() =>
  import('./pages/ManualPage').then(
    ({ ManualPage: page }) => ({ default: page }),
    () => ({ default: ManualFailed }),
  ),
);

/** 화면이 바뀔 때마다 히스토리 순번을 적어 둔다. */
function HistoryTracker() {
  const location = useLocation();
  useEffect(() => noteScreen(location.key), [location]);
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
          <Route
            path="/manual"
            element={
              <Suspense fallback={<p className="py-5 text-sub">매뉴얼을 불러오는 중…</p>}>
                <ManualPage />
              </Suspense>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </div>
  );
}
