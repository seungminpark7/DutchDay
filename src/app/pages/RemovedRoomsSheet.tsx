/** 최근 정산 방에서 지운 방을 되돌리거나 아주 지운다. 보관 규칙은 src/lib/removed-rooms.ts 에 있다. */
import { useState } from 'react';
import { MAX_RECENT_ROOMS } from '../../lib/recent-rooms';
import { daysLeft, MAX_REMOVED_ROOMS, REMOVED_ROOM_DAYS } from '../../lib/removed-rooms';
import type { RemovedRoom } from '../../lib/removed-rooms';
import { ConfirmButton } from '../components/Confirm';
import { Sheet } from '../components/Sheet';
import { Button } from '../components/ui';
import { useAccount } from '../hooks';
import { account, handovers, isHostRoom, rooms } from '../services';
import { showToast } from '../toasts';

/** 홈의 '되돌리기'와 보관함의 '복구'가 함께 쓴다. 되돌리지 못했으면 화면에 보인 까닭을 돌려준다. */
export function restoreRoom(roomId: string): string | null {
  const result = account.restoreRoom(roomId);
  const problem =
    result === 'restored'
      ? null
      : result === 'full'
        ? `최근 정산 방이 ${MAX_RECENT_ROOMS}개로 가득 찼어요. 목록에서 방을 지운 뒤 복구해 주세요.`
        : '보관함에 없는 방이에요.';
  showToast(problem ?? '최근 정산 방으로 되돌렸어요.');
  return problem;
}

/** 홈에서 한꺼번에 지운 방들을 되돌린다. 하나라도 되돌리지 못했으면 화면에 보인 까닭을 돌려준다. */
export function restoreRooms(roomIds: readonly string[]): string | null {
  const failed = roomIds.filter((roomId) => account.restoreRoom(roomId) !== 'restored').length;
  const problem =
    failed === 0 ? null : `방 ${failed}개는 되돌리지 못했어요. 지운 방 보관함을 확인해 주세요.`;
  showToast(problem ?? `방 ${roomIds.length}개를 최근 정산 방으로 되돌렸어요.`);
  return problem;
}

/** 보관함에서 아주 지운 방은 넘기던 총무의 키도 버린다. 최근 방 목록에도 있는 방이면 남긴다. */
function forgetHandover(roomId: string): void {
  if (!rooms.get(roomId)) handovers.remove(roomId);
}

function RemovedRoomRow({ room, now }: { room: RemovedRoom; now: number }) {
  const [asking, setAsking] = useState(false);
  const name = room.title || '이름을 아직 못 불러온 방';
  const removed = new Date(room.removedAt);
  return (
    <li
      aria-label={name}
      className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3 text-left"
    >
      <div className="min-w-0">
        <p className="truncate font-semibold">{name}</p>
        <p className="flex items-center gap-1.5 text-xs text-sub">
          {removed.getMonth() + 1}월 {removed.getDate()}일 삭제 · {daysLeft(room, now)}일 남음
          {isHostRoom(room) && (
            <span className="shrink-0 rounded-full bg-page px-2 py-0.5 font-semibold text-accent">
              총무
            </span>
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!asking && (
          <Button aria-label={`${name} 복구`} onClick={() => restoreRoom(room.roomId)}>
            복구
          </Button>
        )}
        <ConfirmButton
          variant="danger"
          aria-label={`${name} 영구 삭제`}
          question={
            isHostRoom(room)
              ? '보관함에서 영구 삭제할까요? 방은 남지만, 총무 링크를 따로 보관하지 않았다면 총무 권한을 되찾을 수 없어요.'
              : '보관함에서 영구 삭제할까요? 방은 남지만, 다시 들어오려면 초대 링크가 필요해요.'
          }
          confirmLabel="영구 삭제하기"
          onAsking={setAsking}
          onConfirm={() => {
            account.purgeRemoved(room.roomId);
            forgetHandover(room.roomId);
            showToast('보관함에서 영구 삭제했어요.');
          }}
        >
          영구 삭제
        </ConfirmButton>
      </div>
    </li>
  );
}

export function RemovedRoomsSheet({ onClose }: { onClose: () => void }) {
  // 보관함이나 계정이 바뀌면 다시 그린다.
  useAccount();
  const [now] = useState(() => Date.now());
  const list = account.listRemoved();
  return (
    <Sheet title="지운 방 보관함" onClose={onClose}>
      <p className="text-sm text-sub">
        목록에서 지운 방은 {REMOVED_ROOM_DAYS}일간 보관돼요. 최대 {MAX_REMOVED_ROOMS}개이고, 넘치면
        총무가 아닌 방부터 영구 삭제돼요. 서버에서 삭제·만료된 방은 복구해도 열리지 않아요.
      </p>
      {list.length === 0 ? (
        <p className="py-4 text-center font-semibold text-sub">보관 중인 방이 없어요.</p>
      ) : (
        <>
          <ul aria-label="지운 방" className="flex flex-col gap-2">
            {list.map((room) => (
              <RemovedRoomRow key={room.roomId} room={room} now={now} />
            ))}
          </ul>
          <ConfirmButton
            variant="danger"
            question={`보관함의 방 ${list.length}개를 모두 영구 삭제할까요? 따로 보관하지 않은 총무 링크와 초대 링크는 되찾을 수 없어요.`}
            confirmLabel="모두 영구 삭제"
            onConfirm={() => {
              account.emptyRemoved();
              for (const { roomId } of list) forgetHandover(roomId);
              showToast('보관함을 비웠어요.');
            }}
          >
            전체 비우기
          </ConfirmButton>
        </>
      )}
    </Sheet>
  );
}
