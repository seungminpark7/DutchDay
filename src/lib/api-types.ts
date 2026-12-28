/** docs/BACKEND_0C.md 의 요청·응답 모양. 서버 타입과의 일치는 worker 계약 테스트가 확인한다. */
import type { FxCurrency } from '../core/calc';

export type RoomMode = 'quick' | 'trip';
export type RoundingUnit = 1 | 10 | 100 | 1000;
export type TransferMode = 'hub' | 'min';
export type RoundingMode = 'floor' | 'ceil' | 'nearest';

export interface CreateRoomBody {
  room_id: string;
  title: string;
  mode: RoomMode;
  /** 첫 번째가 방장이다. */
  members: { member_id: string; name: string; default_weight?: number }[];
  rounding_unit?: RoundingUnit;
  rounding_mode?: RoundingMode;
  transfer_mode?: TransferMode;
  require_expense_approval?: boolean;
}

export interface MemberAmount {
  member_id: string;
  amount_krw: number;
}

/** 환불이면 금액이 모두 0 이하다. deductions 는 혼자 먹은 것(선차감). */
export type SplitBody =
  | { type: 'equal'; member_ids: string[]; deductions?: MemberAmount[] }
  | { type: 'exact'; shares: MemberAmount[] }
  | {
      type: 'weight';
      /** 10 = 1인분. */
      weights: { member_id: string; weight: number }[];
      deductions?: MemberAmount[];
    };

export interface FxBody {
  currency: FxCurrency;
  /** 통화 최소 단위 정수. 환불이면 음수. */
  original_amount: number;
  /** 외화 1단위당 원화 × 1,000,000. */
  fx_rate_snapshot: number;
  /** 실제 카드 청구액. 있으면 amount_krw 와 같아야 한다. */
  billed_krw_amount?: number | null;
}

export interface CreateExpenseBody {
  expense_id: string;
  /** payers 가 있으면 그 첫 번째 사람(대표 결제자)이다. */
  payer_id: string;
  /**
   * 여러 명이 나눠 냈을 때 사람별 금액. 2명 이상이고 합계가 amount_krw 와 같다. 빼거나 null 이면 payer_id 가
   * 전액을 냈다. fx, paid_from_pool 과 함께 쓸 수 없다.
   */
  payers?: MemberAmount[] | null;
  /** 음수는 환불. */
  amount_krw: number;
  split: SplitBody;
  /** 빼거나 null 이면 원화 지출이다. */
  fx?: FxBody | null;
  paid_from_pool?: boolean;
  expense_date: string;
  title?: string | null;
  round_label?: string | null;
  memo?: string | null;
}

/** 지출 수정. amount_krw, split, fx, payers 는 한 묶음으로 보낸다. null 은 지운다는 뜻이다. */
export type PatchExpenseBody = Omit<CreateExpenseBody, 'expense_id'>;

export interface PatchRoomBody {
  title?: string;
  rounding_unit?: RoundingUnit;
  rounding_mode?: RoundingMode;
  transfer_mode?: TransferMode;
  require_expense_approval?: boolean;
  host_member_id?: string;
  /** 총무를 넘길 때 함께 바꾸는 총무 키. host_member_id 없이는 보낼 수 없다. */
  new_host_key?: string;
}

export interface BankBody {
  bank_name: string;
  account_no: string;
  account_holder: string;
}

/** 보낸 항목만 바꾼다. null 은 지운다. */
export interface PatchMemberBody {
  /** 확정한 방에서는 바꿀 수 없다. */
  readonly name?: string;
  bank?: BankBody | null;
  kakaopay_link?: string | null;
  /** 새 지출의 기본 인분. 10 = 1인분. */
  default_weight?: number;
}

export interface ReissueKeysBody {
  new_invite_key?: string;
  new_host_key?: string;
}

/** settlement: 정산 송금, pool_deposit: 모아둔 회비, advance: 미리 보낸 돈. */
export type TransferType = 'settlement' | 'pool_deposit' | 'advance';

export interface CreateTransferBody {
  transfer_id: string;
  from_member_id: string;
  to_member_id: string;
  amount_krw: number;
  transfer_type: TransferType;
  /** 생략하면 pending. confirmed 는 총무 키가 필요하다. */
  status?: 'pending' | 'confirmed';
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
  default_weight: number;
  /** 링크 원문은 송금 시트에만 있다. */
  has_kakaopay: boolean;
  version: number;
  deleted_at: number | null;
}

export interface RoomExpense {
  expense_id: string;
  payer_id: string;
  /** 여러 명이 나눠 낸 지출에만 있다. 첫 번째가 payer_id 다. */
  payers?: MemberAmount[];
  amount_krw: number;
  split_type: 'equal' | 'exact' | 'weight';
  paid_from_pool: boolean;
  currency: FxCurrency | null;
  original_amount: number | null;
  original_minor_digits: number | null;
  fx_rate_snapshot: number | null;
  billed_krw_amount: number | null;
  memo: string | null;
  expense_date: string;
  title: string | null;
  round_label: string | null;
  /** pending 은 총무의 승인을 기다리며 정산과 총 지출에 들어가지 않는다. */
  approval_status: 'approved' | 'pending';
  /** 이 기기에서 올린 지출. 승인 방의 참여자는 자기가 올린 대기 지출만 고치고 지운다. */
  is_mine: boolean;
  version: number;
  created_at: number;
  updated_at: number;
  shares: {
    member_id: string;
    amount_krw: number;
    weight: number | null;
    deducted_amount: number;
  }[];
}

export type TransferStatus = 'pending' | 'confirmed' | 'cancelled';

export interface RoomTransfer {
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

/** 총무의 승인을 기다리는 계좌 요청의 요약. 총무와 요청한 기기에만 온다. null 인 쪽은 요청에 없다. */
export interface AccountRequestView {
  request_id: string;
  member_id: string;
  bank_name: string | null;
  account_no_masked: string | null;
  account_holder: string | null;
  has_kakaopay: boolean;
  /** 이 기기에서 보낸 요청. 참여자는 이것만 취소할 수 있다. */
  is_mine: boolean;
  created_at: number;
}

/** 계좌와 카카오페이 링크의 원문. 없는 값은 null. */
export interface AccountOriginal {
  bank_name: string | null;
  account_no: string | null;
  account_holder: string | null;
  kakaopay_link: string | null;
}

/** 총무가 승인하기 전에 견줘 보는 원문. */
export interface AccountRequestDetail extends AccountOriginal {
  request_id: string;
  member_id: string;
  /** 승인할 때 그대로 돌려보낸다. 그사이 참여자 정보가 바뀌었으면 거부된다. */
  member_version: number;
  created_at: number;
  /** 지금 방에 등록된 계좌. */
  current: AccountOriginal;
}

/** GET /api/rooms/:roomId/account-requests. 총무 전용이며 전체 계좌번호가 있으므로 메모리에만 둔다. */
export interface AccountRequestsView {
  room_id: string;
  revision: number;
  requests: AccountRequestDetail[];
}

/** 계좌와 카카오페이 링크 중 하나 이상. 빼면 그대로 둔다. 지우기는 요청할 수 없다. */
export interface CreateAccountRequestBody {
  request_id: string;
  member_id: string;
  bank?: BankBody;
  kakaopay_link?: string;
}

/** 승인 요청 알림을 받을 이 브라우저의 구독. 두 키는 패딩 없는 base64url 이다. */
export interface PushSubscriptionBody {
  /** 푸시 서비스의 https 주소. */
  endpoint: string;
  p256dh: string;
  auth: string;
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
    /** 켜져 있으면 참여자가 적은 지출은 총무가 승인해야 정산에 들어간다. */
    require_expense_approval: boolean;
    version: number;
    revision: number;
    is_locked: boolean;
    locked_at: number | null;
    expires_at: number;
  };
  members: RoomMember[];
  expenses: RoomExpense[];
  transfers: RoomTransfer[];
  /** 이 항목이 생기기 전의 서버는 보내지 않는다. 없으면 계좌 요청 기능을 숨긴다. */
  account_requests?: AccountRequestView[];
  settlement: SettlementView;
  /** 서버에 영수증 인식 키가 있는지. 없거나 false 면 촬영 버튼을 숨긴다. */
  ocr_enabled?: boolean;
  /** '말로 적기'를 쓸 수 있는지. 사용 코드는 영수증 인식과 같다. */
  voice_enabled?: boolean;
  /** 영수증 인식에 사용 코드가 필요한지. */
  ocr_requires_code?: boolean;
  /** 총무에게만, 알림을 보낼 수 있는 서버에서만 온다. 없으면 승인 요청 알림을 숨긴다. */
  push?: { enabled: boolean; public_key: string };
}

export interface ReceiptItem {
  name: string;
  /** 구분 기호 없는 금액 글자. 통화는 ReceiptDraft.currency 다. */
  price: string | null;
}

/** POST /api/voice/token. 한 번만 쓸 수 있고 곧 만료된다. */
export interface VoiceToken {
  token: string;
  /** 'models/…' 형식. */
  model: string;
  /** ISO 8601. */
  expiresAt: string;
}

/** POST /api/rooms/:roomId/receipt-ocr, /api/ocr/scan. */
export interface ReceiptAnswer {
  /** drafts 의 첫 번째. 사진 한 장에서 하나만 읽던 옛 화면이 쓴다. */
  draft: ReceiptDraft;
  /** 사진에 보이는 영수증마다 하나. 배포가 바뀌는 순간의 옛 서버는 보내지 않는다. */
  drafts?: ReceiptDraft[];
}

/** 영수증 하나. 지출 폼을 채우는 초안일 뿐이며 저장하지 않는다. */
export interface ReceiptDraft {
  total: string | null;
  /** ISO 4217. 지원하지 않는 통화일 수 있다. */
  currency: string | null;
  merchant: string | null;
  date: string | null;
  /** 24시간 'HH:MM'. 여러 영수증을 구별하는 힌트로 보여 주기만 한다. */
  time?: string | null;
  /** 결제한 때. 'YYYY-MM-DD HH:mm', 날짜를 모르면 'HH:mm'. 여러 건을 시간순으로 놓는 데만 쓴다. */
  paid_at?: string | null;
  /** 글자가 흐리거나 잘려 금액을 잘못 읽었을 수 있다. */
  uncertain?: boolean;
  items: ReceiptItem[];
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
  kakaopay: { member_id: string; link: string; updated_at: number | null }[];
}

// ─── 선택형 로그인과 동기화 ─────────────────────────────────

export interface SyncedRoom {
  readonly room_id: string;
  readonly title: string;
  readonly invite_key?: string;
  readonly host_key?: string;
  /** 빈 값은 '건너뛰기'. */
  readonly my_member_id?: string;
  readonly visited_at: number;
}

/** 지운 방 보관함의 방 하나(removed-rooms.ts). */
export interface SyncedRemovedRoom extends SyncedRoom {
  readonly removed_at: number;
}

export interface SyncedAccount {
  readonly id: string;
  /** 적지 않았으면 빈 값. */
  readonly alias: string;
  readonly bank_name: string;
  readonly account_no: string;
  readonly account_holder: string;
  readonly kakaopay_link: string | null;
  readonly is_default: boolean;
}

export interface SyncedPeople {
  readonly names: readonly string[];
  /** members 는 names 의 자리 번호(0부터)다. */
  readonly groups: readonly { readonly name: string; readonly members: readonly number[] }[];
}

/** 새 방 기본 설정(room-defaults.ts). */
export interface SyncedDefaults {
  readonly rounding_unit: RoundingUnit;
  readonly rounding_mode: RoundingMode;
  readonly merge_transfers: boolean;
  readonly require_approval: boolean;
  /** 적지 않았으면 빈 값. */
  readonly my_name: string;
  /** 없으면 false 다. 이 항목이 생기기 전에 저장한 값과 옛 화면에는 없다. */
  readonly include_pay_info?: boolean;
  /** 없으면 true 다. 이 항목이 생기기 전에는 늘 켠 채로 열었다. */
  readonly include_items?: boolean;
}

/** PUT /api/account/settings. 보낸 항목만 바뀐다. */
export interface SettingsPatch {
  readonly room_defaults?: SyncedDefaults;
  /** '같은 금액 묶어 보기'(group-preference.ts). */
  readonly group_amounts?: boolean;
  /** null 이면 지운다. */
  readonly gemini_api_key?: string | null;
  /** 지운 방 보관함. 넣고 뺄 것만 보내므로 다른 기기가 넣은 방은 남는다. */
  readonly removed_rooms?: {
    readonly put: readonly SyncedRemovedRoom[];
    readonly drop: readonly string[];
  };
}

/** version 은 저장할 때 base_version 으로 돌려보낸다. 0 은 저장한 적이 없다는 뜻이다. */
export interface AccountView {
  readonly username: string;
  /** 0005 전에 만든 계정은 복구 코드가 없다. */
  readonly has_recovery_code: boolean;
  readonly rooms: readonly SyncedRoom[];
  /** 저장된 값이 깨져 읽지 못한 방. 지운 방이 아니다. */
  readonly unreadable_room_ids: readonly string[];
  readonly saved_accounts: {
    readonly version: number;
    readonly accounts: readonly SyncedAccount[];
    readonly unreadable: boolean;
  };
  readonly people: SyncedPeople & { readonly version: number; readonly unreadable: boolean };
  /** 저장한 적이 없는 항목은 null. 이 항목이 생기기 전의 서버는 보내지 않는다. */
  readonly settings?: {
    readonly version: number;
    readonly room_defaults: SyncedDefaults | null;
    /** 저장한 적이 없으면 null. 이 항목이 생기기 전의 서버는 보내지 않는다. */
    readonly group_amounts?: boolean | null;
    readonly gemini_api_key: string | null;
    /** 이 항목이 생기기 전의 서버는 보내지 않는다. */
    readonly removed_rooms?: readonly SyncedRemovedRoom[];
    readonly unreadable: boolean;
  };
}
