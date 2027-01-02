/**
 * 새 복구 코드를 받고 마지막 묶음까지 확인하지 않은 계정의 표시. 아이디만 적고 코드나 그 일부는 적지 않는다.
 * 코드는 다시 볼 수 없으므로, 확인 없이 나갔으면 계정 시트가 새 코드를 받으라고 알린다.
 */
import { safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export function createRecoveryCheck(storage: JsonStorage) {
  const KEY = STORAGE_KEYS.recoveryUnconfirmed;
  const isPending = (username: string): boolean => storage.read(KEY) === safeText(username);
  return {
    isPending,
    /** 새 코드를 받았다. */
    mark: (username: string): void => storage.write(KEY, safeText(username)),
    /** 확인을 마쳤다. 그사이 다른 탭에서 바뀐 다른 계정의 표시는 지우지 않는다. */
    confirm(username: string): void {
      if (isPending(username)) storage.remove(KEY);
    },
    /** 이 계정으로 로그인했다. 다른 계정의 표시를 남기지 않는다. */
    keepOnly(username: string): void {
      if (!isPending(username)) storage.remove(KEY);
    },
    forget: (): void => storage.remove(KEY),
  };
}
