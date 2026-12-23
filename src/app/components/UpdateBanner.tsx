import { useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { createReloadGate } from '../reload-gate';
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
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    // 기본 동작은 다른 탭에서 업데이트해도 새로고침한다. 그러면 입력하던 내용을 방해한다.
    onNeedReload() {
      if (!gate.controllerChanged()) setAppliedElsewhere(true);
    },
  });
  if (!needRefresh && !appliedElsewhere) return null;
  return (
    <UpdateBannerView
      onUpdate={() => {
        if (gate.accept()) void updateServiceWorker(true);
      }}
    />
  );
}
