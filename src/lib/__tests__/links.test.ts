import { describe, expect, it, vi } from 'vitest';
import { buildRoomLink, captureRoomLink, parseRoomLink, stripHostKey } from '../links';
import type { LinkEnvironment, RoomLink } from '../links';
import { token } from './memory';

const roomId = token('room');
const inviteKey = token('invite');
const hostKey = token('host');
const link = { roomId, inviteKey, hostKey };
const APP = 'https://dutchday.test/';

function environment(hash: string) {
  const location = { pathname: '/', search: '', hash };
  const history = {
    state: { idx: 3 },
    replaceState: vi.fn((_state: unknown, _unused: string, url: string) => {
      location.hash = url.slice(url.indexOf('#'));
    }),
  };
  return { location, history } satisfies LinkEnvironment;
}

describe('방 링크', () => {
  it('만든 링크를 그대로 읽고, 키는 fragment 에만 있다', () => {
    const url = buildRoomLink(APP, link);
    expect(new URL(url).search).toBe('');
    expect(new URL(url).pathname).toBe('/');
    expect(parseRoomLink(url)).toEqual(link);
  });

  it('메시지 전체를 붙여넣어도 읽는다', () => {
    const url = buildRoomLink(APP, { roomId, inviteKey });
    expect(parseRoomLink(`[DutchDay] 정산 확인해 줘\n${url}\n고마워`)).toEqual({
      roomId,
      inviteKey,
    });
  });

  it('방 링크가 아니거나 잘린 키는 받지 않는다', () => {
    expect(parseRoomLink('https://example.com/room/abc')).toBeNull();
    expect(parseRoomLink(`${APP}#/room/short?key=${inviteKey}`)).toBeNull();
    expect(parseRoomLink(`${APP}#/room/${roomId}?key=abc`)).toEqual({ roomId });
  });
});

describe('총무 키 제거', () => {
  it('replaceState 로 host 만 지우고 room·key 와 history.state 는 남긴다', () => {
    const env = environment(`#/room/${roomId}?key=${inviteKey}&host=${hostKey}`);
    const remember = vi.fn<(value: RoomLink) => void>();
    captureRoomLink(env, remember);
    expect(env.history.replaceState).toHaveBeenCalledWith(
      { idx: 3 },
      '',
      `/#/room/${roomId}?key=${inviteKey}`,
    );
    expect(env.location.hash).not.toContain(hostKey);
    expect(remember).toHaveBeenCalledWith(link);
  });

  it('저장이 실패해도 주소창에는 남지 않는다', () => {
    const env = environment(`#/room/${roomId}?host=${hostKey}`);
    expect(() =>
      captureRoomLink(env, () => {
        throw new Error('quota');
      }),
    ).toThrow('quota');
    expect(env.location.hash).toBe(`#/room/${roomId}`);
  });

  it('형식이 틀린 host 값이나 다른 화면의 host 도 지운다', () => {
    expect(stripHostKey(`#/room/${roomId}?host=bad`)).toBe(`#/room/${roomId}`);
    expect(stripHostKey(`#/quick?host=${hostKey}`)).toBe('#/quick');
  });

  it('host 가 없으면 주소를 건드리지 않는다', () => {
    const env = environment(`#/room/${roomId}?key=${inviteKey}`);
    captureRoomLink(env, () => {});
    expect(env.history.replaceState).not.toHaveBeenCalled();
  });
});
