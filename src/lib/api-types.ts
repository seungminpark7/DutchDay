/** docs/BACKEND_0C.md 의 요청·응답 모양. 서버 타입과의 일치는 worker 계약 테스트가 확인한다. */

export type RoomMode = 'quick' | 'trip';
export type RoundingUnit = 1 | 10 | 100 | 1000;
export type TransferMode = 'hub' | 'min';
export type RoundingMode = 'floor' | 'ceil' | 'nearest';

export interface CreateRoomBody {
  room_id: string;
  title: string;
  mode: RoomMode;
  /** 첫 번째가 방장이다. */
  members: { member_id: string; name: string }[];
  rounding_unit?: RoundingUnit;
  rounding_mode?: RoundingMode;
  transfer_mode?: TransferMode;
}

export type SplitBody =
  | { type: 'equal'; member_ids: string[] }
  | { type: 'exact'; shares: { member_id: string; amount_krw: number }[] };

export interface CreateExpenseBody {
  expense_id: string;
  payer_id: string;
  amount_krw: number;
  split: SplitBody;
  expense_date: string;
  title?: string | null;
  round_label?: string | null;
  memo?: string | null;
}

/** 지출 수정. amount_krw 와 split 은 함께 보낸다. null 은 지운다는 뜻이다. */
export type PatchExpenseBody = Omit<CreateExpenseBody, 'expense_id'>;

export interface PatchRoomBody {
  title?: string;
  rounding_unit?: RoundingUnit;
  rounding_mode?: RoundingMode;
  transfer_mode?: TransferMode;
  host_member_id?: string;
}

export interface BankBody {
  bank_name: string;
  account_no: string;
  account_holder: string;
}

export interface ReissueKeysBody {
  new_invite_key?: string;
  new_host_key?: string;
}

export interface CreateTransferBody {
  transfer_id: string;
  from_member_id: string;
  to_member_id: string;
  amount_krw: number;
  transfer_type: 'settlement';
}

export interface WriteResult {
  op_id: string;
  replayed: boolean;
  entity_id: string;
  entity_version: number;
  room_version: number;
  revision: number;
}

export interface RoomMember {
  member_id: string;
  name: string;
  is_host: boolean;
  sort_order: number;
  /** 방 조회는 끝 4자리만 준다. 전체 번호는 송금 시트에만 있다. */
  bank: { bank_name: string; account_no_masked: string; account_holder: string } | null;
  account_updated_at: number | null;
  version: number;
  deleted_at: number | null;
}

export interface RoomExpense {
  expense_id: string;
  payer_id: string;
  amount_krw: number;
  split_type: 'equal' | 'exact' | 'weight';
  memo: string | null;
  expense_date: string;
  title: string | null;
  round_label: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  shares: { member_id: string; amount_krw: number }[];
}

export type TransferStatus = 'pending' | 'confirmed' | 'cancelled';

export interface RoomTransfer {
  transfer_id: string;
  from_member_id: string;
  to_member_id: string;
  amount_krw: number;
  status: TransferStatus;
  snapshot_id: string | null;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface BalanceView {
  member_id: string;
  paid_krw: number;
  share_krw: number;
  sent_krw: number;
  received_krw: number;
  raw_net_krw: number;
  net_krw: number;
}

export interface PlanLineView {
  from_member_id: string;
  to_member_id: string;
  amount_krw: number;
  confirmed_krw: number;
  pending_krw: number;
  remaining_krw: number;
}

export interface SettlementView {
  basis: 'live' | 'snapshot';
  snapshot_id: string | null;
  settled_at: number | null;
  applied_unit: number;
  fallback_applied: boolean;
  balances: BalanceView[];
  transfers: PlanLineView[];
}

/** GET /api/rooms/:roomId 중 화면이 쓰는 필드. */
export interface RoomView {
  room: {
    room_id: string;
    title: string;
    mode: RoomMode;
    rounding_unit: RoundingUnit;
    rounding_mode: RoundingMode;
    transfer_mode: TransferMode;
    version: number;
    revision: number;
    is_locked: boolean;
    locked_at: number | null;
    expires_at: number;
  };
  members: RoomMember[];
  expenses: RoomExpense[];
  transfers: RoomTransfer[];
  settlement: SettlementView;
}

/** GET /api/rooms/:roomId/transfer-sheet. 전체 계좌번호가 있으므로 메모리에만 둔다. */
export interface TransferSheetView {
  room_id: string;
  revision: number;
  basis: 'live' | 'snapshot';
  transfers: PlanLineView[];
  accounts: {
    member_id: string;
    bank_name: string;
    account_no: string;
    account_holder: string;
    account_updated_at: number | null;
  }[];
}
