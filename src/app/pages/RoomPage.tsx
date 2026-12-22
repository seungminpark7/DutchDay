import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import type { RoomView } from '../../lib/api-types';
import { formatWon } from '../../lib/format';
import { buildRoomLink } from '../../lib/links';
import type { RecentRoom } from '../../lib/recent-rooms';
import { buildSummaryText } from '../../lib/summary';
import { CopyButton } from '../components/CopyButton';
import { SettlementSummary } from '../components/SettlementSummary';
import { Button, Card } from '../components/ui';
import { api, appUrl, rooms, storage } from '../services';

type Load =
  | { status: 'loading' }
  | { status: 'ready'; view: RoomView }
  | { status: 'error'; message: string };

function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return '방을 불러오지 못했어요.';
  if (error.status === 401) return '초대 링크가 맞지 않아요. 새 링크를 받아 다시 들어와 주세요.';
  return error.message;
}

function RoomLinks({ room }: { room: RecentRoom }) {
  const { roomId, inviteKey, hostKey } = room;
  return (
    <>
      {inviteKey && (
        <CopyButton label="초대 링크 복사" text={buildRoomLink(appUrl(), { roomId, inviteKey })} />
      )}
      {hostKey && (
        <CopyButton
          label="총무 링크 복사 (나만 보관)"
          text={buildRoomLink(appUrl(), { roomId, hostKey, ...(inviteKey && { inviteKey }) })}
        />
      )}
    </>
  );
}

function RoomDetail({ view }: { view: RoomView }) {
  const { room, members, expenses, settlement } = view;
  const name = (id: string): string =>
    members.find((member) => member.member_id === id)?.name ?? '?';
  // 서버의 잔액은 ID 순이므로 참여자를 넣은 순서로 늘어놓는다.
  const balances = members.flatMap((member) =>
    settlement.balances
      .filter((row) => row.member_id === member.member_id)
      .map((row) => ({ id: row.member_id, name: member.name, net: row.net_krw })),
  );
  const transfers = settlement.transfers.map((line) => ({
    fromName: name(line.from_member_id),
    toName: name(line.to_member_id),
    // 이미 확인된 송금은 빼고 남은 금액을 보여 준다.
    amountKrw: line.amount_krw - line.confirmed_krw,
  }));
  const active = members.filter((member) => member.deleted_at === null);
  const total = expenses.reduce((sum, expense) => sum + expense.amount_krw, 0);
  const label = (expense: RoomView['expenses'][number]): string =>
    [expense.round_label, expense.title].filter(Boolean).join(' ') || '지출';

  return (
    <>
      <Card title="정산 요약">
        <p className="text-sub">
          {active.length}명 · 지출 {expenses.length}건 · 총 {formatWon(total)}
          {room.is_locked && ' · 정산 확정됨'}
        </p>
        <p className="text-sm text-sub">{active.map((member) => member.name).join(', ')}</p>
        {expenses.length === 0 ? (
          <p>아직 지출이 없어요.</p>
        ) : (
          <>
            <SettlementSummary
              balances={balances}
              transfers={transfers.filter((line) => line.amountKrw > 0)}
            />
            <CopyButton
              label="카톡 정산 요약 복사"
              text={buildSummaryText({
                title: room.title,
                memberCount: active.length,
                expenses: expenses.map((expense) => ({
                  label: label(expense),
                  amountKrw: expense.amount_krw,
                  payerName: name(expense.payer_id),
                  participantCount: expense.shares.length,
                })),
                transfers: transfers.filter((line) => line.amountKrw > 0),
                appliedUnit: settlement.applied_unit,
              })}
            />
          </>
        )}
      </Card>
      {expenses.length > 0 && (
        <Card title="지출">
          <ul className="flex flex-col gap-2">
            {expenses.map((expense) => (
              <li key={expense.expense_id} className="flex justify-between gap-3">
                <span className="min-w-0">
                  {label(expense)}
                  <span className="block text-sm text-sub">
                    {name(expense.payer_id)} 결제 · {expense.shares.length}명
                  </span>
                </span>
                <span className="font-bold">{formatWon(expense.amount_krw)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="px-1 text-sm text-sub">
        지출 추가·수정과 송금 기록은 다음 업데이트에서 열려요.
      </p>
    </>
  );
}

function Room({ roomId }: { roomId: string }) {
  const [record, setRecord] = useState(() => rooms.get(roomId));
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const inviteKey = record?.inviteKey;
  const hostKey = record?.hostKey;
  const hasKey = inviteKey !== undefined || hostKey !== undefined;

  useEffect(() => {
    if (!hasKey) return;
    let cancelled = false;
    api.getRoom(roomId, { inviteKey, hostKey }).then(
      (view) => {
        if (cancelled) return;
        rooms.remember({ roomId, title: view.room.title });
        setRecord(rooms.get(roomId));
        setLoad({ status: 'ready', view });
      },
      (error: unknown) => {
        if (!cancelled) setLoad({ status: 'error', message: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [roomId, inviteKey, hostKey, hasKey, attempt]);

  const retry = useCallback(() => {
    setLoad({ status: 'loading' });
    setAttempt((value) => value + 1);
  }, []);

  return (
    <main className="flex flex-col gap-3">
      <header className="flex items-center gap-1 py-2">
        <Link to="/" aria-label="홈으로" className="flex size-11 items-center justify-center">
          <ChevronLeft aria-hidden />
        </Link>
        <h1 className="min-w-0 text-xl font-bold">
          {load.status === 'ready' ? load.view.room.title : record?.title || '공유 방'}
        </h1>
      </header>
      {!storage.isPersistent() && (
        <p role="alert" className="rounded-2xl bg-card p-4 font-semibold text-send">
          이 브라우저는 저장이 막혀 있어요. 지금 링크를 복사해 보관해 주세요.
        </p>
      )}
      {!hasKey ? (
        <Card title="초대 링크가 필요해요">
          <p>받은 초대 링크를 눌러 다시 들어오거나, 홈에서 붙여넣어 주세요.</p>
        </Card>
      ) : (
        <>
          {record?.showKeyGuide && record.hostKey && (
            <Card title="카톡에 내 총무 링크 보관">
              <p>
                총무 링크를 잃으면 총무 권한을 되찾을 수 없어요. 카톡 &lsquo;나와의 채팅&rsquo;에
                붙여넣어 두세요. 친구에게는 초대 링크만 보내세요.
              </p>
              <RoomLinks room={record} />
              <Button
                variant="plain"
                onClick={() => {
                  rooms.remember({ roomId, showKeyGuide: false });
                  setRecord(rooms.get(roomId));
                }}
              >
                보관했어요
              </Button>
            </Card>
          )}
          {load.status === 'loading' && <p role="status">불러오는 중…</p>}
          {load.status === 'error' && (
            <Card>
              <p role="alert" className="font-semibold text-send">
                {load.message}
              </p>
              <Button onClick={retry}>다시 불러오기</Button>
            </Card>
          )}
          {load.status === 'ready' && <RoomDetail view={load.view} />}
          {record && !record.showKeyGuide && (
            <Card title="링크 공유">
              <RoomLinks room={record} />
            </Card>
          )}
        </>
      )}
    </main>
  );
}

export function RoomPage() {
  const { roomId = '' } = useParams();
  // 같은 방의 새 링크로 다시 들어오면 저장된 키를 다시 읽는다.
  const { key } = useLocation();
  return <Room key={`${roomId}:${key}`} roomId={roomId} />;
}
