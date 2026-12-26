/** '표(이미지)' 공유: 미리보기를 만들어 두고 OS 공유 시트로 보내거나 내려받는다. */
import { Download, Image, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { cardFileName } from '../../lib/share-card';
import type { ShareCardData } from '../../lib/share-card';
import { downloadBlob } from '../download';
import { canShareFile, renderShareImage } from '../share-image';
import { Sheet } from './Sheet';
import { Button, ErrorText, Switch } from './ui';

interface Rendered {
  /** 어느 내용으로 그렸는지. */
  readonly source: string;
  readonly file: File;
  readonly url: string;
}

function Preview({
  build,
  includeItems: fixedItems,
  defaultIncludeItems,
  accounts,
  pending,
  options,
}: {
  build: (includeItems: boolean) => ShareCardData;
  includeItems: boolean | undefined;
  defaultIncludeItems: boolean;
  accounts: boolean;
  pending: boolean;
  options: ReactNode;
}) {
  const [chosenItems, setIncludeItems] = useState(defaultIncludeItems);
  const includeItems = fixedItems ?? chosenItems;
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = JSON.stringify(build(includeItems));

  // 누르는 순간 바로 공유할 수 있게 미리 그려 둔다. iOS 는 사용자 동작 직후에만 공유를 허용한다.
  useEffect(() => {
    let cancelled = false;
    let url = '';
    const data = JSON.parse(source) as ShareCardData;
    renderShareImage(data).then(
      (blob) => {
        if (cancelled) return;
        url = URL.createObjectURL(blob);
        const file = new File([blob], cardFileName(data.title), { type: 'image/png' });
        setError(null);
        setRendered({ source, file, url });
      },
      () => {
        if (!cancelled) setError('이미지를 만들지 못했어요. 메시지 만들기를 써 주세요.');
      },
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);

  // 계좌를 빼거나 바꾼 뒤에 이전 그림이 나가지 않게, 지금 내용으로 그린 것만 쓴다.
  const ready = !pending && rendered?.source === source ? rendered : null;
  const shareable = ready !== null && canShareFile(ready.file);

  const share = (file: File): void => {
    setError(null);
    navigator.share({ files: [file] }).catch((caught: unknown) => {
      // 공유 시트를 닫은 것은 실패가 아니다.
      if (caught instanceof Error && caught.name === 'AbortError') return;
      setError('공유하지 못했어요. 표 저장하기를 눌러 주세요.');
    });
  };

  return (
    <>
      {fixedItems === undefined && (
        <Switch
          label="지출 항목 넣기"
          description="항목별 금액을 표 아래에 적어요."
          checked={includeItems}
          onChange={setIncludeItems}
        />
      )}
      {options}
      <p className="text-sm text-sub">
        {accounts ? '계좌번호가 들어간 표예요.' : '계좌번호는 넣지 않았어요.'}
      </p>
      {ready ? (
        <img
          src={ready.url}
          alt="정산표 이미지 미리보기"
          className="w-full rounded-xl border border-line"
        />
      ) : (
        !error && <p role="status">표를 만드는 중…</p>
      )}
      <ErrorText>{error}</ErrorText>
      {shareable && (
        <Button
          variant="primary"
          className="flex shrink-0 items-center justify-center gap-2"
          onClick={() => share(ready.file)}
        >
          <Share2 aria-hidden size={16} />
          단톡방에 공유
        </Button>
      )}
      <Button
        variant={shareable ? 'secondary' : 'primary'}
        className="flex shrink-0 items-center justify-center gap-2"
        disabled={ready === null}
        onClick={() => {
          if (ready) downloadBlob(ready.file, ready.file.name);
        }}
      >
        <Download aria-hidden size={16} />표 저장하기
      </Button>
    </>
  );
}

export function ShareImageButton({
  build,
  includeItems,
  defaultIncludeItems = false,
  accounts,
  pending = false,
  options,
}: {
  build: (includeItems: boolean) => ShareCardData;
  /** 바깥에서 '지출 항목 넣기'를 정했으면 그 값을 쓰고 시트에는 토글을 내지 않는다. */
  includeItems?: boolean;
  /** 시트 안의 '지출 항목 넣기'의 처음 상태. 시트에서 바꾼 값은 닫으면 잊는다. */
  defaultIncludeItems?: boolean;
  /** 계좌를 넣기로 했는지. */
  accounts: boolean;
  /** 넣을 계좌를 아직 받지 못했다. */
  pending?: boolean;
  /** 시트에 더 놓는 옵션. */
  options?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        className="flex items-center justify-center gap-2"
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        <Image aria-hidden size={16} />
        표(이미지) 공유
      </Button>
      {open && (
        <Sheet title="정산표 이미지" onClose={() => setOpen(false)}>
          <Preview
            build={build}
            includeItems={includeItems}
            defaultIncludeItems={defaultIncludeItems}
            accounts={accounts}
            pending={pending}
            options={options}
          />
        </Sheet>
      )}
    </>
  );
}
