import { useState, useSyncExternalStore } from 'react';
import type { AccountSnapshot, RoomSaveState } from '../lib/account-sync';
import { ApiError } from '../lib/api';
import { PresetError } from '../lib/preset-store';
import type { PresetSnapshot, PresetStore } from '../lib/preset-store';
import { account } from './services';

export const useAccount = (): AccountSnapshot =>
  useSyncExternalStore(account.subscribe, account.getSnapshot);

/** 이 방의 링크가 계정에 저장됐는지. 로그인하지 않았으면 null. */
export const useRoomSave = (roomId: string): RoomSaveState | null =>
  useSyncExternalStore(account.subscribe, () => account.roomState(roomId));

export const usePresets = <T>(store: PresetStore<T>): PresetSnapshot<T> =>
  useSyncExternalStore(store.subscribe, store.getSnapshot);

export const failureMessage = (error: unknown): string =>
  error instanceof ApiError || error instanceof PresetError
    ? error.message
    : '잠시 뒤에 다시 해 주세요.';

/** 버튼 하나짜리 비동기 작업: 도는 동안을 알리고 실패한 까닭을 남긴다. 성공하면 true. */
export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await task();
      return true;
    } catch (caught) {
      setError(failureMessage(caught));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}
