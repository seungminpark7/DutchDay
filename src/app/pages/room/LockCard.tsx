/** 정산 확정과 풀기. 총무에게만 보인다. */
import { createToken } from '../../../lib/ids';
import { localDate } from '../../../lib/format';
import { dateLabel, isPending } from '../../../lib/room-view';
import { ConfirmButton } from '../../components/Confirm';
import { Card, ErrorText } from '../../components/ui';
import { api } from '../../services';
import { showToast } from '../../toasts';
import { useWrite } from './session';
import type { RoomSession } from './session';

export function LockCard({ session }: { session: RoomSession }) {
  const { roomId, view, keys } = session;
  const { room, transfers, expenses } = view;
  const { busy, error, run } = useWrite(session);
  const waiting = expenses.filter(isPending).length;
  const pending = transfers.filter((item) => item.status === 'pending').length;

  if (room.is_locked) {
    return (
      <Card title="정산 확정">
        <p className="text-sm text-sub">
          확정된 방이에요. {dateLabel(localDate(new Date(room.expires_at)))}까지 보관한 뒤 삭제돼요.
        </p>
        <ErrorText>{error}</ErrorText>
        <ConfirmButton
          disabled={busy}
          question="확정을 풀면 고정해 둔 송금 계획이 무효가 돼요. 기록한 송금은 남아요. 풀까요?"
          confirmLabel="풀기"
          onConfirm={() =>
            void run(() =>
              api.unlockRoom(roomId, keys, { opId: createToken(), version: room.version }),
            ).then((ok) => {
              if (ok) showToast('정산 확정을 풀었어요.');
            })
          }
        >
          확정 풀기
        </ConfirmButton>
      </Card>
    );
  }
  return (
    <Card title="정산 확정">
      <p className="text-sm text-sub">
        확정하면 지금의 송금 계획을 고정하고 지출을 잠가요. 확정한 방은 30일 뒤 삭제돼요.
      </p>
      {pending > 0 && (
        <p role="status" className="text-sm font-semibold text-send">
          확인 대기 송금 {pending}건을 먼저 확인하거나 취소해 주세요.
        </p>
      )}
      {waiting > 0 && (
        <p role="status" className="text-sm font-semibold text-send">
          승인 대기 지출 {waiting}건을 지출 내역에서 먼저 승인하거나 반려해 주세요.
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      <ConfirmButton
        disabled={busy || pending > 0 || waiting > 0}
        danger={false}
        question="지금 내용으로 정산을 확정할까요? 30일 뒤 방이 삭제돼요."
        confirmLabel="확정하기"
        onConfirm={() =>
          void run(() =>
            api.lockRoom(roomId, keys, {
              opId: createToken(),
              version: room.version,
              revision: room.revision,
            }),
          ).then((ok) => {
            if (ok) showToast('정산을 확정했어요.');
          })
        }
      >
        정산 확정하기
      </ConfirmButton>
    </Card>
  );
}
