/**
 * 내 Gemini API 키를 등록하고 지운다. 계정 시트와 사용 코드 시트, 지출 입력이 같은 시트를 연다.
 * 키는 앞뒤 일부만 보이고, 입력 칸의 값은 저장하면 비운다.
 */
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import {
  GEMINI_KEY_MAX,
  GEMINI_KEY_PAGE,
  geminiKeyProblem,
  maskGeminiKey,
} from '../../lib/gemini-key';
import { ConfirmButton } from '../components/Confirm';
import { PasswordInput } from '../components/PasswordInput';
import { Sheet } from '../components/Sheet';
import { Button, BUTTON_STYLES, ErrorText } from '../components/ui';
import { useAccount, usePresets, useTask } from '../hooks';
import { geminiKey } from '../services';
import { showToast } from '../toasts';

export function GeminiKeySheet({ onClose }: { onClose: () => void }) {
  const { value: saved, loading } = usePresets(geminiKey);
  const { username, busy: syncing } = useAccount();
  const [input, setInput] = useState('');
  const { busy, error, setError, run } = useTask();

  const store = (key: string, message: string): void =>
    void run(() => geminiKey.change(() => key)).then((ok) => {
      if (!ok) return;
      setInput('');
      showToast(message);
    });
  const save = (): void => {
    const problem = geminiKeyProblem(input);
    if (problem !== null) return setError(problem);
    store(input.trim(), 'API 키를 저장했어요.');
  };

  return (
    <Sheet title="AI 인식 · 내 API 키" onClose={onClose}>
      <p className="text-sm text-sub">
        {username !== null
          ? '계정에 암호화해 저장해요. 다른 기기에서도 그대로 이어져요.'
          : '이 기기의 브라우저에 저장해요.'}
      </p>
      {loading && syncing && (
        <p role="status" className="text-sm text-sub">
          계정에서 불러오는 중…
        </p>
      )}
      {saved !== '' && (
        <section aria-label="등록된 키" className="flex flex-col gap-2 rounded-xl bg-page p-3">
          <p className="text-sm font-semibold text-sub">등록된 키</p>
          <p className="font-mono font-bold break-all">{maskGeminiKey(saved)}</p>
          <ConfirmButton
            variant="danger"
            className="self-start px-0!"
            disabled={busy}
            question="등록한 API 키를 삭제할까요?"
            confirmLabel="삭제"
            onConfirm={() => store('', 'API 키를 삭제했어요.')}
          >
            키 삭제
          </ConfirmButton>
        </section>
      )}
      <form
        noValidate
        className="flex min-w-0 flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) save();
        }}
      >
        <PasswordInput
          label="Gemini API 키"
          placeholder={saved === '' ? '키 붙여넣기' : '새 키로 바꾸려면 붙여넣기'}
          autoComplete="off"
          maxLength={GEMINI_KEY_MAX + 20}
          readOnly={busy}
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setError(null);
          }}
        />
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit" disabled={busy || input.trim() === ''}>
          {busy ? '잠시만요…' : '키 저장'}
        </Button>
      </form>
      <section
        aria-label="API 키 발급 안내"
        className="flex flex-col gap-2 rounded-xl border border-line p-3"
      >
        <h3 className="font-bold">무료로 Gemini API 키 발급받는 법 (카드 등록 불필요)</h3>
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
          <li className="break-words">
            Google AI Studio({GEMINI_KEY_PAGE})에 Google 계정으로 로그인해요.
          </li>
          <li>
            &apos;API 키 만들기&apos;를 눌러 생성된 키를 복사해요. (결제 수단을 등록하지 않으면 무료
            한도 안에서만 동작해 요금이 나오지 않아요.)
          </li>
          <li>위 입력칸에 붙여넣고 저장하면 사용 코드 없이 영수증·음성 인식을 쓸 수 있어요.</li>
        </ol>
        <a
          href={GEMINI_KEY_PAGE}
          target="_blank"
          rel="noopener noreferrer"
          className={`flex items-center justify-center gap-1.5 rounded-xl px-4 whitespace-nowrap ${BUTTON_STYLES.secondary}`}
        >
          Google AI Studio 열기
          <ExternalLink aria-hidden size={16} className="shrink-0" />
        </a>
      </section>
      {/* 서버는 요청을 처리하는 동안 키를 읽는다. '서버에서도 볼 수 없다'고 쓰지 않는다(BACKEND_0C.md §12.3). */}
      <p className="text-xs leading-relaxed text-sub">
        로그인 시 계정에 암호화해 저장돼 서버 DB만으로는 볼 수 없어요. 무료 티어로 보낸 사진·음성은
        Google 서비스 개선에 쓰일 수 있으니 민감한 정보는 가려 주세요. 공용 기기에서는 사용 후
        삭제하고, 유출이 의심되면 Google AI Studio에서 키를 재발급하세요.
      </p>
    </Sheet>
  );
}
