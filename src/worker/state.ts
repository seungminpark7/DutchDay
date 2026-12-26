import type {
  AccountRequestRow,
  ExpenseRow,
  MemberRow,
  PayerRow,
  RoomRow,
  ShareRow,
  SnapshotRow,
  TransferRow,
} from './rows';

/** 한 시점의 방 전체. */
export interface RoomState {
  readonly room: RoomRow;
  readonly members: readonly MemberRow[];
  readonly expenses: readonly ExpenseRow[];
  readonly shares: readonly ShareRow[];
  /** 여러 명이 낸 지출의 사람별 금액. 한 명이 낸 지출은 행이 없다. */
  readonly payers: readonly PayerRow[];
  readonly transfers: readonly TransferRow[];
  /** 총무의 승인을 기다리는 계좌 요청. 원문이 들어 있다. */
  readonly accountRequests: readonly AccountRequestRow[];
  /** 잠긴 방의 유효 스냅샷. */
  readonly snapshot: SnapshotRow | null;
}

/** batch 는 하나의 트랜잭션이므로 여러 테이블을 같은 시점으로 읽는다. 방이 없으면 null. */
export async function loadState(db: D1Database, roomId: string): Promise<RoomState | null> {
  const results = await db.batch<unknown>([
    db.prepare('SELECT * FROM rooms WHERE room_id = ?').bind(roomId),
    db
      .prepare(
        `SELECT member_id, name, is_host, sort_order, bank_name, account_no, account_holder,
                account_updated_at, default_weight, kakaopay_link, kakaopay_updated_at,
                version, created_at, deleted_at
         FROM members WHERE room_id = ? ORDER BY sort_order, member_id`,
      )
      .bind(roomId),
    db
      .prepare(
        `SELECT expense_id, payer_id, amount_krw, split_type, paid_from_pool, currency,
                original_amount, original_minor_digits, fx_rate_snapshot, billed_krw_amount,
                memo, expense_date, round_label, title, approval_status,
                author_key_hash, version, created_at, updated_at
         FROM expenses WHERE room_id = ? ORDER BY expense_date, created_at, expense_id`,
      )
      .bind(roomId),
    db
      .prepare(
        `SELECT expense_id, member_id, amount_krw, weight, deducted_amount
         FROM expense_shares WHERE room_id = ? ORDER BY expense_id, member_id`,
      )
      .bind(roomId),
    db
      .prepare(
        `SELECT expense_id, member_id, amount_krw
         FROM expense_payers WHERE room_id = ? ORDER BY expense_id, member_id`,
      )
      .bind(roomId),
    db
      .prepare(
        `SELECT transfer_id, from_member_id, to_member_id, amount_krw, transfer_type, status,
                snapshot_id, version, created_at, updated_at
         FROM transfers WHERE room_id = ? ORDER BY created_at, transfer_id`,
      )
      .bind(roomId),
    db
      .prepare(
        `SELECT request_id, member_id, bank_name, account_no, account_holder, kakaopay_link,
                author_key_hash, created_at
         FROM member_account_requests WHERE room_id = ? ORDER BY created_at, request_id`,
      )
      .bind(roomId),
    db
      .prepare(
        `SELECT s.snapshot_id, s.rules_version, s.base_revision, s.algorithm, s.applied_unit,
                s.fallback_applied, s.balances_json, s.plan_json, s.created_at
         FROM rooms r JOIN settlement_snapshots s
           ON s.room_id = r.room_id AND s.snapshot_id = r.active_snapshot_id
         WHERE r.room_id = ?`,
      )
      .bind(roomId),
  ]);
  const [room, members, expenses, shares, payers, transfers, accountRequests, snapshot] = results;
  const roomRow = room?.results[0] as RoomRow | undefined;
  if (!roomRow) return null;
  return {
    room: roomRow,
    members: members?.results as MemberRow[],
    expenses: expenses?.results as ExpenseRow[],
    shares: shares?.results as ShareRow[],
    payers: payers?.results as PayerRow[],
    transfers: transfers?.results as TransferRow[],
    accountRequests: accountRequests?.results as AccountRequestRow[],
    snapshot: (snapshot?.results[0] as SnapshotRow | undefined) ?? null,
  };
}
