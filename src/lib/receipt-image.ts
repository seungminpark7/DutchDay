/**
 * 영수증 사진 줄이기.
 *
 * - 사진은 메모리에서만 다룬다. localStorage, IndexedDB, D1 어디에도 저장하지 않는다.
 * - capture 를 붙인 입력은 카메라를 바로 열며, 찍은 사진을 갤러리에 남기지 않는다(기기 동작).
 *   이미 찍은 사진은 capture 가 없는 입력으로 갤러리나 파일에서 고른다.
 * - 원본의 위치 정보(EXIF)는 Canvas 로 다시 그리면서 사라진다.
 * - Canvas 를 쓰는 부분은 src/app/image-tools.ts 에 있다. 여기에는 DOM 을 쓰지 않는다.
 */

/** `<input {...RECEIPT_INPUT}>` 로 쓴다. */
export const RECEIPT_INPUT = {
  type: 'file',
  accept: 'image/*',
  capture: 'environment',
} as const;
/** 갤러리·파일에서 고르는 입력. capture 가 있으면 휴대전화가 카메라만 연다. */
export const PHOTO_INPUT = { type: 'file', accept: 'image/*', multiple: true } as const;
/** 한 번에 읽는 사진 수. 서버의 분당 호출 상한(OCR_LIMITS)과 같다. */
export const MAX_RECEIPTS = 5;

/** 긴 변의 픽셀. 사진 한 장에 영수증 2~3장이 나란히 있어도 작은 숫자를 읽을 수 있는 크기다. */
export const RECEIPT_MAX_EDGE = 2048;
export const RECEIPT_MAX_BYTES = 500 * 1024;
/** 휴대전화 원본 사진보다 넉넉한 상한. */
export const RECEIPT_MAX_SOURCE_BYTES = 30 * 1024 * 1024;
/** 이보다 낮추면 숫자의 테두리가 뭉개지므로, 품질 대신 크기를 줄인다. */
const QUALITIES = [0.8, 0.7, 0.6, 0.5];
const EDGE_STEP = 0.8;
const MIN_EDGE = 640;

export type ReceiptMime = 'image/webp' | 'image/jpeg';

export interface ReceiptSource {
  readonly width: number;
  readonly height: number;
}

/** 브라우저 기능. 테스트에서는 가짜를 넣는다. */
export interface ImageTools<T extends ReceiptSource> {
  /** 사진의 회전 정보를 적용해 연다. 이미지가 아니면 던진다. */
  open(file: Blob): Promise<T>;
  /** 크기를 바꿔 압축한다. 지원하지 않는 형식이면 null 이거나 다른 형식의 Blob 을 돌려준다. */
  encode(image: T, size: ReceiptSource, mime: ReceiptMime, quality: number): Promise<Blob | null>;
  close(image: T): void;
}

export type ReceiptErrorCode = 'NOT_IMAGE' | 'TOO_LARGE' | 'UNREADABLE' | 'ENCODE_FAILED';

export class ReceiptError extends Error {
  readonly code: ReceiptErrorCode;

  constructor(code: ReceiptErrorCode) {
    super(code);
    this.name = 'ReceiptError';
    this.code = code;
  }
}

export interface ReceiptImage extends ReceiptSource {
  readonly blob: Blob;
  readonly mime: ReceiptMime;
}

/** 비율을 지키며 긴 변을 maxEdge 이하로 줄인다. 작은 사진은 키우지 않는다. */
export function fitSize({ width, height }: ReceiptSource, maxEdge: number): ReceiptSource {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** WebP 로 압축하고, 지원하지 않는 브라우저(구형 Safari)는 JPEG 로 한다. 품질, 크기 순으로 낮춘다. */
export async function compressReceipt<T extends ReceiptSource>(
  file: Blob,
  tools: ImageTools<T>,
  { maxEdge = RECEIPT_MAX_EDGE, maxBytes = RECEIPT_MAX_BYTES } = {},
): Promise<ReceiptImage> {
  if (!file.type.startsWith('image/')) throw new ReceiptError('NOT_IMAGE');
  if (file.size > RECEIPT_MAX_SOURCE_BYTES) throw new ReceiptError('TOO_LARGE');
  let image: T;
  try {
    image = await tools.open(file);
  } catch {
    throw new ReceiptError('UNREADABLE');
  }
  try {
    if (!(image.width > 0 && image.height > 0)) throw new ReceiptError('UNREADABLE');
    let mime: ReceiptMime = 'image/webp';
    for (let edge = maxEdge; ; edge = Math.max(MIN_EDGE, Math.round(edge * EDGE_STEP))) {
      const size = fitSize(image, edge);
      for (const quality of QUALITIES) {
        let blob = await tools.encode(image, size, mime, quality);
        // 지원하지 않는 형식을 청하면 브라우저는 PNG 를 돌려준다.
        if (blob?.type !== mime && mime === 'image/webp') {
          mime = 'image/jpeg';
          blob = await tools.encode(image, size, mime, quality);
        }
        if (!blob || blob.type !== mime) throw new ReceiptError('ENCODE_FAILED');
        if (blob.size <= maxBytes) return { blob, mime, ...size };
      }
      if (edge <= MIN_EDGE) throw new ReceiptError('TOO_LARGE');
    }
  } finally {
    tools.close(image);
  }
}
