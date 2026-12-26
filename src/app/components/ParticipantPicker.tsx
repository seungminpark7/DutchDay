import { useState } from 'react';
import type { ReactNode } from 'react';
import { ChipRow, MANY_PEOPLE } from './ChipRow';
import { Button, Chip } from './ui';

/** 함께한 사람. 모두 고른 채로 두고 빠진 사람만 눌러 뺀다. */
export function ParticipantPicker({
  people,
  excludedIds,
  onChange,
  children,
}: {
  people: readonly { readonly id: string; readonly name: string }[];
  excludedIds: readonly string[];
  onChange: (excludedIds: string[]) => void;
  /** 칩 아래에 놓는 것(1인당 금액). */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const many = people.length >= MANY_PEOPLE;
  const left = people.filter(({ id }) => excludedIds.includes(id));
  return (
    <div role="group" aria-label="함께한 사람" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-semibold text-sub">
          함께한 사람 {people.length - left.length}명 · 빠진 사람만 눌러 주세요
        </span>
        {many && (
          <Button
            variant="plain"
            className="shrink-0 px-2! whitespace-nowrap text-accent!"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? '접기' : '펼쳐 보기'}
          </Button>
        )}
      </div>
      <ChipRow scroll={many && !open}>
        {people.map(({ id, name }) => {
          const excluded = excludedIds.includes(id);
          return (
            <Chip
              key={id}
              selected={!excluded}
              onClick={() =>
                onChange(
                  excluded ? excludedIds.filter((other) => other !== id) : [...excludedIds, id],
                )
              }
            >
              {name}
            </Chip>
          );
        })}
      </ChipRow>
      {many && left.length > 0 && (
        <p role="status" aria-label="빠진 사람" className="text-sm font-semibold text-send">
          빠진 사람: {left.map(({ name }) => name).join(', ')}
        </p>
      )}
      {children}
    </div>
  );
}
