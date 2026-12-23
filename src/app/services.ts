import { createApiClient } from '../lib/api';
import { createOcrCode } from '../lib/ocr-code';
import { createRecentRooms } from '../lib/recent-rooms';
import { createReissueStore } from '../lib/reissue';
import { createPendingLinks } from '../lib/room-access';
import { createJsonStorage } from '../lib/storage';
import type { KeyValueStore } from '../lib/storage';
import { browserUpgradeFlow } from './upgrade';

function browserStore(pick: () => KeyValueStore): KeyValueStore | null {
  try {
    // 저장이 막힌 브라우저는 접근만으로도 예외를 낸다.
    return pick();
  } catch {
    return null;
  }
}

export const storage = createJsonStorage(browserStore(() => window.localStorage));
export const rooms = createRecentRooms(storage);
export const ocrCode = createOcrCode(storage);
export const reissues = createReissueStore(storage);
/** 확인 전의 링크 키는 이 탭에만 둔다. */
export const pendingLinks = createPendingLinks(
  createJsonStorage(browserStore(() => window.sessionStorage)),
);

const upgrade = browserUpgradeFlow(() => storage.isPersistent());
export const api = createApiClient(undefined, { onUpgradeRequired: () => void upgrade() });

export const accessDependencies = { api, rooms, pending: pendingLinks, reissues };

export const appUrl = (): string => `${window.location.origin}${window.location.pathname}`;
