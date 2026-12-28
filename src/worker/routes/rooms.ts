import type { MemberAmount } from '../../lib/api-types';
import { HOST_KEY_HEADER, INVITE_KEY_HEADER, isHostCredential } from '../auth';
import type { ReadInput } from '../auth';
import { constantTimeEqual, sha256Hex } from '../crypto';
import type { Env } from '../env';
import { badRequest, HttpError, json, parseJson, readBody } from '../http';
import { ACTIVE_TTL_MS, DEFAULT_WEIGHT, MAX_ACTIVE_MEMBERS } from '../limits';
import { vapidOf } from '../push';
import type { ExpenseRow, MemberRow, RoomRow, WriteOpRow } from '../rows';
import { buildSettlement } from '../settlement';
import {
  asArray,
  asBoolean,
  asDefaultWeight,
  asFields,
  asOneOf,
  asText,
  asToken,
  maskBankAccount,
} from '../validate';
import {
  BASE_VERSION_HEADER,
  commitWrite,
  findOp,
  insertOp,
  readCounter,
  readWriteOp,
  replayOf,
  roomVersionIs,
  unlocked,
} from '../write';
import type { Condition, WriteContext } from '../write';
import { toAccountRequestViews } from './account-requests';
import { ocrRequiresCode } from './receipt';

const MODES = ['quick', 'trip'] as const;
const ROUNDING_UNITS = [1, 10, 100, 1000] as const;
const ROUNDING_MODES = ['floor', 'ceil', 'nearest'] as const;
const TRANSFER_MODES = ['hub', 'min'] as const;

// ─── 생성 ───────────────────────────────────────────────────

/**
 * 방 생성. room_id 와 두 키는 클라이언트가 만들어 먼저 저장해 두므로 응답을 잃어도 방을 잃지 않는다.
 * 재시도는 키 해시까지 같을 때만 성공으로 처리한다.
 */
export async function createRoom(
  request: Request,
  { DB: db }: Env,
  now: number,
): Promise<Response> {
  const body = await readBody(request);
  const fields = asFields(parseJson(request, body), '본문', [
    'room_id',
    'title',
    'mode',
    'rounding_unit',
    'rounding_mode',
    'transfer_mode',
    'require_expense_approval',
    'members',
  ]);
  const roomId = asToken(fields.room_id, 'room_id');
  const inviteKey = asToken(request.headers.get(INVITE_KEY_HEADER), INVITE_KEY_HEADER);
  const hostKey = asToken(request.headers.get(HOST_KEY_HEADER), HOST_KEY_HEADER);
  if (new Set([roomId, inviteKey, hostKey]).size !== 3) {
    throw badRequest('room_id, 초대키, 방장키는 서로 달라야 합니다.');
  }
  const title = asText(fields.title, 'title', 60);
  const mode = asOneOf(fields.mode, 'mode', MODES);
  const roundingUnit = asOneOf(fields.rounding_unit ?? 1, 'rounding_unit', ROUNDING_UNITS);
  const roundingMode = asOneOf(fields.rounding_mode ?? 'nearest', 'rounding_mode', ROUNDING_MODES);
  const transferMode = asOneOf(fields.transfer_mode ?? 'hub', 'transfer_mode', TRANSFER_MODES);
  const approval = asBoolean(fields.require_expense_approval ?? false, 'require_expense_approval');
  // 첫 번째 멤버가 방장이다(v1.5: 첫 닉네임 = 나(총무)).
  const members = asArray(fields.members, 'members', MAX_ACTIVE_MEMBERS).map((item) => {
    const member = asFields(item, 'members[]', ['member_id', 'name', 'default_weight']);
    return {
      id: asToken(member.member_id, 'member_id'),
      name: asText(member.name, 'name', 20),
      weight: asDefaultWeight(member.default_weight ?? DEFAULT_WEIGHT),
    };
  });
  if (new Set(members.map(({ id }) => id)).size !== members.length) {
    throw badRequest('member_id 가 중복되었습니다.');
  }
  if (new Set(members.map(({ name }) => name)).size !== members.length) {
    throw new HttpError(409, 'MEMBER_NAME_TAKEN', '같은 이름의 참여자가 있어요.');
  }

  const inviteHash = await sha256Hex(inviteKey);
  const hostHash = await sha256Hex(hostKey);
  const op = await readWriteOp(request, body);
  try {
    await db.batch([
      insertOp(
        db,
        op,
        { roomId, entity: `room:${roomId}`, baseVersion: 0, now },
        'SELECT NOT EXISTS (SELECT 1 FROM rooms WHERE room_id = ?)',
        [roomId],
      ),
      db
        .prepare(
          `INSERT INTO rooms (room_id, title, mode, invite_key_hash, host_key_hash, rounding_unit,
             rounding_mode, transfer_mode, require_expense_approval, host_member_id, created_at,
             updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          roomId,
          title,
          mode,
          inviteHash,
          hostHash,
          roundingUnit,
          roundingMode,
          transferMode,
          approval ? 1 : 0,
          members[0]?.id,
          now,
          now,
          now + ACTIVE_TTL_MS,
        ),
      db
        .prepare(
          `INSERT INTO members (member_id, room_id, name, is_host, sort_order, created_at,
             default_weight)
           SELECT value ->> 'id', ?, value ->> 'name', key = 0, key, ?, value ->> 'weight'
           FROM json_each(?)`,
        )
        .bind(roomId, now, JSON.stringify(members)),
    ]);
  } catch (error) {
    if (!(error instanceof Error && /constraint failed/i.test(error.message))) throw error;
    const [opResult, roomResult] = await db.batch<unknown>([
      findOp(db, op.opId),
      db.prepare('SELECT * FROM rooms WHERE room_id = ? AND expires_at > ?').bind(roomId, now),
    ]);
    const room = roomResult?.results[0] as RoomRow | undefined;
    const sameKeys =
      room !== undefined &&
      constantTimeEqual(room.invite_key_hash, inviteHash) &&
      constantTimeEqual(room.host_key_hash, hostHash);
    const replay = sameKeys
      ? replayOf(op, opResult?.results[0] as WriteOpRow | undefined, room)
      : null;
    if (replay) return replay;
    throw new HttpError(409, 'ID_TAKEN', '이미 사용한 ID 입니다.');
  }
  return json(
    {
      op_id: op.opId,
      replayed: false,
      entity_id: roomId,
      entity_version: 1,
      room_version: 1,
      revision: 1,
    },
    201,
  );
}

// ─── 조회 ───────────────────────────────────────────────────

/** 계좌 원문이 섞이지 않도록 내보낼 필드를 하나씩 적는다. */
function toMemberView(member: MemberRow): Record<string, unknown> {
  return {
    member_id: member.member_id,
    name: member.name,
    is_host: member.is_host === 1,
    sort_order: member.sort_order,
    bank:
      member.account_no === null
        ? null
        : {
            bank_name: member.bank_name,
            account_no_masked: maskBankAccount(member.account_no),
            account_holder: member.account_holder,
          },
    account_updated_at: member.account_updated_at,
    default_weight: member.default_weight,
    // 링크 원문은 송금 시트에서만 준다.
    has_kakaopay: member.kakaopay_link !== null,
    version: member.version,
    created_at: member.created_at,
    deleted_at: member.deleted_at,
  };
}

/** 방 전체 조회. 계좌는 끝 4자리만, 키 해시는 아예 내보내지 않는다. */
export function getRoom({ state, env, author, credential }: ReadInput): Response {
  const { room, members, expenses, shares, payers, transfers } = state;
  const vapid = isHostCredential(credential) ? vapidOf(env) : null;
  const sharesByExpense = Map.groupBy(shares, (share) => share.expense_id);
  const payersByExpense = Map.groupBy(payers, (payer) => payer.expense_id);
  const order = new Map(members.map((member, index) => [member.member_id, index]));
  /** 대표 결제자가 맨 앞이고 나머지는 방에 넣은 순서다. */
  const payersOf = ({
    expense_id,
    payer_id,
  }: Pick<ExpenseRow, 'expense_id' | 'payer_id'>): MemberAmount[] | undefined => {
    const place = (id: string): number => (id === payer_id ? -1 : (order.get(id) ?? 0));
    return payersByExpense
      .get(expense_id)
      ?.map(({ member_id, amount_krw }) => ({ member_id, amount_krw }))
      .sort((a, b) => place(a.member_id) - place(b.member_id));
  };
  return json({
    room: {
      room_id: room.room_id,
      title: room.title,
      mode: room.mode,
      rounding_unit: room.rounding_unit,
      rounding_mode: room.rounding_mode,
      transfer_mode: room.transfer_mode,
      require_expense_approval: room.require_expense_approval === 1,
      version: room.version,
      revision: room.revision,
      share_row_count: room.share_row_count,
      is_locked: room.is_locked === 1,
      locked_at: room.locked_at,
      created_at: room.created_at,
      updated_at: room.updated_at,
      expires_at: room.expires_at,
    },
    members: members.map(toMemberView),
    expenses: expenses.map(({ author_key_hash: owner, ...expense }) => ({
      ...expense,
      is_mine: owner !== null && owner === author,
      paid_from_pool: expense.paid_from_pool === 1,
      // 한 명이 낸 지출에는 이 필드가 없다(JSON 은 undefined 를 뺀다).
      payers: payersOf(expense),
      shares: (sharesByExpense.get(expense.expense_id) ?? []).map(
        ({ member_id, amount_krw, weight, deducted_amount }) => ({
          member_id,
          amount_krw,
          weight,
          deducted_amount,
        }),
      ),
    })),
    transfers,
    account_requests: toAccountRequestViews(state, credential, author),
    settlement: buildSettlement(state),
    // 화면은 false 면 영수증 촬영과 '말로 적기' 버튼을 숨긴다. 키 자체는 내보내지 않는다.
    ocr_enabled: Boolean(env.GEMINI_API_KEY),
    voice_enabled: Boolean(env.GEMINI_API_KEY),
    ocr_requires_code: ocrRequiresCode(env),
    // 총무에게만, 알림을 보낼 수 있는 서버에서만 있는 필드다. 공개키는 브라우저가 구독할 때 쓴다.
    ...(vapid && { push: { enabled: true, public_key: vapid.publicKey } }),
  });
}

/**
 * 송금 시트 전용. 초대키로 전체 계좌번호와 카카오페이 링크를 받는 유일한 API 이며, 송금 계획의 받는
 * 사람 것만 담는다. 총무 전용 계좌 요청 조회는 account-requests.ts 에 있다.
 */
export function getTransferSheet({ state }: ReadInput): Response {
  const { room, members } = state;
  const { basis, transfers } = buildSettlement(state);
  const recipients = new Set(transfers.map((line) => line.to_member_id));
  return json(
    {
      room_id: room.room_id,
      revision: room.revision,
      basis,
      transfers,
      accounts: members
        .filter((member) => recipients.has(member.member_id) && member.account_no !== null)
        .map((member) => ({
          member_id: member.member_id,
          bank_name: member.bank_name,
          account_no: member.account_no,
          account_holder: member.account_holder,
          account_updated_at: member.account_updated_at,
        })),
      kakaopay: members
        .filter((member) => recipients.has(member.member_id) && member.kakaopay_link !== null)
        .map((member) => ({
          member_id: member.member_id,
          link: member.kakaopay_link,
          updated_at: member.kakaopay_updated_at,
        })),
    },
    200,
    { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
  );
}

// ─── 수정·삭제·키 재발급 ────────────────────────────────────

/**
 * 방 설정 수정과 방장 위임(host_member_id). 위임할 때 새 방장키(new_host_key)를 함께 받으면 같은
 * batch 에서 키도 바꾼다. 역할만 바뀌고 키는 남거나 그 반대인 상태가 생기지 않는다.
 * 정산 결과를 바꾸는 항목과 지출 승인 설정은 확정된 방에서 거부한다. 제목과 mode 는 확정 뒤에도 고칠 수 있다.
 */
export async function patchRoom(context: WriteContext, body: unknown): Promise<Response> {
  const { db, room, headers } = context;
  const fields = asFields(body, '본문', [
    'title',
    'mode',
    'rounding_unit',
    'rounding_mode',
    'transfer_mode',
    'require_expense_approval',
    'host_member_id',
    'new_host_key',
  ]);
  if (Object.keys(fields).length === 0) throw badRequest('수정할 필드가 없습니다.');
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);

  const sets: string[] = ['version = version + 1'];
  const params: unknown[] = [];
  const conditions: Condition[] = [];
  const statements: D1PreparedStatement[] = [];
  const set = (column: string, value: unknown): void => {
    sets.push(`${column} = ?`);
    params.push(value);
  };
  let affectsSettlement = false;

  if ('title' in fields) set('title', asText(fields.title, 'title', 60));
  if ('mode' in fields) set('mode', asOneOf(fields.mode, 'mode', MODES));
  if ('rounding_unit' in fields) {
    set('rounding_unit', asOneOf(fields.rounding_unit, 'rounding_unit', ROUNDING_UNITS));
    affectsSettlement = true;
  }
  if ('rounding_mode' in fields) {
    set('rounding_mode', asOneOf(fields.rounding_mode, 'rounding_mode', ROUNDING_MODES));
    affectsSettlement = true;
  }
  if ('transfer_mode' in fields) {
    set('transfer_mode', asOneOf(fields.transfer_mode, 'transfer_mode', TRANSFER_MODES));
    affectsSettlement = true;
  }
  // 켜고 꺼도 이미 적힌 지출의 상태는 그대로다. 확정된 방에서는 지출을 바꿀 수 없으므로 함께 막는다.
  if ('require_expense_approval' in fields) {
    const on = asBoolean(fields.require_expense_approval, 'require_expense_approval');
    set('require_expense_approval', on ? 1 : 0);
    affectsSettlement = true;
  }
  if ('host_member_id' in fields) {
    const newHostId = asToken(fields.host_member_id, 'host_member_id');
    set('host_member_id', newHostId);
    affectsSettlement = true;
    conditions.push({
      sql: `EXISTS (SELECT 1 FROM members m
                    WHERE m.room_id = r.room_id AND m.member_id = ? AND m.deleted_at IS NULL)`,
      params: [newHostId],
      error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자예요.'),
    });
    // 부분 UNIQUE 때문에 기존 방장을 먼저 내린다. 0명인 중간 상태는 지연 외래 키가 커밋 때 검사한다.
    statements.push(
      db
        .prepare(
          `UPDATE members SET is_host = 0, version = version + 1
           WHERE room_id = ? AND is_host = 1 AND member_id <> ?`,
        )
        .bind(room.room_id, newHostId),
      db
        .prepare(
          `UPDATE members SET is_host = 1, version = version + 1
           WHERE room_id = ? AND member_id = ? AND is_host = 0`,
        )
        .bind(room.room_id, newHostId),
      // 총무의 계좌는 요청으로 바꿀 수 없다. 총무가 되기 전에 받은 요청이 남아 승인되지 않게 한다.
      db
        .prepare('DELETE FROM member_account_requests WHERE room_id = ? AND member_id = ?')
        .bind(room.room_id, newHostId),
    );
  }
  if ('new_host_key' in fields) {
    if (!('host_member_id' in fields)) {
      throw badRequest('new_host_key 는 host_member_id 와 함께 보내야 합니다.');
    }
    const hostHash = await sha256Hex(asToken(fields.new_host_key, 'new_host_key'));
    if (hostHash === room.host_key_hash) throw badRequest('새 키가 필요합니다.');
    if (hostHash === room.invite_key_hash) throw keysNotDistinct();
    set('host_key_hash', hostHash);
    statements.push(dropPushSubscriptions(db, room.room_id));
  }
  if (affectsSettlement) conditions.unshift(unlocked);

  return commitWrite(context, {
    action: 'host_member_id' in fields ? 'room.delegate' : 'room.update',
    entityId: room.room_id,
    baseVersion,
    conditions: [...conditions, roomVersionIs(baseVersion)],
    room: { set: sets.join(', '), params },
    statements,
  });
}

/** 방 즉시 삭제. 하위 데이터는 ON DELETE CASCADE 로 같은 트랜잭션에서 지워진다. */
export async function deleteRoom({ db, room, credential }: WriteContext): Promise<Response> {
  // op 기록도 방과 함께 사라지므로 write_ops 를 거치지 않는다. 재시도하면 404 이고 삭제는 완료된 상태다.
  const result = await db
    .prepare(`DELETE FROM rooms WHERE room_id = ? AND ${credential.column} = ? RETURNING room_id`)
    .bind(room.room_id, credential.hash)
    .all();
  if (result.results.length === 0) {
    throw new HttpError(409, 'WRITE_CONFLICT', '방이 이미 삭제됐거나 총무 링크가 바뀌었어요.');
  }
  return json({ deleted: true, room_id: room.room_id });
}

const keysNotDistinct = (): HttpError => badRequest('초대키와 방장키는 서로 달라야 합니다.');

/** 샌 총무 링크로 켠 알림이 남지 않게 한다. 새 총무 링크를 가진 기기에서 다시 켠다. */
const dropPushSubscriptions = (db: D1Database, roomId: string): D1PreparedStatement =>
  db.prepare('DELETE FROM push_subscriptions WHERE room_id = ?').bind(roomId);

/** 초대키·방장키 재발급. 새 키는 클라이언트가 만들고 서버는 해시만 바꾼다. */
export async function reissueKeys(context: WriteContext, body: unknown): Promise<Response> {
  const { db, room, headers } = context;
  const fields = asFields(body, '본문', ['new_invite_key', 'new_host_key']);
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  const inviteHash =
    'new_invite_key' in fields
      ? await sha256Hex(asToken(fields.new_invite_key, 'new_invite_key'))
      : room.invite_key_hash;
  const hostHash =
    'new_host_key' in fields
      ? await sha256Hex(asToken(fields.new_host_key, 'new_host_key'))
      : room.host_key_hash;
  if (inviteHash === room.invite_key_hash && hostHash === room.host_key_hash) {
    throw badRequest('새 키가 필요합니다.');
  }
  if (inviteHash === hostHash) throw keysNotDistinct();
  return commitWrite(context, {
    action: 'room.rekey',
    entityId: room.room_id,
    baseVersion,
    conditions: [roomVersionIs(baseVersion)],
    room: {
      set: 'version = version + 1, invite_key_hash = ?, host_key_hash = ?',
      params: [inviteHash, hostHash],
    },
    statements: [
      // 샌 초대 링크로 들어온 계좌 요청이 새 링크의 방에 남지 않게 한다. 총무 링크만 바꾸면 그대로다.
      ...(inviteHash === room.invite_key_hash
        ? []
        : [db.prepare('DELETE FROM member_account_requests WHERE room_id = ?').bind(room.room_id)]),
      ...(hostHash === room.host_key_hash ? [] : [dropPushSubscriptions(db, room.room_id)]),
    ],
  });
}
