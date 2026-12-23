/** 정산 결과 엑셀 내려받기. 계좌는 고른 때에만 받아 파일에 넣고 화면에는 남기지 않는다. */
import { Download } from 'lucide-react';
import { useRef, useState } from 'react';
import { buildSheets, workbookName, writeWorkbook } from '../../../lib/export-xlsx';
import { localDate } from '../../../lib/format';
import type { PayInfo } from '../../../lib/messages';
import { downloadBlob } from '../../download';
import { Button, Card, ErrorText, Switch } from '../../components/ui';
import { api } from '../../services';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

export function ExportCard({ session: { roomId, view, keys, refresh } }: { session: RoomSession }) {
  const [withAccounts, setWithAccounts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const download = async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      let current = view;
      let payInfo: PayInfo | null = null;
      if (withAccounts) {
        const sheet = await api.getTransferSheet(roomId, keys);
        // 계좌와 송금 목록은 같은 시점이어야 한다.
        if (sheet.revision !== current.room.revision) {
          const latest = await refresh();
          if (latest?.room.revision !== sheet.revision) {
            setError('방 내용이 바뀌었어요. 다시 눌러 주세요.');
            return;
          }
          current = latest;
        }
        payInfo = sheet;
      }
      const blob = await writeWorkbook(buildSheets(current, payInfo));
      downloadBlob(blob, workbookName(current.room.title, localDate(new Date())));
    } catch (caught) {
      setError(writeMessage(caught));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Card title="엑셀로 내려받기">
      <p className="text-sm text-sub">정산 요약, 지출 상세, 참여자별 분담을 시트 3개로 담아요.</p>
      <Switch
        label="파일에 계좌번호 · 카카오페이 링크 넣기"
        description="파일을 다른 사람에게 보내면 함께 전해져요."
        checked={withAccounts}
        onChange={setWithAccounts}
      />
      <ErrorText>{error}</ErrorText>
      <Button
        className="flex items-center justify-center gap-2"
        disabled={busy}
        onClick={() => void download()}
      >
        <Download aria-hidden size={20} />
        {busy ? '만드는 중…' : '엑셀(.xlsx) 내려받기'}
      </Button>
    </Card>
  );
}
