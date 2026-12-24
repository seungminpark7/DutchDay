/** 마이크 소리를 Gemini Live API 가 받는 형식(16kHz, 16비트 little-endian PCM, base64)으로 바꾼다. */

export const VOICE_RATE = 16_000;
export const VOICE_MIME = `audio/pcm;rate=${VOICE_RATE}`;

/**
 * 기기마다 다른 표본 속도(44.1kHz, 48kHz 등)를 16kHz 로 낮춘다. 구간의 평균을 써서 높은 소리가 잡음으로
 * 접히는 것을 줄인다. 조각의 경계에서 표본이 빠지거나 겹치지 않게 남은 것을 다음 조각에 이어 쓴다.
 */
export function createDownsampler(inputRate: number): (input: Float32Array) => Float32Array {
  const ratio = inputRate / VOICE_RATE;
  // 16kHz 보다 느린 마이크(블루투스 통화 등)는 가까운 표본을 되풀이한다.
  let rest = new Float32Array(0);
  /** rest 의 처음부터 다음 출력 구간이 시작하는 곳까지의 거리. */
  let offset = 0;
  return (input) => {
    const samples = new Float32Array(rest.length + input.length);
    samples.set(rest);
    samples.set(input, rest.length);
    const output = new Float32Array(Math.max(0, Math.floor((samples.length - offset) / ratio)));
    for (let i = 0; i < output.length; i += 1) {
      const start = Math.floor(offset + i * ratio);
      const end = Math.min(
        samples.length,
        Math.max(start + 1, Math.floor(offset + (i + 1) * ratio)),
      );
      let sum = 0;
      for (let at = start; at < end; at += 1) sum += samples[at] ?? 0;
      output[i] = sum / (end - start);
    }
    const next = offset + output.length * ratio;
    const used = Math.min(samples.length, Math.floor(next));
    rest = samples.slice(used);
    offset = next - used;
    return output;
  };
}

/** -1~1 의 소리를 base64 PCM 으로. 컴퓨터의 바이트 순서와 관계없이 little-endian 으로 적는다. */
export function encodePcm(samples: Float32Array): string {
  const view = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, index) => {
    const value = Math.max(-1, Math.min(1, sample));
    view.setInt16(index * 2, Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), true);
  });
  const bytes = new Uint8Array(view.buffer);
  let binary = '';
  // 인자가 너무 많으면 호출이 실패하는 브라우저가 있어 나눠 바꾼다.
  for (let at = 0; at < bytes.length; at += 4096) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 4096));
  }
  return btoa(binary);
}
