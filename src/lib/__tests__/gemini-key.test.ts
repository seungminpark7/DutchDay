import { describe, expect, it } from 'vitest';
import { createApiClient } from '../api';
import type { ApiClient } from '../api';
import { autoFillAccess, geminiKeyProblem, isGeminiKey, maskGeminiKey } from '../gemini-key';
import { createGeminiKey } from '../gemini-key-store';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';

/** 진짜 키가 아니다. */
const OWN = `AIza${'-own-test-key'.repeat(2)}`;

describe('내 Gemini API 키', () => {
  it('로그인하지 않으면 이 기기에 저장하고 지운다. 깨진 값은 읽지 않는다', async () => {
    const backend = memoryStore();
    const open = () => createGeminiKey(createJsonStorage(backend), {} as ApiClient, () => false);
    const store = open();
    expect(store.getSnapshot().value).toBe('');
    await store.change(() => OWN);
    expect(open().getSnapshot().value).toBe(OWN);
    await store.change(() => '');
    expect(backend.data.size).toBe(0);
    backend.setItem(STORAGE_KEYS.geminiKey, '"has space in the middle"');
    expect(open().getSnapshot().value).toBe('');
  });

  it('앞뒤 네 글자만 보인다', () => {
    expect(maskGeminiKey(OWN)).toBe('AIza...-key');
    expect(maskGeminiKey(OWN)).not.toContain('own');
  });

  it('공백·제어 문자·길이를 확인하고, 붙여넣을 때 섞인 앞뒤 공백은 봐준다', () => {
    expect(isGeminiKey(OWN)).toBe(true);
    for (const bad of [
      '',
      'short',
      `${OWN} x`,
      `${OWN}\n`,
      `${OWN}\u0000`,
      `${OWN}가`,
      'k'.repeat(201),
      1,
    ]) {
      expect(isGeminiKey(bad)).toBe(false);
    }
    expect(geminiKeyProblem(` ${OWN}\n`)).toBeNull();
    expect(geminiKeyProblem('  ')).toBe('API 키를 붙여넣어 주세요.');
    expect(geminiKeyProblem('짧은 키')).toContain('형식이 아니에요');
  });

  it('내 키가 있으면 서버의 설정과 관계없이 켜고 코드를 묻지 않는다. 없으면 서버를 따른다', () => {
    const off = { ocr_enabled: false, voice_enabled: false, ocr_requires_code: false };
    const locked = { ocr_enabled: true, voice_enabled: true, ocr_requires_code: true };
    const mine = { enabled: true, voice: true, requiresCode: false };
    expect(autoFillAccess(off, OWN)).toEqual(mine);
    expect(autoFillAccess(locked, OWN)).toEqual(mine);
    expect(autoFillAccess(locked, '')).toEqual({ enabled: true, voice: true, requiresCode: true });
    const none = { enabled: false, voice: false, requiresCode: false };
    expect(autoFillAccess(off, '')).toEqual(none);
    expect(autoFillAccess({}, '')).toEqual(none);
    // 연결 없이 연 빠른 정산.
    expect(autoFillAccess(null, OWN)).toEqual(none);
  });

  it('인식 요청의 헤더로만 보내고 사용 코드는 함께 보내지 않는다', async () => {
    const sent: { url: string; headers: Headers }[] = [];
    const api = createApiClient((url, init) => {
      sent.push({ url, headers: new Headers(init.headers) });
      return Promise.resolve(Response.json({}));
    });
    const photo = new Blob(['x'], { type: 'image/webp' });
    const keys = { inviteKey: token('invite') };
    await api.scanQuickReceipt(photo, 'code', OWN);
    await api.scanReceipt(token('room'), keys, photo, 'code', OWN);
    await api.createVoiceToken(['나'], 'code', OWN);
    await api.scanQuickReceipt(photo, 'code');
    await api.getOcrStatus();
    expect(sent.map(({ headers }) => headers.get('X-Gemini-Api-Key'))).toEqual([
      OWN,
      OWN,
      OWN,
      null,
      null,
    ]);
    expect(sent.map(({ headers }) => headers.get('X-OCR-Passcode'))).toEqual([
      null,
      null,
      null,
      'code',
      null,
    ]);
    expect(sent.every(({ url }) => !url.includes(OWN))).toBe(true);
  });
});
