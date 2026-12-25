/** 마주 앉아 보낼 때 상대가 카메라로 찍는 토스 송금 QR. */
import type { ReactNode } from 'react';
import { qrImage } from '../../lib/qr';
import { Won } from './ui';

export function QrCode({ text, label }: { text: string; label: string }) {
  const { url, size } = qrImage(text);
  return (
    <img
      src={url}
      alt={label}
      width={size}
      height={size}
      // 흐리게 늘리지 않고, 강제 다크모드가 색을 바꾸지 않게 한다.
      style={{ imageRendering: 'pixelated', colorScheme: 'only light' }}
      className="mx-auto aspect-square h-auto w-full max-w-64"
    />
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
