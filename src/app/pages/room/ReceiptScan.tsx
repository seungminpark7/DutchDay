/**
 * 영수증 촬영이나 사진 선택 → 압축 → 인식. 사진은 이 함수 안의 메모리에만 있고, 찍은 사진은 갤러리에도
 * 남기지 않는다.
 */
import { Camera, Image } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import type { ReceiptDraft } from '../../../lib/api-types';
import {
  compressReceipt,
  PHOTO_INPUT,
  RECEIPT_INPUT,
  ReceiptError,
} from '../../../lib/receipt-image';
import { canvasImageTools } from '../../image-tools';
import { Button, ErrorText } from '../../components/ui';
import { ocrCode } from '../../services';
import { OcrCodeSheet } from './OcrCodeSheet';

const IMAGE_MESSAGE = '사진을 읽지 못했어요. 다시 찍거나 다른 사진을 골라 주세요.';

type Source = 'camera' | 'photo';

export function ReceiptScan({
  scan: send,
  requiresCode,
  paused,
  onStart,
  onDisabled,
  onDraft,
}: {
  /** 압축한 사진을 인식에 보낸다. 방과 빠른 정산이 부르는 주소가 다르다. */
  scan: (image: Blob, code: string | null) => Promise<{ draft: ReceiptDraft }>;
  /** 이 서버는 사용 코드를 아는 사람에게만 인식을 연다. */
  requiresCode: boolean;
  /** 다른 입력을 받는 동안 버튼을 막는다. */
  paused: boolean;
  /** 카메라나 사진 목록을 열기 직전. 돌아왔을 때 화면이 새로 열려도 시트가 남게 한다. */
  onStart: () => void;
  /** 서버가 그사이 인식을 껐다. */
  onDisabled: () => void;
  onDraft: (draft: ReceiptDraft) => void;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 사용 코드를 묻는 중. 확인되면 source 를 연다. rejected 면 저장한 코드를 서버가 거부했다. */
  const [asking, setAsking] = useState<{ source: Source; rejected: boolean } | null>(null);
  /** 코드를 확인하는 사이 브라우저가 '누른 동작'으로 보지 않으면 카메라가 열리지 않을 수 있다. */
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const scan = async (file: File, source: Source): Promise<void> => {
    setBusy(true);
    setVerified(false);
    setError(null);
    try {
      const { blob } = await compressReceipt(file, canvasImageTools);
      const { draft } = await send(blob, ocrCode.get());
      // 그 사이 시트를 닫았으면 버린다.
      if (mounted.current) onDraft(draft);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'OCR_DISABLED') onDisabled();
      else if (caught instanceof ApiError && caught.code === 'OCR_CODE_INVALID') {
        ocrCode.clear();
        setAsking({ source, rejected: true });
      } else if (caught instanceof ApiError) setError(caught.message);
      else setError(caught instanceof ReceiptError ? IMAGE_MESSAGE : '영수증을 읽지 못했어요.');
    } finally {
      if (mounted.current) setBusy(false);
    }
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
            const file = event.target.files?.[0];
            // 같은 사진을 다시 고를 수 있게 비운다.
            event.target.value = '';
            if (file) void scan(file, source);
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
            <p role="status" className="font-semibold">
              영수증을 읽는 중…
            </p>
          )}
          {verified && !busy && (
            <p role="status" className="text-sm font-semibold text-receive">
              코드를 확인했어요. 화면이 열리지 않으면 버튼을 다시 눌러 주세요.
            </p>
          )}
          <ErrorText>{error}</ErrorText>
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
