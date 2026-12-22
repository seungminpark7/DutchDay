/** docs/BACKEND_0C.md 의 요청·응답 모양. 서버 타입과의 일치는 worker 계약 테스트가 확인한다. */

export type RoomMode = 'quick' | 'trip';
export type RoundingUnit = 1 | 10 | 100 | 1000;
export type TransferMode = 'hub' | 'min';

export interface CreateRoomBody {
  room_id: string;
  title: string;
  mode: RoomMode;
  /** 첫 번째가 방장이다. */
  members: { member_id: string; name: string }[];
  rounding_unit?: RoundingUnit;
  rounding_mode?: 'floor' | 'ceil' | 'nearest';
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
  title?: string;
  round_label?: string;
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
  version: number;
  deleted_at: number | null;
}

export interface RoomExpense {
  expense_id: string;
  payer_id: string;
  amount_krw: number;
  expense_date: string;
  title: string | null;
  round_label: string | null;
  version: number;
  shares: { member_id: string; amount_krw: number }[];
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
  applied_unit: number;
  fallback_applied: boolean;
  balances: BalanceView[];
  transfers: PlanLineView[];
}

/** GET /api/rooms/:roomId 중 화면이 쓰는 필드. 계좌 정보는 일부러 옮겨 적지 않는다. */
export interface RoomView {
  room: {
    room_id: string;
    title: string;
    mode: RoomMode;
    version: number;
    revision: number;
    is_locked: boolean;
    expires_at: number;
  };
  members: RoomMember[];
  expenses: RoomExpense[];
  settlement: SettlementView;
}
