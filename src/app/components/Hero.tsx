import type { ReactNode } from 'react';
import type { Hero } from '../../lib/hero';
import { Won } from './ui';

const TONE = { receive: 'text-receive', send: 'text-send', none: 'text-ink' } as const;

/** 정산에서 가장 먼저 읽는 한 가지: 내가 받을지, 보낼지, 끝났는지. */
export function HeroAmount({ hero, children }: { hero: Hero; children?: ReactNode }) {
  return (
    <div role="group" aria-label="내 정산 요약" className="flex flex-col gap-1 py-3">
      {hero.amountKrw === null ? (
        <p className={`text-2xl font-extrabold ${TONE[hero.tone]}`}>{hero.label}</p>
      ) : (
        <p className={`font-extrabold ${TONE[hero.tone]}`}>
          <span className="block text-base">{hero.label} </span>
          <span className="block text-4xl leading-tight">
            <Won amount={hero.amountKrw} />
          </span>
        </p>
      )}
      {children}
      {hero.summary !== null && <p className="font-semibold text-sub">{hero.summary}</p>}
    </div>
  );
}
