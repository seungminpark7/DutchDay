import { useEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Button } from './ui';

/** 브라우저 확인 창 대신 그 자리에서 한 번 더 묻는다. 뒤로 물러나는 '취소'가 먼저다. */
export function ConfirmPanel({
  question,
  confirmLabel,
  cancelLabel = '취소',
  danger = true,
  disabled = false,
  onConfirm,
  onCancel,
  extra,
}: {
  question: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** 확인하는 방법이 하나 더 있을 때의 버튼. 맨 뒤에 둔다. */
  extra?: { readonly label: string; readonly onClick: () => void };
}) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 누른 버튼이 사라지므로 물음으로 초점을 옮긴다. 화면 읽기 프로그램이 물음을 읽는다.
    panel.current?.focus();
    panel.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return (
    <div
      ref={panel}
      role="alertdialog"
      aria-label="확인"
      tabIndex={-1}
      className="flex w-full flex-col gap-2 rounded-xl border border-line bg-page p-3 text-left outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // 물음만 닫고 시트는 남긴다.
        event.stopPropagation();
        onCancel();
      }}
    >
      <p className="text-sm font-semibold whitespace-pre-line text-ink">{question}</p>
      {/* 이름이 길면 두 줄로 쪼개지 않고 다음 줄로 내린다. */}
      <div className="flex flex-wrap gap-2">
        <Button className="grow whitespace-nowrap bg-card" onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button
          variant={danger ? 'danger' : 'secondary'}
          className="grow border border-line bg-card whitespace-nowrap"
          disabled={disabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
        {extra && (
          <Button
            className="grow bg-card whitespace-nowrap"
            disabled={disabled}
            onClick={extra.onClick}
          >
            {extra.label}
          </Button>
        )}
      </div>
    </div>
  );
}

/** 누르면 그 자리가 확인 물음으로 바뀌는 버튼. */
export function ConfirmButton({
  question,
  confirmLabel,
  cancelLabel,
  danger = true,
  onConfirm,
  disabled = false,
  before,
  onAsking,
  ...button
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  variant?: 'secondary' | 'plain' | 'danger';
  question: ReactNode;
  confirmLabel: string;
  /** 물러나는 버튼의 글. 하려는 일이 '취소'일 때 헷갈리지 않게 바꾼다. */
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  /** 같은 줄의 다른 버튼. 묻는 동안에는 함께 숨겨 물음이 그 줄을 대신한다. */
  before?: ReactNode;
  /** 묻기 시작하거나 끝낼 때 알린다. 나란히 둔 다른 버튼을 숨길 때 쓴다. */
  onAsking?: (asking: boolean) => void;
}) {
  const [asking, setAskingState] = useState(false);
  const setAsking = (next: boolean): void => {
    setAskingState(next);
    onAsking?.(next);
  };
  const trigger = useRef<HTMLSpanElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (asking || !returning.current) return;
    returning.current = false;
    trigger.current?.querySelector('button')?.focus();
  }, [asking]);

  if (!asking) {
    return (
      <>
        {before}
        <span ref={trigger} className="contents">
          <Button {...button} disabled={disabled} onClick={() => setAsking(true)} />
        </span>
      </>
    );
  }
  return (
    <ConfirmPanel
      question={question}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      danger={danger}
      disabled={disabled}
      onCancel={() => {
        returning.current = true;
        setAsking(false);
      }}
      onConfirm={() => {
        setAsking(false);
        onConfirm();
      }}
    />
  );
}
