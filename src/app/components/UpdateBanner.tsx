import { useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { createReloadGate } from '../reload-gate';
import { applyUpdate, watchForUpdate } from '../update-check';
import { Button } from './ui';

export function UpdateBannerView({ onUpdate }: { onUpdate: () => void }) {
  return (
    <div
      role="status"
      className="mb-3 flex items-center justify-between gap-3 rounded-2xl bg-ink p-3 text-white"
    >
      <span className="min-w-0 flex-1 text-sm">새 버전이 있어요. 입력을 마친 뒤 눌러 주세요.</span>
      <Button className="shrink-0 whitespace-nowrap" onClick={onUpdate}>
        업데이트
      </Button>
    </div>
  );
}

/** 새 버전은 이 탭에서 사용자가 눌렀을 때만 적용한다. */
export function UpdateBanner() {
  const [gate] = useState(() => createReloadGate(() => window.location.reload()));
  const [appliedElsewhere, setAppliedElsewhere] = useState(false);
  const [registered, setRegistered] = useState<{
    registration: ServiceWorkerRegistration;
    at: number;
  }>();
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (registration) setRegistered({ registration, at: Date.now() });
    },
    // 기본 동작은 다른 탭에서 업데이트해도 새로고침한다. 그러면 입력하던 내용을 방해한다.
    onNeedReload() {
      if (!gate.controllerChanged()) setAppliedElsewhere(true);
    },
  });
  const available = needRefresh || appliedElsewhere;
  // 앱을 띄워 둔 채로는 브라우저가 새 버전을 늦게 알아챈다. 안내가 이미 떠 있으면 더 확인하지 않는다.
  useEffect(() => {
    if (!registered || available) return;
    return watchForUpdate(registered.registration, registered.at);
  }, [registered, available]);
  if (!available) return null;
  return (
    <UpdateBannerView
      onUpdate={() => {
        if (!gate.accept()) return;
        applyUpdate(
          registered?.registration,
          Boolean(navigator.serviceWorker.controller),
          () => void updateServiceWorker(true),
          () => window.location.reload(),
        );
      }}
    />
  );
}
