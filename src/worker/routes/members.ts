import { badRequest, HttpError } from '../http';
import { MAX_ACTIVE_MEMBERS, MAX_MEMBER_ROWS } from '../limits';
import { calculateLive } from '../settlement';
import type { RoomState } from '../state';
import {
  asBankAccount,
  asDefaultWeight,
  asFields,
  asKakaoPayLink,
  asText,
  asToken,
} from '../validate';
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
    action: 'member.create',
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
 * 멤버 정보 수정(방장키 필수): 이름, 계좌, 카카오페이 링크, 기본 인분. 총무가 대신 입력한다.
 * 이미 적은 지출의 정산 결과를 바꾸지 않으므로 이름 말고는 확정된 방에서도 할 수 있다.
 * 이름은 확정한 정산의 안내에 그대로 쓰이므로 확정된 방에서는 바꾸지 않는다.
 */
export async function patchMember(
  context: WriteContext,
  body: unknown,
  memberId: string,
): Promise<Response> {
  const { db, now, room, headers } = context;
  const fields = asFields(body, '본문', ['name', 'bank', 'default_weight', 'kakaopay_link']);
  if (Object.keys(fields).length === 0) throw badRequest('수정할 필드가 없습니다.');

  const sets = ['version = version + 1'];
  const params: unknown[] = [];
  if ('name' in fields) {
    if (typeof fields.name === 'string' && fields.name.trim() === '') {
      throw badRequest('이름을 입력해 주세요.');
    }
    // 방 안의 중복 이름은 uq_members_name 이 막고 MEMBER_NAME_TAKEN 으로 답한다.
    sets.push('name = ?');
    params.push(asText(fields.name, 'name', 20));
  }
  if ('bank' in fields) {
    const bank =
      fields.bank === null
        ? null
        : asFields(fields.bank, 'bank', ['bank_name', 'account_no', 'account_holder']);
    sets.push('bank_name = ?', 'account_no = ?', 'account_holder = ?', 'account_updated_at = ?');
    params.push(
      ...(bank
        ? [
            asText(bank.bank_name, 'bank_name', 20),
            asBankAccount(bank.account_no),
            asText(bank.account_holder, 'account_holder', 30),
          ]
        : [null, null, null]),
      now,
    );
  }
  if ('kakaopay_link' in fields) {
    const link = fields.kakaopay_link;
    sets.push('kakaopay_link = ?', 'kakaopay_updated_at = ?');
    params.push(link === null ? null : asKakaoPayLink(link), now);
  }
  if ('default_weight' in fields) {
    sets.push('default_weight = ?');
    params.push(asDefaultWeight(fields.default_weight));
  }
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  const active = `SELECT 1 FROM members m
    WHERE m.room_id = r.room_id AND m.member_id = ? AND m.deleted_at IS NULL`;
  return commitWrite(context, {
    action: 'member.update',
    entityId: memberId,
    baseVersion,
    conditions: [
      ...('name' in fields ? [unlocked] : []),
      {
        sql: `EXISTS (${active})`,
        params: [memberId],
        error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자예요.'),
      },
      {
        sql: `EXISTS (${active} AND m.version = ?)`,
        params: [memberId, baseVersion],
        error: versionConflict(),
      },
    ],
    statements: [
      db
        .prepare(`UPDATE members SET ${sets.join(', ')} WHERE room_id = ? AND member_id = ?`)
        .bind(...params, room.room_id, memberId),
    ],
  });
}

/**
 * 멤버 삭제. 과거 지출·이체 계산에 필요하므로 행은 남기고 삭제 표시만 한다.
 * 순잔액이 0원이 아니거나 확인 대기 이체, 승인 대기 지출이 있으면 거부한다.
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
    throw new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자예요.');
  }
  if (state.room.is_locked === 1) throw unlocked.error;
  if (member.version !== baseVersion) throw versionConflict();
  if (member.is_host === 1) {
    throw new HttpError(409, 'HOST_NOT_REMOVABLE', '총무를 다른 참여자에게 넘긴 뒤 삭제해 주세요.');
  }
  const net = calculateLive(state).rawBalances.find((item) => item.memberId === memberId)?.net;
  const hasPending = state.transfers.some(
    ({ status, from_member_id, to_member_id }) =>
      status === 'pending' && (from_member_id === memberId || to_member_id === memberId),
  );
  // 승인 대기 지출은 순잔액에 없다. 지운 뒤에 승인하면 없는 멤버에게 분담이 생긴다.
  const waiting = new Set(
    state.expenses
      .filter((expense) => expense.approval_status === 'pending')
      .map((expense) => expense.expense_id),
  );
  const inWaiting =
    state.expenses.some((item) => waiting.has(item.expense_id) && item.payer_id === memberId) ||
    state.payers.some((payer) => waiting.has(payer.expense_id) && payer.member_id === memberId) ||
    state.shares.some((share) => waiting.has(share.expense_id) && share.member_id === memberId);
  if (net !== 0 || hasPending || inWaiting) {
    throw new HttpError(
      409,
      'MEMBER_NOT_SETTLED',
      '정산이 끝나지 않았거나 확인 대기 송금, 승인 대기 지출이 있는 참여자는 삭제할 수 없어요.',
    );
  }
  return commitWrite(context, {
    action: 'member.delete',
    entityId: memberId,
    baseVersion,
    // 순잔액은 이 revision 의 상태로 계산했다. 버전·방장 여부가 바뀌어도 revision 이 달라진다.
    conditions: [unlocked, revisionIs(state.room.revision)],
    statements: [
      db
        .prepare(
          // 삭제한 멤버의 계좌와 송금 링크는 더 쓰지 않으므로 함께 지운다.
          `UPDATE members SET deleted_at = ?, version = version + 1,
             bank_name = NULL, account_no = NULL, account_holder = NULL, kakaopay_link = NULL
           WHERE room_id = ? AND member_id = ?`,
        )
        .bind(now, room.room_id, memberId),
    ],
  });
}
