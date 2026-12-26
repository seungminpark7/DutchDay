/** 한 번 실행해서 지우는 행 수 상한(모든 테이블 합계). 넘칠 수 있는 것은 PURGE_MIN_BATCH 뿐이다. */
export const PURGE_ROW_BUDGET = 5000;
export const PURGE_LEASE_MS = 60_000;
/** 만료 직전에 인증을 통과한 쓰기가 끝날 시간을 준다. */
export const PURGE_GRACE_MS = 5 * 60_000;
/** 한 번에 살펴볼 만료 방 수. */
const PURGE_ROOM_SCAN = 200;
/** 방이 예산을 다 써도 세션·로그인 시도·인식 기록은 표마다 이만큼 지운다. */
export const PURGE_MIN_BATCH = 200;

export interface PurgeResult {
  /** false 면 다른 실행이 임대 잠금을 쥐고 있어 아무것도 하지 않았다. */
  readonly acquired: boolean;
  readonly deletedRooms: number;
  readonly deletedRows: number;
  /** D1 이 meta.rows_written 으로 보고한 값. 무료 한도 계산에 쓴다. */
  readonly rowsWritten: number;
}

interface Candidate {
  room_id: string;
  row_count: number;
}

/**
 * 만료된 방을 오래된 순서로 지운다.
 *
 * - system_meta 의 60초 임대 잠금을 얻은 실행만 진행한다. 끝나도 풀지 않으므로 60초 안의 중복 실행은 막힌다.
 * - 하위 행까지 세어 예산에 들어가는 방만 통째로 지운다(방 단위 원자적 삭제).
 * - 예산이 남으면 다음 방의 하위 행을 남은 만큼만 먼저 지운다. 방 하나가 예산보다 커도 매번 줄어든다.
 *   후보의 row_count 에 세는 테이블은 trimRoom 에도 있어야 한다. 빠지면 그 방에서 정리가 멈춘다.
 */
export async function purgeExpired(db: D1Database, now: number): Promise<PurgeResult> {
  const lease = await db
    .prepare(
      `UPDATE system_meta SET lease_until = ?, last_started_at = ?
       WHERE key = 'purge' AND lease_until <= ? RETURNING key`,
    )
    .bind(now + PURGE_LEASE_MS, now, now)
    .all();
  if (lease.results.length === 0) {
    return { acquired: false, deletedRooms: 0, deletedRows: 0, rowsWritten: 0 };
  }

  const candidates = await db
    .prepare(
      `SELECT r.room_id, 1
         + (SELECT COUNT(*) FROM members t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM expenses t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM expense_shares t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM expense_payers t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM transfers t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM member_account_requests t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM push_subscriptions t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM settlement_snapshots t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM audit_logs t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM write_ops t WHERE t.room_id = r.room_id)
         + (SELECT COUNT(*) FROM user_rooms t WHERE t.room_id = r.room_id) AS row_count
       FROM rooms r WHERE r.expires_at <= ? ORDER BY r.expires_at, r.room_id LIMIT ?`,
    )
    .bind(now - PURGE_GRACE_MS, PURGE_ROOM_SCAN)
    .all<Candidate>();

  let remaining = PURGE_ROW_BUDGET;
  const whole: string[] = [];
  let partial: string | null = null;
  for (const { room_id: roomId, row_count: rowCount } of candidates.results) {
    if (rowCount > remaining) {
      partial = roomId;
      break;
    }
    whole.push(roomId);
    remaining -= rowCount;
  }

  let deletedRows = PURGE_ROW_BUDGET - remaining;
  let rowsWritten = 0;
  if (whole.length > 0) {
    // 하위 행은 ON DELETE CASCADE 로 함께 지워진다.
    const { meta } = await db
      .prepare('DELETE FROM rooms WHERE room_id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(whole))
      .run();
    rowsWritten += meta.rows_written;
  }
  if (partial !== null) {
    const { rows, written } = await trimRoom(db, partial, remaining);
    deletedRows += rows;
    rowsWritten += written;
  }

  // 방과 상관없는 기록은 남은 예산으로 지운다. deletedRows 는 방에 딸린 행만 센다.
  const left = PURGE_ROW_BUDGET - deletedRows;
  const accounts = await purgeAccounts(db, now, left);
  const ocrCalls = await purgeOcrCalls(db, now, left - accounts.rows);
  rowsWritten += accounts.written + ocrCalls.written;

  await db
    .prepare(
      `UPDATE system_meta SET last_success_at = ?, last_deleted_rooms = ?, last_deleted_rows = ?,
         last_rows_written = ?, last_error_code = NULL WHERE key = 'purge'`,
    )
    .bind(now, whole.length, deletedRows, rowsWritten)
    .run();
  return { acquired: true, deletedRooms: whole.length, deletedRows, rowsWritten };
}

interface Purged {
  readonly rows: number;
  readonly written: number;
}

/** column 이 before 이하인 행을 오래된 것부터 limit 만큼 지운다. */
async function purgeOldest(
  db: D1Database,
  [table, key, column]: readonly [table: string, key: string, column: string],
  before: number,
  limit: number,
): Promise<Purged> {
  const { meta } = await db
    .prepare(
      `DELETE FROM ${table} WHERE ${key} IN
         (SELECT ${key} FROM ${table} WHERE ${column} <= ? ORDER BY ${column} LIMIT ?)`,
    )
    .bind(before, limit)
    .run();
  return { rows: meta.changes, written: meta.rows_written };
}

/** 방을 지우고 남은 예산. 만료된 방이 밀려 예산을 다 써도 표마다 조금씩은 지운다. */
const batchLimit = (remaining: number): number => Math.max(PURGE_MIN_BATCH, remaining);

/** 끝난 로그인 세션과 지난 로그인 시도 기록. 계정 자체는 탈퇴할 때만 지운다. */
async function purgeAccounts(db: D1Database, now: number, budget: number): Promise<Purged> {
  const sessions = await purgeOldest(
    db,
    ['user_sessions', 'token_hash', 'expires_at'],
    now,
    batchLimit(budget),
  );
  const attempts = await purgeOldest(
    db,
    ['login_attempts', 'subject', 'reset_at'],
    now,
    batchLimit(budget - sessions.rows),
  );
  return {
    rows: sessions.rows + attempts.rows,
    written: sessions.written + attempts.written,
  };
}

/** 하루 상한을 더는 세지 않는 방 없는 영수증 인식 기록. 방의 기록은 방과 함께 지워진다. */
const purgeOcrCalls = (db: D1Database, now: number, budget: number): Promise<Purged> =>
  purgeOldest(
    db,
    ['ocr_calls', 'call_id', 'created_at'],
    now - 24 * 60 * 60 * 1000,
    batchLimit(budget),
  );

/** 외래 키를 어기지 않는 순서로 하위 행을 budget 만큼만 지운다. 방과 멤버, 유효 스냅샷은 남긴다. */
async function trimRoom(db: D1Database, roomId: string, budget: number): Promise<Purged> {
  const targets = [
    ['expense_shares', '(expense_id, member_id)', 'expense_id, member_id', ''],
    ['expense_payers', '(expense_id, member_id)', 'expense_id, member_id', ''],
    ['expenses', 'expense_id', 'expense_id', ''],
    ['transfers', 'transfer_id', 'transfer_id', ''],
    ['member_account_requests', 'request_id', 'request_id', ''],
    ['push_subscriptions', 'subscription_id', 'subscription_id', ''],
    ['user_rooms', 'user_id', 'user_id', ''],
    ['audit_logs', 'revision', 'revision', ''],
    ['write_ops', 'op_id', 'op_id', ''],
    ['settlement_snapshots', 'snapshot_id', 'snapshot_id', 'AND invalidated_at IS NOT NULL'],
  ] as const;
  let rows = 0;
  let written = 0;
  for (const [table, key, columns, extra] of targets) {
    if (rows >= budget) break;
    const { results, meta } = await db
      .prepare(
        `DELETE FROM ${table} WHERE room_id = ? AND ${key} IN
           (SELECT ${columns} FROM ${table} WHERE room_id = ? ${extra} LIMIT ?)
         RETURNING 1`,
      )
      .bind(roomId, roomId, budget - rows)
      .all();
    rows += results.length;
    written += meta.rows_written;
  }
  return { rows, written };
}

/** 실패를 코드로만 남긴다. */
export async function recordPurgeFailure(db: D1Database, code: string): Promise<void> {
  await db
    .prepare("UPDATE system_meta SET last_error_code = ? WHERE key = 'purge'")
    .bind(code)
    .run();
}
