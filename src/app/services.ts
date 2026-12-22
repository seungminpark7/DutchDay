import { createApiClient } from '../lib/api';
import { createRecentRooms } from '../lib/recent-rooms';
import { createJsonStorage } from '../lib/storage';
import type { KeyValueStore } from '../lib/storage';

function browserStore(): KeyValueStore | null {
  try {
    // 저장이 막힌 브라우저는 접근만으로도 예외를 낸다.
    return window.localStorage;
  } catch {
    return null;
  }
}

export const storage = createJsonStorage(browserStore());
export const rooms = createRecentRooms(storage);
export const api = createApiClient();

export const appUrl = (): string => `${window.location.origin}${window.location.pathname}`;
