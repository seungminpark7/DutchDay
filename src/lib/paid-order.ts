/** 인식한 결제를 오래된 순으로 놓는다. 카드·은행 앱의 목록은 보통 최신이 위에 있다. */
import type { ReceiptDraft } from './api-types';

const DAY = 24 * 60;
/** 저녁 모임이 자정을 넘겼는지 보는 때. 시각만 알 때 18시 이후와 6시 전이 함께 있으면 한 모임이다. */
const EVENING = 18 * 60;
const DAWN = 6 * 60;

interface PaidAt {
  /** 1970년부터 센 날. 날짜를 모르면 null. */
  readonly day: number | null;
  /** 0시부터 센 분. */
  readonly minute: number;
}

function parsePaidAt(text: string | null | undefined): PaidAt | null {
  const [, date, hour, minute] =
    /^(?:(\d{4}-\d\d-\d\d) )?([01]\d|2[0-3]):([0-5]\d)$/.exec(text ?? '') ?? [];
  if (hour === undefined || minute === undefined) return null;
  const day = date === undefined ? null : Date.parse(date) / (DAY * 60_000);
  return Number.isNaN(day) ? null : { day, minute: Number(hour) * 60 + Number(minute) };
}

/**
 * 결제 시각을 아는 건이 둘 이상이면 오래된 순으로 놓는다. 같은 시각은 원래 순서를 지키고, 시각을 모르는 건은
 * 제자리에 둔다. 시각만 아는 건은 날짜를 아는 가장 이른 건과 같은 날 저녁의 결제로 본다.
 */
export function sortByPaidAt<T extends Pick<ReceiptDraft, 'paid_at'>>(
  drafts: readonly T[],
): readonly T[] {
  const paid = drafts.map((draft) => parsePaidAt(draft.paid_at));
  const known = paid.filter((at) => at !== null);
  if (known.length < 2) return drafts;
  const overnight =
    known.some(({ minute }) => minute >= EVENING) && known.some(({ minute }) => minute < DAWN);
  /** 새벽이면 전날 저녁에 이어진 것이다. */
  const carried = (minute: number): number => (overnight && minute < DAWN ? 1 : 0);
  const days = known.flatMap(({ day, minute }) => (day === null ? [] : [day - carried(minute)]));
  const evening = days.length > 0 ? Math.min(...days) : 0;
  const sorted = drafts
    .flatMap((draft, index) => {
      const at = paid[index];
      return at ? [{ draft, at: (at.day ?? evening + carried(at.minute)) * DAY + at.minute }] : [];
    })
    .sort((a, b) => a.at - b.at)
    .values();
  return drafts.map((draft, index) =>
    paid[index] ? (sorted.next().value?.draft ?? draft) : draft,
  );
}
