import type { RoundingMode, RoundingUnit } from '../../lib/api-types';
import { roundingHint } from '../../lib/rounding-hint';

/** 390px 화면에서 한 줄에 들어가도록 작게 쓴다. 더 좁으면 낱말 사이에서 내려간다. */
export function RoundingHint({ unit, mode }: { unit: RoundingUnit; mode: RoundingMode }) {
  return <p className="text-xs tracking-tight text-sub">{roundingHint(unit, mode)}</p>;
}
