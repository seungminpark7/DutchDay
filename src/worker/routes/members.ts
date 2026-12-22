import { badRequest, HttpError } from '../http';
import { MAX_ACTIVE_MEMBERS, MAX_MEMBER_ROWS } from '../limits';
import { calculateLive } from '../settlement';
import type { RoomState } from '../state';
import { asBankAccount, asFields, asText, asToken } from '../validate';
import {
  BASE_VERSION_HEADER,
  commitWrite,
  readCounter,
  revisionIs,
  unlocked,
  versionConflict,
} from '../write';
import type { WriteContext } from '../write';

export async function addMember(context: WriteContext, body: unknown): Promise<Response> {
  const { db, now, room } = context;
  const fields = asFields(body, '본문', ['member_id', 'name']);
  const memberId = asToken(fields.member_id, 'member_id');
  const name = asText(fields.name, 'name', 20);
  return commitWrite(context, {
    entityId: memberId,
    baseVersion: 0,
    conditions: [
      unlocked,
      {
        sql: `(SELECT COUNT(*) FROM members m WHERE m.room_id = r.room_id) < ?
          AND (SELECT COUNT(*) FROM members m
               WHERE m.room_id = r.room_id AND m.deleted_at IS NULL) < ?`,
        params: [MAX_MEMBER_ROWS, MAX_ACTIVE_MEMBERS],
        error: new HttpError(409, 'MEMBER_LIMIT', `멤버는 ${MAX_ACTIVE_MEMBERS}명까지입니다.`),
      },
    ],
    statements: [
      db
        .prepare(
          `INSERT INTO members (member_id, room_id, name, is_host, sort_order, created_at)
           SELECT ?, ?, ?, 0, MAX(sort_order) + 1, ? FROM members WHERE room_id = ?`,
        )
        .bind(memberId, room.room_id, name, now, room.room_id),
    ],
  });
}

/**
 * 멤버 계좌 등록·변경·삭제(방장키 필수). 총무가 대신 입력한다.
 * 정산 결과를 바꾸지 않으므로 확정된 방에서도 할 수 있다.
 */
export async function patchMember(
  context: WriteContext,
  body: unknown,
  memberId: string,
): Promise<Response> {
  const { db, now, room, headers } = context;
  const { bank: input } = asFields(body, '본문', ['bank']);
  if (input === undefined) throw badRequest('bank 가 필요합니다. 지우려면 null 을 보냅니다.');
  const bank =
    input === null ? null : asFields(input, 'bank', ['bank_name', 'account_no', 'account_holder']);
  const values = bank
    ? [
        asText(bank.bank_name, 'bank_name', 20),
        asBankAccount(bank.account_no),
        asText(bank.account_holder, 'account_holder', 30),
      ]
    : [null, null, null];
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  const active = `SELECT 1 FROM members m
    WHERE m.room_id = r.room_id AND m.member_id = ? AND m.deleted_at IS NULL`;
  return commitWrite(context, {
    entityId: memberId,
    baseVersion,
    conditions: [
      {
        sql: `EXISTS (${active})`,
        params: [memberId],
        error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 멤버입니다.'),
      },
      {
        sql: `EXISTS (${active} AND m.version = ?)`,
        params: [memberId, baseVersion],
        error: versionConflict(),
      },
    ],
    statements: [
      db
        .prepare(
          `UPDATE members SET bank_name = ?, account_no = ?, account_holder = ?,
             account_updated_at = ?, version = version + 1
           WHERE room_id = ? AND member_id = ?`,
        )
        .bind(...values, now, room.room_id, memberId),
    ],
  });
}

/**
 * 멤버 삭제. 과거 지출·이체 계산에 필요하므로 행은 남기고 삭제 표시만 한다.
 * 순잔액이 0원이 아니거나 확인 대기 이체가 있으면 거부한다.
 */
export async function removeMember(
  context: WriteContext,
  memberId: string,
  state: RoomState,
): Promise<Response> {
  const { db, now, room, headers } = context;
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  const member = state.members.find((item) => item.member_id === memberId);
  if (!member || member.deleted_at !== null) {
    throw new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 멤버입니다.');
  }
  if (state.room.is_locked === 1) throw unlocked.error;
  if (member.version !== baseVersion) throw versionConflict();
  if (member.is_host === 1) {
    throw new HttpError(409, 'HOST_NOT_REMOVABLE', '방장을 다른 멤버에게 위임한 뒤 삭제하세요.');
  }
  const net = calculateLive(state).rawBalances.find((item) => item.memberId === memberId)?.net;
  const hasPending = state.transfers.some(
    ({ status, from_member_id, to_member_id }) =>
      status === 'pending' && (from_member_id === memberId || to_member_id === memberId),
  );
  if (net !== 0 || hasPending) {
    throw new HttpError(
      409,
      'MEMBER_NOT_SETTLED',
      '정산이 끝나지 않았거나 확인 대기 이체가 있는 멤버는 삭제할 수 없습니다.',
    );
  }
  return commitWrite(context, {
    entityId: memberId,
    baseVersion,
    // 순잔액은 이 revision 의 상태로 계산했다. 버전·방장 여부가 바뀌어도 revision 이 달라진다.
    conditions: [unlocked, revisionIs(state.room.revision)],
    statements: [
      db
        .prepare(
          // 삭제한 멤버의 계좌는 더 쓰지 않으므로 함께 지운다.
          `UPDATE members SET deleted_at = ?, version = version + 1,
             bank_name = NULL, account_no = NULL, account_holder = NULL
           WHERE room_id = ? AND member_id = ?`,
        )
        .bind(now, room.room_id, memberId),
    ],
  });
}
