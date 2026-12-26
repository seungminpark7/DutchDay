import { isHostCredential } from './auth';
import type { Credential } from './auth';
import { sha256Hex } from './crypto';
import { badRequest, HttpError, json } from './http';
import { ACTIVE_TTL_MS, OCR_LIMITS } from './limits';
import type { PushKind } from './push';
import type { RoomRow, WriteOpRow } from './rows';
import { asToken } from './validate';

export const OP_ID_HEADER = 'X-Op-Id';
export const BASE_VERSION_HEADER = 'X-Base-Version';
export const BASE_REVISION_HEADER = 'X-Base-Revision';

/** 인증을 통과한 쓰기 요청. */
export interface WriteContext {
  readonly db: D1Database;
  readonly now: number;
  readonly room: RoomRow;
  readonly credential: Credential;
  readonly headers: Headers;
  readonly op: WriteOp;
  /** 커밋한 뒤 총무에게 알린다. 응답을 기다리게 하지 않는다. 알림을 꺼 둔 서버에는 없다. */
  readonly notify?: ((kind: PushKind, entityId: string) => void) | undefined;
}

export interface WriteOp {
  readonly opId: string;
  readonly requestHash: string;
}

/**
 * 커밋 시점에 참이어야 하는 조건. sql 은 `rooms r` 의 현재 행을 기준으로 0/1 을 내는 식이다.
 * 같은 정의를 guard 와 실패 원인 조회에 함께 쓴다.
 */
export interface Condition {
  readonly sql: string;
  readonly params: readonly unknown[];
  readonly error: HttpError;
}

/** audit_logs.action. 값이나 이름을 섞지 않고 정해진 코드만 남긴다. */
export type AuditAction =
  | 'room.update'
  | 'room.delegate'
  | 'room.lock'
  | 'room.unlock'
  | 'room.rekey'
  | 'member.create'
  | 'member.update'
  | 'member.delete'
  | 'expense.create'
  | 'expense.update'
  | 'expense.delete'
  | 'expense.approve'
  | 'transfer.create'
  | 'transfer.confirm'
  | 'transfer.cancel'
  | 'account_request.create'
  | 'account_request.approve'
  | 'account_request.reject'
  | 'account_request.cancel'
  | 'push_subscription.upsert'
  | 'push_subscription.delete';

type AuditKind = AuditAction extends `${infer Kind}.${string}` ? Kind : never;

/** write_ops.entity_id 의 접두어. 같은 방에서 종류가 다른 두 항목의 ID 가 같아도 서로 막지 않는다. */
const OP_KINDS = {
  room: 'room',
  member: 'member',
  expense: 'expense',
  transfer: 'transfer',
  account_request: 'account_request',
  push_subscription: 'push',
} as const satisfies Record<AuditKind, string>;

/** '종류:ID'. 토큰에는 ':' 이 없어 원래 ID 로 되돌릴 수 있다. */
export type OpEntity = `${(typeof OP_KINDS)[AuditKind]}:${string}`;

const opEntityOf = (action: AuditAction, entityId: string): OpEntity =>
  `${OP_KINDS[action.slice(0, action.indexOf('.')) as AuditKind]}:${entityId}`;

/** 응답에 담을 ID. 마이그레이션 0010 이전에 적은 행에는 종류가 없다. */
const entityIdOf = (opEntity: string): string => opEntity.slice(opEntity.indexOf(':') + 1);

export interface WritePlan {
  /** '종류.동작'. write_ops 에 적을 항목의 종류도 여기서 나온다. */
  readonly action: AuditAction;
  /** 종류를 붙이지 않은 ID. */
  readonly entityId: string;
  /** 새로 만드는 항목은 0. */
  readonly baseVersion: number;
  readonly conditions: readonly Condition[];
  /** revision 증가와 함께 rooms 에 적용할 변경. */
  readonly room?: {
    readonly set?: string;
    readonly params?: readonly unknown[];
    /** 생략하면 활동 TTL(열린 방만 연장). */
    readonly expiresAt?: number;
  };
  /** rooms 갱신 다음에 실행할 문장. */
  readonly statements: readonly D1PreparedStatement[];
  /** 총무의 확인이 필요한 쓰기면 알림의 종류. 처음 커밋했을 때만 보내고 재시도에는 보내지 않는다. */
  readonly notify?: PushKind | undefined;
}

export async function readWriteOp(request: Request, body: string, salt = ''): Promise<WriteOp> {
  const opId = asToken(request.headers.get(OP_ID_HEADER), OP_ID_HEADER);
  const requestHash = await sha256Hex(
    JSON.stringify([
      request.method,
      new URL(request.url).pathname,
      request.headers.get(BASE_VERSION_HEADER),
      request.headers.get(BASE_REVISION_HEADER),
      body,
      salt,
    ]),
  );
  return { opId, requestHash };
}

export function readCounter(headers: Headers, name: string): number {
  const value = headers.get(name) ?? '';
  if (!/^[1-9]\d{0,14}$/.test(value)) throw badRequest(`${name} 헤더에 양의 정수가 필요합니다.`);
  return Number(value);
}

// ─── 자주 쓰는 조건 ─────────────────────────────────────────

export const unlocked: Condition = {
  sql: 'r.is_locked = 0',
  params: [],
  error: new HttpError(409, 'ROOM_LOCKED', '정산이 확정된 방입니다. 잠금을 해제한 뒤 수정하세요.'),
};

export function roomVersionIs(version: number): Condition {
  return { sql: 'r.version = ?', params: [version], error: versionConflict() };
}

export function revisionIs(revision: number): Condition {
  return { sql: 'r.revision = ?', params: [revision], error: revisionConflict() };
}

export function versionConflict(): HttpError {
  return new HttpError(409, 'VERSION_CONFLICT', '다른 사람이 먼저 수정했습니다. 다시 불러오세요.');
}

export function revisionConflict(): HttpError {
  return new HttpError(409, 'REVISION_CONFLICT', '방 내용이 바뀌었습니다. 최신 상태를 확인하세요.');
}

export function roomNotFound(): HttpError {
  return new HttpError(404, 'ROOM_NOT_FOUND', '방이 없거나 만료되었습니다.');
}

// ─── 멱등성 ─────────────────────────────────────────────────

export function findOp(db: D1Database, opId: string): D1PreparedStatement {
  return db
    .prepare('SELECT room_id, entity_id, base_version, request_hash FROM write_ops WHERE op_id = ?')
    .bind(opId);
}

/** 이미 처리한 op 이면 성공 응답을, 같은 op_id 로 다른 요청을 보냈으면 오류를 낸다. */
export function replayOf(
  op: WriteOp,
  existing: WriteOpRow | null | undefined,
  room: Pick<RoomRow, 'room_id' | 'version' | 'revision'>,
): Response | null {
  if (!existing) return null;
  if (existing.room_id !== room.room_id || existing.request_hash !== op.requestHash) {
    throw new HttpError(409, 'OP_ID_REUSED', '같은 op_id 로 다른 요청을 보냈습니다.');
  }
  return writeResponse(op, entityIdOf(existing.entity_id), existing.base_version, room, true);
}

function writeResponse(
  { opId }: WriteOp,
  entityId: string,
  baseVersion: number,
  room: Pick<RoomRow, 'version' | 'revision'>,
  replayed: boolean,
): Response {
  return json(
    {
      op_id: opId,
      replayed,
      entity_id: entityId,
      entity_version: baseVersion + 1,
      room_version: room.version,
      revision: room.revision,
    },
    baseVersion === 0 && !replayed ? 201 : 200,
  );
}

// ─── 커밋 ───────────────────────────────────────────────────

export function insertOp(
  db: D1Database,
  op: WriteOp,
  target: { roomId: string; entity: OpEntity; baseVersion: number; now: number },
  guardSql: string,
  guardParams: readonly unknown[],
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO write_ops (op_id, room_id, entity_id, base_version, request_hash, created_at, guard)
       VALUES (?, ?, ?, ?, ?, ?, (${guardSql}))`,
    )
    .bind(
      op.opId,
      target.roomId,
      target.entity,
      target.baseVersion,
      op.requestHash,
      target.now,
      ...guardParams,
    );
}

/**
 * 모든 변경의 공통 경로.
 *
 * 1. write_ops INSERT 의 guard 가 커밋 시점의 상태(만료·키·잠금·버전)를 검사한다.
 * 2. rooms.revision 을 올린다.
 * 3. audit_logs 에 변경 이력 한 줄을 남긴다.
 * 4. 실제 변경을 실행한다.
 *
 * D1 batch 는 한 트랜잭션이라 어느 하나라도 제약을 어기면 전부 롤백된다.
 */
export async function commitWrite(context: WriteContext, plan: WritePlan): Promise<Response> {
  const { db, now, room, credential, op } = context;
  const conditions: Condition[] = [
    { sql: 'r.expires_at > ?', params: [now], error: roomNotFound() },
    {
      sql: `r.${credential.column} = ?`,
      params: [credential.hash],
      error: new HttpError(
        403,
        'KEY_REVOKED',
        '링크가 새로 만들어졌어요. 새 링크로 들어와 주세요.',
      ),
    },
    ...plan.conditions,
  ];
  const { set = '', params = [], expiresAt } = plan.room ?? {};

  let results: D1Result<unknown>[];
  try {
    results = await db.batch([
      insertOp(
        db,
        op,
        {
          roomId: room.room_id,
          entity: opEntityOf(plan.action, plan.entityId),
          baseVersion: plan.baseVersion,
          now,
        },
        `SELECT COUNT(*) FROM rooms r WHERE r.room_id = ?
         ${conditions.map(({ sql }) => `AND (${sql})`).join(' ')}`,
        [room.room_id, ...conditions.flatMap((condition) => condition.params)],
      ),
      db
        .prepare(
          `UPDATE rooms SET revision = revision + 1, updated_at = ?,
             expires_at = ${expiresAt === undefined ? 'CASE WHEN is_locked = 1 THEN expires_at ELSE ? END' : '?'}
             ${set === '' ? '' : `, ${set}`}
           WHERE room_id = ? RETURNING version, revision`,
        )
        .bind(now, expiresAt ?? now + ACTIVE_TTL_MS, ...params, room.room_id),
      db
        .prepare(
          `INSERT INTO audit_logs (room_id, revision, action, entity_id, actor, created_at)
           SELECT room_id, revision, ?, ?, ?, ? FROM rooms WHERE room_id = ?`,
        )
        .bind(
          plan.action,
          plan.entityId,
          isHostCredential(credential) ? 'host' : 'invite',
          now,
          room.room_id,
        ),
      ...plan.statements,
    ]);
  } catch (error) {
    return explainFailure(error, context, plan, conditions);
  }
  if (plan.notify) context.notify?.(plan.notify, plan.entityId);
  const updated = results[1]?.results[0] as Pick<RoomRow, 'version' | 'revision'>;
  return writeResponse(op, plan.entityId, plan.baseVersion, updated, false);
}

/** 롤백된 batch 를 멱등 재시도 또는 구체적인 충돌 코드로 바꾼다. 제약 위반이 아니면 다시 던진다. */
async function explainFailure(
  error: unknown,
  { db, room, op }: WriteContext,
  plan: WritePlan,
  conditions: readonly Condition[],
): Promise<Response> {
  const message = error instanceof Error ? error.message : '';
  if (!/constraint failed/i.test(message)) throw error;

  const [opResult, stateResult] = await db.batch<unknown>([
    findOp(db, op.opId),
    db
      .prepare(
        `SELECT r.room_id, r.version, r.revision,
                ${conditions.map(({ sql }, index) => `(${sql}) AS c${index}`).join(', ')}
         FROM rooms r WHERE r.room_id = ?`,
      )
      .bind(...conditions.flatMap((condition) => condition.params), room.room_id),
  ]);
  const current = stateResult?.results[0] as
    (Pick<RoomRow, 'room_id' | 'version' | 'revision'> & Record<string, unknown>) | undefined;
  if (!current) throw roomNotFound();

  // 같은 요청이 동시에 두 번 들어와 다른 쪽이 먼저 커밋된 경우.
  const replay = replayOf(op, opResult?.results[0] as WriteOpRow | undefined, current);
  if (replay) return replay;

  const failed = conditions.find((_, index) => current[`c${index}`] !== 1);
  if (failed) throw failed.error;
  if (message.includes('share_row_limit')) {
    throw new HttpError(409, 'SHARE_ROW_LIMIT', '방의 분담 행 상한(5,000행)을 넘습니다.');
  }
  if (message.includes('members.room_id, members.name')) {
    throw new HttpError(409, 'MEMBER_NAME_TAKEN', '같은 이름의 참여자가 있어요.');
  }
  if (plan.baseVersion === 0 && /UNIQUE/i.test(message)) {
    throw new HttpError(409, 'ID_TAKEN', '이미 사용한 ID 입니다.');
  }
  throw new HttpError(409, 'WRITE_CONFLICT', '동시에 다른 변경이 있었습니다. 다시 시도하세요.');
}

// ─── 영수증 OCR 호출 수 ──────────────────────────────────────

/**
 * write_ops.request_hash 의 표시. 쓰기의 해시는 16진수라 겹치지 않는다.
 * 부분 색인 idx_write_ops_ocr 의 조건이므로 접속 주소로 셀 때 이 값을 SQL 에 그대로 적는다.
 */
const OCR_MARK = 'receipt-ocr';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * OCR 호출 한 번을 적는다. 방에서 부르면 write_ops 에, 방 없이(빠른 N빵) 부르면 ocr_calls 에 한 행을 적고,
 * 방과 접속 주소의 상한을 넘으면 적지 않고 false 를 돌려준다. 접속 주소의 상한은 두 곳을 합쳐 세므로 경로를
 * 바꿔 더 부를 수 없다. 세기와 적기가 한 문장이라 동시에 들어온 요청이 상한을 넘지 못한다.
 * 방의 내용·버전·보관 기간은 바꾸지 않는다.
 *
 * clientKey 는 접속 주소와 날짜를 시크릿으로 해시한 값이다. 주소 원문은 저장하지 않는다.
 * 'ocr:' 은 commitWrite 가 쓰는 종류에 없으므로 다른 항목의 entity_id 와 겹치지 않는다.
 */
export async function reserveOcrCall(
  db: D1Database,
  { roomId, clientKey, now }: { roomId: string | null; clientKey: string; now: number },
): Promise<boolean> {
  const entityId = `ocr:${clientKey}`;
  const callId = `ocr:${crypto.randomUUID()}`;
  const byClient = `(SELECT COUNT(*) FROM write_ops
                     WHERE request_hash = '${OCR_MARK}' AND entity_id = ? AND created_at > ?)
                    + (SELECT COUNT(*) FROM ocr_calls WHERE client_key = ? AND created_at > ?) < ?`;
  const counted = (since: number, max: number) => [entityId, since, entityId, since, max];
  const clientParams = [
    ...counted(now - MINUTE_MS, OCR_LIMITS.client.minute),
    // client 키에 날짜가 들어 있으므로 하루치는 그 키의 전부다.
    ...counted(0, OCR_LIMITS.client.day),
  ];

  if (roomId === null) {
    const { results } = await db
      .prepare(
        `INSERT INTO ocr_calls (call_id, client_key, created_at)
         SELECT ?, ?, ? WHERE ${byClient} AND ${byClient}
         RETURNING call_id`,
      )
      .bind(callId, entityId, now, ...clientParams)
      .all();
    return results.length > 0;
  }

  const inRoom = `(SELECT COUNT(*) FROM write_ops
                   WHERE room_id = ? AND request_hash = '${OCR_MARK}' AND created_at > ?) < ?`;
  const { results } = await db
    .prepare(
      `INSERT INTO write_ops (op_id, room_id, entity_id, base_version, request_hash, guard, created_at)
       SELECT ?, ?, ?,
         (SELECT COALESCE(MAX(base_version), 0) + 1 FROM write_ops
          WHERE room_id = ? AND entity_id = ?),
         '${OCR_MARK}', 1, ?
       WHERE ${inRoom} AND ${inRoom} AND ${byClient} AND ${byClient}
       RETURNING op_id`,
    )
    .bind(
      callId,
      roomId,
      entityId,
      roomId,
      entityId,
      now,
      roomId,
      now - MINUTE_MS,
      OCR_LIMITS.room.minute,
      roomId,
      now - DAY_MS,
      OCR_LIMITS.room.day,
      ...clientParams,
    )
    .all();
  return results.length > 0;
}
