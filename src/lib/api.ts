import type {
  AccountRequestsView,
  AccountView,
  CreateAccountRequestBody,
  CreateExpenseBody,
  CreateRoomBody,
  CreateTransferBody,
  PatchExpenseBody,
  PatchMemberBody,
  PatchRoomBody,
  PushSubscriptionBody,
  ReceiptAnswer,
  ReissueKeysBody,
  RoomView,
  SettingsPatch,
  SyncedAccount,
  SyncedPeople,
  SyncedRoom,
  TransferSheetView,
  VoiceToken,
  WriteResult,
} from './api-types';
import { GEMINI_KEY_HEADER } from './gemini-key';

/** 키는 헤더로만 보낸다. URL 에는 방 ID 만 들어간다. */
export interface RoomKeys {
  readonly inviteKey?: string | undefined;
  readonly hostKey?: string | undefined;
  /** 이 기기가 방마다 만든 무작위 키. 내가 올린 지출을 알아보는 데만 쓰고 링크에 넣지 않는다. */
  readonly authorKey?: string | undefined;
}

export class ApiError extends Error {
  /** 0 은 서버 응답을 받지 못한 경우. */
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * 화면이 이해하는 API 의 세대. 서버의 MIN_CLIENT_VERSION(src/worker/limits.ts)보다 낮으면 426 을 받는다.
 * 옛 화면과 섞이면 안 되는 API 변경을 할 때 1 올린다. 1: Phase 1(헤더 없음), 2: Phase 2,
 * 3: 확정한 방의 순잔액에 확인된 송금이 들어 있다(옛 화면은 같은 송금을 한 번 더 더한다),
 * 4: 총무의 승인을 기다리는 지출이 섞여 온다(옛 화면은 총 지출에 더한다),
 * 5: 저장한 계좌가 여러 개이고 계정 삭제에 비밀번호가 필요하다. 올린 기기만 대기 지출을 고친다,
 * 6: 여러 명이 나눠 낸 지출이 온다(옛 화면은 대표 결제자가 전액을 낸 것으로 보이고, 고치면 내역을 잃는다).
 */
export const CLIENT_VERSION = 6;

const TIMEOUT_MS = 15_000;
/** 영수증 인식은 사진을 올리고 모델의 답을 기다리므로 더 길게 잡는다. */
const OCR_TIMEOUT_MS = 45_000;

export interface ApiClientOptions {
  /** 서버가 426 을 돌려주면 부른다. 화면은 새 버전으로 갱신한다. */
  readonly onUpgradeRequired?: () => void;
}

/** 쓰기 요청의 멱등 ID 와 낙관적 잠금 기준. */
export interface WriteOptions {
  readonly opId: string;
  /** 화면에서 보던 항목의 version. */
  readonly version?: number;
  /** 화면에서 보던 방의 revision. */
  readonly revision?: number;
}

function keyHeaders({ inviteKey, hostKey, authorKey }: RoomKeys): Record<string, string> {
  return {
    ...(inviteKey !== undefined && { 'X-Invite-Key': inviteKey }),
    ...(hostKey !== undefined && { 'X-Host-Key': hostKey }),
    ...(authorKey !== undefined && { 'X-Author-Key': authorKey }),
  };
}

export function createApiClient(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
  { onUpgradeRequired }: ApiClientOptions = {},
) {
  async function request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    headers: Record<string, string>,
    body?: unknown,
    timeoutMs = TIMEOUT_MS,
  ): Promise<T> {
    // Blob 은 그대로, 나머지는 JSON 으로 보낸다.
    const binary = body instanceof Blob;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    let status = 0;
    let ok: boolean | undefined;
    let data: unknown;
    try {
      const response = await fetchImpl(path, {
        method,
        headers: {
          ...headers,
          'X-Client-Version': String(CLIENT_VERSION),
          ...(body !== undefined && { 'Content-Type': binary ? body.type : 'application/json' }),
        },
        ...(body !== undefined && { body: binary ? body : JSON.stringify(body) }),
        cache: 'no-store',
        signal: abort.signal,
      });
      status = response.status;
      ok = response.ok;
      // 중간 서버가 보낸 426 은 JSON 이 아닐 수 있으므로 본문을 읽지 않는다.
      data = status === 426 ? null : await response.json();
    } catch {
      if (status === 0 || abort.signal.aborted) {
        throw new ApiError(0, 'NETWORK', '연결하지 못했어요. 네트워크를 확인해 주세요.');
      }
      throw new ApiError(status, 'BAD_RESPONSE', '서버 응답을 읽지 못했어요.');
    } finally {
      clearTimeout(timer);
    }
    if (status === 426) {
      onUpgradeRequired?.();
      throw new ApiError(
        426,
        'UPGRADE_REQUIRED',
        '새 버전이 필요해요. 업데이트한 뒤 다시 해 주세요.',
      );
    }
    if (ok) return data as T;
    const error = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      status,
      error?.code ?? 'BAD_RESPONSE',
      error?.message ?? '요청에 실패했어요.',
    );
  }

  /** 헤더에는 ASCII 만 실을 수 있다. 한글을 적어도 '코드가 맞지 않아요'로 답을 받게 한다. */
  const codeHeader = (code: string): Record<string, string> => ({
    'X-OCR-Passcode': encodeURIComponent(code),
  });

  /** 내 API 키가 있으면 그것만, 없으면 사용 코드를 보낸다. */
  const aiHeaders = (code: string | null, ownKey: string): Record<string, string> =>
    ownKey !== '' ? { [GEMINI_KEY_HEADER]: ownKey } : code === null ? {} : codeHeader(code);

  const roomPath = (roomId: string): string => `/api/rooms/${encodeURIComponent(roomId)}`;

  const writeHeaders = (
    keys: RoomKeys,
    { opId, version, revision }: WriteOptions,
  ): Record<string, string> => ({
    ...keyHeaders(keys),
    'X-Op-Id': opId,
    ...(version !== undefined && { 'X-Base-Version': String(version) }),
    ...(revision !== undefined && { 'X-Base-Revision': String(revision) }),
  });

  function write(
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    keys: RoomKeys,
    options: WriteOptions,
    body?: unknown,
  ): Promise<WriteResult> {
    return request<WriteResult>(method, path, writeHeaders(keys, options), body);
  }

  return {
    createRoom(keys: Required<Omit<RoomKeys, 'authorKey'>>, opId: string, body: CreateRoomBody) {
      return write('POST', '/api/rooms', keys, { opId }, body);
    },
    getRoom(roomId: string, keys: RoomKeys) {
      return request<RoomView>('GET', roomPath(roomId), keyHeaders(keys));
    },
    getTransferSheet(roomId: string, keys: RoomKeys) {
      return request<TransferSheetView>(
        'GET',
        `${roomPath(roomId)}/transfer-sheet`,
        keyHeaders(keys),
      );
    },
    /** 사용 코드가 맞는지만 확인한다. 틀려도 200 이고 ok 가 false 다. */
    verifyOcrCode(code: string) {
      return request<{ ok: boolean }>('POST', '/api/ocr/verify', codeHeader(code));
    },
    /** 방이 없는 빠른 정산이 영수증과 '말로 적기' 버튼을 보일지 정한다. */
    getOcrStatus() {
      return request<{
        ocr_enabled: boolean;
        voice_enabled?: boolean;
        ocr_requires_code: boolean;
      }>('GET', '/api/ocr/status', {});
    },
    /** '말로 적기'의 일회용 토큰. 음성은 서버를 거치지 않고 Google 로 바로 간다. */
    createVoiceToken(members: readonly string[], code: string | null = null, ownKey = '') {
      return request<VoiceToken>('POST', '/api/voice/token', aiHeaders(code, ownKey), { members });
    },
    /** 방 없이 인식한다. 사진은 요청 본문으로만 보내고 어디에도 저장하지 않는다. */
    scanQuickReceipt(image: Blob, code: string | null = null, ownKey = '') {
      return request<ReceiptAnswer>(
        'POST',
        '/api/ocr/scan',
        aiHeaders(code, ownKey),
        image,
        OCR_TIMEOUT_MS,
      );
    },
    /** 사진은 요청 본문으로만 보내고 어디에도 저장하지 않는다. */
    scanReceipt(
      roomId: string,
      keys: RoomKeys,
      image: Blob,
      code: string | null = null,
      ownKey = '',
    ) {
      return request<ReceiptAnswer>(
        'POST',
        `${roomPath(roomId)}/receipt-ocr`,
        { ...keyHeaders(keys), ...aiHeaders(code, ownKey) },
        image,
        OCR_TIMEOUT_MS,
      );
    },
    patchRoom(roomId: string, keys: RoomKeys, options: WriteOptions, body: PatchRoomBody) {
      return write('PATCH', roomPath(roomId), keys, options, body);
    },
    deleteRoom(roomId: string, keys: RoomKeys, opId: string) {
      return request<{ deleted: boolean }>(
        'DELETE',
        roomPath(roomId),
        writeHeaders(keys, { opId }),
      );
    },
    lockRoom(roomId: string, keys: RoomKeys, options: WriteOptions) {
      return write('POST', `${roomPath(roomId)}/lock`, keys, options, {});
    },
    unlockRoom(roomId: string, keys: RoomKeys, options: WriteOptions) {
      return write('POST', `${roomPath(roomId)}/unlock`, keys, options, {});
    },
    reissueKeys(roomId: string, keys: RoomKeys, options: WriteOptions, body: ReissueKeysBody) {
      return write('POST', `${roomPath(roomId)}/reissue-keys`, keys, options, body);
    },
    addMember(
      roomId: string,
      keys: RoomKeys,
      options: WriteOptions,
      body: { member_id: string; name: string },
    ) {
      return write('POST', `${roomPath(roomId)}/members`, keys, options, body);
    },
    patchMember(
      roomId: string,
      memberId: string,
      keys: RoomKeys,
      options: WriteOptions,
      body: PatchMemberBody,
    ) {
      return write('PATCH', `${roomPath(roomId)}/members/${memberId}`, keys, options, body);
    },
    removeMember(roomId: string, memberId: string, keys: RoomKeys, options: WriteOptions) {
      return write('DELETE', `${roomPath(roomId)}/members/${memberId}`, keys, options);
    },
    /** 총무 전용. 전체 계좌번호가 있으므로 받은 값은 메모리에만 둔다. */
    getAccountRequests(roomId: string, keys: RoomKeys) {
      return request<AccountRequestsView>(
        'GET',
        `${roomPath(roomId)}/account-requests`,
        keyHeaders(keys),
      );
    },
    createAccountRequest(
      roomId: string,
      keys: RoomKeys,
      opId: string,
      body: CreateAccountRequestBody,
    ) {
      return write('POST', `${roomPath(roomId)}/account-requests`, keys, { opId }, body);
    },
    /** memberVersion 은 총무가 본 원문(getAccountRequests)의 것이다. 계좌는 서버의 요청에서 복사한다. */
    approveAccountRequest(
      roomId: string,
      requestId: string,
      keys: RoomKeys,
      opId: string,
      memberVersion: number,
    ) {
      return write(
        'PATCH',
        `${roomPath(roomId)}/account-requests/${requestId}`,
        keys,
        { opId },
        { member_version: memberVersion },
      );
    },
    /** 총무면 거절, 요청한 기기면 취소다. */
    removeAccountRequest(roomId: string, requestId: string, keys: RoomKeys, opId: string) {
      return write('DELETE', `${roomPath(roomId)}/account-requests/${requestId}`, keys, { opId });
    },
    /** 총무 전용. 이 브라우저로 승인 요청 알림을 받는다. 이미 켰으면 키만 바꾼다. */
    putPushSubscription(roomId: string, keys: RoomKeys, opId: string, body: PushSubscriptionBody) {
      return write('POST', `${roomPath(roomId)}/push-subscriptions`, keys, { opId }, body);
    },
    deletePushSubscription(roomId: string, keys: RoomKeys, opId: string, endpoint: string) {
      return write(
        'DELETE',
        `${roomPath(roomId)}/push-subscriptions`,
        keys,
        { opId },
        { endpoint },
      );
    },
    createExpense(roomId: string, keys: RoomKeys, opId: string, body: CreateExpenseBody) {
      return write('POST', `${roomPath(roomId)}/expenses`, keys, { opId }, body);
    },
    patchExpense(
      roomId: string,
      expenseId: string,
      keys: RoomKeys,
      options: WriteOptions,
      body: PatchExpenseBody,
    ) {
      return write('PATCH', `${roomPath(roomId)}/expenses/${expenseId}`, keys, options, body);
    },
    /** 승인 대기 지출을 정산에 넣는다. 총무 키가 필요하다. 거절은 deleteExpense 다. */
    approveExpense(roomId: string, expenseId: string, keys: RoomKeys, options: WriteOptions) {
      return write('PATCH', `${roomPath(roomId)}/expenses/${expenseId}`, keys, options, {
        approval_status: 'approved',
      });
    },
    deleteExpense(roomId: string, expenseId: string, keys: RoomKeys, options: WriteOptions) {
      return write('DELETE', `${roomPath(roomId)}/expenses/${expenseId}`, keys, options);
    },
    createTransfer(
      roomId: string,
      keys: RoomKeys,
      options: WriteOptions,
      body: CreateTransferBody,
    ) {
      return write('POST', `${roomPath(roomId)}/transfers`, keys, options, body);
    },
    patchTransfer(
      roomId: string,
      transferId: string,
      keys: RoomKeys,
      options: WriteOptions,
      status: 'confirmed' | 'cancelled',
    ) {
      return write('PATCH', `${roomPath(roomId)}/transfers/${transferId}`, keys, options, {
        status,
      });
    },
    // 로그인 세션은 HttpOnly 쿠키라 화면이 다루지 않는다. 브라우저가 같은 주소의 요청에만 싣는다.
    checkUsername(username: string) {
      return request<{ available: boolean }>('POST', '/api/account/check-id', {}, { username });
    },
    signUp(username: string, password: string) {
      return request<{ username: string; recovery_code: string }>(
        'POST',
        '/api/account/signup',
        {},
        { username, password },
      );
    },
    signIn(username: string, password: string) {
      return request<{ username: string }>(
        'POST',
        '/api/account/login',
        {},
        { username, password },
      );
    },
    /** 복구 코드로 비밀번호를 다시 정한다. 모든 기기에서 로그아웃되고 새 복구 코드를 받는다. */
    recoverAccount(username: string, code: string, newPassword: string) {
      return request<{ username: string; recovery_code: string }>(
        'POST',
        '/api/account/recover',
        {},
        { username, recovery_code: code, new_password: newPassword },
      );
    },
    renewRecoveryCode(password: string) {
      return request<{ recovery_code: string }>(
        'POST',
        '/api/account/recovery-code',
        {},
        { password },
      );
    },
    signOutOthers() {
      return request<{ ok: boolean }>('POST', '/api/account/logout-others', {});
    },
    signOut() {
      return request<{ ok: boolean }>('POST', '/api/account/logout', {});
    },
    getAccount() {
      return request<AccountView>('GET', '/api/account', {});
    },
    deleteAccount(password: string) {
      return request<{ ok: boolean }>('DELETE', '/api/account', {}, { password });
    },
    putSyncedRooms(rooms: readonly SyncedRoom[]) {
      return request<{ savedRoomIds: string[] }>('PUT', '/api/account/rooms', {}, { rooms });
    },
    deleteSyncedRoom(roomId: string) {
      return request<{ ok: boolean }>('DELETE', `/api/account/rooms/${roomId}`, {});
    },
    /** 목록을 통째로 바꾼다. 다른 기기가 먼저 바꿨으면 VERSION_CONFLICT 다. */
    putSavedAccounts(baseVersion: number, accounts: readonly SyncedAccount[]) {
      return request<{ version: number }>(
        'PUT',
        '/api/account/saved-accounts',
        {},
        { base_version: baseVersion, accounts },
      );
    },
    putPeople(baseVersion: number, people: SyncedPeople) {
      return request<{ version: number }>(
        'PUT',
        '/api/account/people',
        {},
        { base_version: baseVersion, ...people },
      );
    },
    /** 새 방 기본 설정과 내 Gemini API 키. 보낸 항목만 바뀐다. */
    putSettings(patch: SettingsPatch) {
      return request<{ version: number }>('PUT', '/api/account/settings', {}, patch);
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
