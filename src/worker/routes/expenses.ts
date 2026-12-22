import { CalcError, splitExpense } from '../../core/calc';
import type { Share, Split } from '../../core/calc';
import { badRequest, HttpError } from '../http';
import { ENABLED_SPLIT_TYPES, MAX_ACTIVE_MEMBERS, MAX_EXPENSES, MAX_MEMBER_ROWS } from '../limits';
import { asAmount, asArray, asDate, asFields, asText, asToken } from '../validate';
import { BASE_VERSION_HEADER, commitWrite, readCounter, unlocked, versionConflict } from '../write';
import type { Condition, WriteContext } from '../write';

const MEMO_MAX = 200;
/** 없어도 되는 글자 필드와 최대 길이. null 이면 지운다. */
const TEXT_FIELDS = [
  ['title', 60],
  ['round_label', 20],
  ['memo', MEMO_MAX],
] as const;

const optionalText = (value: unknown, name: string, max: number): string | null =>
  value == null ? null : asText(value, name, max);

function parseSplit(value: unknown): Split {
  const { type } = asFields(value, 'split', ['type', 'member_ids', 'shares']);
  if (typeof type !== 'string' || !ENABLED_SPLIT_TYPES.includes(type)) {
    throw badRequest(
      `split.type 은 ${ENABLED_SPLIT_TYPES.join(', ')} 중 하나여야 합니다.`,
      'SPLIT_TYPE_NOT_ENABLED',
    );
  }
  if (type === 'equal') {
    const { member_ids: ids } = asFields(value, 'split', ['type', 'member_ids']);
    return {
      method: 'equal',
      memberIds: asArray(ids, 'member_ids', MAX_MEMBER_ROWS).map((id) => asToken(id, 'member_ids')),
    };
  }
  const { shares } = asFields(value, 'split', ['type', 'shares']);
  return {
    method: 'exact',
    shares: asArray(shares, 'shares', MAX_MEMBER_ROWS).map((item) => {
      const share = asFields(item, 'shares[]', ['member_id', 'amount_krw']);
      return {
        memberId: asToken(share.member_id, 'member_id'),
        amountKrw: asAmount(share.amount_krw, 'shares[].amount_krw', 0),
      };
    }),
  };
}

/** 분담 규칙 위반은 엔진이 낸 코드를 그대로 400 으로 돌려준다. */
function computeShares(amountKrw: number, split: Split): Share[] {
  try {
    return splitExpense(amountKrw, split);
  } catch (error) {
    if (error instanceof CalcError) throw badRequest('분담 내용이 올바르지 않습니다.', error.code);
    throw error;
  }
}

function insertShares(
  { db, room }: WriteContext,
  expenseId: string,
  shares: readonly Share[],
): D1PreparedStatement {
  // 바인드 변수 100개 제한과 문장 수를 피하려고 배열 하나로 넘긴다.
  return db
    .prepare(
      `INSERT INTO expense_shares (room_id, expense_id, member_id, amount_krw)
       SELECT ?, ?, value ->> 'memberId', value ->> 'amountKrw' FROM json_each(?)`,
    )
    .bind(room.room_id, expenseId, JSON.stringify(shares));
}

/**
 * 결제자·분담자가 모두 이 방의 활성 멤버여야 한다.
 * expenseId 를 주면 그 지출에 이미 들어 있던 삭제된 멤버는 허용한다(과거 지출 수정).
 */
function membersUsable(memberIds: readonly string[], expenseId?: string): Condition {
  const unique = [...new Set(memberIds)];
  const alreadyIn =
    expenseId === undefined
      ? ''
      : `OR EXISTS (SELECT 1 FROM expense_shares s
                    WHERE s.room_id = r.room_id AND s.expense_id = ? AND s.member_id = m.member_id)
         OR EXISTS (SELECT 1 FROM expenses e
                    WHERE e.expense_id = ? AND e.room_id = r.room_id AND e.payer_id = m.member_id)`;
  return {
    sql: `(SELECT COUNT(*) FROM members m
           WHERE m.room_id = r.room_id AND m.member_id IN (SELECT value FROM json_each(?))
             AND (m.deleted_at IS NULL ${alreadyIn})) = ?`,
    params: [
      JSON.stringify(unique),
      ...(expenseId === undefined ? [] : [expenseId, expenseId]),
      unique.length,
    ],
    error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 멤버가 있습니다.'),
  };
}

function expenseAt(expenseId: string, version: number): Condition[] {
  return [
    {
      sql: 'EXISTS (SELECT 1 FROM expenses e WHERE e.expense_id = ? AND e.room_id = r.room_id)',
      params: [expenseId],
      error: new HttpError(404, 'EXPENSE_NOT_FOUND', '지출이 없습니다.'),
    },
    {
      sql: `EXISTS (SELECT 1 FROM expenses e
                    WHERE e.expense_id = ? AND e.room_id = r.room_id AND e.version = ?)`,
      params: [expenseId, version],
      error: versionConflict(),
    },
  ];
}

const OLD_SHARE_COUNT =
  '(SELECT COUNT(*) FROM expense_shares s WHERE s.room_id = rooms.room_id AND s.expense_id = ?)';

export async function createExpense(context: WriteContext, body: unknown): Promise<Response> {
  const { db, now, room } = context;
  const fields = asFields(body, '본문', [
    'expense_id',
    'payer_id',
    'amount_krw',
    'split',
    'expense_date',
    'title',
    'round_label',
    'memo',
  ]);
  const expenseId = asToken(fields.expense_id, 'expense_id');
  const payerId = asToken(fields.payer_id, 'payer_id');
  const amountKrw = asAmount(fields.amount_krw, 'amount_krw');
  const split = parseSplit(fields.split);
  const expenseDate = asDate(fields.expense_date, 'expense_date');
  const texts = TEXT_FIELDS.map(([name, max]) => optionalText(fields[name], name, max));
  const shares = computeShares(amountKrw, split);
  if (shares.length > MAX_ACTIVE_MEMBERS) throw badRequest('분담자가 너무 많습니다.');

  return commitWrite(context, {
    entityId: expenseId,
    baseVersion: 0,
    conditions: [
      unlocked,
      membersUsable([payerId, ...shares.map((share) => share.memberId)]),
      {
        sql: '(SELECT COUNT(*) FROM expenses e WHERE e.room_id = r.room_id) < ?',
        params: [MAX_EXPENSES],
        error: new HttpError(409, 'EXPENSE_LIMIT', `지출은 ${MAX_EXPENSES}건까지입니다.`),
      },
    ],
    room: { set: 'share_row_count = share_row_count + ?', params: [shares.length] },
    statements: [
      db
        .prepare(
          `INSERT INTO expenses (expense_id, room_id, payer_id, amount_krw, split_type, expense_date,
             title, round_label, memo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          expenseId,
          room.room_id,
          payerId,
          amountKrw,
          split.method,
          expenseDate,
          ...texts,
          now,
          now,
        ),
      insertShares(context, expenseId, shares),
    ],
  });
}

/** 지출 수정. 금액이 바뀌면 분담도 바뀌므로 amount_krw 와 split 은 함께 보내야 한다. */
export async function patchExpense(
  context: WriteContext,
  body: unknown,
  expenseId: string,
): Promise<Response> {
  const { db, now, headers } = context;
  const fields = asFields(body, '본문', [
    'payer_id',
    'amount_krw',
    'split',
    'expense_date',
    'title',
    'round_label',
    'memo',
  ]);
  if (Object.keys(fields).length === 0) throw badRequest('수정할 필드가 없습니다.');
  if ('amount_krw' in fields !== 'split' in fields) {
    throw badRequest('amount_krw 와 split 은 함께 보내야 합니다.');
  }
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);

  const sets = ['version = version + 1', 'updated_at = ?'];
  const params: unknown[] = [now];
  const memberIds: string[] = [];
  let shares: Share[] | null = null;
  if ('payer_id' in fields) {
    const payerId = asToken(fields.payer_id, 'payer_id');
    sets.push('payer_id = ?');
    params.push(payerId);
    memberIds.push(payerId);
  }
  if ('expense_date' in fields) {
    sets.push('expense_date = ?');
    params.push(asDate(fields.expense_date, 'expense_date'));
  }
  for (const [name, max] of TEXT_FIELDS) {
    if (!(name in fields)) continue;
    sets.push(`${name} = ?`);
    params.push(optionalText(fields[name], name, max));
  }
  if ('split' in fields) {
    const amountKrw = asAmount(fields.amount_krw, 'amount_krw');
    const split = parseSplit(fields.split);
    shares = computeShares(amountKrw, split);
    sets.push('amount_krw = ?', 'split_type = ?');
    params.push(amountKrw, split.method);
    memberIds.push(...shares.map((share) => share.memberId));
  }

  return commitWrite(context, {
    entityId: expenseId,
    baseVersion,
    conditions: [
      ...expenseAt(expenseId, baseVersion),
      unlocked,
      ...(memberIds.length > 0 ? [membersUsable(memberIds, expenseId)] : []),
    ],
    // 기존 분담 행을 지우기 전에 실행되므로 옛 행 수를 DB 에서 직접 뺀다.
    ...(shares && {
      room: {
        set: `share_row_count = share_row_count - ${OLD_SHARE_COUNT} + ?`,
        params: [expenseId, shares.length],
      },
    }),
    statements: [
      db
        .prepare(`UPDATE expenses SET ${sets.join(', ')} WHERE expense_id = ?`)
        .bind(...params, expenseId),
      ...(shares
        ? [
            db
              .prepare('DELETE FROM expense_shares WHERE room_id = ? AND expense_id = ?')
              .bind(context.room.room_id, expenseId),
            insertShares(context, expenseId, shares),
          ]
        : []),
    ],
  });
}

export async function deleteExpense(context: WriteContext, expenseId: string): Promise<Response> {
  const { db, room, headers } = context;
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  return commitWrite(context, {
    entityId: expenseId,
    baseVersion,
    conditions: [...expenseAt(expenseId, baseVersion), unlocked],
    room: { set: `share_row_count = share_row_count - ${OLD_SHARE_COUNT}`, params: [expenseId] },
    statements: [
      // 분담 행은 ON DELETE CASCADE 로 함께 지워진다.
      db
        .prepare('DELETE FROM expenses WHERE room_id = ? AND expense_id = ?')
        .bind(room.room_id, expenseId),
    ],
  });
}
