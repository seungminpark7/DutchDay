/**
 * '말로 적기': 마이크 → 16kHz PCM → Gemini Live API(WebSocket) → 지출 JSON.
 *
 * - 소리는 이 파일의 메모리에만 있고 저장하지 않는다. 서버(Worker)도 거치지 않는다.
 * - 모델·지시문·함수는 일회용 토큰에 묶여 있다(src/worker/routes/voice.ts). 결과는 함수 호출의 인자로 온다.
 * - 모델이 소리를 보내도 재생하지 않고 버린다.
 * - 끝나면(성공, 실패, 취소) 마이크 트랙, AudioContext, WebSocket 을 모두 닫는다.
 */
import type { VoiceToken } from '../lib/api-types';
import { isRecord } from '../lib/storage';
import { createDownsampler, encodePcm, VOICE_MIME, VOICE_RATE } from '../lib/voice-audio';
import { VOICE_MAX_MS } from '../lib/voice-draft';
import workletUrl from './voice-worklet.js?url&no-inline';

const LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
/** 연결하고 설정을 확인받는 시간. */
const CONNECT_MS = 10_000;
/** 말을 끝낸 뒤 답을 기다리는 시간. 여러 건을 말하면 답이 길어진다. */
const ANSWER_MS = 30_000;
/** 한 번에 보내는 소리(0.1초). */
const CHUNK = VOICE_RATE / 10;

export type VoiceErrorCode =
  'UNSUPPORTED' | 'DENIED' | 'NO_MIC' | 'NO_SOUND' | 'NETWORK' | 'CANCELLED';

export class VoiceError extends Error {
  readonly code: VoiceErrorCode;

  constructor(code: VoiceErrorCode) {
    super(code);
    this.name = 'VoiceError';
    this.code = code;
  }
}

export interface VoiceSession {
  /** 함수 호출의 인자. 모델이 채울 것이 없다고 답했으면 null. 실패하면 VoiceError 나 requestToken 의 오류. */
  readonly result: Promise<unknown>;
  /** 말을 마쳤다. 마이크를 바로 끄고 답을 기다린다. */
  readonly finish: () => void;
  readonly cancel: () => void;
}

async function openMicrophone(): Promise<MediaStream> {
  // 보안 연결이 아니거나 오래된 인앱 브라우저에는 mediaDevices 가 없다.
  const devices = navigator.mediaDevices as MediaDevices | undefined;
  if (!devices?.getUserMedia || typeof AudioContext === 'undefined') {
    throw new VoiceError('UNSUPPORTED');
  }
  try {
    return await devices.getUserMedia({ audio: true });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    throw new VoiceError(
      name === 'NotAllowedError' || name === 'SecurityError' ? 'DENIED' : 'NO_MIC',
    );
  }
}

/** AudioWorklet 을 먼저 쓰고, 없거나 불러오지 못하면 ScriptProcessorNode 를 쓴다. */
async function capture(
  context: AudioContext,
  stream: MediaStream,
  onSamples: (samples: Float32Array) => void,
): Promise<void> {
  const source = context.createMediaStreamSource(stream);
  let node: AudioNode;
  try {
    await context.audioWorklet.addModule(workletUrl);
    const worklet = new AudioWorkletNode(context, 'voice-capture');
    worklet.port.onmessage = ({ data }: MessageEvent<Float32Array>) => onSamples(data);
    node = worklet;
  } catch {
    const processor = context.createScriptProcessor(4096, 1, 1);
    // 이벤트의 버퍼는 다시 쓰이므로 복사한다.
    processor.onaudioprocess = ({ inputBuffer }) =>
      onSamples(inputBuffer.getChannelData(0).slice());
    node = processor;
  }
  source.connect(node);
  // 출력에 이어야 처리가 도는 브라우저가 있다. 두 노드 모두 소리를 내보내지 않으므로 조용하다.
  node.connect(context.destination);
  // iOS 는 멈춘 채로 시작할 수 있다. resume 이 끝나지 않는 경우가 있어 기다리지 않는다.
  if (context.state === 'suspended') void context.resume().catch(() => {});
}

function parseMessage(data: unknown): Record<string, unknown> {
  try {
    const text =
      typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer | Uint8Array);
    const message: unknown = JSON.parse(text);
    return isRecord(message) ? message : {};
  } catch {
    return {};
  }
}

/**
 * toolCall 메시지에서 fill_expense 의 인자. 부르지 않았으면 undefined. 한 번만 부르라고 했지만 지출마다
 * 따로 불렀으면 한 목록으로 모은다.
 */
function expenseArgs({ toolCall }: Record<string, unknown>): unknown {
  const calls: unknown = isRecord(toolCall) ? toolCall.functionCalls : null;
  const found = (Array.isArray(calls) ? calls : []).flatMap((item: unknown) =>
    isRecord(item) && item.name === 'fill_expense' ? [item.args ?? {}] : [],
  );
  if (found.length < 2) return found[0];
  return {
    expenses: found.flatMap((args: unknown) =>
      isRecord(args) && Array.isArray(args.expenses) ? (args.expenses as unknown[]) : [args],
    ),
  };
}

export function startVoice({
  requestToken,
  onRecording,
  onFinish,
}: {
  requestToken: () => Promise<VoiceToken>;
  /** 마이크가 켜져 듣기 시작했다. */
  onRecording: () => void;
  /** 말을 마쳤거나 시간이 다 돼 답을 기다린다. */
  onFinish: () => void;
}): VoiceSession {
  const { promise: result, resolve, reject } = deferred<unknown>();
  const cleanups: (() => void)[] = [];
  let settled = false;
  let finished = false;
  let stopMicrophone = (): void => {};
  let socket: WebSocket | null = null;
  /** 서버가 설정을 받아들였다. 그 전에 들은 소리는 모아 두었다가 보낸다. */
  let ready = false;
  let pending: Float32Array[] = [];
  let heard = 0;

  const settle = (done: () => void): void => {
    if (settled) return;
    settled = true;
    stopMicrophone();
    for (const cleanup of cleanups) cleanup();
    pending = [];
    done();
  };
  const fail = (error: unknown): void => settle(() => reject(error));
  const after = (ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(run, ms);
    const clear = (): void => clearTimeout(timer);
    cleanups.push(clear);
    return clear;
  };
  const send = (message: object): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  const flush = (all: boolean): void => {
    if (!ready) return;
    const length = pending.reduce((sum, item) => sum + item.length, 0);
    if (length === 0 || (!all && length < CHUNK)) return;
    const samples = new Float32Array(length);
    let at = 0;
    for (const item of pending) {
      samples.set(item, at);
      at += item.length;
    }
    pending = [];
    send({ realtimeInput: { audio: { data: encodePcm(samples), mimeType: VOICE_MIME } } });
  };

  const endTurn = (): void => {
    flush(true);
    send({ realtimeInput: { activityEnd: {} } });
    after(ANSWER_MS, () => fail(new VoiceError('NETWORK')));
  };

  const finish = (): void => {
    if (finished || settled) return;
    finished = true;
    stopMicrophone();
    if (heard === 0) return fail(new VoiceError('NO_SOUND'));
    onFinish();
    if (ready) endTurn();
  };

  const connect = ({ token, model }: VoiceToken): void => {
    const live = new WebSocket(`${LIVE_URL}?access_token=${encodeURIComponent(token)}`);
    live.binaryType = 'arraybuffer';
    socket = live;
    cleanups.push(() => live.close(1000));
    const connected = after(CONNECT_MS, () => fail(new VoiceError('NETWORK')));
    // 설정은 토큰에 묶여 있어 여기서 보낸 것은 쓰이지 않지만, 첫 메시지는 setup 이어야 한다.
    live.onopen = () => send({ setup: { model } });
    live.onmessage = ({ data }) => {
      const message = parseMessage(data);
      if ('setupComplete' in message && !ready) {
        connected();
        ready = true;
        send({ realtimeInput: { activityStart: {} } });
        if (finished) endTurn();
        else flush(false);
        return;
      }
      const args = expenseArgs(message);
      if (args !== undefined) return settle(() => resolve(args));
      const { serverContent } = message;
      if (finished && isRecord(serverContent) && serverContent.turnComplete === true) {
        settle(() => resolve(null));
      }
    };
    live.onerror = () => fail(new VoiceError('NETWORK'));
    live.onclose = () => fail(new VoiceError('NETWORK'));
  };

  const run = async (): Promise<void> => {
    const stream = await openMicrophone();
    stopMicrophone = () => {
      for (const track of stream.getTracks()) track.stop();
    };
    if (settled) return stopMicrophone();
    const context = new AudioContext();
    stopMicrophone = () => {
      for (const track of stream.getTracks()) track.stop();
      if (context.state !== 'closed') void context.close().catch(() => {});
    };
    const downsample = createDownsampler(context.sampleRate);
    await capture(context, stream, (samples) => {
      if (finished || settled) return;
      const converted = downsample(samples);
      heard += converted.length;
      pending.push(converted);
      flush(false);
    });
    if (settled) return;
    // 전화가 오거나 마이크를 뽑으면 그때까지 들은 것으로 끝낸다.
    for (const track of stream.getTracks()) track.addEventListener('ended', finish);
    after(VOICE_MAX_MS, finish);
    onRecording();
    const token = await requestToken();
    if (!settled) connect(token);
  };
  run().catch(fail);

  return { result, finish, cancel: () => fail(new VoiceError('CANCELLED')) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
