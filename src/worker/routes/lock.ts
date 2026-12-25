import { HttpError } from '../http';
import { ACTIVE_TTL_MS, LOCKED_TTL_MS, RULES_VERSION } from '../limits';
import { calculateLive, toBalanceViews, toPlanLines } from '../settlement';
import type { RoomState } from '../state';
import { asFields } from '../validate';
import {
  BASE_REVISION_HEADER,
  BASE_VERSION_HEADER,
  commitWrite,
  readCounter,
  revisionConflict,
  revisionIs,
  roomVersionIs,
  unlocked,
} from '../write';
import type { WriteContext } from '../write';

/**
 * 정산 확정: 순잔액과 송금 계획을 스냅샷으로 고정하고 방을 잠근다.
 * 방장이 본 revision 과 계산에 쓴 revision 이 같고 커밋 시점에도 그대로일 때만 성공한다.
 */
export async function lockRoom(
  context: WriteContext,
  body: unknown,
  state: RoomState,
): Promise<Response> {
  asFields(body, '본문', []);
  const { db, now, headers } = context;
  const { room } = state;
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  const baseRevision = readCounter(headers, BASE_REVISION_HEADER);
  if (room.is_locked === 1) throw unlocked.error;
  if (room.revision !== baseRevision) throw revisionConflict();
  // 확인 대기 이체는 계산에서 빠진다. 확정 뒤에 확인되면 스냅샷이 틀려지므로 먼저 정리하게 한다.
  if (state.transfers.some((transfer) => transfer.status === 'pending')) {
    throw new HttpError(
      409,
      'PENDING_TRANSFERS_EXIST',
      '확인 대기 중인 이체를 확인하거나 취소한 뒤 확정하세요.',
    );
  }

  // 승인 대기 지출도 계산에서 빠져 있다. 빠진 채로 확정하지 않게 먼저 승인하거나 거절하게 한다.
  if (state.expenses.some((expense) => expense.approval_status === 'pending')) {
    throw new HttpError(
      409,
      'PENDING_EXPENSES_EXIST',
      '승인 대기 중인 지출을 승인하거나 거절한 뒤 확정하세요.',
    );
  }

  const result = calculateLive(state);
  const snapshotId = crypto.randomUUID();
  return commitWrite(context, {
    action: 'room.lock',
    entityId: room.room_id,
    baseVersion,
    conditions: [unlocked, revisionIs(baseRevision), roomVersionIs(baseVersion)],
    room: {
      set: 'version = version + 1, is_locked = 1, locked_at = ?, active_snapshot_id = ?',
      params: [now, snapshotId],
      expiresAt: now + LOCKED_TTL_MS,
    },
    statements: [
      db
        .prepare(
          `INSERT INTO settlement_snapshots (snapshot_id, room_id, rules_version, base_revision,
             algorithm, applied_unit, fallback_applied, balances_json, plan_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          snapshotId,
          room.room_id,
          RULES_VERSION,
          baseRevision,
          result.plan.algorithm,
          result.rounding.appliedUnit,
          result.rounding.fallbackApplied ? 1 : 0,
          JSON.stringify(toBalanceViews(result)),
          JSON.stringify(toPlanLines(result)),
          now,
        ),
    ],
  });
}

/**
 * 잠금 해제: 스냅샷을 무효화하고 실시간 계산으로 돌아간다.
 * 그동안 기록한 송금은 실제로 오간 돈이므로 남아서 다음 계산에 반영된다. 다시 확정하면 새 스냅샷이 생긴다.
 */
export async function unlockRoom(context: WriteContext, body: unknown): Promise<Response> {
  asFields(body, '본문', []);
  const { db, now, room, headers } = context;
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  return commitWrite(context, {
    action: 'room.unlock',
    entityId: room.room_id,
    baseVersion,
    conditions: [
      {
        sql: 'r.is_locked = 1',
        params: [],
        error: new HttpError(409, 'ROOM_NOT_LOCKED', '정산이 확정되지 않은 방입니다.'),
      },
      roomVersionIs(baseVersion),
    ],
    room: {
      set: 'version = version + 1, is_locked = 0, locked_at = NULL, active_snapshot_id = NULL',
      expiresAt: now + ACTIVE_TTL_MS,
    },
    statements: [
      db
        .prepare(
          `UPDATE settlement_snapshots SET invalidated_at = ?
           WHERE room_id = ? AND invalidated_at IS NULL`,
        )
        .bind(now, room.room_id),
    ],
  });
}
