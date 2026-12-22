export function formatWon(amount: number): string {
  return `${amount.toLocaleString('ko-KR')}원`;
}

/** 사용자의 현지 날짜 YYYY-MM-DD (BACKEND_0C.md §2 expense_date). */
export function localDate(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function defaultQuickTitle(now: Date): string {
  return `${now.getMonth() + 1}월 ${now.getDate()}일 N빵`;
}
