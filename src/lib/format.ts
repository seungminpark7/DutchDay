export function formatWon(amount: number): string {
  return `${amount.toLocaleString('ko-KR')}원`;
}

/** 사용자의 현지 날짜 YYYY-MM-DD (BACKEND_0C.md §2 expense_date). */
export function localDate(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function defaultQuickTitle(now: Date): string {
  return `${now.getMonth() + 1}월 ${now.getDate()}일 정산`;
}

/** '오후 3:05'. 오늘이 아니면 날짜도 적는다. */
export function timeLabel(at: number, now: Date): string {
  const time = new Date(at);
  const hours = time.getHours();
  const clock = `${hours < 12 ? '오전' : '오후'} ${hours % 12 || 12}:${String(time.getMinutes()).padStart(2, '0')}`;
  const day =
    localDate(time) === localDate(now) ? '' : `${time.getMonth() + 1}월 ${time.getDate()}일 `;
  return `${day}${clock}`;
}

/** 계정과 마지막으로 맞춘 시각. */
export const syncedLabel = (at: number, now: Date): string => `동기화 완료 · ${timeLabel(at, now)}`;
