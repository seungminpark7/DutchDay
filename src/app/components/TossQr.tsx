/** 마주 앉아 보낼 때 상대가 카메라로 찍는 송금 QR. */
import type { ReactNode } from 'react';
import { isKakaoPayLink } from '../../lib/kakaopay';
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

function QrPanel({
  text,
  label,
  guide,
  amountKrw,
  children,
}: {
  text: string;
  label: string;
  /** 찍으면 어떻게 되는지. */
  guide: string;
  amountKrw: number;
  /** 누가 누구에게, 어떻게 나온 금액인지. */
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <QrCode text={text} label={label} />
      <p className="text-center text-sm font-semibold">{guide}</p>
      <div className="flex flex-col gap-1 rounded-xl bg-page p-3 text-center">
        <p className="text-2xl font-bold">
          <Won amount={amountKrw} />
        </p>
        {children}
      </div>
    </div>
  );
}

export function TossQr({
  url,
  amountKrw,
  children,
}: {
  url: string;
  amountKrw: number;
  children: ReactNode;
}) {
  return (
    <QrPanel
      text={url}
      label="토스 송금 QR 코드"
      guide="상대 폰 카메라로 찍으면 토스가 열리고 계좌와 금액이 채워져요."
      amountKrw={amountKrw}
    >
      {children}
    </QrPanel>
  );
}

/**
 * 등록한 카카오페이 링크를 그대로 담는다. 링크에 금액을 붙이는 방식은 카카오가 공개한 것이 아니라
 * 쓰지 않으므로, 금액은 찍은 사람이 적는다.
 */
export function KakaoPayQr({
  link,
  amountKrw,
  children,
}: {
  link: string;
  amountKrw: number;
  children: ReactNode;
}) {
  if (!isKakaoPayLink(link)) return null;
  return (
    <QrPanel
      text={link}
      label="카카오페이 송금 QR 코드"
      guide="카메라나 카카오톡으로 찍고 금액을 입력해 주세요."
      amountKrw={amountKrw}
    >
      {children}
    </QrPanel>
  );
}
