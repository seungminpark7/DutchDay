import { CalcError } from '../core/calc';
import { MAX_BODY_BYTES } from './limits';

/** 클라이언트에 그대로 보여도 되는 오류. message 에 내부 정보나 입력값을 넣지 않는다. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function badRequest(message: string, code = 'INVALID_INPUT'): HttpError {
  return new HttpError(400, code, message);
}

export const rateLimited = (message = '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.'): HttpError =>
  new HttpError(429, 'RATE_LIMITED', message);

/** 모든 API 응답은 개인정보를 담을 수 있으므로 캐시하지 않는다. */
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  });
}

export function errorResponse({ status, code, message, headers }: HttpError): Response {
  return json({ error: { code, message } }, status, headers);
}

/** 로그와 system_meta 에 남길 코드. 방 ID·입력값이 섞일 수 있는 오류 원문은 쓰지 않는다. */
export function errorCode(error: unknown): string {
  if (error instanceof CalcError) return `CALC_${error.code}`;
  if (error instanceof Error) {
    return /SQLITE_[A-Z_]+/.exec(error.message)?.[0] ?? error.name;
  }
  return 'UNKNOWN';
}

/** 바이너리 본문을 상한까지만 읽는다. Content-Length 는 없거나 틀릴 수 있어 실제 바이트로 센다. */
export async function readBytes(request: Request, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
    if (done) break;
    if (!value) continue;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new HttpError(413, 'BODY_TOO_LARGE', '요청 본문이 너무 큽니다.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** 본문을 상한까지만 읽는다. Content-Length 는 없거나 틀릴 수 있어 실제 바이트로 센다. */
export async function readBody(request: Request): Promise<string> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (done) return text + decoder.decode();
      size += value?.byteLength ?? 0;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new HttpError(413, 'BODY_TOO_LARGE', '요청 본문이 너무 큽니다.');
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw badRequest('요청 본문을 읽을 수 없습니다.', 'INVALID_JSON');
  }
}

export function parseJson(request: Request, text: string): unknown {
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(contentType)) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'application/json 만 받습니다.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('JSON 형식이 아닙니다.', 'INVALID_JSON');
  }
}
