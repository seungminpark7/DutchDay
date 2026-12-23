import type {
  CreateExpenseBody,
  CreateRoomBody,
  CreateTransferBody,
  PatchExpenseBody,
  PatchMemberBody,
  PatchRoomBody,
  ReceiptDraft,
  ReissueKeysBody,
  RoomView,
  TransferSheetView,
  WriteResult,
} from './api-types';

/** 키는 헤더로만 보낸다. URL 에는 방 ID 만 들어간다. */
export interface RoomKeys {
  readonly inviteKey?: string | undefined;
  readonly hostKey?: string | undefined;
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
 * 3: 확정한 방의 순잔액에 확인된 송금이 들어 있다(옛 화면은 같은 송금을 한 번 더 더한다).
 */
export const CLIENT_VERSION = 3;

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

function keyHeaders({ inviteKey, hostKey }: RoomKeys): Record<string, string> {
  return {
    ...(inviteKey !== undefined && { 'X-Invite-Key': inviteKey }),
    ...(hostKey !== undefined && { 'X-Host-Key': hostKey }),
  };
}

export function createApiClient(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
  { onUpgradeRequired }: ApiClientOptions = {},
) {
  async function request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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
    createRoom(keys: Required<RoomKeys>, opId: string, body: CreateRoomBody) {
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
    /** 사진은 요청 본문으로만 보내고 어디에도 저장하지 않는다. */
    scanReceipt(roomId: string, keys: RoomKeys, image: Blob, code: string | null = null) {
      return request<{ draft: ReceiptDraft }>(
        'POST',
        `${roomPath(roomId)}/receipt-ocr`,
        {
          ...keyHeaders(keys),
          // 헤더에는 ASCII 만 실을 수 있다. 한글을 적어도 '코드가 맞지 않아요'로 답을 받게 한다.
          ...(code !== null && { 'X-OCR-Passcode': encodeURIComponent(code) }),
        },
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
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
