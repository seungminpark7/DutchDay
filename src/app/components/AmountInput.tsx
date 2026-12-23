import { formatAmountInput, isMinusTyped } from '../../lib/amount';
import { isSubmitEnter } from '../../lib/ime';
import { INPUT_CLASS } from './ui';

/** '원'은 입력칸 안에 둔다. 밖에 두면 아래의 입력칸·버튼과 오른쪽 끝선이 어긋난다. */

export function AmountInput({
  label,
  value,
  onChange,
  onEnter,
  onMinus,
  large = false,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  /** '-' 를 적었을 때. 값에는 들어가지 않는다. */
  onMinus?: () => void;
  large?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-semibold text-sub">
      {label}
      <span className="relative block">
        <input
          type="text"
          autoFocus={autoFocus}
          inputMode="numeric"
          aria-label={label}
          autoComplete="off"
          enterKeyHint="done"
          placeholder="0"
          value={value}
          className={`${INPUT_CLASS} text-right text-ink ${large ? 'min-h-14 pr-11! text-2xl font-bold' : 'pr-9! font-normal'}`}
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
              onEnter();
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
  );
}
