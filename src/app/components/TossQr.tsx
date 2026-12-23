/** 마주 앉아 보낼 때 상대가 카메라로 찍는 토스 송금 QR. */
import type { ReactNode } from 'react';
import { qrPath } from '../../lib/qr';
import { Won } from './ui';

export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = qrPath(text);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="mx-auto aspect-square w-full max-w-64"
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

export function TossQr({
  url,
  amountKrw,
  children,
}: {
  url: string;
  amountKrw: number;
  /** 누가 누구에게, 어떻게 나온 금액인지. */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <QrCode text={url} label="토스 송금 QR 코드" />
      <p className="text-center text-sm font-semibold">
        상대 폰 카메라로 찍으면 토스가 열리고 계좌와 금액이 채워져요.
      </p>
      <div className="flex flex-col gap-1 rounded-xl bg-page p-3 text-center">
        <p className="text-2xl font-bold">
          <Won amount={amountKrw} />
        </p>
        {children}
      </div>
    </div>
  );
}
