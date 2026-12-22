import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
} from 'react';
import { formatWon } from '../../lib/format';

/**
 * primary 는 흰 글자 대 #3182F6 대비가 3.7:1 이라, WCAG 의 큰 글자 기준(19px 굵게, 3:1)으로 쓴다.
 * 모든 버튼과 입력은 터치 영역 44px 이상이다.
 */
const BUTTON_STYLES = {
  primary: 'min-h-13 bg-primary text-[19px] font-bold text-white',
  secondary: 'min-h-11 border border-line bg-card font-semibold text-accent',
  plain: 'min-h-11 font-semibold text-sub',
  danger: 'min-h-11 font-semibold text-send',
} as const;

export function Button({
  variant = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON_STYLES }) {
  return (
    <button
      type="button"
      className={`min-w-11 rounded-xl px-4 ${BUTTON_STYLES[variant]} ${className}`}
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
  children,
  ref,
}: {
  title?: ReactNode;
  children: ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <section ref={ref} className="rounded-2xl bg-card p-4">
      {title !== undefined && <h2 className="mb-3 text-lg font-bold">{title}</h2>}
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
}: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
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

export function SelectInput({
  label,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-semibold text-sub">
      {label}
      <select aria-label={label} className={`${INPUT_CLASS} font-normal text-ink`} {...props} />
    </label>
  );
}

export function Chip({
  selected,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={`min-h-11 min-w-11 rounded-full border px-4 font-semibold ${
        selected ? 'border-accent bg-accent text-white' : 'border-line bg-card text-sub'
      }`}
      {...props}
    />
  );
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
      <span className="w-full text-sm font-semibold text-sub">{label}</span>
      {options.map((option) => (
        <Chip
          key={option.value}
          selected={option.value === value}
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
      <span>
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
