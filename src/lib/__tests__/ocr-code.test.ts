import { expect, it } from 'vitest';
import { createApiClient } from '../api';
import { createOcrCode } from '../ocr-code';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';

it('사용 코드는 다듬어 이 기기에 저장하고, 비우면 사라진다', () => {
  const backend = memoryStore();
  const code = createOcrCode(createJsonStorage(backend));
  expect(code.get()).toBeNull();
  expect(code.save('   ')).toBe(false);
  expect(backend.data.size).toBe(0);
  expect(code.save(' test-code ')).toBe(true);
  expect(createOcrCode(createJsonStorage(backend)).get()).toBe('test-code');
  code.clear();
  expect(backend.data.size).toBe(0);
  backend.setItem(STORAGE_KEYS.ocrCode, '{"a":1}');
  expect(code.get()).toBeNull();
});

it('코드는 receipt-ocr 의 헤더로만, 한글도 보낼 수 있게 인코딩해 보낸다', async () => {
  const sent: { url: string; headers: Headers }[] = [];
  const api = createApiClient((url, init) => {
    // 헤더에 넣을 수 없는 글자면 여기서 던진다.
    sent.push({ url, headers: new Headers(init.headers) });
    return Promise.resolve(Response.json({ draft: {} }));
  });
  const keys = { inviteKey: token('invite') };
  await api.scanReceipt(token('room'), keys, new Blob(['x'], { type: 'image/webp' }), '제주 1');
  await api.scanReceipt(token('room'), keys, new Blob(['x'], { type: 'image/webp' }), null);
  expect(sent[0]?.headers.get('X-OCR-Passcode')).toBe(encodeURIComponent('제주 1'));
  expect(sent[0]?.url).not.toContain('%');
  expect(sent[1]?.headers.has('X-OCR-Passcode')).toBe(false);
});
