import { useId, useRef } from 'react';
import type { Ref } from 'react';
import { formatAmountInput, isMinusTyped, parseAmount } from '../../lib/amount';
import type { FieldName } from '../../lib/form-field';
import { isSubmitEnter } from '../../lib/ime';
import { koreanWon } from '../../lib/korean-amount';
import { focusNextOr } from '../focus-next';
import { INPUT_CLASS } from './ui';

/** '원'은 입력칸 안에 둔다. 밖에 두면 아래의 입력칸·버튼과 오른쪽 끝선이 어긋난다. */

export function AmountInput({
  label,
  ariaLabel = label,
  value,
  onChange,
  onEnter,
  onMinus,
  enterKeyHint = 'done',
  large = false,
  field,
  ref,
}: {
  label: string;
  /** 보이는 이름표가 짧을 때 읽어 줄 전체 이름. */
  ariaLabel?: string;
  value: string;
  onChange: (value: string) => void;
  /** 없으면 이 칸을 감싼 쪽(focusNextOnEnter)이 옮긴다. */
  onEnter?: (input: HTMLInputElement) => void;
  /** '-' 를 적었을 때. 값에는 들어가지 않는다. */
  onMinus?: () => void;
  /** 모바일 키보드의 Enter 글자. onEnter 가 다음 칸으로 옮기면 'next' 로 둔다. */
  enterKeyHint?: 'done' | 'next';
  large?: boolean;
  /** 검증에 걸리면 이 이름으로 찾아 초점을 옮긴다. */
  field?: FieldName;
  ref?: Ref<HTMLInputElement>;
}) {
  const hintId = useId();
  const spoken = koreanWon(parseAmount(value) ?? 0);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-sub">
        {label}
        <span className="relative block">
          <input
            ref={ref}
            type="text"
            data-field={field}
            inputMode="numeric"
            aria-label={ariaLabel}
            aria-describedby={spoken === '' ? undefined : hintId}
            autoComplete="off"
            enterKeyHint={enterKeyHint}
            placeholder="0"
            value={value}
            // 오른쪽 정렬에서는 커서가 플레이스홀더의 끝 위에 그려진다. 큰 칸은 '0' 뒤에 커서 자리를 남긴다.
            className={`${INPUT_CLASS} text-right text-ink ${large ? 'min-h-14 pr-11! text-2xl font-bold placeholder:tracking-[0.15em]' : 'pr-9! font-normal'}`}
            onChange={(event) => {
              const input = event.currentTarget;
              const { inputType } = event.nativeEvent as InputEvent;
              const minus = isMinusTyped(input.value, inputType);
              const next = formatAmountInput(
                input.value,
                input.selectionStart ?? input.value.length,
                value,
                inputType,
              );
              // 값을 먼저 DOM 에 넣어야 React 가 다시 그릴 때 커서가 끝으로 튀지 않는다.
              input.value = next.value;
              input.setSelectionRange(next.caret, next.caret);
              onChange(next.value);
              if (minus) onMinus?.();
            }}
            onKeyDown={(event) => {
              if (onEnter && isSubmitEnter(event.nativeEvent)) {
                event.preventDefault();
                onEnter(event.currentTarget);
              }
            }}
          />
          <span
            aria-hidden
            className={`pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink ${large ? 'text-xl font-bold' : 'text-base font-normal'}`}
          >
            원
          </span>
        </span>
      </label>
      {/* 큰 칸은 자리를 비워 두어 첫 숫자를 적을 때 아래가 밀리지 않게 한다. */}
      {(large || spoken !== '') && (
        <p id={hintId} className="min-h-5 text-right text-sm text-sub">
          {spoken}
        </p>
      )}
    </div>
  );
}

/** 여러 사람의 금액을 이어서 적는 칸들. Enter 는 다음 사람으로 가고, 마지막 사람에서 onEnter 를 부른다. */
export function AmountList({
  items,
  onEnter,
}: {
  items: readonly {
    readonly id: string;
    readonly label: string;
    readonly ariaLabel?: string;
    readonly value: string;
    readonly field: FieldName;
    readonly onChange: (value: string) => void;
  }[];
  onEnter: () => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  return (
    <div ref={group} className="flex flex-col gap-2">
      {items.map(({ id, ...item }, index) => (
        <AmountInput
          key={id}
          {...item}
          enterKeyHint={index === items.length - 1 ? 'done' : 'next'}
          onEnter={(input) => focusNextOr(group.current, input, onEnter)}
        />
      ))}
    </div>
  );
}
