/** 금액 맞춤 방식 버튼 아래의 한 줄 설명. 예시는 고른 단위를 따라간다. */
import type { RoundingMode, RoundingUnit } from './api-types';

type CoarseUnit = Exclude<RoundingUnit, 1>;

/** [맞추기 전, 맞춘 뒤] */
const EXAMPLES: Record<RoundingMode, Record<CoarseUnit, readonly [string, string]>> = {
  nearest: { 10: ['1,235', '1,240'], 100: ['1,250', '1,300'], 1000: ['1,500', '2,000'] },
  floor: { 10: ['1,235', '1,230'], 100: ['1,250', '1,200'], 1000: ['1,500', '1,000'] },
  ceil: { 10: ['1,231', '1,240'], 100: ['1,210', '1,300'], 1000: ['1,100', '2,000'] },
};

const SENTENCE: Record<RoundingMode, (unit: CoarseUnit) => string> = {
  nearest: (unit) => `가장 가까운 ${unit}원 단위로 맞춰요.`,
  floor: (unit) => `${unit}원 미만 자투리를 버려요.`,
  ceil: (unit) => `${unit}원 미만 자투리가 있으면 올려요.`,
};

export function roundingHint(unit: RoundingUnit, mode: RoundingMode): string {
  if (unit === 1) return '1원 단위에서는 끝자리 맞춤 없이 정확히 나눠요.';
  const [before, after] = EXAMPLES[mode][unit];
  return `${SENTENCE[mode](unit)} (예: ${before}원 → ${after}원)`;
}
