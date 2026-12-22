import type { CreateExpenseBody, CreateRoomBody, RoomView, WriteResult } from './api-types';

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

const TIMEOUT_MS = 15_000;

function keyHeaders({ inviteKey, hostKey }: RoomKeys): Record<string, string> {
  return {
    ...(inviteKey !== undefined && { 'X-Invite-Key': inviteKey }),
    ...(hostKey !== undefined && { 'X-Host-Key': hostKey }),
  };
}

export function createApiClient(fetchImpl: FetchLike = (url, init) => fetch(url, init)) {
  async function request<T>(
    method: 'GET' | 'POST',
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    let status = 0;
    let ok: boolean | undefined;
    let data: unknown;
    try {
      const response = await fetchImpl(path, {
        method,
        headers: {
          ...headers,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        cache: 'no-store',
        signal: abort.signal,
      });
      status = response.status;
      ok = response.ok;
      data = await response.json();
    } catch {
      if (status === 0 || abort.signal.aborted) {
        throw new ApiError(0, 'NETWORK', '연결하지 못했어요. 네트워크를 확인해 주세요.');
      }
      throw new ApiError(status, 'BAD_RESPONSE', '서버 응답을 읽지 못했어요.');
    } finally {
      clearTimeout(timer);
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

  return {
    createRoom(keys: Required<RoomKeys>, opId: string, body: CreateRoomBody) {
      return request<WriteResult>(
        'POST',
        '/api/rooms',
        { ...keyHeaders(keys), 'X-Op-Id': opId },
        body,
      );
    },
    createExpense(roomId: string, keys: RoomKeys, opId: string, body: CreateExpenseBody) {
      return request<WriteResult>(
        'POST',
        `${roomPath(roomId)}/expenses`,
        { ...keyHeaders(keys), 'X-Op-Id': opId },
        body,
      );
    },
    getRoom(roomId: string, keys: RoomKeys) {
      return request<RoomView>('GET', roomPath(roomId), keyHeaders(keys));
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
