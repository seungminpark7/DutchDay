/**
 * 내 Gemini API 키를 두는 곳. 로그인하지 않았으면 이 기기에만 두고, 로그인했으면 계정에 암호화해 두며
 * 받은 값은 메모리에만 있다(preset-store.ts).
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

/** 계정에 이미 있는 키가 먼저다. 쓰지 않는 키를 이 기기에 남기지 않는다. */
export const mergeGeminiKey = (base: string, extra: string): { value: string; left: string } => ({
  value: base || extra,
  left: '',
});

export const createGeminiKey = (
  storage: JsonStorage,
  api: ApiClient,
  signedIn: () => boolean,
): GeminiKeyStore =>
  createPresetStore<string>({
    storage,
    key: STORAGE_KEYS.geminiKey,
    empty: '',
    isEmpty: (key) => key === '',
    parse: (value) => (isGeminiKey(value) ? value : ''),
    signedIn,
    load: async () => remoteGeminiKey(await api.getAccount()),
    // 값 하나라 나중에 저장한 것이 이긴다.
    put: (_version, key) => api.putSettings({ gemini_api_key: key || null }),
  });
