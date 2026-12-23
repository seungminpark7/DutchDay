/**
 * localStorage 에는 최근 방 목록, 빠른 N빵 임시 저장, 작성 중 폼, 진행 중인 키 재발급,
 * 영수증 인식 사용 코드, 사용자가 기억하기로 고른 내 계좌, 계정에 아직 못 보낸 변경의 표시만 둔다.
 * 서버 응답은 저장하지 않으며, 글자 값은 계좌번호 꼴을 가린 뒤 쓴다.
 * 계좌번호를 가리지 않는 것은 사용자가 직접 켠 savedAccount 하나뿐이다(saved-account.ts).
 */
import { redactAccountNumbers } from './text';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface JsonStorage {
  /** 브라우저 저장소를 못 쓰면 false. 이 탭을 닫으면 사라진다. */
  isPersistent(): boolean;
  read(key: string): unknown;
  write(key: string, value: unknown): void;
  remove(key: string): void;
}

/** 저장 실패(사생활 보호 모드, 용량 초과)는 메모리로 대신하고 예외를 내지 않는다. */
export function createJsonStorage(backend: KeyValueStore | null): JsonStorage {
  const memory = new Map<string, string>();
  let persistent = backend !== null;
  return {
    isPersistent: () => persistent,
    read(key) {
      try {
        const text = memory.get(key) ?? backend?.getItem(key) ?? null;
        return text === null ? null : (JSON.parse(text) as unknown);
      } catch {
        return null;
      }
    },
    write(key, value) {
      const text = JSON.stringify(value);
      try {
        if (backend === null) throw new Error('no storage');
        backend.setItem(key, text);
        memory.delete(key);
      } catch {
        persistent = false;
        memory.set(key, text);
      }
    },
    remove(key) {
      memory.delete(key);
      try {
        backend?.removeItem(key);
      } catch {
        persistent = false;
      }
    },
  };
}

export const STORAGE_KEYS = {
  rooms: 'dutchday:rooms:v1',
  quickDraft: 'dutchday:quick-draft:v1',
  createForm: 'dutchday:create-form:v1',
  /** 방마다 `:<roomId>` 를 붙인다. */
  expenseDraft: 'dutchday:expense-draft:v1',
  reissue: 'dutchday:reissue:v1',
  ocrCode: 'dutchday:ocr-code:v1',
  savedAccount: 'dutchday:saved-account:v1',
  accountSync: 'dutchday:account-sync:v1',
  /** sessionStorage 전용: 아직 확인하지 않은 링크의 키. */
  pendingLinks: 'dutchday:pending-links:v1',
} as const;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const safeText = (value: unknown): string =>
  typeof value === 'string' ? redactAccountNumbers(value) : '';
