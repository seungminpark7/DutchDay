/** '말로 적기' 버튼과 녹음 상태. 들은 내용은 폼에 채우기만 하고 저장은 사용자가 누를 때 한다. */
import { Mic } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import { parseVoiceDraft, VOICE_MAX_MS } from '../../../lib/voice-draft';
import type { VoiceDraft } from '../../../lib/voice-draft';
import { Button, ErrorText } from '../../components/ui';
import { api, geminiKey, ocrCode } from '../../services';
import { startVoice, VoiceError } from '../../voice-live';
import type { VoiceErrorCode, VoiceSession } from '../../voice-live';
import { OcrCodeSheet } from './OcrCodeSheet';

const NOT_HEARD = '지출 내용을 알아듣지 못했어요. 예시처럼 다시 말하거나 직접 적어 주세요.';
const MESSAGES: Record<Exclude<VoiceErrorCode, 'CANCELLED'>, string> = {
  UNSUPPORTED: '이 브라우저에서는 마이크를 쓸 수 없어요. 다른 브라우저로 열거나 직접 적어 주세요.',
  DENIED: '마이크 사용이 막혀 있어요. 브라우저 설정에서 마이크를 허용하거나 직접 적어 주세요.',
  NO_MIC: '마이크를 켜지 못했어요. 다른 앱이 쓰고 있는지 확인해 주세요.',
  NO_SOUND: '소리가 들리지 않았어요. 다시 말하거나 직접 적어 주세요.',
  NETWORK: '음성 인식에 연결하지 못했어요. 네트워크를 확인하고 다시 해 주세요.',
};

const clock = (ms: number): string => `0:${String(Math.floor(ms / 1000)).padStart(2, '0')}`;

type Phase = 'idle' | 'starting' | 'recording' | 'thinking';

export function VoiceInput({
  names,
  requiresCode,
  onActive,
  onDisabled,
  onDraft,
}: {
  /** 이름을 알아듣는 데 쓰는 참여자 목록. */
  names: readonly string[];
  /** 영수증 인식과 같은 사용 코드가 필요한지. */
  requiresCode: boolean;
  /** 마이크를 쓰는 동안 true. */
  onActive: (active: boolean) => void;
  /** 서버가 그사이 기능을 껐다. */
  onDisabled: () => void;
  onDraft: (draft: VoiceDraft) => void;
}) {
  const session = useRef<VoiceSession | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** 사용 코드를 묻는 중. rejected 면 저장한 코드를 서버가 거부했다. */
  const [asking, setAsking] = useState<{ rejected: boolean } | null>(null);

  // 시트를 닫으면 마이크도 바로 끈다.
  useEffect(() => () => session.current?.cancel(), []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const startedAt = Date.now();
    const timer = setInterval(
      () => setElapsed(Math.min(VOICE_MAX_MS, Date.now() - startedAt)),
      200,
    );
    return () => clearInterval(timer);
  }, [phase]);

  const explain = (caught: unknown): void => {
    if (caught instanceof ApiError && caught.code === 'OCR_DISABLED') onDisabled();
    else if (caught instanceof ApiError && caught.code === 'OCR_CODE_INVALID') {
      ocrCode.clear();
      setAsking({ rejected: true });
    } else if (caught instanceof ApiError) setError(caught.message);
    else {
      const code = caught instanceof VoiceError ? caught.code : 'NO_MIC';
      if (code !== 'CANCELLED') setError(MESSAGES[code]);
    }
  };

  const listen = async (): Promise<void> => {
    if (session.current) return;
    setError(null);
    setElapsed(0);
    setPhase('starting');
    onActive(true);
    const current = startVoice({
      requestToken: () => api.createVoiceToken(names, ocrCode.get(), geminiKey.getSnapshot().value),
      onRecording: () => setPhase('recording'),
      onFinish: () => setPhase('thinking'),
    });
    session.current = current;
    try {
      const draft = parseVoiceDraft(await current.result);
      if (draft) onDraft(draft);
      else setError(NOT_HEARD);
    } catch (caught) {
      explain(caught);
    } finally {
      session.current = null;
      setPhase('idle');
      onActive(false);
    }
  };

  const start = (): void => {
    setError(null);
    if (requiresCode && ocrCode.get() === null) setAsking({ rejected: false });
    else void listen();
  };

  // AutoFill 의 격자에 바로 놓인다. 마이크 버튼은 첫 줄에 남고 녹음 카드는 그 아래에 펼쳐진다.
  return (
    <>
      <Button
        className="flex size-11 items-center justify-center px-0!"
        aria-label="말로 적기"
        title="말로 적기"
        disabled={phase !== 'idle'}
        onClick={start}
      >
        <Mic aria-hidden size={20} className="shrink-0" />
      </Button>
      {phase !== 'idle' && (
        <div
          role="group"
          aria-label="말로 적기"
          className="order-1 col-span-full flex flex-col gap-2 rounded-xl border border-line bg-page p-3"
        >
          <div className="flex items-center justify-between gap-2 font-semibold">
            <p role="status" className="flex min-w-0 items-center gap-2">
              <Mic
                aria-hidden
                size={20}
                className={`shrink-0 ${phase === 'recording' ? 'text-send' : 'text-sub'}`}
              />
              {phase === 'starting'
                ? '마이크를 켜는 중…'
                : phase === 'recording'
                  ? '듣고 있어요'
                  : '알아듣는 중…'}
            </p>
            {phase === 'recording' && (
              <span role="timer" className="shrink-0 whitespace-nowrap text-sub tabular-nums">
                {clock(elapsed)} / {clock(VOICE_MAX_MS)}
              </span>
            )}
          </div>
          {phase !== 'thinking' && (
            <p className="text-sm text-sub">예: 1차 삼겹살 8만 4천 원, 내가 냈고 민수 빼고 균등</p>
          )}
          <div className="flex gap-2">
            <Button className="flex-1" onClick={() => session.current?.cancel()}>
              취소
            </Button>
            {phase !== 'thinking' && (
              <Button
                variant="primary"
                className="flex-1"
                disabled={phase !== 'recording'}
                onClick={() => session.current?.finish()}
              >
                끝내기
              </Button>
            )}
          </div>
        </div>
      )}
      {error !== null && (
        <div className="order-1 col-span-full">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {asking && (
        <OcrCodeSheet
          title="말로 적기 (시범 기능)"
          rejected={asking.rejected}
          onClose={() => setAsking(null)}
          onVerified={(code) => {
            ocrCode.save(code);
            setAsking(null);
            void listen();
          }}
        />
      )}
    </>
  );
}
