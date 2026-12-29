import { SIGNED_IN_COOKIE } from '../lib/account';
import { createAccountSync } from '../lib/account-sync';
import { createApiClient } from '../lib/api';
import { createHandoverStore } from '../lib/handover';
import { createGeminiKey } from '../lib/gemini-key-store';
import { createOcrCode } from '../lib/ocr-code';
import { createPushMarks } from '../lib/push-marks';
import { createRecentRooms } from '../lib/recent-rooms';
import type { RecentRoom } from '../lib/recent-rooms';
import { createReissueStore } from '../lib/reissue';
import { createPendingLinks } from '../lib/room-access';
import { createPeople } from '../lib/people';
import { createSavedAccounts } from '../lib/saved-account';
import { createSessionMarker } from '../lib/session-marker';
import { createJsonStorage } from '../lib/storage';
import type { KeyValueStore } from '../lib/storage';
import { createInstallFlow } from './install';
import { createPushControl } from './push';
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
export const handovers = createHandoverStore(storage);
/** 이 기기에 총무 권한이 있는 방. 넘긴 뒤 새 총무 링크를 전달하기 전까지는 아직 총무다. */
export const isHostRoom = ({ roomId, hostKey }: RecentRoom): boolean =>
  hostKey !== undefined || handovers.get(roomId)?.hostKey !== undefined;
/** 확인 전의 링크 키는 이 탭에만 둔다. */
export const tabStorage = createJsonStorage(browserStore(() => window.sessionStorage));
export const pendingLinks = createPendingLinks(tabStorage);

const upgrade = browserUpgradeFlow(() => storage.isPersistent());
export const api = createApiClient(undefined, { onUpgradeRequired: () => void upgrade() });

export const push = createPushControl(api, createPushMarks(storage));

const session = createSessionMarker(() =>
  document.cookie.split('; ').includes(`${SIGNED_IN_COOKIE}=1`),
);
const hasSession = session.has;
export const savedAccounts = createSavedAccounts(storage, api, hasSession);
export const people = createPeople(storage, api, hasSession);
export const geminiKey = createGeminiKey(storage, api, hasSession);
/** 인식 요청에 실을 내 API 키. 로그인이 끝났으면 메모리에 남아 있어도 보내지 않는다. */
export const ownGeminiKey = (): string => (hasSession() ? geminiKey.getSnapshot().value : '');

export const account = createAccountSync({
  api,
  storage,
  rooms,
  savedAccounts,
  people,
  geminiKey,
  hasSession,
  noteSession: session.note,
  forgetSession: () => {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${SIGNED_IN_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  },
  wipe: () => {
    void push.forgetDevice();
    storage.clear();
    tabStorage.clear();
  },
});

export const accessDependencies = { api, rooms, pending: pendingLinks, reissues, handovers };

/** 이벤트가 화면보다 먼저 올 수 있어 앱을 읽자마자 듣는다. */
export const install = createInstallFlow(window);

export const appUrl = (): string => `${window.location.origin}${window.location.pathname}`;
