/** 영수증 촬영 → 압축 → 인식. 사진은 이 함수 안의 메모리에만 있고 갤러리에도 남기지 않는다. */
import { Camera } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import type { RoomKeys } from '../../../lib/api';
import type { ReceiptDraft } from '../../../lib/api-types';
import { compressReceipt, RECEIPT_INPUT, ReceiptError } from '../../../lib/receipt-image';
import { canvasImageTools } from '../../image-tools';
import { Button, ErrorText } from '../../components/ui';
import { api, ocrCode } from '../../services';
import { OcrCodeSheet } from './OcrCodeSheet';

const IMAGE_MESSAGE = '사진을 읽지 못했어요. 다시 찍어 주세요.';

export function ReceiptScan({
  roomId,
  keys,
  requiresCode,
  onStart,
  onDraft,
}: {
  roomId: string;
  keys: RoomKeys;
  /** 이 서버는 사용 코드를 아는 사람에게만 인식을 연다. */
  requiresCode: boolean;
  /** 카메라를 열기 직전. 돌아왔을 때 화면이 새로 열려도 시트가 남게 한다. */
  onStart: () => void;
  onDraft: (draft: ReceiptDraft) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 사용 코드를 묻는 중. rejected 면 서버가 거부해 다시 묻는다. */
  const [asking, setAsking] = useState<'first' | 'rejected' | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const scan = async (file: File): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { blob } = await compressReceipt(file, canvasImageTools);
      const { draft } = await api.scanReceipt(roomId, keys, blob, ocrCode.get());
      // 그 사이 시트를 닫았으면 버린다.
      if (mounted.current) onDraft(draft);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'OCR_DISABLED') setDisabled(true);
      else if (caught instanceof ApiError && caught.code === 'OCR_CODE_INVALID') {
        ocrCode.clear();
        setAsking('rejected');
      } else if (caught instanceof ApiError) setError(caught.message);
      else setError(caught instanceof ReceiptError ? IMAGE_MESSAGE : '영수증을 읽지 못했어요.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  /** 누른 동작 안에서 바로 불러야 브라우저가 카메라를 연다. */
  const openCamera = (): void => {
    onStart();
    input.current?.click();
  };

  if (disabled) return null;
  return (
    <div className="flex flex-col gap-1">
      <input
        ref={input}
        {...RECEIPT_INPUT}
        aria-label="영수증 사진"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // 같은 사진을 다시 고를 수 있게 비운다.
          event.target.value = '';
          if (file) void scan(file);
        }}
      />
      <Button
        className="flex items-center justify-center gap-2"
        disabled={busy}
        onClick={() => {
          setError(null);
          if (requiresCode && ocrCode.get() === null) setAsking('first');
          else openCamera();
        }}
      >
        <Camera aria-hidden size={20} />
        {busy ? '영수증을 읽는 중…' : '영수증 촬영'}
      </Button>
      <p className="text-sm text-sub">
        사진은 인식을 위해 Google AI로 전송되며 저장되지 않습니다. 카드번호 등 개인정보가 가려지도록
        촬영해 주세요.
      </p>
      <ErrorText>{error}</ErrorText>
      {asking && (
        <OcrCodeSheet
          rejected={asking === 'rejected'}
          onClose={() => setAsking(null)}
          onSubmit={(code) => {
            if (!ocrCode.save(code)) return;
            setAsking(null);
            openCamera();
          }}
        />
      )}
    </div>
  );
}
