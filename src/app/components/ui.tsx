import { ChevronDown } from 'lucide-react';
import { useId } from 'react';
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
} from 'react';
import { formatWon } from '../../lib/format';

/** 누르는 순간 살짝 눌리는 느낌. 동작 줄이기를 켠 기기에서는 styles.css 가 전환을 끈다. */
export const PRESS = 'transition-transform duration-200 enabled:active:scale-[0.98]';

/**
 * primary 는 흰 글자 대 #1B64DA 대비가 5.4:1 이라 일반 글자 기준(4.5:1)을 넘는다.
 * 모든 버튼과 입력은 터치 영역 44px 이상이다. 버튼처럼 보이는 링크도 이 모양을 쓴다.
 */
export const BUTTON_STYLES = {
  primary: 'min-h-12 bg-primary text-base font-bold text-white',
  secondary: 'min-h-11 border border-line bg-card text-[15px] font-semibold text-accent',
  plain: 'min-h-11 text-[15px] font-semibold text-sub',
  danger: 'min-h-11 text-[15px] font-semibold text-send',
} as const;

export function Button({
  variant = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON_STYLES }) {
  return (
    <button
      type="button"
      className={`min-w-11 rounded-xl px-4 ${PRESS} ${BUTTON_STYLES[variant]} ${className}`}
      {...props}
    />
  );
}

/** 금액은 '87,6 / 50원'처럼 숫자 중간에서 끊기지 않게 한다. */
export function Won({ amount }: { amount: number }) {
  return <span className="whitespace-nowrap">{formatWon(amount)}</span>;
}

/** 직접 나눌 때 남거나 모자란 금액. */
export function Remainder({ remainder }: { remainder: number }) {
  if (remainder === 0) return '금액이 딱 맞아요.';
  return (
    <>
      <Won amount={Math.abs(remainder)} />
      {remainder > 0 ? ' 더 나눠야 해요.' : ' 더 많이 나눴어요.'}
    </>
  );
}

export function Card({
  title,
  action,
  children,
  ref,
}: {
  title?: ReactNode;
  /** 제목 줄 오른쪽 끝의 버튼들. 아주 좁은 화면에서만 다음 줄로 내린다. */
  action?: ReactNode;
  children: ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <section ref={ref} className="animate-rise rounded-2xl bg-card p-4">
      {action ? (
        <div className="mb-1 flex min-h-11 flex-wrap items-center justify-between gap-x-2">
          <h2 className="text-lg font-bold whitespace-nowrap">{title}</h2>
          {action}
        </div>
      ) : (
        title !== undefined && <h2 className="mb-3 text-lg font-bold">{title}</h2>
      )}
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

export const INPUT_CLASS =
  'min-h-11 w-full min-w-0 rounded-xl border border-line bg-card px-3 text-base';

export function TextInput({
  label,
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { label: string; ref?: Ref<HTMLInputElement> }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-semibold text-sub">
      {label}
      <input
        autoComplete="off"
        className={`${INPUT_CLASS} font-normal text-ink ${className}`}
        {...props}
      />
    </label>
  );
}

/** 브라우저마다 다른 기본 화살표 대신 오른쪽 여백이 일정한 화살표를 그린다. */
export function SelectBox({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative block w-full min-w-0 ${className}`}>
      <select
        className={`${INPUT_CLASS} appearance-none truncate pr-10 font-normal text-ink`}
        {...props}
      />
      <ChevronDown
        aria-hidden
        size={20}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sub"
      />
    </span>
  );
}

export function SelectInput({
  label,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-semibold text-sub">
      {label}
      <SelectBox aria-label={label} {...props} />
    </label>
  );
}

/** disabled 로 끈 칩은 흐리게 보인다. 바깥 fieldset 이 잠시 막은 칩의 모양은 바꾸지 않는다. */
export function Chip({
  selected,
  disabled = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      className={`min-h-11 min-w-11 rounded-full border px-4 font-semibold ${PRESS} ${
        selected ? 'border-accent bg-accent text-white' : 'border-line bg-card text-sub'
      } ${disabled ? 'opacity-40' : ''}`}
      {...props}
    />
  );
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  hideLabel = false,
  disabled = false,
}: {
  label: string;
  /** 눈에 보이는 이름표를 뺀다. 묶음의 접근성 이름은 남는다. */
  hideLabel?: boolean;
  /** 지금은 쓰이지 않는 설정. 고른 값은 그대로 보여 준다. */
  disabled?: boolean;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      {!hideLabel && <span className="w-full text-sm font-semibold text-sub">{label}</span>}
      {options.map((option) => (
        <Chip
          key={option.value}
          selected={option.value === value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </Chip>
      ))}
    </div>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="text-sm font-semibold text-send">
      {children}
    </p>
  ) : null;
}

export function Switch({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="flex min-h-11 w-full items-center justify-between gap-3 text-left"
      onClick={() => onChange(!checked)}
    >
      <span className="min-w-0 break-words">
        <span className="block font-semibold">{label}</span>
        <span className="text-sm text-sub">{description}</span>
      </span>
      <span
        aria-hidden
        className={`flex h-8 w-14 shrink-0 items-center rounded-full p-1 ${checked ? 'bg-accent' : 'bg-sub'}`}
      >
        <span className={`size-6 rounded-full bg-card ${checked ? 'translate-x-6' : ''}`} />
      </span>
    </button>
  );
}

export function Checkbox({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const hintId = useId();
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          aria-describedby={hint === undefined ? undefined : hintId}
          className="size-6 shrink-0"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="font-semibold">{label}</span>
      </label>
      {hint !== undefined && (
        <p id={hintId} className="text-sm text-sub">
          {hint}
        </p>
      )}
    </div>
  );
}
