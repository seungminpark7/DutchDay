/**
 * localStorage 에는 최근 방 목록과 지운 방 보관함, 빠른 정산 임시 저장, 작성 중 폼, 진행 중인 키 재발급과
 * 총무 넘기기(handover.ts), 영수증 인식 사용 코드, 승인 요청 알림을 켠 방의 표시와 새 방의 알림을 켤지(push-marks.ts), 계정에 아직 못 보낸 변경의 표시, 복구 코드를 확인하지 않은 계정의 아이디(recovery-check.ts), 새 방 기본 설정, 로그인하지 않은 사용자가
 * 저장한 계좌·자주 쓰는 참여자·Gemini API 키, '같은 금액 묶어 보기'의 마지막 선택만 둔다. 서버 응답은 저장하지 않으며, 글자 값은 계좌번호 꼴을 가린 뒤 쓴다.
 * 계좌번호를 가리지 않는 것은 사용자가 직접 저장한 savedAccount 하나뿐이다(saved-account.ts).
 */
import { redactAccountNumbers } from './text';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface JsonStorage {
  /** 브라우저 저장소를 못 쓰면 false. 이 탭을 닫으면 사라진다. */
  isPersistent(): boolean;
  read(key: string): unknown;
  write(key: string, value: unknown): void;
  remove(key: string): void;
  /** 이 앱이 적은 것을 모두 지운다. */
  clear(): void;
}

const PREFIX = 'dutchday:';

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
    clear() {
      memory.clear();
      try {
        const keys = Array.from({ length: backend?.length ?? 0 }, (_, index) =>
          backend?.key(index),
        );
        for (const key of keys) if (key?.startsWith(PREFIX)) backend?.removeItem(key);
      } catch {
        persistent = false;
      }
    },
  };
}

export const STORAGE_KEYS = {
  rooms: 'dutchday:rooms:v1',
  /** 목록에서 지운 방(removed-rooms.ts). */
  removedRooms: 'dutchday:removed-rooms:v1',
  /** 로그인한 계정의 지운 방. 로그아웃하면 지운다. */
  accountRemovedRooms: 'dutchday:account-removed-rooms:v1',
  quickDraft: 'dutchday:quick-draft:v1',
  createForm: 'dutchday:create-form:v1',
  /** 방마다 `:<roomId>` 를 붙인다. */
  expenseDraft: 'dutchday:expense-draft:v1',
  reissue: 'dutchday:reissue:v1',
  /** 넘기는 중인 총무의 새 키(handover.ts). */
  handover: 'dutchday:handover:v1',
  ocrCode: 'dutchday:ocr-code:v1',
  push: 'dutchday:push:v1',
  /** 새 방의 알림을 이 기기에서 바로 받을지. 계정과 맞추지 않고, 로그아웃하면 지운다(push-marks.ts). */
  pushNewRooms: 'dutchday:push-new-rooms:v1',
  groupAmounts: 'dutchday:group-amounts:v1',
  /** 로그인한 계정의 '같은 금액 묶어 보기'. 로그아웃하면 지우고 groupAmounts 로 돌아간다. */
  accountGroupAmounts: 'dutchday:account-group-amounts:v1',
  savedAccount: 'dutchday:saved-account:v1',
  people: 'dutchday:people:v1',
  roomDefaults: 'dutchday:room-defaults:v1',
  /** 로그인한 계정의 새 방 기본 설정. 로그아웃하면 지우고 roomDefaults 로 돌아간다. */
  accountDefaults: 'dutchday:account-defaults:v1',
  /** 로그인 전용이 되기 전에 키를 적던 곳. 남아 있으면 지우기만 한다. */
  geminiKey: 'dutchday:gemini-key:v1',
  accountSync: 'dutchday:account-sync:v1',
  /** 새 복구 코드의 마지막 묶음을 확인하지 않은 아이디. 코드는 적지 않는다(recovery-check.ts). */
  recoveryUnconfirmed: 'dutchday:recovery-unconfirmed:v1',
  /** 연결 없이 이 기기를 지웠다. 연결되면 서버의 세션을 끝낸다. */
  pendingSignOut: 'dutchday:pending-sign-out:v1',
  /** sessionStorage 전용: 아직 확인하지 않은 링크의 키. */
  pendingLinks: 'dutchday:pending-links:v1',
  /** sessionStorage 전용: 홈의 로그인 안내를 닫았다. */
  nudgeClosed: 'dutchday:nudge-closed:v1',
} as const;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const safeText = (value: unknown): string =>
  typeof value === 'string' ? redactAccountNumbers(value) : '';
