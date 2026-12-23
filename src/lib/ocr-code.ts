/** 영수증 자동 인식의 사용 코드. 이 기기에만 두고 receipt-ocr 요청의 헤더로만 보낸다. */
import { STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

export const OCR_CODE_MAX = 100;

/** 확인할 때와 저장할 때 같은 값을 쓴다. */
export const cleanOcrCode = (text: string): string => text.trim().slice(0, OCR_CODE_MAX);

export function createOcrCode(storage: JsonStorage) {
  return {
    get(): string | null {
      const value = storage.read(STORAGE_KEYS.ocrCode);
      return typeof value === 'string' && value !== '' ? value : null;
    },
    /** 빈 칸이면 저장하지 않고 false. */
    save(text: string): boolean {
      const code = cleanOcrCode(text);
      if (code !== '') storage.write(STORAGE_KEYS.ocrCode, code);
      return code !== '';
    },
    clear(): void {
      storage.remove(STORAGE_KEYS.ocrCode);
    },
  };
}
