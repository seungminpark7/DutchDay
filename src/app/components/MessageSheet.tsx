/**
 * 보내기 전에 정산 글을 보고 고치는 시트. 고친 글은 이 시트의 메모리에만 있고 닫으면 버린다.
 * 계좌번호가 들어갈 수 있으므로 저장하지 않는다.
 */
import { Check, Copy, RotateCcw, Share2 } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { copyText } from '../clipboard';
import { Sheet } from './Sheet';
import { Button, ErrorText } from './ui';

/** 고친 글과, 고치기 시작할 때의 원래 글. */
interface Draft {
  readonly base: string;
  readonly value: string;
}

/** 글칸과 높이를 재는 사본이 같은 곳에서 줄을 바꾸도록 함께 쓴다. */
const TEXT_BOX =
  'col-start-1 row-start-1 min-w-0 rounded-xl border p-3 text-base whitespace-pre-wrap break-words';

export function MessageSheet({
  title,
  text,
  draftKey = '',
  pending = false,
  error = null,
  onRetry,
  onClose,
  children,
}: {
  title: string;
  /** 지금 설정으로 만든 글. */
  text: string;
  /** 누구에게 보내는 글인지. 고친 글을 사람마다 따로 기억한다. */
  draftKey?: string;
  /** 글에 넣을 계좌를 아직 받지 못했다. 빠진 채로 나가지 않게 막는다. */
  pending?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onClose: () => void;
  /** 글칸 위에 놓는 것(받는 사람 고르기). */
  children?: ReactNode;
}) {
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  /** 복사·공유의 결과. 그 뒤에 글이 달라지면 지난 결과는 보이지 않는다. */
  const [result, setResult] = useState<{ text: string; message: string; ok: boolean } | null>(null);
  const draft = drafts[draftKey];
  // 기다리는 동안의 글에는 계좌가 빠져 있으므로 보여 주지 않는다. 고친 글은 남겨 둔다.
  const value = draft?.value ?? (pending ? '' : text);
  const edited = !pending && draft !== undefined && draft.value !== text;
  const stale = edited && draft.base !== text;
  const sendable = !pending && value.trim() !== '';
  const shown = result?.text === value ? result : null;
  // PC 브라우저나 인앱 브라우저에는 없을 수 있다.
  const canShare = typeof navigator.share === 'function';

  const edit = (next: string): void =>
    setDrafts(({ [draftKey]: before, ...rest }) =>
      next === text ? rest : { ...rest, [draftKey]: { base: before?.base ?? text, value: next } },
    );
  const reset = (): void => edit(text);

  const copy = (): void => {
    void copyText(value).then((ok) =>
      setResult({
        text: value,
        ok,
        message: ok ? '복사했어요.' : '복사하지 못했어요. 위 글을 길게 눌러 복사하세요.',
      }),
    );
  };

  const share = (): void => {
    setResult(null);
    navigator.share({ text: value }).catch((caught: unknown) => {
      // 공유 시트를 닫은 것은 실패가 아니다.
      if ((caught as Error | null)?.name === 'AbortError') return;
      setResult({ text: value, ok: false, message: '공유하지 못했어요. 복사해서 보내 주세요.' });
    });
  };

  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <p role="status" className="text-sm text-sub empty:hidden">
            {shown?.message}
          </p>
          <div className="flex gap-2">
            <Button
              variant="primary"
              className="flex flex-1 items-center justify-center gap-2"
              disabled={!sendable}
              onClick={copy}
            >
              {shown?.ok ? <Check aria-hidden size={16} /> : <Copy aria-hidden size={16} />}
              복사
            </Button>
            {canShare && (
              <Button
                className="flex flex-1 items-center justify-center gap-2"
                disabled={!sendable}
                onClick={share}
              >
                <Share2 aria-hidden size={16} />
                공유
              </Button>
            )}
          </div>
        </>
      }
    >
      {children}
      <div className="flex min-h-11 items-center justify-between gap-3">
        <p className="text-sm text-sub">보내기 전에 고칠 수 있어요.</p>
        {edited && (
          <Button variant="plain" className="flex shrink-0 items-center gap-1" onClick={reset}>
            <RotateCcw aria-hidden size={16} />
            원래대로
          </Button>
        )}
      </div>
      {pending && !error && (
        <p role="status" className="text-sm font-semibold text-sub">
          계좌 정보를 불러오는 중…
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      {error && onRetry && <Button onClick={onRetry}>다시 불러오기</Button>}
      {stale && (
        <p role="status" className="text-sm font-semibold text-accent">
          고치는 동안 정산 내용이 바뀌었어요. '원래대로'를 누르면 새 글이 나와요.
        </p>
      )}
      {/* 사본이 글의 높이를 만들어 글칸이 함께 자란다. 스크롤은 시트 본문 하나만 생긴다. */}
      <div className="grid grid-cols-1">
        <div aria-hidden className={`${TEXT_BOX} invisible min-h-48 border-transparent`}>
          {`${value} `}
        </div>
        <textarea
          aria-label="보낼 메시지"
          rows={1}
          value={value}
          readOnly={pending}
          className={`${TEXT_BOX} resize-none overflow-hidden border-line bg-card`}
          onChange={(event) => edit(event.target.value)}
        />
      </div>
    </Sheet>
  );
}
