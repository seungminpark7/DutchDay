/**
 * 방 링크: `<주소>/#/room/<roomId>?key=<초대키>[&host=<총무키>]`.
 * fragment 는 서버로 전송되지 않는다.
 */
import { isToken } from './ids';

export interface RoomLink {
  readonly roomId: string;
  readonly inviteKey?: string;
  readonly hostKey?: string;
}

const ROOM_ROUTE = /#\/room\/([A-Za-z0-9_-]{22,86})\/?(?:\?([A-Za-z0-9_=&%.~+-]*))?/;

/** 링크만 붙여넣어도, 메시지 전체를 붙여넣어도 읽는다. */
export function parseRoomLink(text: string): RoomLink | null {
  const match = ROOM_ROUTE.exec(text);
  if (!match) return null;
  const [, roomId = '', query = ''] = match;
  if (!isToken(roomId)) return null;
  const params = new URLSearchParams(query);
  const inviteKey = params.get('key');
  const hostKey = params.get('host');
  return {
    roomId,
    ...(isToken(inviteKey) && { inviteKey }),
    ...(isToken(hostKey) && { hostKey }),
  };
}

export function buildRoomLink(appUrl: string, { roomId, inviteKey, hostKey }: RoomLink): string {
  const params = new URLSearchParams();
  if (inviteKey !== undefined) params.set('key', inviteKey);
  if (hostKey !== undefined) params.set('host', hostKey);
  return `${appUrl}#/room/${roomId}?${params.toString()}`;
}

/** hash 에서 총무 키만 뺀다. 뺄 것이 없으면 null. */
export function stripHostKey(hash: string): string | null {
  const start = hash.indexOf('?');
  if (start === -1) return null;
  const params = new URLSearchParams(hash.slice(start + 1));
  if (!params.has('host')) return null;
  params.delete('host');
  const query = params.toString();
  return hash.slice(0, start) + (query === '' ? '' : `?${query}`);
}

export interface LinkEnvironment {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string };
  readonly history: {
    readonly state: unknown;
    replaceState(state: unknown, unused: string, url: string): void;
  };
}

/** 진입 직후: 총무 키를 주소창에서 지우고, 링크의 키를 remember 에 넘긴다. */
export function captureRoomLink(
  { location, history }: LinkEnvironment,
  remember: (link: RoomLink) => void,
): void {
  const { hash, pathname, search } = location;
  const link = parseRoomLink(hash);
  // 저장이 실패해도 주소창의 총무 키는 남지 않도록 지우기를 먼저 한다.
  const stripped = stripHostKey(hash);
  if (stripped !== null) history.replaceState(history.state, '', pathname + search + stripped);
  if (link && (link.inviteKey !== undefined || link.hostKey !== undefined)) remember(link);
}

export const isKakaoInApp = (userAgent: string): boolean => /KAKAOTALK/i.test(userAgent);

/** 카카오톡 인앱 브라우저에서 같은 주소를 기본 브라우저로 여는 주소. */
export const kakaoExternalUrl = (url: string): string =>
  `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`;
