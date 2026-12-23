/** 균등 분할의 1인당 금액. 몫은 정산 엔진이 나눈 값을 그대로 받는다. */
import { formatWon } from './format';

/** 남는 1원보다 크게 벌어지면(혼자 먹은 것 등) 한 줄로 말할 수 없어 null. */
export function perPersonLabel(shares: readonly number[]): string | null {
  if (shares.length === 0) return null;
  const low = Math.min(...shares);
  const high = Math.max(...shares);
  if (high <= 0 || high - low > 1) return null;
  const base = `${shares.length}명이 1인당 ${formatWon(low)}`;
  if (low === high) return base;
  return `${base} (${shares.filter((share) => share === high).length}명은 ${formatWon(high)})`;
}
