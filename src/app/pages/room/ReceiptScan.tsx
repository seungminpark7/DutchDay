/**
 * 영수증 촬영이나 사진 선택 → 압축 → 인식. 사진은 메모리에만 있고, 찍은 사진은 갤러리에도 남기지 않는다.
 * 영수증이 여럿이면 압축한 사진을 확인 시트에 넘겨 금액과 견줘 보게 하고, 시트를 닫으면 버린다.
 */
import { Camera, Image } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import type { ReceiptAnswer, ReceiptDraft } from '../../../lib/api-types';
import {
  compressReceipt,
  MAX_RECEIPTS,
  PHOTO_INPUT,
  RECEIPT_INPUT,
} from '../../../lib/receipt-image';
import {
  draftsOf,
  receiptMessage,
  scanNotes,
  scanReceipts,
  withPhoto,
} from '../../../lib/receipt-queue';
import type { PhotoScan, ScannedReceipt } from '../../../lib/receipt-queue';
import { canvasImageTools } from '../../image-tools';
import { Button, ErrorText } from '../../components/ui';
import { ocrCode } from '../../services';
import { OcrCodeSheet } from './OcrCodeSheet';

type Source = 'camera' | 'photo';

export function ReceiptScan({
  scan: send,
  requiresCode,
  paused,
  onStart,
  onDisabled,
  onDraft,
  onScanning,
  onDrafts,
}: {
  /** 압축한 사진을 인식에 보낸다. 방과 빠른 정산이 부르는 주소가 다르다. */
  scan: (image: Blob, code: string | null) => Promise<ReceiptAnswer>;
  /** 이 서버는 사용 코드를 아는 사람에게만 인식을 연다. */
  requiresCode: boolean;
  /** 다른 입력을 받는 동안 버튼을 막는다. */
  paused: boolean;
  /** 카메라나 사진 목록을 열기 직전. 돌아왔을 때 화면이 새로 열려도 시트가 남게 한다. */
  onStart: () => void;
  /** 서버가 그사이 인식을 껐다. */
  onDisabled: () => void;
  /** 사진 한 장에서 영수증 하나를 읽었다. */
  onDraft: (draft: ReceiptDraft) => void;
  /** 사진 여러 장을 읽는 동안 true. */
  onScanning: (scanning: boolean) => void;
  /** 사진 한 장에 영수증이 여럿이거나, 사진을 두 장 이상 골랐다. notes 는 읽지 못한 사진의 안내다. */
  onDrafts: (drafts: readonly ScannedReceipt[], notes: readonly string[]) => void;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const queue = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  /** 사진 여러 장 중 몇 번째를 읽는지. */
  const [progress, setProgress] = useState<{ at: number; of: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 사용 코드를 묻는 중. 확인되면 source 를 연다. rejected 면 저장한 코드를 서버가 거부했다. */
  const [asking, setAsking] = useState<{ source: Source; rejected: boolean } | null>(null);
  /** 코드를 확인하는 사이 브라우저가 '누른 동작'으로 보지 않으면 카메라가 열리지 않을 수 있다. */
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queue.current?.abort();
    };
  }, []);

  const read = async (file: File): Promise<PhotoScan> => {
    const { blob } = await compressReceipt(file, canvasImageTools);
    return { blob, drafts: draftsOf(await send(blob, ocrCode.get())) };
  };

  /** 다시 시도해도 소용없는 오류를 처리했으면 true. */
  const handled = (caught: unknown, source: Source, ask: boolean): boolean => {
    const code = caught instanceof ApiError ? caught.code : '';
    if (code === 'OCR_DISABLED') onDisabled();
    else if (code === 'OCR_CODE_INVALID') {
      ocrCode.clear();
      if (ask) setAsking({ source, rejected: true });
    } else return false;
    return true;
  };

  const scan = async (file: File, source: Source): Promise<void> => {
    setBusy(true);
    setVerified(false);
    setError(null);
    try {
      const result = await read(file);
      // 그 사이 시트를 닫았으면 버린다.
      if (!mounted.current) return;
      const [draft] = result.drafts;
      if (result.drafts.length > 1) onDrafts(withPhoto(result, 1), []);
      else if (draft) onDraft(draft);
    } catch (caught) {
      if (!handled(caught, source, true)) setError(receiptMessage(caught));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  /** 갤러리에서 두 장 이상 골랐다. 한 장씩 읽고, 읽은 것은 중간에 멈춰도 버리지 않는다. */
  const scanAll = async (picked: readonly File[]): Promise<void> => {
    const files = picked.slice(0, MAX_RECEIPTS);
    const controller = new AbortController();
    queue.current = controller;
    setBusy(true);
    onScanning(true);
    setVerified(false);
    setError(null);
    const result = await scanReceipts(files, read, {
      signal: controller.signal,
      onProgress: (at) => setProgress({ at, of: files.length }),
    });
    onScanning(false);
    // 그 사이 시트를 닫았으면 버린다.
    if (!mounted.current) return;
    queue.current = null;
    setBusy(false);
    setProgress(null);
    const notes = scanNotes(result, picked.length);
    const none = result.drafts.length === 0;
    if (!none) onDrafts(result.drafts, notes);
    if (!handled(result.stopped?.error, 'photo', none) && none) setError(notes.join('\n'));
  };

  /** 누른 동작 안에서 바로 불러야 브라우저가 카메라를 연다. */
  const open = (source: Source): void => {
    onStart();
    (source === 'camera' ? camera : photo).current?.click();
  };

  const start = (source: Source): void => {
    setError(null);
    setVerified(false);
    if (requiresCode && ocrCode.get() === null) setAsking({ source, rejected: false });
    else open(source);
  };

  // AutoFill 의 격자에 바로 놓인다. 버튼 둘은 첫 줄, 나머지는 order-1 로 아래 줄 전체를 쓴다.
  return (
    <>
      {(
        [
          ['camera', '영수증 사진', camera, RECEIPT_INPUT],
          ['photo', '갤러리나 파일의 영수증', photo, PHOTO_INPUT],
        ] as const
      ).map(([source, label, ref, props]) => (
        <input
          key={source}
          ref={ref}
          {...props}
          aria-label={label}
          className="hidden"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            const [file] = files;
            // 같은 사진을 다시 고를 수 있게 비운다.
            event.target.value = '';
            if (files.length > 1) void scanAll(files);
            else if (file) void scan(file, source);
          }}
        />
      ))}
      {(
        [
          ['camera', '영수증 촬영', Camera],
          ['photo', '사진 선택', Image],
        ] as const
      ).map(([source, label, Icon]) => (
        <Button
          key={source}
          className="flex items-center justify-center gap-1.5 px-1! whitespace-nowrap"
          disabled={busy || paused}
          onClick={() => start(source)}
        >
          <Icon aria-hidden size={20} className="shrink-0" />
          {label}
        </Button>
      ))}
      {(busy || verified || error !== null) && (
        <div className="order-1 col-span-full flex flex-col gap-1">
          {busy && (
            <div className="flex min-h-11 items-center justify-between gap-2">
              <p role="status" className="min-w-0 font-semibold">
                {progress ? `${progress.at}/${progress.of}장 인식 중…` : '영수증을 읽는 중…'}
              </p>
              {progress && (
                <Button className="shrink-0" onClick={() => queue.current?.abort()}>
                  인식 취소
                </Button>
              )}
            </div>
          )}
          {verified && !busy && (
            <p role="status" className="text-sm font-semibold text-receive">
              코드를 확인했어요. 화면이 열리지 않으면 버튼을 다시 눌러 주세요.
            </p>
          )}
          <div className="whitespace-pre-line">
            <ErrorText>{error}</ErrorText>
          </div>
        </div>
      )}
      {asking && (
        <OcrCodeSheet
          title="영수증 자동 인식 (시범 기능)"
          rejected={asking.rejected}
          onClose={() => setAsking(null)}
          onVerified={(code) => {
            ocrCode.save(code);
            setAsking(null);
            setVerified(true);
            open(asking.source);
          }}
        />
      )}
    </>
  );
}
