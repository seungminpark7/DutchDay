/** 금액 맞춤 방식 버튼 아래의 한 줄 설명. 예시는 고른 단위를 따라간다. */
import type { RoundingMode, RoundingUnit } from './api-types';

type CoarseUnit = Exclude<RoundingUnit, 1>;

/** 반올림의 예. [맞추기 전, 맞춘 뒤] */
const EXAMPLES: Record<CoarseUnit, readonly [string, string]> = {
  10: ['1,235', '1,240'],
  100: ['1,250', '1,300'],
  1000: ['1,500', '2,000'],
};

/** 내림·올림은 지출이 아니라 최종 순잔액에 적용되므로 받는 쪽과 보내는 쪽을 함께 말한다. */
export function roundingHint(unit: RoundingUnit, mode: RoundingMode): string {
  if (unit === 1) return '1원 단위에서는 끝자리 맞춤 없이 정확히 나눠요.';
  if (mode === 'floor') {
    return `${unit}원 미만 자투리를 내려요. 받을 돈은 줄고 보낼 돈은 조금 늘어날 수 있어요.`;
  }
  if (mode === 'ceil') {
    return `${unit}원 미만 자투리를 올려요. 받을 돈은 늘고 보낼 돈은 조금 줄어들 수 있어요.`;
  }
  const [before, after] = EXAMPLES[unit];
  return `가장 가까운 ${unit}원 단위로 맞춰요. (예: ${before}원 → ${after}원)`;
}
