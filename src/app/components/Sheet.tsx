import { X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { openSheetEntry } from '../sheet-history';

interface Viewport {
  /** 화면 아래에서 가려진 높이(모바일 키보드). */
  readonly inset: number;
  /** 보이는 높이. 알 수 없으면 0. */
  readonly height: number;
}

let snapshot: Viewport = { inset: 0, height: 0 };

function readViewport(): Viewport {
  const viewport = window.visualViewport;
  const inset = viewport
    ? Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop))
    : 0;
  const height = viewport ? Math.round(viewport.height) : 0;
  if (inset !== snapshot.inset || height !== snapshot.height) snapshot = { inset, height };
  return snapshot;
}

function watchViewport(onChange: () => void): () => void {
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', onChange);
  viewport?.addEventListener('scroll', onChange);
  return () => {
    viewport?.removeEventListener('resize', onChange);
    viewport?.removeEventListener('scroll', onChange);
  };
}

let locks = 0;
let unlockedOverflow = '';

/**
 * 시트가 하나라도 열려 있으면 뒤의 화면을 스크롤하지 못하게 한다. 겹친 시트가 한꺼번에 사라지면 정리하는
 * 순서가 여는 순서와 같아서, 시트마다 이전 값을 되돌리면 'hidden' 이 남는다. 그래서 세어 둔다.
 */
function lockScroll(): () => void {
  const { style } = document.body;
  if (locks === 0) unlockedOverflow = style.overflow;
  locks += 1;
  style.overflow = 'hidden';
  return () => {
    locks -= 1;
    if (locks === 0) style.overflow = unlockedOverflow;
  };
}

/** 닫는 움직임의 길이. styles.css 의 sheet-out 과 같다. */
const CLOSE_MS = 210;

const motionAllowed = (): boolean =>
  typeof window.matchMedia === 'function' &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 아래에서 올라오는 시트. 모바일 키보드 위에 붙도록 visualViewport 를 따른다. */
export function Sheet({
  title,
  onClose,
  footer,
  children,
  animateClose = true,
  fill = false,
}: {
  title: string;
  onClose: () => void;
  /** onClose 가 닫기를 거절할 수 있으면 끈다. 내려갔다가 다시 올라오지 않게 한다. */
  animateClose?: boolean;
  /** 시트를 최대 높이로 열고 본문이 남는 높이를 차지한다. 안의 한 칸이 flex-1 로 채운다. */
  fill?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const { inset, height } = useSyncExternalStore(watchViewport, readViewport);
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // 뒤로가기는 움직임 없이 바로 닫는다. 늘 화면에 보이는 것의 onClose 를 부른다. useEffect 로 늦게 바꾸면
  // 복구 코드가 막 나타난 순간의 뒤로가기가 이전 onClose 를 불러 코드가 사라진다.
  const latestClose = useRef(onClose);
  useLayoutEffect(() => {
    latestClose.current = onClose;
  });
  useEffect(() => openSheetEntry(() => latestClose.current()), []);

  const close = (): void => {
    if (!animateClose || !motionAllowed()) return onClose();
    if (closing) return;
    setClosing(true);
    timer.current = window.setTimeout(() => {
      setClosing(false);
      onClose();
    }, CLOSE_MS);
  };

  useEffect(() => {
    const previous = document.activeElement;
    // autoFocus 가 이미 잡은 입력은 건드리지 않는다.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
    const unlock = lockScroll();
    return () => {
      unlock();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  // 키보드가 올라온 뒤에도 입력 중인 칸이 보이게 한다.
  useEffect(() => {
    const active = document.activeElement;
    if (inset > 0 && active && panel.current?.contains(active)) {
      active.scrollIntoView?.({ block: 'nearest' });
    }
  }, [inset]);

  const maxHeight = height > 0 ? height - 12 : '92dvh';

  return (
    <div className="fixed inset-0 z-20">
      <div
        aria-hidden
        className={`absolute inset-0 bg-ink/40 ${closing ? 'animate-fade-out' : 'animate-fade'}`}
        onClick={close}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`absolute inset-x-0 mx-auto flex max-w-md flex-col rounded-t-3xl bg-card outline-none ${
          closing ? 'animate-sheet-out' : 'animate-sheet-in'
        }`}
        style={{ bottom: inset, maxHeight, height: fill ? maxHeight : undefined }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          // 시트 위에 겹친 시트에서는 맨 위만 닫는다.
          event.stopPropagation();
          close();
        }}
      >
        <header className="sheet-gutter flex shrink-0 items-center justify-between gap-3 overflow-hidden px-4 pt-3 pb-1">
          <h2 className="text-lg font-bold">{title}</h2>
          <button
            type="button"
            aria-label="닫기"
            className="flex size-11 shrink-0 items-center justify-center text-sub"
            onClick={close}
          >
            <X aria-hidden />
          </button>
        </header>
        {/* 넘치면 항목을 누르지 않고 스크롤한다. min-h-11 인 토글은 눌리면 글자가 다음 항목에 겹친다. */}
        <div
          className={`sheet-gutter flex min-h-0 flex-col gap-3 overflow-x-hidden overflow-y-auto px-4 pt-2 pb-4 *:shrink-0 ${fill ? 'flex-1' : ''}`}
        >
          {children}
        </div>
        {footer && (
          <div className="sheet-gutter flex shrink-0 flex-col gap-2 overflow-hidden border-t border-line px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
