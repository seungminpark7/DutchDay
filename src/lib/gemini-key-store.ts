/**
 * 내 Gemini API 키를 두는 곳. 로그인한 계정 전용이다. 계정에는 암호화해 두고, 받은 값은 메모리에만 있다가
 * 로그아웃하면 잊는다(preset-store.ts 의 accountOnly). localStorage 에는 쓰지 않는다.
 */
import type { ApiClient } from './api';
import type { AccountView } from './api-types';
import { isGeminiKey } from './gemini-key';
import { createPresetStore } from './preset-store';
import type { PresetStore, RemotePresets } from './preset-store';
import { STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

/** 등록하지 않았으면 빈 값. */
export type GeminiKeyStore = PresetStore<string>;

export const remoteGeminiKey = ({ settings }: AccountView): RemotePresets<string> => ({
  version: settings?.version ?? 0,
  value: isGeminiKey(settings?.gemini_api_key) ? settings.gemini_api_key : '',
  unreadable: settings?.unreadable ?? false,
});

export function createGeminiKey(
  storage: JsonStorage,
  api: ApiClient,
  signedIn: () => boolean,
): GeminiKeyStore {
  // 로그인 전용이 되기 전의 화면이 이 기기에 적어 둔 키를 지운다.
  storage.remove(STORAGE_KEYS.geminiKey);
  return createPresetStore<string>({
    storage,
    key: STORAGE_KEYS.geminiKey,
    empty: '',
    isEmpty: (key) => key === '',
    parse: (value) => (isGeminiKey(value) ? value : ''),
    signedIn,
    accountOnly: true,
    load: async () => remoteGeminiKey(await api.getAccount()),
    // 값 하나라 나중에 저장한 것이 이긴다.
    put: (_version, key) => api.putSettings({ gemini_api_key: key || null }),
  });
}
