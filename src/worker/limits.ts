import type { TransferType } from '../core/calc';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 열린 방: 마지막 쓰기 + 90일. */
export const ACTIVE_TTL_MS = 90 * DAY_MS;
/** 확정(잠금)한 방: 잠근 시각 + 30일. 잠긴 동안의 송금 기록으로는 늘어나지 않는다. */
export const LOCKED_TTL_MS = 30 * DAY_MS;

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_ACTIVE_MEMBERS = 50;
/** 삭제 표시된 멤버까지 포함한 행 수 상한. */
export const MAX_MEMBER_ROWS = 100;
export const MAX_EXPENSES = 500;
export const MAX_TRANSFERS = 1000;
export const MAX_SHARE_ROWS = 5000;
/** migrations/0001_init.sql 의 amount_krw CHECK 와 같다. */
export const MAX_AMOUNT_KRW = 1_000_000_000_000;

/** docs/RULES.md 의 문서 버전. 스냅샷에 함께 저장한다. */
export const RULES_VERSION = 'RULES-1.0.0';

/** v1.5: 가중치·회비·미리 보낸 돈은 Phase 2 에서 연다. 스키마에는 이미 자리가 있다. */
export const ENABLED_SPLIT_TYPES: readonly string[] = ['equal', 'exact'];
export const ENABLED_TRANSFER_TYPES: readonly TransferType[] = ['settlement'];
