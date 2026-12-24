import { describe, expect, it } from 'vitest';
import type { RoundingMode, RoundingUnit } from '../api-types';
import { roundingHint } from '../rounding-hint';

const MODES: readonly RoundingMode[] = ['nearest', 'floor', 'ceil'];

describe('금액 맞춤 방식 설명', () => {
  it('1원 단위는 방식과 상관없이 정확히 나눈다고 말한다', () => {
    for (const mode of MODES) {
      expect(roundingHint(1, mode)).toBe('1원 단위에서는 끝자리 맞춤 없이 정확히 나눠요.');
    }
  });

  it.each<[RoundingUnit, RoundingMode, string]>([
    [10, 'nearest', '가장 가까운 10원 단위로 맞춰요. (예: 1,235원 → 1,240원)'],
    [100, 'nearest', '가장 가까운 100원 단위로 맞춰요. (예: 1,250원 → 1,300원)'],
    [1000, 'nearest', '가장 가까운 1000원 단위로 맞춰요. (예: 1,500원 → 2,000원)'],
    [10, 'floor', '10원 미만 자투리를 버려요. (예: 1,235원 → 1,230원)'],
    [100, 'floor', '100원 미만 자투리를 버려요. (예: 1,250원 → 1,200원)'],
    [1000, 'floor', '1000원 미만 자투리를 버려요. (예: 1,500원 → 1,000원)'],
    [10, 'ceil', '10원 미만 자투리가 있으면 올려요. (예: 1,231원 → 1,240원)'],
    [100, 'ceil', '100원 미만 자투리가 있으면 올려요. (예: 1,210원 → 1,300원)'],
    [1000, 'ceil', '1000원 미만 자투리가 있으면 올려요. (예: 1,100원 → 2,000원)'],
  ])('%i원 %s', (unit, mode, text) => {
    expect(roundingHint(unit, mode)).toBe(text);
  });
});
