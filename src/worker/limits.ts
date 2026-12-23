const DAY_MS = 24 * 60 * 60 * 1000;

/** 열린 방: 마지막 쓰기 + 90일. */
export const ACTIVE_TTL_MS = 90 * DAY_MS;
/** 확정(잠금)한 방: 잠근 시각 + 30일. 잠긴 동안의 송금 기록으로는 늘어나지 않는다. */
export const LOCKED_TTL_MS = 30 * DAY_MS;

export const MAX_BODY_BYTES = 64 * 1024;
/** 영수증 사진 본문 상한. 화면의 압축 상한(src/lib/receipt-image.ts)과 같다. */
export const MAX_RECEIPT_BYTES = 500 * 1024;
/**
 * 영수증 OCR 호출 상한. 방과 접속 주소(IP)를 각각 센다. 실패한 인식도 외부 API 를 썼으므로 센다.
 * 하루치는 방은 최근 24시간, IP 는 UTC 날짜 기준이다.
 */
export const OCR_LIMITS = {
  room: { minute: 5, day: 30 },
  client: { minute: 5, day: 40 },
} as const;
export const MAX_ACTIVE_MEMBERS = 50;
/** 삭제 표시된 멤버까지 포함한 행 수 상한. */
export const MAX_MEMBER_ROWS = 100;
export const MAX_EXPENSES = 500;
export const MAX_TRANSFERS = 1000;
export const MAX_SHARE_ROWS = 5000;
/** migrations 의 amount_krw CHECK 와 같다. 환불은 절댓값으로 본다. */
export const MAX_AMOUNT_KRW = 1_000_000_000_000;
/** 환율 × 1,000,000 의 상한 = 외화 1단위당 100만 원. */
export const MAX_FX_RATE_SCALED = 1_000_000_000_000;
export const MAX_SPLIT_WEIGHT = 1000;
/** 가중치 10 = 1인분(RULES.md DD-12). */
export const DEFAULT_WEIGHT = 10;
export const MAX_DEFAULT_WEIGHT = 100;

/**
 * 받아 주는 가장 낮은 클라이언트 버전(X-Client-Version). 헤더가 없으면 Phase 1 화면으로 보고 426 이다.
 * 옛 화면이 잘못 해석하거나 보낼 수 없는 변경을 할 때만 올린다. src/lib/api.ts 의 CLIENT_VERSION 이하여야 한다.
 */
export const MIN_CLIENT_VERSION = 3;

/** docs/RULES.md 의 문서 버전. 스냅샷에 함께 저장한다. */
export const RULES_VERSION = 'RULES-1.1.0';
