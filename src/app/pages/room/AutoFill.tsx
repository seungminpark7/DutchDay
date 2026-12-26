/** 지출 폼을 대신 채워 주는 버튼들: 영수증 인식과 말로 적기. 둘은 같은 키(내 키 또는 사용 코드)를 쓴다. */
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReceiptAnswer, ReceiptDraft } from '../../../lib/api-types';
import type { AutoBatch } from '../../../lib/expense-batch';
import { MAX_RECEIPTS } from '../../../lib/receipt-image';
import type { VoiceDraft } from '../../../lib/voice-draft';
import { usePresets } from '../../hooks';
import { geminiKey } from '../../services';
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
  onScanning,
  onBatch,
}: {
  scan: (image: Blob, code: string | null) => Promise<ReceiptAnswer>;
  requiresCode: boolean;
  /** 말로 적기를 켠 서버인지. */
  voice: boolean;
  /** 참여자 이름. */
  names: readonly string[];
  /** 카메라나 사진 목록을 열기 직전. */
  onStart: () => void;
  /** 영수증 하나나 말한 한 건. 폼에 바로 채운다. */
  onReceipt: (draft: ReceiptDraft) => void;
  onVoice: (draft: VoiceDraft) => void;
  /** 사진 여러 장을 읽는 동안 true. */
  onScanning: (scanning: boolean) => void;
  /** 여러 건을 인식했다. 한 번에 확인하는 시트를 연다. */
  onBatch: (batch: AutoBatch) => void;
}) {
  const [disabled, setDisabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideId = useId();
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
          onScanning={(active) => {
            setScanning(active);
            onScanning(active);
          }}
          onDrafts={(drafts, notes) => onBatch({ source: 'receipt', drafts, notes })}
        />
        {voice && (
          <VoiceInput
            names={names}
            requiresCode={requiresCode}
            paused={scanning}
            onActive={setListening}
            onDisabled={() => setDisabled(true)}
            onDraft={onVoice}
            onDrafts={(drafts, notes) => onBatch({ source: 'voice', drafts, notes })}
          />
        )}
      </div>
      <button
        type="button"
        aria-expanded={guideOpen}
        aria-controls={guideId}
        onClick={() => setGuideOpen(!guideOpen)}
        className="flex min-h-11 w-full items-center justify-between gap-2 text-left text-xs text-sub"
      >
        <span>{`사진 최대 ${MAX_RECEIPTS}장·결제내역 캡처${voice ? '·음성' : ''} 지원`}</span>
        <span className="flex shrink-0 items-center gap-1 font-semibold">
          {guideOpen ? '접기' : '안내'}
          {guideOpen ? <ChevronUp aria-hidden size={16} /> : <ChevronDown aria-hidden size={16} />}
        </span>
      </button>
      {/* 접어도 aria-controls 가 가리킬 수 있게 남겨 두고 숨긴다. */}
      <div
        id={guideId}
        hidden={!guideOpen}
        className="flex flex-col gap-1.5 rounded-xl bg-page p-3"
      >
        <p className="text-sm leading-relaxed text-sub">
          영수증 사진이나 카드·은행 결제내역 캡처를 올리면 자동으로 나눠서 읽어요. 사진은{' '}
          {MAX_RECEIPTS}장까지 한 번에 고를 수 있고, 영수증은 겹치지 않게 2~3장을 나란히 찍어도
          돼요. 모임 외 항목은 확인 화면에서 뺄 수 있어요.
        </p>
        <p className="text-xs leading-relaxed text-sub">
          사진·음성은 인식을 위해 Google AI로 전송되며, DutchDay에는 저장되지 않아요. 촬영 시
          카드번호 등 개인정보는 가려 주세요.
        </p>
      </div>
    </div>
  );
}
