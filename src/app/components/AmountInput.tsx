import { formatAmountInput } from '../../lib/amount';
import { isSubmitEnter } from '../../lib/ime';
import { INPUT_CLASS } from './ui';

export function AmountInput({
  label,
  value,
  onChange,
  onEnter,
  large = false,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  large?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-semibold text-sub">
      {label}
      <span className="flex items-center gap-2">
        <input
          type="text"
          autoFocus={autoFocus}
          inputMode="numeric"
          aria-label={label}
          autoComplete="off"
          enterKeyHint="done"
          placeholder="0"
          value={value}
          className={`${INPUT_CLASS} text-right text-ink ${large ? 'min-h-14 text-2xl font-bold' : 'font-normal'}`}
          onChange={(event) => {
            const input = event.currentTarget;
            const next = formatAmountInput(
              input.value,
              input.selectionStart ?? input.value.length,
              value,
              (event.nativeEvent as InputEvent).inputType,
            );
            // 값을 먼저 DOM 에 넣어야 React 가 다시 그릴 때 커서가 끝으로 튀지 않는다.
            input.value = next.value;
            input.setSelectionRange(next.caret, next.caret);
            onChange(next.value);
          }}
          onKeyDown={(event) => {
            if (onEnter && isSubmitEnter(event.nativeEvent)) {
              event.preventDefault();
              onEnter();
            }
          }}
        />
        <span aria-hidden className="text-base text-ink">
          원
        </span>
      </span>
    </label>
  );
}
