import { X } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { toasts } from '../toasts';

export const TOAST_MS = 3500;

export interface Notice {
  readonly message: string;
  /** 확인이 필요한 안내는 닫을 때까지 남긴다. */
  readonly sticky?: boolean;
}

/** 아래로 내려 본 상태에서 눌러도 결과가 보이게 화면 위에 붙인다. */
export function Toast({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  // notice 객체가 바뀔 때만 다시 센다. 방을 새로 읽어 화면이 다시 그려져도 시간은 이어진다.
  useEffect(() => {
    if (notice.sticky) return;
    const timer = setTimeout(() => close.current(), TOAST_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  return (
    <div
      role="status"
      className="sticky top-[calc(env(safe-area-inset-top)+0.5rem)] z-10 flex items-center gap-2 rounded-2xl bg-ink py-2 pr-1 pl-4 text-sm text-white"
    >
      <p className="min-w-0 flex-1">{notice.message}</p>
      <button
        type="button"
        aria-label="안내 닫기"
        className="flex size-11 shrink-0 items-center justify-center"
        onClick={onClose}
      >
        <X aria-hidden size={20} />
      </button>
    </div>
  );
}

/** 시트보다 위에 뜨되, 안내가 덮은 버튼도 누를 수 있게 닫기 버튼만 누름을 받는다. */
export function ToastHost() {
  const notice = useSyncExternalStore(toasts.subscribe, toasts.get);
  if (!notice) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-30 mx-auto max-w-md px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] [&_button]:pointer-events-auto">
      <Toast notice={notice} onClose={toasts.close} />
    </div>
  );
}
