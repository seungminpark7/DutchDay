import { authenticate, authorHash } from './auth';
import type { Need, ReadInput } from './auth';
import { clientOf } from './client';
import { limit } from './env';
import type { Env } from './env';
import { errorCode, errorResponse, HttpError, parseJson, rateLimited, readBody } from './http';
import { MIN_CLIENT_VERSION } from './limits';
import { purgeExpired, recordPurgeFailure } from './purge';
import { sendPush, vapidOf } from './push';
import type { RoomRow, WriteOpRow } from './rows';
import {
  approveAccountRequest,
  createAccountRequest,
  getAccountRequests,
  removeAccountRequest,
} from './routes/account-requests';
import { createExpense, deleteExpense, patchExpense } from './routes/expenses';
import { lockRoom, unlockRoom } from './routes/lock';
import { addMember, patchMember, removeMember } from './routes/members';
import { handleAccount } from './routes/account';
import { deletePushSubscription, putPushSubscription } from './routes/push-subscriptions';
import { ocrStatus, scanReceipt, scanReceiptWithoutRoom, verifyAccessCode } from './routes/receipt';
import {
  createRoom,
  deleteRoom,
  getRoom,
  getTransferSheet,
  patchRoom,
  reissueKeys,
} from './routes/rooms';
import { createTransfer, patchTransfer } from './routes/transfers';
import { createVoiceToken } from './routes/voice';
import { loadState } from './state';
import type { RoomState } from './state';
import { findOp, readWriteOp, replayOf, roomNotFound } from './write';
import type { WriteContext } from './write';

interface WriteRoute {
  readonly need: Need;
  /** 본문이 없는 DELETE 는 false. */
  readonly body: boolean;
  /** 계산이 필요한 쓰기는 방 전체를 읽어 넘긴다. */
  readonly state?: boolean;
  readonly run: (input: {
    context: WriteContext;
    body: unknown;
    id: string;
    state: RoomState;
    env: Env;
  }) => Promise<Response>;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface ReadRoute {
  readonly need: Need;
  readonly run: (input: ReadInput) => Response;
}

const READS: Record<string, ReadRoute> = {
  '': { need: 'member', run: getRoom },
  '/transfer-sheet': { need: 'member', run: getTransferSheet },
  '/account-requests': { need: 'host', run: getAccountRequests },
};

/** 키: 메서드 + 방 이하 경로. `:id` 는 하위 항목 ID 하나와 대응한다. */
const WRITES: Record<string, WriteRoute> = {
  'PATCH ': { need: 'host', body: true, run: ({ context, body }) => patchRoom(context, body) },
  'DELETE ': { need: 'host', body: false, run: ({ context }) => deleteRoom(context) },
  'POST /lock': {
    need: 'host',
    body: true,
    state: true,
    run: ({ context, body, state }) => lockRoom(context, body, state),
  },
  'POST /unlock': {
    need: 'host',
    body: true,
    run: ({ context, body }) => unlockRoom(context, body),
  },
  'POST /reissue-keys': {
    need: 'host',
    body: true,
    run: ({ context, body }) => reissueKeys(context, body),
  },
  'POST /members': {
    need: 'host',
    body: true,
    run: ({ context, body }) => addMember(context, body),
  },
  'PATCH /members/:id': {
    need: 'host',
    body: true,
    run: ({ context, body, id }) => patchMember(context, body, id),
  },
  'DELETE /members/:id': {
    need: 'host',
    body: false,
    state: true,
    run: ({ context, id, state }) => removeMember(context, id, state),
  },
  'POST /expenses': {
    need: 'member',
    body: true,
    run: ({ context, body }) => createExpense(context, body),
  },
  'PATCH /expenses/:id': {
    need: 'member',
    body: true,
    run: ({ context, body, id }) => patchExpense(context, body, id),
  },
  'DELETE /expenses/:id': {
    need: 'member',
    body: false,
    run: ({ context, id }) => deleteExpense(context, id),
  },
  'POST /transfers': {
    need: 'member',
    body: true,
    state: true,
    run: ({ context, body, state }) => createTransfer(context, body, state),
  },
  'POST /account-requests': {
    need: 'member',
    body: true,
    run: ({ context, body }) => createAccountRequest(context, body),
  },
  'PATCH /account-requests/:id': {
    need: 'host',
    body: true,
    run: ({ context, body, id }) => approveAccountRequest(context, body, id),
  },
  // 총무의 거절과 요청한 기기의 취소. 어느 쪽인지는 removeAccountRequest 가 키로 가린다.
  'DELETE /account-requests/:id': {
    need: 'member',
    body: false,
    run: ({ context, id }) => removeAccountRequest(context, id),
  },
  'POST /push-subscriptions': {
    need: 'host',
    body: true,
    run: ({ context, body, env }) => putPushSubscription(context, body, env),
  },
  // 구독의 주소가 길고 비밀에 가까워 경로 대신 본문으로 받는다.
  'DELETE /push-subscriptions': {
    need: 'host',
    body: true,
    run: ({ context, body }) => deletePushSubscription(context, body),
  },
  // 확인과 확인 취소는 방장키가 필요하다. 상태에 따라 다르므로 patchTransfer 가 검사한다.
  'PATCH /transfers/:id': {
    need: 'member',
    body: true,
    run: ({ context, body, id }) => patchTransfer(context, body, id),
  },
};

const CLIENT_VERSION_HEADER = 'X-Client-Version';
const ID = '[A-Za-z0-9_-]{22,86}';
const ROOM_PATH = new RegExp(`^/api/rooms/(${ID})(/[a-z-]+)?(?:/(${ID}))?$`);

/** 옛 화면(캐시된 PWA)의 요청은 본문을 읽기 전에 막는다. 화면은 426 을 받으면 새 버전으로 갱신한다. */
function requireSupportedClient(request: Request): void {
  const version = request.headers.get(CLIENT_VERSION_HEADER) ?? '';
  if (/^\d{1,9}$/.test(version) && Number(version) >= MIN_CLIENT_VERSION) return;
  throw new HttpError(426, 'UPGRADE_REQUIRED', '새 버전이 필요합니다. 화면을 새로고침하세요.');
}

function notFound(): HttpError {
  return new HttpError(404, 'NOT_FOUND', '없는 경로입니다.');
}

/** 응답을 보낸 뒤에도 이어서 할 일. 테스트에서는 없을 수 있고, 없으면 알림을 보내지 않는다. */
type Background = Pick<ExecutionContext, 'waitUntil'> | undefined;

async function handleApi(
  request: Request,
  env: Env,
  now: number,
  background: Background,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method as Method;
  const client = clientOf(request);
  if (!(await limit(env.API_RATE_LIMITER, client))) throw rateLimited();

  if (pathname === '/api/rooms') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    requireSupportedClient(request);
    if (!(await limit(env.CREATE_RATE_LIMITER, client))) throw rateLimited();
    return createRoom(request, env, now);
  }

  if (pathname === '/api/ocr/verify') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    requireSupportedClient(request);
    if (!(await limit(env.OCR_VERIFY_RATE_LIMITER, client))) {
      throw rateLimited('코드를 여러 번 확인했어요. 1분 뒤에 다시 해 주세요.');
    }
    return verifyAccessCode(request, env);
  }

  if (pathname === '/api/ocr/status') {
    if (method !== 'GET') return methodNotAllowed(['GET']);
    requireSupportedClient(request);
    return ocrStatus(env);
  }

  // 방이 없는 빠른 N빵의 영수증 인식. 사용 코드와 호출 상한은 방의 receipt-ocr 과 함께 센다.
  if (pathname === '/api/ocr/scan') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    requireSupportedClient(request);
    return scanReceiptWithoutRoom(request, env, now, client);
  }

  // 말로 적기. 정산 방과 빠른 정산이 함께 쓰며 방의 내용을 읽거나 바꾸지 않는다.
  if (pathname === '/api/voice/token') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    requireSupportedClient(request);
    return createVoiceToken(request, env, now, client);
  }

  // 전용 헤더(X-Client-Version)를 요구하므로 다른 사이트가 쿠키를 실어 보내는 요청은 여기서 막힌다.
  if (pathname === '/api/account' || pathname.startsWith('/api/account/')) {
    requireSupportedClient(request);
    if (pathname === '/api/account/signup' && !(await limit(env.CREATE_RATE_LIMITER, client))) {
      throw rateLimited();
    }
    // 아이디를 차례로 넣어 보는 것을 막는다. 가입과 같은 상한(대역당 분당 10건)을 따로 센다.
    if (
      pathname === '/api/account/check-id' &&
      !(await limit(env.CREATE_RATE_LIMITER, `check-id:${client}`))
    ) {
      throw rateLimited('요청이 너무 많아요. 잠시 후 다시 확인해 주세요.');
    }
    const reply = await handleAccount(request, env.DB, now, client);
    if (reply instanceof Response) return reply;
    if (reply.length === 0) throw notFound();
    return methodNotAllowed(reply);
  }

  const match = ROOM_PATH.exec(pathname);
  if (!match) throw notFound();
  requireSupportedClient(request);
  const [, roomId = '', section = '', id = ''] = match;
  const suffix = id === '' ? section : `${section}/:id`;
  // 영수증 인식은 방의 내용을 바꾸지 않으므로 쓰기 경로(write_ops·버전)를 타지 않는다.
  if (suffix === '/receipt-ocr') {
    if (method !== 'POST') return methodNotAllowed(['POST']);
    return scanReceipt(request, env, now, roomId, client);
  }
  const read = READS[suffix];
  const write = WRITES[`${method} ${suffix}`];

  if (method === 'GET' && read) {
    const state = await loadState(env.DB, roomId);
    if (!state || state.room.expires_at <= now) throw roomNotFound();
    const credential = await authenticate(request, state.room, read.need);
    return read.run({ state, env, credential, author: await authorHash(request) });
  }
  if (!write) {
    const allowed = (['POST', 'PATCH', 'DELETE'] as const).filter(
      (item) => WRITES[`${item} ${suffix}`],
    );
    if (read) return methodNotAllowed(['GET', ...allowed]);
    if (allowed.length === 0) throw notFound();
    return methodNotAllowed(allowed);
  }
  return handleWrite(request, env, now, background, roomId, id, write);
}

async function handleWrite(
  request: Request,
  env: Env,
  now: number,
  background: Background,
  roomId: string,
  id: string,
  route: WriteRoute,
): Promise<Response> {
  const { DB: db } = env;
  const text = await readBody(request);
  const op = await readWriteOp(request, text);
  const [roomResult, opResult] = await db.batch<unknown>([
    db.prepare('SELECT * FROM rooms WHERE room_id = ?').bind(roomId),
    findOp(db, op.opId),
  ]);
  const room = roomResult?.results[0] as RoomRow | undefined;
  if (!room || room.expires_at <= now) throw roomNotFound();
  const credential = await authenticate(request, room, route.need);
  // 재시도는 상태 검사보다 먼저 처리한다. 이미 잠근 방의 잠금 재시도도 성공으로 답해야 한다.
  const replay = replayOf(op, opResult?.results[0] as WriteOpRow | undefined, room);
  if (replay) return replay;

  const body = route.body ? parseJson(request, text) : undefined;
  let state: RoomState | null = null;
  if (route.state) {
    state = await loadState(db, roomId);
    if (!state) throw roomNotFound();
  }
  const vapid = vapidOf(env);
  const context: WriteContext = {
    db,
    now,
    room,
    credential,
    headers: request.headers,
    op,
    // commitWrite 가 커밋에 성공한 뒤에만 부른다. 발송의 성공과 실패는 응답과 관계없다.
    notify:
      vapid && background
        ? (kind, entityId) =>
            background.waitUntil(sendPush(db, vapid, { kind, roomId, entityId }, now))
        : undefined,
  };
  return route.run({ context, body, id, state: state as RoomState, env });
}

function methodNotAllowed(allowed: readonly string[]): Response {
  return errorResponse(
    new HttpError(405, 'METHOD_NOT_ALLOWED', '허용하지 않는 메서드입니다.', {
      Allow: allowed.join(', '),
    }),
  );
}

function log(event: string, error: unknown): void {
  console.error(JSON.stringify({ event, code: errorCode(error) }));
}

export default {
  async fetch(request: Request, env: Env, ctx?: Background): Promise<Response> {
    try {
      // 정적 자산에 없는 경로도 여기로 온다. SPA 폴백 없이 404 를 돌려준다.
      if (!new URL(request.url).pathname.startsWith('/api/')) throw notFound();
      return await handleApi(request, env, Date.now(), ctx);
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error);
      log('api_error', error);
      return errorResponse(new HttpError(500, 'INTERNAL', '서버 오류가 발생했습니다.'));
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    try {
      const result = await purgeExpired(env.DB, Date.now());
      console.log(JSON.stringify({ event: 'purge', ...result }));
    } catch (error) {
      log('purge_error', error);
      await recordPurgeFailure(env.DB, errorCode(error));
      throw error;
    }
  },
};
