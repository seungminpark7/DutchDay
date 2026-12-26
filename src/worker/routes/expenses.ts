import {
  CalcError,
  convertToKrw,
  formatFxRate,
  FX_MINOR_DIGITS,
  resolvePayers,
  splitExpense,
} from '../../core/calc';
import type { FxCurrency, Payer, Share, Split } from '../../core/calc';
import { authorHash, hostKeyRequired, isHostCredential } from '../auth';
import { deletedStaySettled, expenseAfter, expenseRemoved } from '../deleted-balance';
import { badRequest, HttpError } from '../http';
import {
  MAX_ACTIVE_MEMBERS,
  MAX_AMOUNT_KRW,
  MAX_EXPENSES,
  MAX_FX_RATE_SCALED,
  MAX_MEMBER_ROWS,
  MAX_SPLIT_WEIGHT,
} from '../limits';
import {
  asAmount,
  asArray,
  asBoolean,
  asDate,
  asFields,
  asInteger,
  asOneOf,
  asSignedAmount,
  asText,
  asToken,
} from '../validate';
import type { Fields } from '../validate';
import { BASE_VERSION_HEADER, commitWrite, readCounter, unlocked, versionConflict } from '../write';
import type { Condition, WriteContext } from '../write';

const CURRENCIES = Object.keys(FX_MINOR_DIGITS) as FxCurrency[];
const MEMO_MAX = 200;
/** 없어도 되는 글자 필드와 최대 길이. null 이면 지운다. */
const TEXT_FIELDS = [
  ['title', 60],
  ['round_label', 20],
  ['memo', MEMO_MAX],
] as const;

const optionalText = (value: unknown, name: string, max: number): string | null =>
  value == null ? null : asText(value, name, max);

type Entries = { memberId: string; amountKrw: number }[];

/** 환불이면 음수가 온다. 부호가 섞였는지는 엔진이 검사한다. */
const parseAmounts = (value: unknown, name: string): Entries =>
  asArray(value, name, MAX_MEMBER_ROWS).map((item) => {
    const entry = asFields(item, `${name}[]`, ['member_id', 'amount_krw']);
    return {
      memberId: asToken(entry.member_id, 'member_id'),
      amountKrw: asAmount(entry.amount_krw, `${name}[].amount_krw`, -MAX_AMOUNT_KRW),
    };
  });

function parseSplit(value: unknown): Split {
  const { type: given } = asFields(value, 'split', [
    'type',
    'member_ids',
    'shares',
    'weights',
    'deductions',
  ]);
  const type = asOneOf(given, 'split.type', ['equal', 'exact', 'weight']);
  if (type === 'exact') {
    const { shares } = asFields(value, 'split', ['type', 'shares']);
    return { method: 'exact', shares: parseAmounts(shares, 'shares') };
  }
  const key = type === 'equal' ? 'member_ids' : 'weights';
  const fields = asFields(value, 'split', ['type', key, 'deductions']);
  const entries = asArray(fields[key], key, MAX_MEMBER_ROWS);
  const deductions =
    'deductions' in fields ? { deductions: parseAmounts(fields.deductions, 'deductions') } : {};
  if (type === 'equal') {
    return {
      method: 'equal',
      memberIds: entries.map((id) => asToken(id, 'member_ids')),
      ...deductions,
    };
  }
  return {
    method: 'weight',
    weights: entries.map((item) => {
      const entry = asFields(item, 'weights[]', ['member_id', 'weight']);
      return {
        memberId: asToken(entry.member_id, 'member_id'),
        weight: asInteger(entry.weight, 'weights[].weight', 0, MAX_SPLIT_WEIGHT),
      };
    }),
    ...deductions,
  };
}

const FX_COLUMNS = [
  'currency',
  'original_amount',
  'original_minor_digits',
  'fx_rate_snapshot',
  'billed_krw_amount',
] as const;

/**
 * 외화 지출. FX_COLUMNS 순서의 값을 돌려준다. 원화면 모두 null.
 * 원화 금액은 서버가 고쳐 쓰지 않는다. 청구액 또는 환산값과 amount_krw 가 다르면 거부한다.
 */
function parseFx(value: unknown, amountKrw: number): (string | number | null)[] {
  if (value == null) return FX_COLUMNS.map(() => null);
  const fx = asFields(value, 'fx', [
    'currency',
    'original_amount',
    'fx_rate_snapshot',
    'billed_krw_amount',
  ]);
  const currency = asOneOf(fx.currency, 'fx.currency', CURRENCIES);
  const minorDigits = FX_MINOR_DIGITS[currency];
  const original = asSignedAmount(fx.original_amount, 'fx.original_amount');
  const rate = asInteger(fx.fx_rate_snapshot, 'fx.fx_rate_snapshot', 1, MAX_FX_RATE_SCALED);
  const billed =
    fx.billed_krw_amount == null
      ? null
      : asSignedAmount(fx.billed_krw_amount, 'fx.billed_krw_amount');
  const expected =
    billed ??
    Math.sign(original) *
      callEngine(() =>
        convertToKrw({
          amountMinor: Math.abs(original),
          minorDigits,
          fxRate: formatFxRate(rate),
        }),
      );
  if (expected !== amountKrw || Math.sign(original) !== Math.sign(amountKrw)) {
    throw badRequest('외화 환산 금액이 amount_krw 와 다릅니다.', 'FX_AMOUNT_MISMATCH');
  }
  return [currency, original, minorDigits, rate, billed];
}

/** 규칙 위반은 엔진이 낸 코드를 그대로 400 으로 돌려준다. */
function callEngine<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof CalcError)
      throw badRequest('금액이나 분담이 올바르지 않습니다.', error.code);
    throw error;
  }
}

/** expense_shares 한 행. */
interface ShareValue extends Share {
  readonly weight: number | null;
  readonly deducted: number;
}

/** 금액·분담·외화·복수 결제자는 서로 맞물리므로 한 묶음으로 읽고 저장한다. */
interface Money {
  readonly amountKrw: number;
  readonly splitType: Split['method'];
  readonly fx: readonly (string | number | null)[];
  readonly shares: readonly ShareValue[];
  /** 한 명이 냈으면 비어 있다. */
  readonly payers: readonly Payer[];
}

const payersWithPool = (status: 400 | 409): HttpError =>
  new HttpError(status, 'PAYERS_WITH_POOL', '회비에서 낸 지출은 여러 명이 나눠 결제할 수 없어요.');

/**
 * 복수 결제자. 빼거나 null 이면 한 명이 낸 지출이다. payer_id 는 첫 번째 결제자여야 한다.
 * 이미 회비 지출인지는 커밋 시점에 본다(payersNotFromPool).
 */
function parsePayers(fields: Fields, amountKrw: number, isForeign: boolean): readonly Payer[] {
  if (fields.payers == null) return [];
  const payerId = asToken(fields.payer_id, 'payer_id');
  const payers = parseAmounts(fields.payers, 'payers');
  callEngine(() => resolvePayers(amountKrw, payerId, payers));
  if (payers[0]?.memberId !== payerId) {
    throw badRequest('payer_id 는 payers 의 첫 번째 사람이어야 합니다.', 'PAYER_NOT_FIRST');
  }
  if (isForeign) {
    throw badRequest('외화 지출은 여러 명이 나눠 결제할 수 없어요.', 'PAYERS_WITH_FX');
  }
  if (fields.paid_from_pool === true) throw payersWithPool(400);
  return payers;
}

function parseMoney(fields: Fields): Money {
  const amountKrw = asSignedAmount(fields.amount_krw, 'amount_krw');
  const split = parseSplit(fields.split);
  const weights = new Map(
    split.method === 'weight' ? split.weights.map((item) => [item.memberId, item.weight]) : [],
  );
  const deductions = new Map(
    split.method === 'exact'
      ? []
      : split.deductions?.map((item) => [item.memberId, item.amountKrw]),
  );
  const fx = parseFx(fields.fx, amountKrw);
  return {
    amountKrw,
    splitType: split.method,
    fx,
    payers: parsePayers(fields, amountKrw, fx[0] !== null),
    shares: callEngine(() => splitExpense(amountKrw, split)).map((share) => ({
      ...share,
      weight: weights.get(share.memberId) ?? null,
      deducted: deductions.get(share.memberId) ?? 0,
    })),
  };
}

function insertShares(
  { db, room }: WriteContext,
  expenseId: string,
  shares: readonly ShareValue[],
): D1PreparedStatement {
  // 바인드 변수 100개 제한과 문장 수를 피하려고 배열 하나로 넘긴다.
  return db
    .prepare(
      `INSERT INTO expense_shares (room_id, expense_id, member_id, amount_krw, weight,
         deducted_amount)
       SELECT ?, ?, value ->> 'memberId', value ->> 'amountKrw', value ->> 'weight',
              value ->> 'deducted'
       FROM json_each(?)`,
    )
    .bind(room.room_id, expenseId, JSON.stringify(shares));
}

const insertPayers = (
  { db, room }: WriteContext,
  expenseId: string,
  payers: readonly Payer[],
): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO expense_payers (room_id, expense_id, member_id, amount_krw)
       SELECT ?, ?, value ->> 'memberId', value ->> 'amountKrw' FROM json_each(?)`,
    )
    .bind(room.room_id, expenseId, JSON.stringify(payers));

const poolPayerNotHost = (): HttpError =>
  new HttpError(409, 'POOL_PAYER_NOT_HOST', '회비에서 낸 지출의 결제자는 총무여야 해요.');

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
         OR EXISTS (SELECT 1 FROM expense_payers p
                    WHERE p.room_id = r.room_id AND p.expense_id = ? AND p.member_id = m.member_id)
         OR EXISTS (SELECT 1 FROM expenses e
                    WHERE e.expense_id = ? AND e.room_id = r.room_id AND e.payer_id = m.member_id)`;
  return {
    sql: `(SELECT COUNT(*) FROM members m
           WHERE m.room_id = r.room_id AND m.member_id IN (SELECT value FROM json_each(?))
             AND (m.deleted_at IS NULL ${alreadyIn})) = ?`,
    params: [
      JSON.stringify(unique),
      ...(expenseId === undefined ? [] : [expenseId, expenseId, expenseId]),
      unique.length,
    ],
    error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자가 있어요.'),
  };
}

/** permission 은 버전보다 먼저 본다. 권한이 없으면 최신 버전을 다시 받아도 고칠 수 없다. */
function expenseAt(
  expenseId: string,
  version: number,
  permission: readonly Condition[],
): Condition[] {
  return [
    {
      sql: 'EXISTS (SELECT 1 FROM expenses e WHERE e.expense_id = ? AND e.room_id = r.room_id)',
      params: [expenseId],
      error: new HttpError(404, 'EXPENSE_NOT_FOUND', '지출이 없습니다.'),
    },
    ...permission,
    {
      sql: `EXISTS (SELECT 1 FROM expenses e
                    WHERE e.expense_id = ? AND e.room_id = r.room_id AND e.version = ?)`,
      params: [expenseId, version],
      error: versionConflict(),
    },
  ];
}

/**
 * 고친 뒤에도 회비 지출의 결제자는 총무여야 한다. null 은 바꾸지 않는 값이다.
 * 총무를 넘기기 전에 옛 총무가 회비로 낸 지출은 그대로 고칠 수 있다.
 */
function poolPayerAfter(
  expenseId: string,
  payerId: string | null,
  fromPool: 0 | 1 | null,
): Condition {
  return {
    sql: `EXISTS (SELECT 1 FROM expenses e WHERE e.expense_id = ? AND e.room_id = r.room_id AND (
            COALESCE(?, e.paid_from_pool) = 0
            OR COALESCE(?, e.payer_id) = r.host_member_id
            OR (e.paid_from_pool = 1 AND COALESCE(?, e.payer_id) = e.payer_id)))`,
    params: [expenseId, fromPool, payerId, payerId],
    error: poolPayerNotHost(),
  };
}

/**
 * 고친 뒤에도 회비 지출은 결제자가 한 명이어야 한다. paid_from_pool 과 payers 중 하나만 보내도
 * 저장된 다른 쪽과 부딪치지 않게 커밋 시점의 값으로 본다. payers 가 null 이면 바꾸지 않는다.
 */
function payersNotFromPool(
  expenseId: string,
  payers: readonly Payer[] | null,
  fromPool: 0 | 1 | null,
): Condition {
  const several =
    payers === null
      ? `EXISTS (SELECT 1 FROM expense_payers p
                 WHERE p.room_id = r.room_id AND p.expense_id = e.expense_id)`
      : payers.length > 0
        ? '1'
        : '0';
  return {
    sql: `EXISTS (SELECT 1 FROM expenses e WHERE e.expense_id = ? AND e.room_id = r.room_id
            AND (COALESCE(?, e.paid_from_pool) = 0 OR NOT ${several}))`,
    params: [expenseId, fromPool],
    error: payersWithPool(409),
  };
}

const OLD_SHARE_COUNT =
  '(SELECT COUNT(*) FROM expense_shares s WHERE s.room_id = rooms.room_id AND s.expense_id = ?)';
const OLD_PAYER_COUNT =
  '(SELECT COUNT(*) FROM expense_payers p WHERE p.room_id = rooms.room_id AND p.expense_id = ?)';

/**
 * 저장할 approval_status. 방 설정을 커밋 시점의 값으로 읽어, 총무가 설정을 켜는 순간과 겹쳐도 어긋나지 않는다.
 * 초대키로 적거나 고친 지출은 설정이 켜져 있으면 승인 대기가 된다. 승인받은 지출을 고쳐 승인을 피할 수 없다.
 * keep 은 바꾸지 않을 때의 값이다.
 */
const approvalSql = (isHost: boolean, keep: string): string =>
  isHost
    ? keep
    : `(SELECT CASE WHEN r.require_expense_approval = 1 THEN 'pending' ELSE ${keep} END
        FROM rooms r WHERE r.room_id = ?)`;

/** 고친 뒤의 approval_status. approvalSql 과 같은 규칙을 guard 안의 `rooms r`, `expenses e` 로 적는다. */
const statusAfter = (isHost: boolean, approve: boolean): string =>
  approve
    ? "'approved'"
    : isHost
      ? 'e.approval_status'
      : "(CASE WHEN r.require_expense_approval = 1 THEN 'pending' ELSE e.approval_status END)";

/**
 * 승인 방에서 참여자는 자기가 올린 승인 대기 지출만 고치거나 지울 수 있다. 승인된 지출이나 다른 사람의
 * 지출을 정산에서 빼낼 수 없다. 방 설정과 승인 여부는 커밋 시점의 값으로 본다.
 */
async function editable({ credential, headers }: WriteContext, id: string): Promise<Condition[]> {
  if (isHostCredential(credential)) return [];
  return [
    {
      sql: `r.require_expense_approval = 0 OR EXISTS (
              SELECT 1 FROM expenses e WHERE e.expense_id = ? AND e.room_id = r.room_id
                AND e.approval_status = 'pending' AND e.author_key_hash = ?)`,
      params: [id, await authorHash({ headers })],
      error: new HttpError(
        403,
        'EXPENSE_NOT_EDITABLE',
        '내가 올린 승인 대기 지출만 고치거나 지울 수 있어요. 총무에게 부탁해 주세요.',
      ),
    },
  ];
}

export async function createExpense(context: WriteContext, body: unknown): Promise<Response> {
  const { db, now, room } = context;
  const fields = asFields(body, '본문', [
    'expense_id',
    'payer_id',
    'payers',
    'amount_krw',
    'split',
    'fx',
    'paid_from_pool',
    'expense_date',
    'title',
    'round_label',
    'memo',
  ]);
  const expenseId = asToken(fields.expense_id, 'expense_id');
  const payerId = asToken(fields.payer_id, 'payer_id');
  const { amountKrw, splitType, fx, shares, payers } = parseMoney(fields);
  const fromPool = asBoolean(fields.paid_from_pool ?? false, 'paid_from_pool');
  const expenseDate = asDate(fields.expense_date, 'expense_date');
  const texts = TEXT_FIELDS.map(([name, max]) => optionalText(fields[name], name, max));
  if (shares.length > MAX_ACTIVE_MEMBERS) throw badRequest('분담자가 너무 많습니다.');
  const isHost = isHostCredential(context.credential);
  const author = await authorHash(context);

  return commitWrite(context, {
    action: 'expense.create',
    entityId: expenseId,
    baseVersion: 0,
    conditions: [
      unlocked,
      membersUsable([payerId, ...[...payers, ...shares].map((item) => item.memberId)]),
      ...(fromPool
        ? [{ sql: 'r.host_member_id = ?', params: [payerId], error: poolPayerNotHost() }]
        : []),
      {
        sql: '(SELECT COUNT(*) FROM expenses e WHERE e.room_id = r.room_id) < ?',
        params: [MAX_EXPENSES],
        error: new HttpError(409, 'EXPENSE_LIMIT', `지출은 ${MAX_EXPENSES}건까지입니다.`),
      },
    ],
    room: { set: 'share_row_count = share_row_count + ?', params: [shares.length + payers.length] },
    // 승인 대기로 저장됐는지는 보내기 직전에 확인한다(push.ts).
    notify: isHost ? undefined : 'expense',
    statements: [
      db
        .prepare(
          `INSERT INTO expenses (expense_id, room_id, payer_id, amount_krw, split_type,
             paid_from_pool, ${FX_COLUMNS.join(', ')}, expense_date, title, round_label, memo,
             created_at, updated_at, author_key_hash, approval_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             ${approvalSql(isHost, "'approved'")})`,
        )
        .bind(
          expenseId,
          room.room_id,
          payerId,
          amountKrw,
          splitType,
          fromPool ? 1 : 0,
          ...fx,
          expenseDate,
          ...texts,
          now,
          now,
          author,
          ...(isHost ? [] : [room.room_id]),
        ),
      insertShares(context, expenseId, shares),
      ...(payers.length > 0 ? [insertPayers(context, expenseId, payers)] : []),
    ],
  });
}

/**
 * 지출 수정. 금액이 바뀌면 분담도 바뀌므로 amount_krw 와 split 은 함께 보내야 한다.
 * fx 와 payers 도 같은 묶음이다. amount_krw 를 보내면서 fx 를 빼면 원화 지출이, payers 를 빼면 한 명이 낸
 * 지출이 된다. payer_id 만 바꿔도 그 사람이 전액을 낸 지출이 된다.
 * approval_status: 'approved' 는 승인 대기 지출의 승인이며 방장키가 필요하다. 거절은 삭제다.
 */
export async function patchExpense(
  context: WriteContext,
  body: unknown,
  expenseId: string,
): Promise<Response> {
  const { db, now, headers } = context;
  const fields = asFields(body, '본문', [
    'payer_id',
    'payers',
    'amount_krw',
    'split',
    'fx',
    'paid_from_pool',
    'expense_date',
    'title',
    'round_label',
    'memo',
    'approval_status',
  ]);
  if (Object.keys(fields).length === 0) throw badRequest('수정할 필드가 없습니다.');
  if ('amount_krw' in fields !== 'split' in fields) {
    throw badRequest('amount_krw 와 split 은 함께 보내야 합니다.');
  }
  if ('fx' in fields && !('split' in fields)) {
    throw badRequest('fx 는 amount_krw, split 과 함께 보내야 합니다.');
  }
  if ('payers' in fields && !('split' in fields)) {
    throw badRequest('payers 는 payer_id, amount_krw, split 과 함께 보내야 합니다.');
  }
  const isHost = isHostCredential(context.credential);
  const approve = 'approval_status' in fields;
  if (approve) {
    asOneOf(fields.approval_status, 'approval_status', ['approved']);
    if (!isHost) throw hostKeyRequired();
  }
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);

  const sets = ['version = version + 1', 'updated_at = ?'];
  const params: unknown[] = [now];
  if (approve) sets.push("approval_status = 'approved'");
  else if (!isHost) {
    sets.push(`approval_status = ${approvalSql(isHost, 'approval_status')}`);
    params.push(context.room.room_id);
  }
  const memberIds: string[] = [];
  let shares: readonly ShareValue[] | null = null;
  /** null 이면 결제자를 바꾸지 않는다. 빈 배열이면 한 명이 낸 지출이 된다. */
  let payers: readonly Payer[] | null = null;
  let payerId: string | null = null;
  let amountKrw: number | null = null;
  let fromPool: 0 | 1 | null = null;
  if ('payer_id' in fields) {
    payerId = asToken(fields.payer_id, 'payer_id');
    sets.push('payer_id = ?');
    params.push(payerId);
    memberIds.push(payerId);
    payers = [];
  }
  if ('paid_from_pool' in fields) {
    fromPool = asBoolean(fields.paid_from_pool, 'paid_from_pool') ? 1 : 0;
    sets.push('paid_from_pool = ?');
    params.push(fromPool);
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
    const money = parseMoney(fields);
    shares = money.shares;
    amountKrw = money.amountKrw;
    payers = money.payers;
    sets.push('amount_krw = ?', 'split_type = ?', ...FX_COLUMNS.map((name) => `${name} = ?`));
    params.push(money.amountKrw, money.splitType, ...money.fx);
    memberIds.push(...[...payers, ...shares].map((item) => item.memberId));
  }

  return commitWrite(context, {
    action: approve ? 'expense.approve' : 'expense.update',
    entityId: expenseId,
    baseVersion,
    conditions: [
      ...expenseAt(expenseId, baseVersion, await editable(context, expenseId)),
      unlocked,
      ...(memberIds.length > 0 ? [membersUsable(memberIds, expenseId)] : []),
      ...(payers?.length || fromPool !== null
        ? [payersNotFromPool(expenseId, payers, fromPool)]
        : []),
      ...(payerId !== null || fromPool !== null
        ? [poolPayerAfter(expenseId, payerId, fromPool)]
        : []),
      ...(payers || approve
        ? [
            deletedStaySettled(
              expenseRemoved(expenseId),
              expenseAfter(expenseId, statusAfter(isHost, approve), {
                payerId,
                amountKrw,
                payers,
                shares,
              }),
            ),
          ]
        : []),
    ],
    // 기존 분담·결제자 행을 지우기 전에 실행되므로 옛 행 수를 DB 에서 직접 뺀다.
    ...(payers && {
      room: {
        set: `share_row_count = share_row_count - ${OLD_PAYER_COUNT}
              ${shares ? `- ${OLD_SHARE_COUNT}` : ''} + ?`,
        params: [expenseId, ...(shares ? [expenseId] : []), payers.length + (shares?.length ?? 0)],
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
      ...(payers
        ? [
            db
              .prepare('DELETE FROM expense_payers WHERE room_id = ? AND expense_id = ?')
              .bind(context.room.room_id, expenseId),
          ]
        : []),
      ...(payers?.length ? [insertPayers(context, expenseId, payers)] : []),
    ],
  });
}

export async function deleteExpense(context: WriteContext, expenseId: string): Promise<Response> {
  const { db, room, headers } = context;
  const baseVersion = readCounter(headers, BASE_VERSION_HEADER);
  return commitWrite(context, {
    action: 'expense.delete',
    entityId: expenseId,
    baseVersion,
    conditions: [
      ...expenseAt(expenseId, baseVersion, await editable(context, expenseId)),
      unlocked,
      deletedStaySettled(expenseRemoved(expenseId)),
    ],
    room: {
      set: `share_row_count = share_row_count - ${OLD_SHARE_COUNT} - ${OLD_PAYER_COUNT}`,
      params: [expenseId, expenseId],
    },
    statements: [
      // 분담·결제자 행은 ON DELETE CASCADE 로 함께 지워진다.
      db
        .prepare('DELETE FROM expenses WHERE room_id = ? AND expense_id = ?')
        .bind(room.room_id, expenseId),
    ],
  });
}
