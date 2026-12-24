import { describe, expect, it } from 'vitest';
import { createDownsampler, encodePcm, VOICE_RATE } from '../voice-audio';

const decode = (text: string): number[] => {
  const bytes = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Array.from({ length: bytes.length / 2 }, (_, i) => view.getInt16(i * 2, true));
};

describe('16kHz 로 낮추기', () => {
  it.each([16_000, 22_050, 44_100, 48_000, 96_000, 8_000])(
    '%iHz 1초는 조각 크기와 관계없이 16,000개 안팎이고 값이 유지된다',
    (rate) => {
      for (const size of [128, 2048, 4096]) {
        const run = createDownsampler(rate);
        let count = 0;
        for (let at = 0; at < rate; at += size) {
          const output = run(new Float32Array(Math.min(size, rate - at)).fill(0.5));
          count += output.length;
          for (const sample of output) expect(sample).toBeCloseTo(0.5);
        }
        expect(Math.abs(count - VOICE_RATE)).toBeLessThanOrEqual(2);
      }
    },
  );

  it('나눠 넣어도 한 번에 넣은 것과 같다', () => {
    const wave = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 20));
    const whole = [...createDownsampler(44_100)(wave)];
    const run = createDownsampler(44_100);
    const parts = Array.from({ length: 48 }, (_, i) => [
      ...run(wave.slice(i * 100, i * 100 + 100)),
    ]).flat();
    expect(Math.abs(parts.length - whole.length)).toBeLessThanOrEqual(1);
    parts.forEach((value, i) => expect(value).toBeCloseTo(whole[i] ?? NaN, 4));
  });
});

it('PCM 은 16비트 little-endian 이고 범위를 넘는 값은 자른다', () => {
  expect(decode(encodePcm(new Float32Array([0, 1, -1, 2, -2, 0.5])))).toEqual([
    0, 32_767, -32_768, 32_767, -32_768, 16_384,
  ]);
  expect(decode(encodePcm(new Float32Array(10_000)))).toHaveLength(10_000);
});
