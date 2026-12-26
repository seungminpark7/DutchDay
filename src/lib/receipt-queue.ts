/**
 * 영수증 사진 여러 장을 한 장씩 차례로 인식한다. 사진 한 장에서 영수증이 여럿 나올 수 있다. 한 요청에 묶지 않아 Worker 의 CPU 상한과 호출 상한을 그대로
 * 지킨다. 한 장이 실패해도 이어 가고, 다음 장도 실패할 오류면 멈춘다. 이미 읽은 것은 늘 돌려준다.
 */
import { ApiError } from './api';
import type { ReceiptAnswer, ReceiptDraft } from './api-types';
import { MAX_RECEIPTS, ReceiptError } from './receipt-image';

const IMAGE_MESSAGE = '사진을 읽지 못했어요. 다시 찍거나 다른 사진을 골라 주세요.';

export const receiptMessage = (error: unknown): string =>
  error instanceof ApiError
    ? error.message
    : error instanceof ReceiptError
      ? IMAGE_MESSAGE
      : '영수증을 읽지 못했어요.';

/** 사진 탓이 아니라서 다음 장도 똑같이 실패할 오류: 한도, 사용 코드와 키, 꺼진 기능, 잠기거나 없는 방. */
const stopsQueue = (error: unknown): boolean =>
  error instanceof ApiError &&
  ([401, 403, 404, 409, 426, 429].includes(error.status) ||
    error.code === 'OCR_DISABLED' ||
    error.code === 'GEMINI_KEY_INVALID');

/** 확인 시트에서 금액과 견줘 볼 사진. 인식에 보낸 압축본이며, 시트를 닫을 때까지 메모리에만 둔다. */
export interface ReceiptPhoto {
  readonly blob: Blob;
  /** 고른 사진 가운데 몇 번째인지. 1부터 센다. */
  readonly at: number;
  /** 그 사진의 영수증 of 장 가운데 nth 번째. */
  readonly nth: number;
  readonly of: number;
}

export type ScannedReceipt = ReceiptDraft & { readonly photo?: ReceiptPhoto };

/** 사진 한 장을 읽은 결과. */
export interface PhotoScan {
  readonly blob: Blob;
  readonly drafts: readonly ReceiptDraft[];
}

export const draftsOf = ({ draft, drafts }: ReceiptAnswer): readonly ReceiptDraft[] =>
  drafts && drafts.length > 0 ? drafts : [draft];

/** 읽은 영수증마다 어느 사진에서 나왔는지 붙인다. */
export const withPhoto = ({ blob, drafts }: PhotoScan, at: number): ScannedReceipt[] =>
  drafts.map((draft, index) => ({
    ...draft,
    photo: { blob, at, nth: index + 1, of: drafts.length },
  }));

export interface ReceiptScans {
  /** 고른 사진의 순서대로, 사진 안에서는 읽은 순서대로 이어 붙인다. */
  readonly drafts: readonly ScannedReceipt[];
  /** 읽지 못한 사진. at 은 1부터 센 순서. */
  readonly failures: readonly { readonly at: number; readonly message: string }[];
  /** 끝까지 읽지 않았으면 그 까닭과 남은 장수. error 가 없으면 사용자가 취소했다. */
  readonly stopped: { readonly left: number; readonly error?: unknown } | null;
}

export async function scanReceipts<T>(
  files: readonly T[],
  scan: (file: T) => Promise<PhotoScan>,
  { signal, onProgress = () => {} }: { signal: AbortSignal; onProgress?: (at: number) => void },
): Promise<ReceiptScans> {
  const drafts: ScannedReceipt[] = [];
  const failures: { at: number; message: string }[] = [];
  // 읽던 사진의 답을 기다리지 않고 바로 멈춘다. 늦게 온 답은 버린다.
  const cancelled = new Promise<null>((resolve) => {
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
  for (const [index, file] of files.entries()) {
    const left = files.length - index;
    if (signal.aborted) return { drafts, failures, stopped: { left } };
    onProgress(index + 1);
    try {
      const read = await Promise.race([scan(file), cancelled]);
      if (read === null) return { drafts, failures, stopped: { left } };
      drafts.push(...withPhoto(read, index + 1));
    } catch (error) {
      if (stopsQueue(error)) return { drafts, failures, stopped: { left, error } };
      failures.push({ at: index + 1, message: receiptMessage(error) });
    }
  }
  return { drafts, failures, stopped: null };
}

/** 읽지 못한 사진과 읽지 않은 사진의 안내. picked 는 사용자가 고른 장수. */
export function scanNotes({ failures, stopped }: ReceiptScans, picked: number): string[] {
  return [
    ...(picked > MAX_RECEIPTS
      ? [`사진은 한 번에 ${MAX_RECEIPTS}장까지예요. 앞의 ${MAX_RECEIPTS}장만 읽었어요.`]
      : []),
    ...failures.map(({ at, message }) => `${at}번째 사진: ${message}`),
    ...(stopped === null
      ? []
      : [
          stopped.error === undefined
            ? `취소해서 ${stopped.left}장은 읽지 않았어요.`
            : `${receiptMessage(stopped.error)} (${stopped.left}장을 읽지 못했어요)`,
        ]),
  ];
}
