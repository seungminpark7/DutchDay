import type {
  FxCurrency,
  PlanAlgorithm,
  PlanMode,
  RoundingMode,
  RoundingUnit,
  TransferType,
} from '../core/calc';

/** migrations/ 를 모두 적용한 뒤의 행 타입. */
export interface RoomRow {
  room_id: string;
  title: string;
  mode: 'quick' | 'trip';
  invite_key_hash: string;
  host_key_hash: string;
  rounding_unit: RoundingUnit;
  rounding_mode: RoundingMode;
  transfer_mode: PlanMode;
  /** 1 이면 초대키로 적은 지출은 총무가 승인해야 정산에 들어간다. */
  require_expense_approval: 0 | 1;
  host_member_id: string;
  version: number;
  revision: number;
  share_row_count: number;
  is_locked: 0 | 1;
  locked_at: number | null;
  active_snapshot_id: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
}

export interface MemberRow {
  member_id: string;
  name: string;
  is_host: 0 | 1;
  sort_order: number;
  bank_name: string | null;
  account_no: string | null;
  account_holder: string | null;
  account_updated_at: number | null;
  default_weight: number;
  kakaopay_link: string | null;
  kakaopay_updated_at: number | null;
  version: number;
  created_at: number;
  deleted_at: number | null;
}

export type ApprovalStatus = 'approved' | 'pending';

export interface ExpenseRow {
  expense_id: string;
  payer_id: string;
  amount_krw: number;
  split_type: 'equal' | 'exact' | 'weight';
  paid_from_pool: 0 | 1;
  currency: FxCurrency | null;
  original_amount: number | null;
  original_minor_digits: number | null;
  fx_rate_snapshot: number | null;
  billed_krw_amount: number | null;
  memo: string | null;
  expense_date: string;
  round_label: string | null;
  title: string | null;
  approval_status: ApprovalStatus;
  /** 지출을 올린 기기의 키 해시. 밖으로 내보내지 않는다. */
  author_key_hash: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface ShareRow {
  expense_id: string;
  member_id: string;
  amount_krw: number;
  weight: number | null;
  deducted_amount: number;
}

/** 여러 명이 낸 지출에만 있다. */
export interface PayerRow {
  expense_id: string;
  member_id: string;
  amount_krw: number;
}

export type TransferStatus = 'pending' | 'confirmed' | 'cancelled';

export interface TransferRow {
  transfer_id: string;
  from_member_id: string;
  to_member_id: string;
  amount_krw: number;
  transfer_type: TransferType;
  status: TransferStatus;
  snapshot_id: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface SnapshotRow {
  snapshot_id: string;
  rules_version: string;
  base_revision: number;
  algorithm: PlanAlgorithm;
  applied_unit: RoundingUnit;
  fallback_applied: 0 | 1;
  balances_json: string;
  plan_json: string;
  created_at: number;
}

/** 총무의 승인을 기다리는 계좌 요청. null 인 쪽은 그대로 두라는 뜻이다. */
export interface AccountRequestRow {
  request_id: string;
  member_id: string;
  bank_name: string | null;
  account_no: string | null;
  account_holder: string | null;
  kakaopay_link: string | null;
  /** 요청한 기기의 키 해시. 밖으로 내보내지 않는다. */
  author_key_hash: string;
  created_at: number;
}

export interface WriteOpRow {
  room_id: string;
  entity_id: string;
  base_version: number;
  request_hash: string;
}
