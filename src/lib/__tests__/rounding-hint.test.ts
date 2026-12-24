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
    [10, 'floor', '10원 미만 자투리를 내려요. 받을 돈은 줄고 보낼 돈은 조금 늘어날 수 있어요.'],
    [100, 'floor', '100원 미만 자투리를 내려요. 받을 돈은 줄고 보낼 돈은 조금 늘어날 수 있어요.'],
    [1000, 'floor', '1000원 미만 자투리를 내려요. 받을 돈은 줄고 보낼 돈은 조금 늘어날 수 있어요.'],
    [10, 'ceil', '10원 미만 자투리를 올려요. 받을 돈은 늘고 보낼 돈은 조금 줄어들 수 있어요.'],
    [100, 'ceil', '100원 미만 자투리를 올려요. 받을 돈은 늘고 보낼 돈은 조금 줄어들 수 있어요.'],
    [1000, 'ceil', '1000원 미만 자투리를 올려요. 받을 돈은 늘고 보낼 돈은 조금 줄어들 수 있어요.'],
  ])('%i원 %s', (unit, mode, text) => {
    expect(roundingHint(unit, mode)).toBe(text);
  });
});
