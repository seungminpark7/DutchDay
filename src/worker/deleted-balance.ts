import { HttpError } from './http';
import type { Condition } from './write';

/**
 * 삭제한 참여자의 순잔액을 0 으로 지키는 조건.
 *
 * 삭제는 순잔액이 0 일 때만 되지만(removeMember), 그 뒤에 송금을 취소하거나 지출을 고치면 되살아날 수 있다.
 * 삭제할 때 계좌를 지웠고 새 지출에도 넣을 수 없어 정산할 방법이 없으므로 그런 변경을 받지 않는다.
 * 커밋 시점의 값으로 보므로 삭제와 겹쳐 들어온 변경도 걸러진다.
 */

/** (member_id, amount) 행을 내는 SELECT. amount 는 순잔액에 더할 금액이다. `rooms r` 를 참조한다. */
export interface NetRows {
  readonly sql: string;
  readonly params: readonly unknown[];
}

/** 결제액(+). filter 는 `expenses e` 에 대한 조건이다. */
const paidRows = (filter: string): string => `
  SELECT e.payer_id AS member_id, e.amount_krw AS amount FROM expenses e
  WHERE e.room_id = r.room_id AND ${filter} AND NOT EXISTS (
    SELECT 1 FROM expense_payers p WHERE p.room_id = e.room_id AND p.expense_id = e.expense_id)
  UNION ALL
  SELECT p.member_id, p.amount_krw FROM expenses e
  JOIN expense_payers p ON p.room_id = e.room_id AND p.expense_id = e.expense_id
  WHERE e.room_id = r.room_id AND ${filter}`;

/** 분담액(-). */
const shareRows = (filter: string): string => `
  SELECT s.member_id AS member_id, -s.amount_krw AS amount FROM expenses e
  JOIN expense_shares s ON s.room_id = e.room_id AND s.expense_id = e.expense_id
  WHERE e.room_id = r.room_id AND ${filter}`;

const APPROVED = "e.approval_status = 'approved'";

/** 지금의 순잔액. 엔진에 넘기는 것과 같은 지출과 이체만 센다(settlement.ts 의 calculateLive). */
const LEDGER = `${paidRows(APPROVED)} UNION ALL ${shareRows(APPROVED)}
  UNION ALL SELECT t.from_member_id, t.amount_krw FROM transfers t
    WHERE t.room_id = r.room_id AND t.status = 'confirmed'
  UNION ALL SELECT t.to_member_id, -t.amount_krw FROM transfers t
    WHERE t.room_id = r.room_id AND t.status = 'confirmed'`;

const DELETED =
  'SELECT d.member_id FROM members d WHERE d.room_id = r.room_id AND d.deleted_at IS NOT NULL';

/**
 * 변경 뒤에 삭제한 참여자의 순잔액이 0 에서 멀어지면 거부한다.
 * 이 조건이 생기기 전에 이미 잔액이 남은 방은, 0 에 가까워지는 변경으로 정리할 수 있게 둔다.
 */
export const deletedStaySettled = (...changes: readonly NetRows[]): Condition => ({
  sql: `NOT EXISTS (${DELETED}) OR NOT EXISTS (
    SELECT 1 FROM (
      SELECT member_id, amount AS now, 0 AS change FROM (${LEDGER})
      ${changes.map(({ sql }) => `UNION ALL SELECT member_id, 0, amount FROM (${sql})`).join(' ')}
    )
    WHERE member_id IN (${DELETED})
    GROUP BY member_id
    HAVING ABS(SUM(now) + SUM(change)) > ABS(SUM(now)))`,
  params: changes.flatMap((change) => change.params),
  error: new HttpError(
    409,
    'DELETED_MEMBER_BALANCE_NONZERO',
    '이미 삭제된 참여자의 잔액이 생겨 바꿀 수 없어요.',
  ),
});

/** 새 송금. 확인 대기도 확인됐을 때의 금액으로 본다. 확인할 수 없는 기록을 만들지 않기 위해서다. */
export const transferAdded = (fromId: string, toId: string, amountKrw: number): NetRows => ({
  sql: 'SELECT ? AS member_id, ? AS amount UNION ALL SELECT ?, ?',
  params: [fromId, amountKrw, toId, -amountKrw],
});

/** 기록된 송금의 확인 또는 취소. 확인 대기의 취소는 순잔액을 바꾸지 않으므로 행이 없다. */
export function transferChanged(transferId: string, status: 'confirmed' | 'cancelled'): NetRows {
  const [from, sent, received] =
    status === 'confirmed' ? ['pending', '', '-'] : ['confirmed', '-', ''];
  const where = `t.transfer_id = ? AND t.room_id = r.room_id AND t.status = '${from}'`;
  return {
    sql: `SELECT t.from_member_id AS member_id, ${sent}t.amount_krw AS amount
            FROM transfers t WHERE ${where}
          UNION ALL SELECT t.to_member_id, ${received}t.amount_krw FROM transfers t WHERE ${where}`,
    params: [transferId, transferId],
  };
}

/** 지금 정산에 들어 있는 지출을 뺀다. 삭제할 때와, 고치기 전의 값을 덜어 낼 때 쓴다. */
export function expenseRemoved(expenseId: string): NetRows {
  const filter = `e.expense_id = ? AND ${APPROVED}`;
  return {
    sql: `SELECT member_id, -amount AS amount
          FROM (${paidRows(filter)} UNION ALL ${shareRows(filter)})`,
    params: [expenseId, expenseId, expenseId],
  };
}

interface Amount {
  readonly memberId: string;
  readonly amountKrw: number;
}

/**
 * 고친 뒤의 지출. null 은 저장된 값을 그대로 쓴다는 뜻이다.
 * status 는 고친 뒤의 approval_status 를 내는 식이며 `rooms r` 와 `expenses e` 를 참조한다.
 */
export function expenseAfter(
  expenseId: string,
  status: string,
  after: {
    readonly payerId: string | null;
    readonly amountKrw: number | null;
    /** 빈 배열이면 한 명이 전액을 낸다. */
    readonly payers: readonly Amount[] | null;
    readonly shares: readonly Amount[] | null;
  },
): NetRows {
  const filter = `e.expense_id = ? AND ${status} = 'approved'`;
  const given = (sign: '' | '-', rows: readonly Amount[]): NetRows => ({
    sql: `SELECT j.value ->> 'memberId' AS member_id, ${sign}(j.value ->> 'amountKrw') AS amount
          FROM expenses e, json_each(?) j WHERE e.room_id = r.room_id AND ${filter}`,
    params: [JSON.stringify(rows), expenseId],
  });
  const paid: NetRows =
    after.payers === null
      ? { sql: paidRows(filter), params: [expenseId, expenseId] }
      : after.payers.length > 0
        ? given('', after.payers)
        : {
            sql: `SELECT COALESCE(?, e.payer_id) AS member_id, COALESCE(?, e.amount_krw) AS amount
                  FROM expenses e WHERE e.room_id = r.room_id AND ${filter}`,
            params: [after.payerId, after.amountKrw, expenseId],
          };
  const shared: NetRows =
    after.shares === null
      ? { sql: shareRows(filter), params: [expenseId] }
      : given('-', after.shares);
  return {
    sql: `${paid.sql} UNION ALL ${shared.sql}`,
    params: [...paid.params, ...shared.params],
  };
}
