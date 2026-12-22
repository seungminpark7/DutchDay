import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { UpdateBanner } from './components/UpdateBanner';
import { HomePage } from './pages/HomePage';
import { QuickPage } from './pages/QuickPage';
import { RoomPage } from './pages/RoomPage';

export function App() {
  return (
    <div className="mx-auto min-h-dvh max-w-md px-4 pt-[env(safe-area-inset-top)] pb-[calc(env(safe-area-inset-bottom)+2rem)]">
      <UpdateBanner />
      <HashRouter>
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
