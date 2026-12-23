/**
 * 영수증 자동 인식을 처음 쓸 때 사용 코드를 받는 시트. 지출 시트 위에 뜬다.
 * 카메라를 열기 전에 서버에 먼저 확인하고, 틀리면 닫지 않고 바로 알린다.
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import { isSubmitEnter } from '../../../lib/ime';
import { cleanOcrCode, OCR_CODE_MAX } from '../../../lib/ocr-code';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, INPUT_CLASS } from '../../components/ui';
import { api } from '../../services';
import { writeMessage } from './useRoom';

const OCR_CODE_ERROR = '코드가 맞지 않아요. 다시 확인해 주세요.';

export function OcrCodeSheet({
  rejected,
  onVerified,
  onClose,
}: {
  /** 저장해 둔 코드를 서버가 거부해서 다시 묻는지. */
  rejected: boolean;
  /** 서버가 확인한 코드. */
  onVerified: (code: string) => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(rejected ? OCR_CODE_ERROR : null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const cleaned = cleanOcrCode(code);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const submit = async (): Promise<void> => {
    if (cleaned === '' || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.verifyOcrCode(cleaned);
      // 확인하는 동안 닫았으면 카메라를 열지 않는다.
      if (mounted.current) onVerified(cleaned);
    } catch (caught) {
      if (!mounted.current) return;
      const wrong = caught instanceof ApiError && caught.code === 'OCR_CODE_INVALID';
      setError(wrong ? OCR_CODE_ERROR : writeMessage(caught));
      if (wrong) setCode('');
      setBusy(false);
      input.current?.focus();
    }
  };

  return (
    <Sheet
      title="영수증 자동 인식 (시범 기능)"
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={cleaned === '' || busy} onClick={() => void submit()}>
          {busy ? '확인 중…' : '확인'}
        </Button>
      }
    >
      <p>
        아직 일부 사용자에게만 열려 있어요. 안내받은 사용 코드를 한 번만 입력하면 이 기기에서 바로
        쓸 수 있어요.
      </p>
      <input
        ref={input}
        autoFocus
        type="text"
        aria-label="사용 코드 입력"
        placeholder="사용 코드 입력"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        maxLength={OCR_CODE_MAX}
        readOnly={busy}
        className={`${INPUT_CLASS} text-ink`}
        value={code}
        onChange={(event) => {
          setCode(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (isSubmitEnter(event.nativeEvent)) void submit();
        }}
      />
      <ErrorText>{error}</ErrorText>
    </Sheet>
  );
}
