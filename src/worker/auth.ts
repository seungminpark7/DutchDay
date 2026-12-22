import { constantTimeEqual, sha256Hex } from './crypto';
import { HttpError } from './http';
import type { RoomRow } from './rows';
import { isToken } from './validate';

export const INVITE_KEY_HEADER = 'X-Invite-Key';
export const HOST_KEY_HEADER = 'X-Host-Key';

export type Need = 'member' | 'host';

/** 인증에 실제로 쓴 키. 쓰기 guard 가 커밋 시점에도 같은 키인지 다시 확인한다. */
export interface Credential {
  readonly column: 'invite_key_hash' | 'host_key_hash';
  readonly hash: string;
}

export function hostKeyRequired(): HttpError {
  return new HttpError(403, 'HOST_KEY_REQUIRED', '방장키가 필요합니다.');
}

export const isHostCredential = ({ column }: Credential): boolean => column === 'host_key_hash';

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
  throw new HttpError(401, 'INVITE_KEY_INVALID', '초대키가 없거나 올바르지 않습니다.');
}
