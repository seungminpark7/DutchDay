import { CalcError } from './errors';
import type {
  NetBalance,
  RoundingMode,
  RoundingOptions,
  RoundingResult,
  RoundingUnit,
} from './types';
import { assertBalances, assertMember, compareId } from './validate';

const UNITS: readonly number[] = [1, 10, 100, 1000];
const MODES: readonly string[] = ['floor', 'ceil', 'nearest'];

function assertRounding(unit: RoundingUnit, mode: RoundingMode): void {
  if (!UNITS.includes(unit)) {
    throw new CalcError('ROUNDING_UNIT_INVALID', `반올림 단위가 잘못되었습니다: ${String(unit)}`);
  }
  if (!MODES.includes(mode)) {
    throw new CalcError('ROUNDING_MODE_INVALID', `반올림 모드가 잘못되었습니다: ${String(mode)}`);
  }
}

/**
 * 부호 있는 정수를 단위로 반올림한다.
 * floor 는 -∞ 방향, ceil 은 +∞ 방향, nearest 는 floor(x / unit + 0.5) 와 같다.
 * 나눗셈 오차를 피하려고 나머지 연산만 쓴다.
 */
export function roundSigned(value: number, unit: RoundingUnit, mode: RoundingMode): number {
  assertRounding(unit, mode);
  if (!Number.isSafeInteger(value)) {
    throw new CalcError('BALANCE_INVALID', `잔액은 정수여야 합니다: ${String(value)}`);
  }
  const remainder = ((value % unit) + unit) % unit;
  const lower = value - remainder;
  const roundUp = mode === 'ceil' ? remainder > 0 : mode === 'nearest' && remainder * 2 >= unit;
  return roundUp ? lower + unit : lower;
}

/**
 * 최종 순잔액에 반올림을 한 번만 적용한다.
 * 흡수자를 뺀 전원을 반올림하고, 흡수자는 합계가 0 이 되도록 잔차를 떠안는다.
 * 그 결과 흡수자의 부호가 양↔음으로 뒤집히면 전원을 1원 단위(원래 잔액)로 되돌린다.
 */
export function applyRounding(
  balances: readonly NetBalance[],
  { unit, mode, absorberId }: RoundingOptions,
): RoundingResult {
  assertRounding(unit, mode);
  assertBalances(balances);
  assertMember(new Set(balances.map((balance) => balance.memberId)), absorberId);

  const raw = balances
    .map(({ memberId, net }) => ({ memberId, net }))
    .sort((a, b) => compareId(a.memberId, b.memberId));

  let othersSum = 0;
  let absorberRaw = 0;
  for (const { memberId, net } of raw) {
    if (memberId === absorberId) absorberRaw = net;
    else othersSum += roundSigned(net, unit, mode);
  }
  const absorberNet = 0 - othersSum;

  if ((absorberRaw > 0 && absorberNet < 0) || (absorberRaw < 0 && absorberNet > 0)) {
    return { balances: raw, appliedUnit: 1, fallbackApplied: true };
  }
  return {
    balances: raw.map(({ memberId, net }) => ({
      memberId,
      net: memberId === absorberId ? absorberNet : roundSigned(net, unit, mode),
    })),
    appliedUnit: unit,
    fallbackApplied: false,
  };
}
