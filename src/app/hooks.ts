import { useState, useSyncExternalStore } from 'react';
import type { AccountSnapshot, RoomSaveState } from '../lib/account-sync';
import { ApiError } from '../lib/api';
import { autoFillAccess } from '../lib/gemini-key';
import { loadGrouping } from '../lib/group-preference';
import type { AutoFillStatus } from '../lib/gemini-key';
import { PresetError } from '../lib/preset-store';
import type { PresetSnapshot, PresetStore } from '../lib/preset-store';
import { account, geminiKey, savedAccounts, storage } from './services';

export const useAccount = (): AccountSnapshot =>
  useSyncExternalStore(account.subscribe, account.getSnapshot);

/** 이 방의 링크가 계정에 저장됐는지. 로그인하지 않았으면 null. */
export const useRoomSave = (roomId: string): RoomSaveState | null =>
  useSyncExternalStore(account.subscribe, () => account.roomState(roomId));

/** '같은 금액 묶어 보기'의 마지막 선택과 바꾸는 함수. */
export const useGrouped = () =>
  [
    useSyncExternalStore(account.subscribe, () => loadGrouping(storage)),
    account.changeGrouping,
  ] as const;

export const usePresets = <T>(store: PresetStore<T>): PresetSnapshot<T> =>
  useSyncExternalStore(store.subscribe, store.getSnapshot);

/**
 * 새 방을 만들 때 총무에게 넣을 대표 계좌. 로그인한 계정의 값을 받는 중이면 waiting 이라 그동안은
 * 만들지 않는다(계좌가 빠진 채 방이 생긴다). 받지 못하고 끝났으면 failed 이고 계좌 없이 만들 수 있다.
 */
export function useMainAccount() {
  const { value, loading } = usePresets(savedAccounts);
  const { busy } = useAccount();
  return { mine: value[0], waiting: loading && busy, failed: loading && !busy };
}

/** 이 화면에서 영수증·음성 인식을 쓸 수 있는지. 내 API 키를 등록하거나 지우면 바로 바뀐다. */
export const useAutoFill = (status: AutoFillStatus | null) =>
  autoFillAccess(status, usePresets(geminiKey).value);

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
