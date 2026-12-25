/** 받는 사람에게 있는 수단의 QR 을 보여 준다. 둘 다 있으면 눌러서 바꾼다. */
import type { ReactNode } from 'react';
import { isKakaoPayLink } from '../../lib/kakaopay';
import { KakaoPayQr, TossQr } from './TossQr';
import { Segmented } from './ui';

export type QrMethod = 'toss' | 'kakaopay';

/**
 * 보여 줄 QR. 고른 것이 없거나 못 쓰면 토스, 그다음 카카오페이다. 둘 다 못 쓰면 null.
 * 카카오페이 링크는 여기서 한 번 더 검사한다.
 */
export function qrMethod(
  tossLink: string | null,
  kakaoLink: string | null,
  picked: QrMethod | null,
): QrMethod | null {
  const usable: QrMethod[] = [
    ...(tossLink !== null ? (['toss'] as const) : []),
    ...(isKakaoPayLink(kakaoLink) ? (['kakaopay'] as const) : []),
  ];
  return usable.find((method) => method === picked) ?? usable[0] ?? null;
}

export function PayQr({
  tossLink,
  kakaoLink,
  picked,
  onPick,
  amountKrw,
  children,
}: {
  tossLink: string | null;
  kakaoLink: string | null;
  picked: QrMethod | null;
  onPick: (method: QrMethod) => void;
  amountKrw: number;
  /** 누가 누구에게, 어떻게 나온 금액인지. 고른 수단에 따라 다르게 적을 수 있다. */
  children: (method: QrMethod) => ReactNode;
}) {
  const method = qrMethod(tossLink, kakaoLink, picked);
  if (method === null) return null;
  return (
    <div className="flex flex-col gap-3">
      {tossLink !== null && isKakaoPayLink(kakaoLink) && (
        <div className="flex justify-center">
          <Segmented
            label="QR 종류"
            hideLabel
            value={method}
            options={[
              { value: 'toss', label: '토스' },
              { value: 'kakaopay', label: '카카오페이' },
            ]}
            onChange={onPick}
          />
        </div>
      )}
      {method === 'toss' && tossLink !== null ? (
        <TossQr url={tossLink} amountKrw={amountKrw}>
          {children(method)}
        </TossQr>
      ) : (
        <KakaoPayQr link={kakaoLink ?? ''} amountKrw={amountKrw}>
          {children(method)}
        </KakaoPayQr>
      )}
    </div>
  );
}
