/** 입력 중인 금액을 한글 단위로 읽어 준다. 200000 → '20만원', 12500 → '1만 2천 5백원'. */

const UNITS = ['', '만', '억', '조'] as const;

/** 1~9999 를 천·백 단위로 끊는다. 십의 자리 아래는 숫자로 둔다. */
function group(value: number): string {
  const thousands = Math.floor(value / 1000);
  const hundreds = Math.floor((value % 1000) / 100);
  const rest = value % 100;
  return [thousands && `${thousands}천`, hundreds && `${hundreds}백`, rest && String(rest)]
    .filter(Boolean)
    .join(' ');
}

/** 양의 정수가 아니면 빈 값. */
export function koreanWon(amount: number): string {
  if (!Number.isSafeInteger(amount) || amount <= 0) return '';
  const parts: string[] = [];
  let rest = amount;
  for (const unit of UNITS) {
    const value = unit === '조' ? rest : rest % 10_000;
    if (value > 0) parts.unshift(`${group(value)}${unit}`);
    rest = Math.floor(rest / 10_000);
  }
  return `${parts.join(' ')}원`;
}
