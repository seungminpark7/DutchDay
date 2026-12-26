import { constantTimeEqual, sha256Hex } from './crypto';
import type { Env } from './env';
import { HttpError } from './http';
import type { RoomRow } from './rows';
import type { RoomState } from './state';
import { isToken } from './validate';

export const INVITE_KEY_HEADER = 'X-Invite-Key';
export const HOST_KEY_HEADER = 'X-Host-Key';
/** 기기가 방마다 만든 무작위 키. 초대키는 모두 같으므로, 지출을 올린 기기를 알아보는 데만 쓴다. */
export const AUTHOR_KEY_HEADER = 'X-Author-Key';

export type Need = 'member' | 'host';

/** 인증에 실제로 쓴 키. 쓰기 guard 가 커밋 시점에도 같은 키인지 다시 확인한다. */
export interface Credential {
  readonly column: 'invite_key_hash' | 'host_key_hash';
  readonly hash: string;
}

/** 조회 하나에 넘기는 값. 총무에게만 줄 것이 있으므로 어떤 키로 인증했는지 함께 넘긴다. */
export interface ReadInput {
  readonly state: RoomState;
  readonly env: Env;
  readonly credential: Credential;
  /** 요청한 기기의 키 해시. 자기가 올린 지출과 계좌 요청을 알아본다. */
  readonly author: string | null;
}

export function hostKeyRequired(): HttpError {
  return new HttpError(403, 'HOST_KEY_REQUIRED', '총무만 할 수 있어요. 총무 링크로 들어와 주세요.');
}

export const isHostCredential = ({ column }: Credential): boolean => column === 'host_key_hash';

/** 지출이나 계좌 요청을 올린 기기의 키 해시. 키를 보내지 않았거나 모양이 틀리면 null. */
export async function authorHash({ headers }: Pick<Request, 'headers'>): Promise<string | null> {
  const key = headers.get(AUTHOR_KEY_HEADER);
  return isToken(key) ? sha256Hex(key) : null;
}

async function matches(
  key: string | null,
  expectedHash: string,
): Promise<Credential['hash'] | null> {
  if (!isToken(key)) return null;
  const hash = await sha256Hex(key);
  return constantTimeEqual(hash, expectedHash) ? hash : null;
}

/** 방장키는 초대키 권한을 포함한다. */
export async function authenticate(
  request: Request,
  room: Pick<RoomRow, 'invite_key_hash' | 'host_key_hash'>,
  need: Need,
): Promise<Credential> {
  const hostHash = await matches(request.headers.get(HOST_KEY_HEADER), room.host_key_hash);
  if (hostHash) return { column: 'host_key_hash', hash: hostHash };
  if (need === 'host') throw hostKeyRequired();
  const inviteHash = await matches(request.headers.get(INVITE_KEY_HEADER), room.invite_key_hash);
  if (inviteHash) return { column: 'invite_key_hash', hash: inviteHash };
  throw new HttpError(401, 'INVITE_KEY_INVALID', '초대 링크가 맞지 않아요. 새 링크를 받아 주세요.');
}
