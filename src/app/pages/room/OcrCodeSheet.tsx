/** 영수증 자동 인식을 처음 쓸 때 사용 코드를 받는 시트. 지출 시트 위에 뜬다. */
import { useState } from 'react';
import { isSubmitEnter } from '../../../lib/ime';
import { OCR_CODE_MAX } from '../../../lib/ocr-code';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, INPUT_CLASS } from '../../components/ui';

export const OCR_CODE_ERROR = '코드가 맞지 않아요. 다시 확인해 주세요.';

export function OcrCodeSheet({
  rejected,
  onSubmit,
  onClose,
}: {
  /** 서버가 직전에 적은 코드를 거부했는지. */
  rejected: boolean;
  onSubmit: (code: string) => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState('');
  const submit = (): void => {
    if (code.trim() !== '') onSubmit(code);
  };
  return (
    <Sheet
      title="영수증 자동 인식 (시범 기능)"
      onClose={onClose}
      footer={
        <Button variant="primary" disabled={code.trim() === ''} onClick={submit}>
          확인
        </Button>
      }
    >
      <p>
        아직 일부 사용자에게만 열려 있어요. 안내받은 사용 코드를 한 번만 입력하면 이 기기에서 바로
        쓸 수 있어요.
      </p>
      <input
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
        className={`${INPUT_CLASS} text-ink`}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        onKeyDown={(event) => {
          if (isSubmitEnter(event.nativeEvent)) submit();
        }}
      />
      <ErrorText>{rejected && code === '' ? OCR_CODE_ERROR : null}</ErrorText>
    </Sheet>
  );
}
