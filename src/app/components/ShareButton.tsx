import { Share2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from './ui';

/**
 * 링크를 OS 공유 시트로 보낸다. 주소만 넘기고 방 이름이나 참여자 이름은 넣지 않는다.
 * 공유를 지원하지 않는 브라우저에서는 그리지 않으므로 늘 복사 버튼과 함께 둔다.
 * CopyButton 의 aside 로 넣는다. 감싸는 요소 없이 버튼과 안내를 돌려주어 버튼은 복사 버튼 옆에,
 * 안내는 그 줄 아래에 놓인다. 좁은 화면에서도 한 줄이도록 보이는 글자는 '공유'이고 label 은 읽어 주는 이름이다.
 */
export function ShareButton({ label, url }: { label: string; url: string }) {
  /** 공유하지 못한 주소. 링크를 새로 만들면 지난 안내는 보이지 않는다. */
  const [failed, setFailed] = useState<string | null>(null);
  const running = useRef(false);
  if (typeof navigator.share !== 'function') return null;

  const share = async (): Promise<void> => {
    // 공유 시트가 뜨기 전에 다시 누르면 두 번째 호출이 오류가 된다.
    if (running.current) return;
    running.current = true;
    setFailed(null);
    try {
      await navigator.share({ url });
    } catch (caught) {
      // 공유 시트를 닫은 것은 실패가 아니다.
      if ((caught as Error | null)?.name !== 'AbortError') setFailed(url);
    } finally {
      running.current = false;
    }
  };

  return (
    <>
      <Button
        aria-label={label}
        className="flex shrink-0 items-center justify-center gap-2 whitespace-nowrap"
        onClick={() => void share()}
      >
        <Share2 aria-hidden size={16} />
        공유
      </Button>
      <p role="status" className="order-last w-full text-sm text-sub empty:hidden">
        {failed === url && '공유하지 못했어요. 복사해서 보내 주세요.'}
      </p>
    </>
  );
}
