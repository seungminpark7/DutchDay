import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { copyText } from '../clipboard';
import { Button } from './ui';

/** 복사에 실패하면 길게 눌러 복사할 수 있게 내용을 보여 준다. */
export function CopyButton({
  label,
  text,
  variant = 'secondary',
  onCopied,
}: {
  label: string;
  text: string;
  variant?: 'primary' | 'secondary';
  onCopied?: () => void;
}) {
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);
  const current = result?.text === text ? result : null;
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant={variant}
        className="flex items-center justify-center gap-2"
        onClick={() =>
          void copyText(text).then((ok) => {
            setResult({ text, ok });
            if (ok) onCopied?.();
          })
        }
      >
        {current?.ok ? <Check aria-hidden size={16} /> : <Copy aria-hidden size={16} />}
        {label}
      </Button>
      <p role="status" className="text-sm text-sub empty:hidden">
        {current &&
          (current.ok ? '복사했어요.' : '복사하지 못했어요. 아래를 길게 눌러 복사하세요.')}
      </p>
      {current?.ok === false && (
        <textarea
          readOnly
          aria-label={`${label} 직접 복사`}
          rows={4}
          value={text}
          className="w-full rounded-xl border border-line p-3 text-base"
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}
