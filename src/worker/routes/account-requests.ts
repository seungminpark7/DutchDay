/** 참여자의 계좌 등록·변경 요청과 총무의 승인. 설계는 docs/BACKEND_0C.md §13. */
import type { AccountRequestDetail, AccountRequestView } from '../../lib/api-types';
import { AUTHOR_KEY_HEADER, authorHash, isHostCredential } from '../auth';
import type { Credential, ReadInput } from '../auth';
import { badRequest, HttpError, json } from '../http';
import { ACCOUNT_REQUEST_LIMITS } from '../limits';
import type { RoomState } from '../state';
import { asBank, asFields, asInteger, asKakaoPayLink, asToken, maskBankAccount } from '../validate';
import { commitWrite, versionConflict } from '../write';
import type { Condition, WriteContext } from '../write';

/** 요청은 고칠 수 없으므로 처리하는 쪽의 기준 버전은 늘 1 이다. 동시에 처리하면 하나만 성공한다. */
const REQUEST_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

// ─── 조회 ───────────────────────────────────────────────────

/** 방 조회에 담는 요약. 총무에게는 모두, 참여자에게는 자기 기기에서 보낸 것만 보인다. */
export function toAccountRequestViews(
  { accountRequests }: RoomState,
  credential: Credential,
  author: string | null,
): AccountRequestView[] {
  return accountRequests
    .map((request) => ({ request, isMine: request.author_key_hash === author }))
    .filter(({ isMine }) => isMine || isHostCredential(credential))
    .map(({ request, isMine }) => ({
      request_id: request.request_id,
      member_id: request.member_id,
      bank_name: request.bank_name,
      account_no_masked: request.account_no === null ? null : maskBankAccount(request.account_no),
      account_holder: request.account_holder,
      has_kakaopay: request.kakaopay_link !== null,
      is_mine: isMine,
      created_at: request.created_at,
    }));
}

/** 총무 전용. 승인하기 전에 견줘 볼 요청과 지금 계좌의 원문을 돌려준다. */
export function getAccountRequests({ state }: ReadInput): Response {
  const { room, members, accountRequests } = state;
  const byId = new Map(members.map((member) => [member.member_id, member]));
  const requests = accountRequests.flatMap((request): AccountRequestDetail[] => {
    const member = byId.get(request.member_id);
    if (!member) return [];
    return [
      {
        request_id: request.request_id,
        member_id: request.member_id,
        member_version: member.version,
        bank_name: request.bank_name,
        account_no: request.account_no,
        account_holder: request.account_holder,
        kakaopay_link: request.kakaopay_link,
        created_at: request.created_at,
        current: {
          bank_name: member.bank_name,
          account_no: member.account_no,
          account_holder: member.account_holder,
          kakaopay_link: member.kakaopay_link,
        },
      },
    ];
  });
  return json({ room_id: room.room_id, revision: room.revision, requests }, 200, {
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
  });
}

// ─── 요청 ───────────────────────────────────────────────────

const hostAccountRefused = (): HttpError =>
  new HttpError(409, 'ACCOUNT_REQUEST_HOST_MEMBER', '총무의 계좌는 총무만 바꿀 수 있어요.');

/** 계좌 요청 보내기. 정산 결과를 바꾸지 않으므로 확정된 방에서도 받는다. */
export async function createAccountRequest(
  context: WriteContext,
  body: unknown,
): Promise<Response> {
  const { db, now, room } = context;
  const fields = asFields(body, '본문', ['request_id', 'member_id', 'bank', 'kakaopay_link']);
  const requestId = asToken(fields.request_id, 'request_id');
  const memberId = asToken(fields.member_id, 'member_id');
  if (fields.bank === null || fields.kakaopay_link === null) {
    throw badRequest('계좌나 카카오페이 링크를 지우는 요청은 받지 않습니다.');
  }
  const bank = 'bank' in fields ? asBank(fields.bank, { listed: true }) : null;
  const link = 'kakaopay_link' in fields ? asKakaoPayLink(fields.kakaopay_link) : null;
  if (bank === null && link === null) {
    throw badRequest('계좌와 카카오페이 링크 중 하나는 있어야 합니다.');
  }
  // 이 키가 없으면 취소할 수 있는 기기가 없는 요청이 된다.
  const author = await authorHash(context);
  if (author === null) {
    throw badRequest(`${AUTHOR_KEY_HEADER} 헤더가 필요합니다.`, 'AUTHOR_KEY_REQUIRED');
  }

  const { member: perMember, room: perRoom, day: perDay } = ACCOUNT_REQUEST_LIMITS;
  const waiting = `SELECT COUNT(*) FROM member_account_requests q WHERE q.room_id = r.room_id`;
  const conditions: Condition[] = [
    {
      sql: `EXISTS (SELECT 1 FROM members m
                    WHERE m.room_id = r.room_id AND m.member_id = ? AND m.deleted_at IS NULL)`,
      params: [memberId],
      error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자예요.'),
    },
    {
      sql: 'r.host_member_id <> ?',
      params: [memberId],
      error: hostAccountRefused(),
    },
    // 아래의 UNIQUE 와 같은 규칙이다. 먼저 검사해 '이미 사용한 ID'로 잘못 알리지 않게 한다.
    {
      sql: `NOT EXISTS (SELECT 1 FROM member_account_requests q
                        WHERE q.member_id = ? AND q.author_key_hash = ?)`,
      params: [memberId, author],
      error: new HttpError(
        409,
        'ACCOUNT_REQUEST_EXISTS',
        '이미 보낸 요청이 승인을 기다리고 있어요. 취소한 뒤 다시 보내 주세요.',
      ),
    },
    {
      sql: `(${waiting} AND q.member_id = ?) < ? AND (${waiting}) < ?`,
      params: [memberId, perMember, perRoom],
      error: new HttpError(
        409,
        'ACCOUNT_REQUEST_LIMIT',
        '승인을 기다리는 계좌 요청이 너무 많아요. 총무에게 먼저 처리해 달라고 해 주세요.',
      ),
    },
    {
      sql: `(SELECT COUNT(*) FROM audit_logs a
             WHERE a.room_id = r.room_id AND a.action = 'account_request.create'
               AND a.actor = 'invite' AND a.created_at > ?) < ?`,
      params: [now - DAY_MS, perDay],
      error: new HttpError(
        429,
        'ACCOUNT_REQUEST_DAILY_LIMIT',
        '이 방에서 하루에 보낼 수 있는 계좌 요청을 모두 썼어요. 내일 다시 하거나 총무에게 직접 알려 주세요.',
      ),
    },
  ];
  return commitWrite(context, {
    action: 'account_request.create',
    entityId: requestId,
    baseVersion: 0,
    conditions,
    notify: isHostCredential(context.credential) ? undefined : 'account_request',
    statements: [
      db
        .prepare(
          `INSERT INTO member_account_requests (request_id, room_id, member_id, bank_name,
             account_no, account_holder, kakaopay_link, author_key_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          requestId,
          room.room_id,
          memberId,
          bank?.bank_name ?? null,
          bank?.account_no ?? null,
          bank?.account_holder ?? null,
          link,
          author,
          now,
        ),
    ],
  });
}

// ─── 승인·거절·취소 ─────────────────────────────────────────

const REQUEST = `SELECT 1 FROM member_account_requests q
  JOIN members m ON m.room_id = q.room_id AND m.member_id = q.member_id
  WHERE q.room_id = r.room_id AND q.request_id = ?`;

const stillWaiting = (requestId: string): Condition => ({
  sql: `EXISTS (${REQUEST})`,
  params: [requestId],
  error: new HttpError(
    409,
    'ACCOUNT_REQUEST_CHANGED',
    '이미 처리됐거나 취소된 계좌 요청이에요. 최신 내용을 확인해 주세요.',
  ),
});

/**
 * 승인. 본문으로는 총무가 원문을 볼 때의 멤버 버전만 받는다. 계좌는 저장된 요청 행에서 바로 복사하므로
 * 총무가 본 것과 다른 계좌가 들어갈 수 없다(요청 행은 바뀌지 않고, 쓴 request_id 는 다시 쓸 수 없다).
 */
export async function approveAccountRequest(
  context: WriteContext,
  body: unknown,
  requestId: string,
): Promise<Response> {
  const { db, now, room } = context;
  const fields = asFields(body, '본문', ['member_version']);
  const memberVersion = asInteger(
    fields.member_version,
    'member_version',
    1,
    Number.MAX_SAFE_INTEGER,
  );
  return commitWrite(context, {
    action: 'account_request.approve',
    entityId: requestId,
    baseVersion: REQUEST_VERSION,
    conditions: [
      stillWaiting(requestId),
      {
        sql: `EXISTS (${REQUEST} AND m.deleted_at IS NULL)`,
        params: [requestId],
        error: new HttpError(404, 'MEMBER_NOT_FOUND', '방에 없는 참여자예요.'),
      },
      // 위임할 때 새 총무의 요청을 지우지만, 남아 있더라도 총무의 계좌로 복사하지 않는다.
      {
        sql: `EXISTS (${REQUEST} AND r.host_member_id <> m.member_id)`,
        params: [requestId],
        error: hostAccountRefused(),
      },
      {
        sql: `EXISTS (${REQUEST} AND m.version = ?)`,
        params: [requestId, memberVersion],
        error: versionConflict(),
      },
    ],
    statements: [
      db
        .prepare(
          // 요청에 없는 쪽(NULL)은 그대로 두고, 변경 시각은 값이 실제로 바뀐 쪽만 고친다.
          `UPDATE members SET version = members.version + 1,
             account_updated_at = CASE
               WHEN q.account_no IS NOT NULL
                 AND (q.bank_name IS NOT members.bank_name
                   OR q.account_no IS NOT members.account_no
                   OR q.account_holder IS NOT members.account_holder)
               THEN ?1 ELSE members.account_updated_at END,
             kakaopay_updated_at = CASE
               WHEN q.kakaopay_link IS NOT NULL AND q.kakaopay_link IS NOT members.kakaopay_link
               THEN ?1 ELSE members.kakaopay_updated_at END,
             bank_name = COALESCE(q.bank_name, members.bank_name),
             account_no = COALESCE(q.account_no, members.account_no),
             account_holder = COALESCE(q.account_holder, members.account_holder),
             kakaopay_link = COALESCE(q.kakaopay_link, members.kakaopay_link)
           FROM member_account_requests AS q
           WHERE q.room_id = ?2 AND q.request_id = ?3
             AND members.room_id = q.room_id AND members.member_id = q.member_id`,
        )
        .bind(now, room.room_id, requestId),
      // 승인한 요청과 그 멤버의 나머지 요청. 남은 요청은 옛 계좌를 보고 보낸 것이다.
      db
        .prepare(
          `DELETE FROM member_account_requests WHERE room_id = ?1 AND member_id =
             (SELECT member_id FROM member_account_requests WHERE room_id = ?1 AND request_id = ?2)`,
        )
        .bind(room.room_id, requestId),
    ],
  });
}

/** 총무의 거절 또는 요청한 기기의 취소. 행을 바로 지운다. */
export async function removeAccountRequest(
  context: WriteContext,
  requestId: string,
): Promise<Response> {
  const { db, room, credential } = context;
  const isHost = isHostCredential(credential);
  return commitWrite(context, {
    action: isHost ? 'account_request.reject' : 'account_request.cancel',
    entityId: requestId,
    baseVersion: REQUEST_VERSION,
    conditions: [
      stillWaiting(requestId),
      ...(isHost
        ? []
        : [
            {
              sql: `EXISTS (${REQUEST} AND q.author_key_hash = ?)`,
              params: [requestId, await authorHash(context)],
              error: new HttpError(
                403,
                'ACCOUNT_REQUEST_NOT_MINE',
                '요청을 보낸 기기에서만 취소할 수 있어요. 총무에게 거절을 부탁해 주세요.',
              ),
            },
          ]),
    ],
    statements: [
      db
        .prepare('DELETE FROM member_account_requests WHERE room_id = ? AND request_id = ?')
        .bind(room.room_id, requestId),
    ],
  });
}
