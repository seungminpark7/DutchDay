/** 입력·출력 타입. 금액은 모두 원(KRW) 단위 정수다. */

export type MemberId = string;

export interface Member {
  readonly memberId: MemberId;
  /** DB 의 is_host=1 에 해당. 방마다 정확히 1명. */
  readonly isHost: boolean;
}

export interface Share {
  readonly memberId: MemberId;
  readonly amountKrw: number;
}

/** 환불(지출액 < 0)이면 shares 와 deductions 의 금액도 0 이하다. */
export type Split =
  | {
      readonly method: 'equal';
      readonly memberIds: readonly MemberId[];
      /** 혼자 먹은 것(선차감). 먼저 빼고 나머지를 나눈다. */
      readonly deductions?: readonly Share[];
    }
  | { readonly method: 'exact'; readonly shares: readonly Share[] }
  | {
      readonly method: 'weight';
      readonly weights: readonly { readonly memberId: MemberId; readonly weight: number }[];
      readonly deductions?: readonly Share[];
    };

export interface Expense {
  /** 환불이면 환불금을 받은 사람. */
  readonly payerId: MemberId;
  /** 음수는 환불. */
  readonly amountKrw: number;
  readonly split: Split;
}

export type TransferType = 'settlement' | 'pool_deposit' | 'advance';
export type TransferStatus = 'active' | 'cancelled';

/** 이미 일어난 이체 기록. */
export interface Transfer {
  readonly type: TransferType;
  readonly status: TransferStatus;
  readonly fromId: MemberId;
  readonly toId: MemberId;
  readonly amountKrw: number;
}

/** net > 0 이면 받을 사람(채권자), net < 0 이면 보낼 사람(채무자). */
export interface NetBalance {
  readonly memberId: MemberId;
  readonly net: number;
}

export interface MemberBalance extends NetBalance {
  readonly paid: number;
  readonly share: number;
  readonly sent: number;
  readonly received: number;
}

export type RoundingUnit = 1 | 10 | 100 | 1000;
export type RoundingMode = 'floor' | 'ceil' | 'nearest';

export interface RoundingOptions {
  readonly unit: RoundingUnit;
  readonly mode: RoundingMode;
  readonly absorberId: MemberId;
}

export interface RoundingResult {
  readonly balances: readonly NetBalance[];
  /** 실제로 적용된 단위. 폴백이 일어나면 1. */
  readonly appliedUnit: RoundingUnit;
  readonly fallbackApplied: boolean;
}

export type PlanMode = 'hub' | 'min';
export type PlanAlgorithm = 'hub' | 'subset-dp' | 'greedy';

export interface PlannedTransfer {
  readonly fromId: MemberId;
  readonly toId: MemberId;
  readonly amountKrw: number;
}

export interface TransferPlan {
  readonly algorithm: PlanAlgorithm;
  readonly transfers: readonly PlannedTransfer[];
}

export interface SettlementInput {
  readonly members: readonly Member[];
  readonly expenses: readonly Expense[];
  readonly transfers: readonly Transfer[];
  readonly rounding?: {
    readonly unit: RoundingUnit;
    readonly mode: RoundingMode;
    /** 생략하면 방장. */
    readonly absorberId?: MemberId;
  };
  /** 생략하면 'hub'(방장 경유). */
  readonly planMode?: PlanMode;
}

export interface SettlementResult {
  readonly hostId: MemberId;
  readonly absorberId: MemberId;
  /** 반올림 전 잔액. */
  readonly rawBalances: readonly MemberBalance[];
  readonly rounding: RoundingResult;
  readonly plan: TransferPlan;
}
