/** 금액 맞춤 방식 버튼 아래의 한 줄 설명. 예시는 고른 단위를 따라간다. */
import type { RoundingMode, RoundingUnit } from './api-types';

type CoarseUnit = Exclude<RoundingUnit, 1>;

/** 반올림의 예. [맞추기 전, 맞춘 뒤] */
const EXAMPLES: Record<CoarseUnit, readonly [string, string]> = {
  10: ['1,235', '1,240'],
  100: ['1,250', '1,300'],
  1000: ['1,500', '2,000'],
};

/**
 * 내림·올림은 지출이 아니라 총무를 뺀 사람들의 최종 순잔액에 적용되고, 남는 차액은 총무가 맡는다
 * (docs/RULES.md §5, §5.1). 그래서 총무 외의 받는 쪽과 보내는 쪽, 총무를 함께 말한다.
 */
export function roundingHint(unit: RoundingUnit, mode: RoundingMode): string {
  if (unit === 1) return '1원 단위에서는 끝자리 맞춤 없이 정확히 나눠요.';
  if (mode === 'floor') {
    return `${unit}원 미만 자투리를 내려요. 총무 외에는 받을 돈이 줄고 보낼 돈이 늘 수 있고, 차액은 총무가 맡아요.`;
  }
  if (mode === 'ceil') {
    return `${unit}원 미만 자투리를 올려요. 총무 외에는 받을 돈이 늘고 보낼 돈이 줄 수 있고, 차액은 총무가 맡아요.`;
  }
  const [before, after] = EXAMPLES[unit];
  return `가장 가까운 ${unit}원 단위로 맞춰요. (예: ${before}원 → ${after}원)`;
}
