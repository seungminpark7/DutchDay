/**
 * 영수증 자동 인식이나 말로 적기를 처음 쓸 때 사용 코드를 받는 시트. 지출 시트 위에 뜬다.
 * 코드가 없는 사람은 아래 버튼으로 내 API 키 시트를 연다. 키는 로그인 전용이라 로그인하지 않았으면
 * 로그인 시트를 먼저 열고, 로그인을 마치면 키 시트로 이어진다.
 * 코드는 둘이 함께 쓴다. 카메라나 마이크를 켜기 전에 서버에 먼저 확인하고, 틀리면 닫지 않고 바로 알린다.
 */
import { useEffect, useRef, useState } from 'react';
import { isSubmitEnter } from '../../../lib/ime';
import { cleanOcrCode, OCR_CODE_MAX } from '../../../lib/ocr-code';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, INPUT_CLASS } from '../../components/ui';
import { useAccount } from '../../hooks';
import { account, api, ownGeminiKey } from '../../services';
import { AccountSheet } from '../AccountSheet';
import { GeminiKeySheet } from '../GeminiKeySheet';
import { writeMessage } from './useRoom';

const OCR_CODE_ERROR = '코드가 맞지 않아요. 다시 확인해 주세요.';

export function OcrCodeSheet({
  title,
  rejected,
  onVerified,
  onClose,
}: {
  title: string;
  /** 저장해 둔 코드를 서버가 거부해서 다시 묻는지. */
  rejected: boolean;
  /** 서버가 확인한 코드. */
  onVerified: (code: string) => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(rejected ? OCR_CODE_ERROR : null);
  /** 위에 겹쳐 연 시트. */
  const [sheet, setSheet] = useState<'signIn' | 'key' | null>(null);
  const signedIn = useAccount();
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const cleaned = cleanOcrCode(code);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** 한 글자만 틀렸을 수 있으므로 적은 값은 지우지 않는다. */
  const reject = (message: string): void => {
    setError(message);
    setBusy(false);
    input.current?.focus();
  };

  const submit = async (): Promise<void> => {
    if (cleaned === '' || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { ok } = await api.verifyOcrCode(cleaned);
      // 확인하는 동안 닫았으면 카메라나 마이크를 켜지 않는다.
      if (!mounted.current) return;
      if (ok) return onVerified(cleaned);
      reject(OCR_CODE_ERROR);
    } catch (caught) {
      if (mounted.current) reject(writeMessage(caught));
    }
  };

  /** 로그인 시트는 로그인을 마쳐도, 그냥 닫아도 부른다. */
  const closeSignIn = (): void => setSheet(account.getSnapshot().username === null ? null : 'key');
  /** 키를 등록했으면 코드가 필요 없으므로 함께 닫아 지출 입력으로 돌아간다. */
  const closeKeySheet = (): void => {
    setSheet(null);
    if (ownGeminiKey() !== '') onClose();
  };

  return (
    <>
      <Sheet
        title={title}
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
        <Button
          variant="plain"
          className="px-0! text-[13px]! tracking-tight text-accent!"
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => setSheet(signedIn.username === null ? 'signIn' : 'key')}
        >
          {signedIn.username === null
            ? '사용 코드가 없나요? 로그인하고 내 Google API 키 등록하기'
            : '사용 코드가 없나요? 내 Google API 키 등록하기'}
        </Button>
      </Sheet>
      {sheet === 'signIn' && <AccountSheet account={signedIn} onClose={closeSignIn} />}
      {sheet === 'key' && <GeminiKeySheet onClose={closeKeySheet} />}
    </>
  );
}
