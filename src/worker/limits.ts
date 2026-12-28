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
/** 한 번 말해서 넣는 지출 수. 화면(src/lib/voice-draft.ts 의 VOICE_MAX_DRAFTS)과 같다. */
export const MAX_VOICE_EXPENSES = 20;
/** 로그인 유지 기간. 쓰지 않아도 이 날이 지나면 다시 로그인해야 한다. */
export const SESSION_TTL_MS = 90 * DAY_MS;
/** 한 계정의 로그인된 기기 수. 넘으면 오래된 것부터 로그아웃된다. */
export const MAX_SESSIONS = 20;
/** 한 계정에 동기화하는 방 수. 화면의 최근 목록(30개)보다 넉넉하다. */
export const MAX_USER_ROOMS = 100;
/** 지운 방 보관함에서 한 번에 빼는 방 수. 보관 기간과 개수는 src/lib/removed-rooms.ts 와 함께 쓴다. */
export const MAX_REMOVED_DROPS = 100;
/**
 * 비밀번호·복구 코드 시도 상한. 접속 주소는 IPv6 이면 /64 대역이다(client.ts). 넘으면 첫 시도부터
 * 15분이 지날 때까지 막는다.
 *
 * - pair: 아이디 + 주소. 보통의 실패는 여기서 막힌다. 남이 다른 곳에서 틀려도 주인은 로그인할 수 있다.
 * - username: 아이디 전체. 여러 주소로 나눠 짐작하는 것을 막는 높은 상한이다.
 * - client: 주소 전체. 한곳에서 여러 아이디를 짐작하는 것을 막는다.
 *
 * 성공하면 pair 는 지우고 나머지는 그 한 번만 뺀다(자기 계정으로 상한을 되돌릴 수 없다).
 */
export const LOGIN_LIMITS = {
  pair: 10,
  username: 100,
  client: 30,
  windowMs: 15 * 60 * 1000,
} as const;
export const MAX_ACTIVE_MEMBERS = 50;
/** 삭제 표시된 멤버까지 포함한 행 수 상한. */
export const MAX_MEMBER_ROWS = 100;
export const MAX_EXPENSES = 500;
export const MAX_TRANSFERS = 1000;
/**
 * 참여자 계좌 요청. 초대키는 방에 하나라 한 사람이 다른 이름으로도 보낼 수 있으므로 기다리는 수와
 * 하루에 만드는 수를 함께 막는다. day 는 최근 24시간이며 초대키로 만든 것만 센다.
 */
export const ACCOUNT_REQUEST_LIMITS = { member: 3, room: 50, day: 30 } as const;
/**
 * 한 방에서 승인 요청 알림을 켤 수 있는 기기 수. 알림 하나에 구독 수만큼 암호화하고 연결하므로 무료 플랜의
 * CPU 10ms 와 동시 연결 6개 안에 들게 한다.
 */
export const MAX_PUSH_SUBSCRIPTIONS = 5;
/** 분담 행과 복수 결제자 행을 더한 상한. */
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
export const MIN_CLIENT_VERSION = 6;

/** docs/RULES.md 의 문서 버전. 스냅샷에 함께 저장한다. */
export const RULES_VERSION = 'RULES-1.2.0';
