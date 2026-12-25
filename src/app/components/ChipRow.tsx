/** 참여자 칩을 늘어놓는 방법. 사람이 많으면 화면을 길게 차지하지 않게 접거나 옆으로 넘긴다. */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from './ui';

/** 이 수부터 접거나 옆으로 넘긴다. */
export const MANY_PEOPLE = 8;
/** 접었을 때 보이는 칩의 수. */
const FOLDED = 6;

/** 칩 한 줄. scroll 이면 줄을 바꾸지 않고 옆으로 넘긴다. */
export function ChipRow({
  scroll,
  reveal,
  children,
}: {
  scroll: boolean;
  /** 고른 칩이 하나뿐일 때 그 값. 바뀌면 고른 칩이 보이게 옆으로 넘긴다. */
  reveal?: string | undefined;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  // scrollIntoView 는 화면까지 움직이므로 이 줄만 넘긴다.
  useEffect(() => {
    const chip = row.current?.querySelector('[aria-pressed="true"]');
    if (!scroll || reveal === undefined || !row.current || !chip) return;
    const [outer, inner] = [row.current.getBoundingClientRect(), chip.getBoundingClientRect()];
    if (inner.left < outer.left) row.current.scrollLeft -= outer.left - inner.left;
    else if (inner.right > outer.right) row.current.scrollLeft += inner.right - outer.right;
  }, [scroll, reveal]);
  return (
    <div
      ref={row}
      className={
        scroll
          ? 'flex gap-2 overflow-x-auto overscroll-x-contain *:shrink-0 *:whitespace-nowrap'
          : 'flex flex-wrap gap-2'
      }
    >
      {children}
    </div>
  );
}

/** 넣은 참여자의 목록. total 이 8명 이상이면 앞사람만 보이고 버튼으로 편다. */
export function FoldedList({
  total,
  items,
}: {
  /** 버튼에 적는 사람 수. 목록에 없는 나까지 센다. */
  total: number;
  items: readonly ReactNode[];
}) {
  const [open, setOpen] = useState(false);
  const foldable = total >= MANY_PEOPLE && items.length > FOLDED;
  return (
    <>
      <ul className="flex flex-wrap gap-2">{foldable && !open ? items.slice(0, FOLDED) : items}</ul>
      {foldable && (
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '접기' : `참여자 ${total}명 모두 보기`}
        </Button>
      )}
    </>
  );
}
