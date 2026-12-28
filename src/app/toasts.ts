/** 삭제·초기화가 끝났음을 알리는 안내. 화면이 바뀌거나 시트가 닫혀도 남도록 앱 전체에서 하나만 둔다. */
import type { Notice } from './components/Toast';

const listeners = new Set<() => void>();
let current: Notice | null = null;

const set = (notice: Notice | null): void => {
  current = notice;
  for (const listener of listeners) listener();
};

export const toasts = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: (): Notice | null => current,
  close: (): void => set(null),
};

export const showToast = (message: string, action?: Notice['action']): void =>
  set({ message, ...(action && { action }) });
