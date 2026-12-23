import { useEffect, useState } from 'react';
import { api } from '../../services';

type OcrStatus = Awaited<ReturnType<typeof api.getOcrStatus>>;

/** 서버가 영수증 인식을 켰는지. 알 수 없으면(연결 없음 등) null 이고 버튼을 보이지 않는다. */
export function useOcrStatus(): OcrStatus | null {
  const [status, setStatus] = useState<OcrStatus | null>(null);
  useEffect(() => {
    let mounted = true;
    const ask = (): void => {
      api.getOcrStatus().then(
        (next) => {
          if (mounted) setStatus(next);
        },
        // 빠른 정산은 서버 없이도 동작한다. 영수증 버튼만 빠진다.
        () => {},
      );
    };
    ask();
    // 연결 없이 열었다가 다시 이어지면 다시 묻는다.
    window.addEventListener('online', ask);
    return () => {
      mounted = false;
      window.removeEventListener('online', ask);
    };
  }, []);
  return status;
}
