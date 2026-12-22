import { badRequest, HttpError } from '../http';
import { ENABLED_TRANSFER_TYPES, MAX_TRANSFERS } from '../limits';
import type { TransferStatus } from '../rows';
import { buildSettlement } from '../settlement';
import type { RoomState } from '../state';
import { asAmount, asFields, asOneOf, asToken } from '../validate';
import {
  BASE_REVISION_HEADER,
  BASE_VERSION_HEADER,
  commitWrite,
  readCounter,
  revisionConflict,
  revisionIs,
  unlocked,
  versionConflict,
} from '../write';
import type { WriteContext } from '../write';

/** 상태 전이: pending → confirmed / cancelled, confirmed → cancelled(잘못 누른 확인 복구). */
const ALLOWED_FROM: Record<'confirmed' | 'cancelled', readonly TransferStatus[]> = {
  confirmed: ['pending'],
  cancelled: ['pending', 'confirmed'],
};

/**
 * 송금 기록 생성.
 * 화면에서 보던 revision 과 현재가 다르면 409 로 막아 두 사람이 같은 송금을 두 번 기록하지 못하게 한다.
 */
export async function createTransfer(
  context: WriteContext,
  body: unknown,
  state: RoomState,
): Promise<Response> {
  const { db, now, headers } = context;
  const { room } = state;
  const fields = asFields(body, '본문', [
    'transfer_id',
    'from_member_id',
    'to_member_id',
    'amount_krw',
    'transfer_type',
    'status',
  ]);
  const transferId = asToken(fields.transfer_id, 'transfer_id');
  const fromId = asToken(fields.from_member_id, 'from_member_id');
  const toId = asToken(fields.to_member_id, 'to_member_id');
  const amountKrw = asAmount(fields.amount_krw, 'amount_krw');
  const type = asOneOf(fields.transfer_type, 'transfer_type', ENABLED_TRANSFER_TYPES);
  const status = asOneOf(fields.status ?? 'pending', 'status', ['pending', 'confirmed']);
  const baseRevision = readCounter(headers, BASE_REVISION_HEADER);
  if (fromId === toId && type !== 'pool_deposit') {
    throw badRequest('자기 자신에게 송금할 수 없습니다.', 'TRANSFER_SELF');
  }
  if (room.revision !== baseRevision) throw revisionConflict();
  const memberIds = new Set(state.members.map((member) => member.member_id));
  if (!memberIds.has(fromId) || !memberIds.has(toId)) {
    throw new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 멤버입니다.');
  }
  if (state.transfers.length >= MAX_TRANSFERS) {
    throw new HttpError(409, 'TRANSFER_LIMIT', `이체 기록은 ${MAX_TRANSFERS}건까지입니다.`);
  }
  if (room.is_locked === 1) {
    // 확정된 방에서는 고정된 계획을 이행하는 송금만, 남은 금액까지만 기록한다.
    const line = buildSettlement(state).transfers.find(
      (item) => item.from_member_id === fromId && item.to_member_id === toId,
    );
    if (!line || amountKrw > line.remaining_krw) {
      throw new HttpError(
        409,
        'TRANSFER_EXCEEDS_PLAN',
        '확정된 송금 계획에 없거나 남은 금액보다 큽니다.',
      );
    }
  }

  return commitWrite(context, {
    entityId: transferId,
    baseVersion: 0,
    // 위 검사는 모두 baseRevision 상태로 했다. 커밋 시점에도 같으면 결과가 유효하다.
    conditions: [revisionIs(baseRevision)],
    statements: [
      db
        .prepare(
          `INSERT INTO transfers (transfer_id, room_id, from_member_id, to_member_id, amount_krw,
             transfer_type, status, snapshot_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          transferId,
          room.room_id,
          fromId,
          toId,
          amountKrw,
          type,
          status,
          room.active_snapshot_id,
          now,
          now,
        ),
    ],
  });
}

export async function patchTransfer(
  context: WriteContext,
  body: unknown,
  transferId: string,
): Promise<Response> {
  const { db, now, headers } = context;
  const fields = asFields(body, '본문', ['status']);
  const status = asOneOf(fields.status, 'status', ['confirmed', 'cancelled']);
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  const from = ALLOWED_FROM[status];
  const row = 'SELECT 1 FROM transfers t WHERE t.transfer_id = ? AND t.room_id = r.room_id';
  return commitWrite(context, {
    entityId: transferId,
    baseVersion,
    conditions: [
      {
        sql: `EXISTS (${row})`,
        params: [transferId],
        error: new HttpError(404, 'TRANSFER_NOT_FOUND', '이체 기록이 없습니다.'),
      },
      {
        sql: `EXISTS (${row} AND t.version = ?)`,
        params: [transferId, baseVersion],
        error: versionConflict(),
      },
      {
        sql: `EXISTS (${row} AND t.status IN (${from.map(() => '?').join(', ')}))`,
        params: [transferId, ...from],
        error: new HttpError(409, 'TRANSFER_STATUS_CONFLICT', '바꿀 수 없는 상태입니다.'),
      },
      {
        // 확정된 방에서는 그 스냅샷에 대한 송금만 바꿀 수 있다. 확정 전 이체는 스냅샷 계산의 근거다.
        sql: `r.is_locked = 0 OR EXISTS (${row} AND t.snapshot_id = r.active_snapshot_id)`,
        params: [transferId],
        error: unlocked.error,
      },
    ],
    statements: [
      db
        .prepare(
          `UPDATE transfers SET status = ?, version = version + 1, updated_at = ?
           WHERE transfer_id = ?`,
        )
        .bind(status, now, transferId),
    ],
  });
}
