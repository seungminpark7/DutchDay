/** 지출 폼을 대신 채워 주는 버튼들: 영수증 인식과 말로 적기. 둘은 같은 키(내 키 또는 사용 코드)를 쓴다. */
import { useState } from 'react';
import type { ReceiptDraft } from '../../../lib/api-types';
import type { VoiceDraft } from '../../../lib/voice-draft';
import { Button } from '../../components/ui';
import { usePresets } from '../../hooks';
import { geminiKey } from '../../services';
import { GeminiKeySheet } from '../GeminiKeySheet';
import { ReceiptScan } from './ReceiptScan';
import { VoiceInput } from './VoiceInput';

/** 채운 뒤의 안내. */
export interface FilledNotice {
  readonly message: string;
  readonly warnings: readonly string[];
}

export function FilledBanner({ message, warnings }: FilledNotice) {
  return (
    <div role="status" className="rounded-xl border border-send p-3 font-semibold text-send">
      {message}
      {warnings.map((warning) => (
        <span key={warning} className="block text-sm break-words">
          {warning}
        </span>
      ))}
    </div>
  );
}

export function AutoFill({
  scan,
  requiresCode,
  voice,
  names,
  onStart,
  onReceipt,
  onVoice,
}: {
  scan: (image: Blob, code: string | null) => Promise<{ draft: ReceiptDraft }>;
  requiresCode: boolean;
  /** 말로 적기를 켠 서버인지. */
  voice: boolean;
  /** 참여자 이름. */
  names: readonly string[];
  /** 카메라나 사진 목록을 열기 직전. */
  onStart: () => void;
  onReceipt: (draft: ReceiptDraft) => void;
  onVoice: (draft: VoiceDraft) => void;
}) {
  const [disabled, setDisabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [managing, setManaging] = useState(false);
  const ownKey = usePresets(geminiKey).value !== '';
  if (disabled && !ownKey) return null;
  return (
    <div className="flex flex-col gap-2">
      {/* 첫 줄은 버튼만 둔다. 상태·오류·녹음 카드는 order-1 로 그 아래 줄 전체를 쓴다. */}
      <div
        className={`grid gap-2 ${
          voice ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px]' : 'grid-cols-2'
        }`}
      >
        <ReceiptScan
          scan={scan}
          requiresCode={requiresCode}
          // 듣는 동안 카메라를 열면 마이크가 끊긴다.
          paused={listening}
          onStart={onStart}
          onDisabled={() => setDisabled(true)}
          onDraft={onReceipt}
        />
        {voice && (
          <VoiceInput
            names={names}
            requiresCode={requiresCode}
            onActive={setListening}
            onDisabled={() => setDisabled(true)}
            onDraft={onVoice}
          />
        )}
      </div>
      <p className="text-xs leading-relaxed text-sub">
        사진·음성은 인식을 위해 Google AI로 전송되며, DutchDay에는 저장되지 않아요. 촬영 시 카드번호
        등 개인정보는 가려 주세요.
      </p>
      {/* 내 키가 있으면 사용 코드 시트가 뜨지 않으므로, 로그인하지 않은 사람이 키를 고치고 지울 곳을 둔다. */}
      {ownKey && (
        <Button
          variant="plain"
          className="self-start px-0! text-sm! whitespace-nowrap"
          aria-haspopup="dialog"
          disabled={listening}
          onClick={() => setManaging(true)}
        >
          내 API 키로 인식하고 있어요 · 관리
        </Button>
      )}
      {managing && <GeminiKeySheet onClose={() => setManaging(false)} />}
    </div>
  );
}
