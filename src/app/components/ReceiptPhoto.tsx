/** 인식한 영수증의 사진. 메모리의 Blob 을 그대로 보이고, 화면에서 사라지면 주소를 버린다. */
import { ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { SheetForm } from '../../lib/expense-form';
import type { ReceiptPhoto } from '../../lib/receipt-queue';
import { focusNextOnEnter } from '../focus-next';
import { Sheet } from './Sheet';
import { Button } from './ui';

export function PhotoImage({
  blob,
  alt,
  className,
}: {
  blob: Blob;
  alt: string;
  className: string;
}) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return <img ref={image} alt={alt} className={className} />;
}

/** '2번째 사진 · 지출 1/3' */
export const photoLabel = ({ at, nth, of }: ReceiptPhoto): string =>
  `${at}번째 사진${of > 1 ? ` · 지출 ${nth}/${of}` : ''}`;

const ZOOMS = [100, 200, 300, 400];

/** 사진을 크게 보면서 그 영수증의 금액을 고친다. */
export function PhotoSheet({
  photo,
  title,
  form,
  amountField,
  onChange,
  onClose,
}: {
  photo: ReceiptPhoto;
  title: string;
  form: SheetForm;
  amountField: (form: SheetForm, change: (patch: Partial<SheetForm>) => void) => ReactNode;
  onChange: (patch: Partial<SheetForm>) => void;
  onClose: () => void;
}) {
  const [level, setLevel] = useState(0);
  const zoom = ZOOMS[level] ?? 100;
  return (
    <Sheet
      title="원본 사진"
      onClose={onClose}
      footer={
        <>
          <p className="font-semibold break-words">{title}</p>
          <div className="contents" onKeyDown={focusNextOnEnter}>
            {amountField(form, onChange)}
          </div>
          <Button variant="primary" onClick={onClose}>
            확인했어요
          </Button>
        </>
      }
    >
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-sm font-semibold text-sub">{photoLabel(photo)}</p>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label="사진 축소"
            className="flex size-11 items-center justify-center p-0!"
            disabled={level === 0}
            onClick={() => setLevel(level - 1)}
          >
            <ZoomOut aria-hidden size={20} />
          </Button>
          <span role="status" className="w-12 text-center text-sm font-semibold">
            {zoom}%
          </span>
          <Button
            aria-label="사진 확대"
            className="flex size-11 items-center justify-center p-0!"
            disabled={level === ZOOMS.length - 1}
            onClick={() => setLevel(level + 1)}
          >
            <ZoomIn aria-hidden size={20} />
          </Button>
        </div>
      </div>
      {/* 키운 사진은 이 칸 안에서만 움직인다. */}
      <div
        role="region"
        aria-label="사진 보기"
        tabIndex={0}
        className="h-[45dvh] overflow-auto overscroll-contain rounded-xl border border-line bg-page"
      >
        <div style={{ width: `${zoom}%`, height: `${zoom}%` }}>
          <PhotoImage
            blob={photo.blob}
            alt={`${title} 영수증 사진`}
            className="size-full object-contain"
          />
        </div>
      </div>
    </Sheet>
  );
}
