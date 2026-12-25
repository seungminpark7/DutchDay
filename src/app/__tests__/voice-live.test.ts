// @vitest-environment jsdom
/** 마이크와 Gemini Live 를 흉내 내 메시지 순서와 정리를 확인한다. 외부로 나가지 않는다. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { VOICE_MAX_MS } from '../../lib/voice-draft';
import { startVoice } from '../voice-live';

const TOKEN = { token: 'auth_tokens/a b', model: 'models/gemini-4-live', expiresAt: '' };

class FakeSocket {
  static readonly OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  binaryType = '';
  readonly sent: Record<string, Record<string, unknown>>[] = [];
  closed = false;
  onopen: () => void = () => {};
  onmessage: (event: { data: unknown }) => void = () => {};
  onerror: () => void = () => {};
  onclose: () => void = () => {};
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.last = this;
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text));
  }
  close(): void {
    this.closed = true;
  }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen();
  }
  /** 실제 서버는 JSON 을 바이너리 프레임으로 보내기도 한다. */
  reply(message: object, binary = true): void {
    const text = JSON.stringify(message);
    this.onmessage({ data: binary ? new TextEncoder().encode(text) : text });
  }
  kinds(): string[] {
    return this.sent.map((message) =>
      'setup' in message ? 'setup' : (Object.keys(message.realtimeInput ?? {})[0] ?? ''),
    );
  }
}

let track: { stop: ReturnType<typeof vi.fn>; addEventListener: ReturnType<typeof vi.fn> };
let contexts: { closed: boolean }[];
let speak: (length?: number) => void;
let contextState: string;
let getUserMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  FakeSocket.last = null;
  contextState = 'running';
  contexts = [];
  track = { stop: vi.fn(), addEventListener: vi.fn() };
  getUserMedia = vi.fn(() => Promise.resolve({ getTracks: () => [track] }));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  const node = { connect: () => {} };
  vi.stubGlobal(
    'AudioContext',
    class {
      state = contextState;
      resume = () => new Promise<void>(() => {});
      sampleRate = 16_000;
      destination = node;
      closed = false;
      // audioWorklet 이 없는 브라우저: ScriptProcessorNode 로 넘어간다.
      constructor() {
        contexts.push(this);
      }
      createMediaStreamSource = () => node;
      createScriptProcessor = () => {
        const processor: { onaudioprocess: (event: object) => void } = {
          ...node,
          onaudioprocess: () => {},
        };
        speak = (length = 1600) =>
          processor.onaudioprocess({
            inputBuffer: { getChannelData: () => new Float32Array(length).fill(0.1) },
          });
        return processor;
      };
      close() {
        this.closed = true;
        this.state = 'closed';
        return Promise.resolve();
      }
    },
  );
  vi.stubGlobal('WebSocket', FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const start = (requestToken = () => Promise.resolve(TOKEN)) => {
  const onRecording = vi.fn();
  const onFinish = vi.fn();
  const session = startVoice({ requestToken, onRecording, onFinish });
  // 뒤에서 확인하기 전에 거부돼도 처리되지 않은 오류로 보지 않게 한다.
  session.result.catch(() => {});
  return { session, onRecording, onFinish };
};
const socket = async (): Promise<FakeSocket> => {
  await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
  return FakeSocket.last as FakeSocket;
};
const expectReleased = (): void => {
  expect(track.stop).toHaveBeenCalled();
  expect(contexts.every((context) => context.closed)).toBe(true);
};

it('setup → activityStart → 소리 → activityEnd 를 보내고, 함수 호출을 받으면 모두 닫는다', async () => {
  const { session, onRecording, onFinish } = start();
  const live = await socket();
  expect(onRecording).toHaveBeenCalledOnce();
  expect(live.url).toBe(
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fa%20b',
  );
  // 연결되기 전에 한 말도 잃지 않는다.
  speak();
  live.open();
  speak();
  expect(live.sent).toEqual([{ setup: { model: TOKEN.model } }]);
  live.reply({ setupComplete: {} });
  expect(live.kinds()).toEqual(['setup', 'activityStart', 'audio']);
  const audio = live.sent[2]?.realtimeInput?.audio as { data: string; mimeType: string };
  expect(audio.mimeType).toBe('audio/pcm;rate=16000');
  expect(atob(audio.data)).toHaveLength(2 * 1600 * 2);

  // 0.1초가 안 되는 끝부분도 마칠 때 보낸다.
  speak(100);
  expect(live.kinds()).toHaveLength(3);
  session.finish();
  session.finish();
  expect(onFinish).toHaveBeenCalledOnce();
  expectReleased();
  expect(live.kinds().slice(3)).toEqual(['audio', 'activityEnd']);
  speak();
  expect(live.kinds()).toHaveLength(5);

  live.reply({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] } } });
  expect(live.closed).toBe(false);
  const args = { title: '삼겹살', amountKrw: 84_000 };
  live.reply({ toolCall: { functionCalls: [{ id: '1', name: 'fill_expense', args }] } }, false);
  await expect(session.result).resolves.toEqual(args);
  expect(live.closed).toBe(true);
});

it('지출마다 함수를 따로 불러도 한 목록으로 모은다', async () => {
  const { session } = start();
  const live = await socket();
  live.open();
  live.reply({ setupComplete: {} });
  const call = (args?: object) => ({ name: 'fill_expense', args });
  const [meat, cafe, taxi] = [{ title: '고기' }, { title: '카페' }, { title: '택시' }];
  live.reply({
    toolCall: { functionCalls: [call(meat), { name: 'other' }, call({ expenses: [cafe, taxi] })] },
  });
  await expect(session.result).resolves.toEqual({ expenses: [meat, cafe, taxi] });
});

it('연결되기 전에 끝내도 들은 것을 모두 보낸다. 함수 없이 차례가 끝나면 null', async () => {
  const { session } = start();
  const live = await socket();
  speak();
  session.finish();
  live.open();
  live.reply({ setupComplete: {} });
  expect(live.kinds()).toEqual(['setup', 'activityStart', 'audio', 'activityEnd']);
  live.reply({ serverContent: { turnComplete: true } });
  await expect(session.result).resolves.toBeNull();
});

it('멈춘 채 시작한 AudioContext 의 resume 이 끝나지 않아도 듣기를 시작한다', async () => {
  contextState = 'suspended';
  const { session, onRecording } = start();
  await socket();
  expect(onRecording).toHaveBeenCalledOnce();
  session.cancel();
});

it('권한 거부, 마이크 없음, 지원하지 않는 브라우저는 토큰을 쓰지 않는다', async () => {
  const requestToken = vi.fn(() => Promise.resolve(TOKEN));
  for (const [name, code] of [
    ['NotAllowedError', 'DENIED'],
    ['NotFoundError', 'NO_MIC'],
  ] as const) {
    getUserMedia.mockRejectedValueOnce(new DOMException('', name));
    await expect(start(requestToken).session.result).rejects.toMatchObject({ code });
  }
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  await expect(start(requestToken).session.result).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(requestToken).not.toHaveBeenCalled();
});

it('토큰을 받지 못하면 그 오류를 돌려주고 마이크를 끈다', async () => {
  const error = new ApiError(403, 'OCR_CODE_INVALID', '');
  const { session } = start(() => Promise.reject(error));
  await expect(session.result).rejects.toBe(error);
  expect(FakeSocket.last).toBeNull();
  expectReleased();
});

it('취소하면 마이크와 연결을 바로 닫고, 허용을 기다리던 마이크도 켜 두지 않는다', async () => {
  const { session } = start();
  const live = await socket();
  session.cancel();
  await expect(session.result).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(live.closed).toBe(true);
  expectReleased();

  track.stop.mockClear();
  let allow: (stream: object) => void = () => {};
  getUserMedia.mockReturnValueOnce(new Promise((resolve) => (allow = resolve)));
  const waiting = start().session;
  waiting.cancel();
  allow({ getTracks: () => [track] });
  await vi.waitFor(() => expect(track.stop).toHaveBeenCalled());
});

it('소리가 없으면 NO_SOUND, 연결이 끊기면 NETWORK', async () => {
  const silent = start().session;
  await socket();
  silent.finish();
  await expect(silent.result).rejects.toMatchObject({ code: 'NO_SOUND' });

  FakeSocket.last = null;
  const cut = start().session;
  (await socket()).onclose();
  await expect(cut.result).rejects.toMatchObject({ code: 'NETWORK' });
  expectReleased();
});

it('1분이 지나면 저절로 끝내고, 답이 없으면 기다리기를 멈춘다', async () => {
  vi.useFakeTimers();
  const { session, onFinish } = start();
  await vi.advanceTimersByTimeAsync(0);
  const live = FakeSocket.last as FakeSocket | null;
  live?.open();
  live?.reply({ setupComplete: {} });
  speak();
  await vi.advanceTimersByTimeAsync(VOICE_MAX_MS - 1);
  expect(onFinish).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onFinish).toHaveBeenCalledOnce();
  expect(live?.kinds().at(-1)).toBe('activityEnd');
  const rejected = expect(session.result).rejects.toMatchObject({ code: 'NETWORK' });
  await vi.advanceTimersByTimeAsync(30_000);
  await rejected;
  expect(live?.closed).toBe(true);
});
