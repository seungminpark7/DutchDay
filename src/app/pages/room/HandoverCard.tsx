import { useState } from 'react';
import type { RoomKeys } from '../../../lib/api';
import { finishHandover } from '../../../lib/handover';
import { buildRoomLink } from '../../../lib/links';
import { withHonorific } from '../../../lib/names';
import { ConfirmButton } from '../../components/Confirm';
import { CopyButton } from '../../components/CopyButton';
import { Button, Card, ErrorText } from '../../components/ui';
import { account, api, appUrl, handovers, push, rooms } from '../../services';
import { showToast } from '../../toasts';
import { writeMessage } from './useRoom';

/**
 * 총무를 넘긴 뒤 새 총무 링크를 전달하는 카드. 방을 새로 열어도 '전달했어요'를 누를 때까지 남는다.
 * 이 링크는 여기에만 있으므로, 복사하지 않고 누르면 한 번 더 묻는다.
 */
export function HandoverCard({
  roomId,
  keys: { inviteKey, hostKey },
  hostName,
  onDone,
}: {
  roomId: string;
  keys: RoomKeys;
  hostName: string;
  /** 키부터 다시 확인한다. */
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (hostKey === undefined) return null;

  const finish = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (await finishHandover({ api, rooms, handovers }, roomId)) {
        // 서버의 구독은 총무 키를 바꿀 때 지워졌다. 이 기기의 표시만 정리한다.
        void push.leave(roomId, undefined);
        // 전에 지웠다가 다시 들어온 방이면 보관함에도 옛 총무 키가 있다.
        account.purgeRemoved(roomId);
        showToast('총무 링크를 전달했어요. 이제 참여자로 보여요.');
      }
      onDone();
    } catch (caught) {
      setError(writeMessage(caught));
      setBusy(false);
    }
  };

  return (
    <Card title="새 총무 링크를 전달해 주세요">
      <p>
        총무를 {withHonorific(hostName)}에게 넘겼어요. 아래 링크를 받아야 새 총무가 방을 관리할 수
        있어요.
      </p>
      <p className="font-semibold text-send">
        반드시 새 총무 개인에게만 보내 주세요. 전달이 끝나면 &lsquo;전달했어요&rsquo;를 눌러 주세요.
      </p>
      <CopyButton
        variant="primary"
        label="새 총무 링크 복사"
        text={buildRoomLink(appUrl(), { roomId, hostKey, ...(inviteKey && { inviteKey }) })}
        onCopied={() => setCopied(true)}
      />
      {copied ? (
        <Button disabled={busy} onClick={() => void finish()}>
          전달했어요
        </Button>
      ) : (
        <ConfirmButton
          disabled={busy}
          question="새 총무 링크를 보냈나요? 누르면 이 링크를 다시 볼 수 없어요. 보내지 않았다면 아무도 방을 관리할 수 없게 돼요."
          confirmLabel="보냈어요"
          onConfirm={() => void finish()}
        >
          전달했어요
        </ConfirmButton>
      )}
      <ErrorText>{error}</ErrorText>
      <p className="text-sm text-sub">
        누르면 내 기기와 계정에서 총무 권한이 사라지고 참여자로 바뀌어요.
        {inviteKey === undefined &&
          ' 이 기기에는 초대 링크가 없어 방을 볼 수 없게 되니, 초대 링크를 먼저 받아 두세요.'}
      </p>
    </Card>
  );
}
