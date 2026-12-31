import { ReceiptText, Settings, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import type { RoomKeys } from '../../lib/api';
import type { AutoBatch } from '../../lib/expense-batch';
import { createExpenseDrafts, NEW_EXPENSE } from '../../lib/expense-form';
import { buildRoomLink } from '../../lib/links';
import { activeMembers, hostId } from '../../lib/room-view';
import { CopyButton } from '../components/CopyButton';
import { HomeLink } from '../components/HomeLink';
import { ShareButton } from '../components/ShareButton';
import { Toast } from '../components/Toast';
import type { Notice } from '../components/Toast';
import { Button, Card } from '../components/ui';
import { useRoomSave } from '../hooks';
import { appUrl, pendingLinks, rooms, storage } from '../services';
import { ExpenseSheet } from './room/ExpenseSheet';
import { ExpensesTab } from './room/ExpensesTab';
import { HandoverCard } from './room/HandoverCard';
import { ImportSheet } from './room/ImportSheet';
import { KakaoBanner } from './room/KakaoBanner';
import { NamePicker } from './room/NamePicker';
import { RecordSheet } from './room/RecordSheet';
import { canSend } from './room/session';
import type { RoomSession } from './room/session';
import { SettingsSheet } from './room/SettingsSheet';
import { SettlementTab } from './room/SettlementTab';
import { TransferSheet } from './room/TransferSheet';
import { RoomBatchSheet } from './room/RoomBatchSheet';
import { useRoom } from './room/useRoom';

type Tab = 'expenses' | 'settlement';

type Overlay =
  | { type: 'expense'; target: string }
  | { type: 'batch'; batch: AutoBatch }
  | { type: 'transfer'; from: string; to: string }
  | { type: 'settings'; atMembers?: boolean }
  | { type: 'name' }
  | { type: 'record' }
  | { type: 'import' }
  | null;

const TABS = [
  { id: 'expenses', label: '지출 내역', Icon: ReceiptText },
  { id: 'settlement', label: '정산 현황', Icon: Wallet },
] as const;

function KeyGuide({
  roomId,
  keys,
  onDone,
}: {
  roomId: string;
  keys: RoomKeys;
  onDone: () => void;
}) {
  const save = useRoomSave(roomId);
  const { inviteKey, hostKey } = keys;
  if (hostKey === undefined) return null;
  const hostLink = buildRoomLink(appUrl(), { roomId, hostKey, ...(inviteKey && { inviteKey }) });
  const inviteLink = inviteKey ? buildRoomLink(appUrl(), { roomId, inviteKey }) : null;
  if (save === 'saved' || save === 'saving') {
    return (
      <Card title={save === 'saved' ? '방이 만들어졌어요' : '계정에 저장하는 중…'}>
        <p>초대 링크를 친구에게 보내 함께 기록해 보세요. 총무 권한은 내 계정에 자동 저장돼요.</p>
        {inviteLink && (
          <CopyButton
            variant="primary"
            label="초대 링크 복사"
            text={inviteLink}
            aside={<ShareButton label="초대 링크 공유" url={inviteLink} />}
          />
        )}
        {/* 총무 권한은 계정에 남으므로 백업은 초대보다 낮춰 보인다. */}
        <CopyButton variant="plain" label="총무 링크 복사 (백업용)" text={hostLink} />
        <Button variant="plain" onClick={onDone}>
          확인했어요
        </Button>
      </Card>
    );
  }
  return (
    <Card title="총무 전용 링크 보관">
      <p>
        총무 전용 링크를 잃으면 수정·관리 권한을 되찾을 수 없어요. 메모장이나 나만의 채팅방 등에
        따로 보관해 두고, 친구에게는 초대 링크만 보내세요.
      </p>
      {inviteLink && (
        <CopyButton
          label="초대 링크 복사"
          text={inviteLink}
          aside={<ShareButton label="초대 링크 공유" url={inviteLink} />}
        />
      )}
      <CopyButton label="총무 링크 복사 (나만 보관)" text={hostLink} />
      <Button variant="plain" onClick={onDone}>
        보관했어요
      </Button>
    </Card>
  );
}

function Room({ roomId }: { roomId: string }) {
  const { state, refresh, reload, retry } = useRoom(roomId);
  const [tab, setTab] = useState<Tab>('expenses');
  const [overlay, setOverlay] = useState<Overlay>(() => {
    // 새로고침(업데이트 포함) 전에 작성하던 지출은 다시 연다.
    const target = createExpenseDrafts(storage, roomId).openTarget();
    return target === null ? null : { type: 'expense', target };
  });
  const [myId, setMyId] = useState(() => rooms.get(roomId)?.myMemberId);
  const [keyGuide, setKeyGuide] = useState(() => rooms.get(roomId)?.showKeyGuide === true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const notify = (message: string, sticky = false): void => setNotice({ message, sticky });

  const ready = state.status === 'ready' ? state : null;
  const members = ready?.view.members ?? [];
  const requestCount = ready?.view.account_requests?.length ?? 0;
  // 초대 링크로 들어온 사람은 총무일 수 없다. 총무가 넘어간 방에 남은 옛 선택도 쓰지 않는다.
  const chosen = activeMembers(members).find(
    (member) => member.member_id === myId && (ready?.isHost || !member.is_host),
  );
  // 고르지 않은 총무는 방장 본인으로 본다.
  const me = chosen?.member_id ?? (ready?.isHost && !myId ? hostId(members) : '');
  const chooseMe = (memberId: string): void => {
    rooms.remember({ roomId, myMemberId: memberId });
    setMyId(memberId);
  };
  const session: RoomSession | null = ready && {
    roomId,
    view: ready.view,
    keys: ready.keys,
    isHost: ready.isHost,
    handingOver: ready.handingOver,
    me,
    keepMe: () => {
      if (!myId && me !== '') chooseMe(me);
    },
    refresh,
    reload,
  };
  const askName = ready !== null && !ready.isHost && myId === undefined;
  const open: Overlay = askName ? { type: 'name' } : overlay;
  const close = (): void => setOverlay(null);

  const pickName = (memberId: string): void => {
    chooseMe(memberId);
    // 이름을 고르려고 잠시 가렸던 지출 작성은 이어서 보여 준다.
    if (overlay?.type === 'name') close();
  };

  return (
    <>
      <main inert={session !== null && open !== null} className="flex flex-col gap-3 pb-40">
        <header className="flex items-center gap-1 py-2">
          <HomeLink />
          <h1 className="min-w-0 flex-1 text-xl font-bold">
            {session ? session.view.room.title : rooms.get(roomId)?.title || '공유 방'}
          </h1>
          {session && (
            <button
              type="button"
              aria-label="설정"
              className="flex size-11 items-center justify-center"
              onClick={() => setOverlay({ type: 'settings' })}
            >
              <Settings aria-hidden />
            </button>
          )}
        </header>
        {!storage.isPersistent() && (
          <p role="alert" className="rounded-2xl bg-card p-4 font-semibold text-send">
            이 브라우저는 저장이 막혀 있어요. 지금 링크를 복사해 보관해 주세요.
          </p>
        )}
        {state.status === 'loading' && <p role="status">불러오는 중…</p>}
        {state.status === 'nokey' && (
          <Card title="초대 링크가 필요해요">
            <p>받은 초대 링크를 눌러 다시 들어오거나, 홈에서 붙여넣어 주세요.</p>
          </Card>
        )}
        {state.status === 'error' && (
          <Card>
            <p role="alert" className="font-semibold text-send">
              {state.message}
            </p>
            <Button onClick={retry}>다시 불러오기</Button>
          </Card>
        )}
        {ready && session && (
          <>
            {ready.handingOver ? (
              <HandoverCard
                roomId={roomId}
                keys={ready.keys}
                hostName={members.find((member) => member.is_host)?.name ?? ''}
                version={ready.view.room.version}
                // 이 기기의 '나'를 모르거나 이미 총무면 되돌릴 사람이 없다.
                myMemberId={chosen && !chosen.is_host ? chosen.member_id : undefined}
                onDone={retry}
                onStale={reload}
              />
            ) : (
              // 넘기는 중에는 새 총무에게 줄 권한을 이 기기의 다른 브라우저로 옮기지 않는다.
              <KakaoBanner
                roomLink={buildRoomLink(appUrl(), { roomId, ...ready.keys })}
                hasHostKey={ready.keys.hostKey !== undefined}
              />
            )}
            {ready.rejectedLink && (
              <p role="alert" className="rounded-2xl bg-card p-4 font-semibold text-send">
                받은 링크가 맞지 않아 저장해 둔 링크로 열었어요.
              </p>
            )}
            {ready.staleHostKey && (
              <p role="alert" className="rounded-2xl bg-card p-4 font-semibold text-send">
                저장해 둔 총무 링크가 더는 맞지 않아요. 새 총무 링크로 들어와 주세요.
              </p>
            )}
            {notice && <Toast notice={notice} onClose={() => setNotice(null)} />}
            {ready.isHost && requestCount > 0 && (
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-card p-4">
                <p role="status" className="min-w-0 font-semibold text-accent">
                  계좌 요청 {requestCount}건이 승인을 기다려요.
                </p>
                <Button
                  className="shrink-0 whitespace-nowrap"
                  aria-label="계좌 요청 확인하기"
                  onClick={() => setOverlay({ type: 'settings', atMembers: true })}
                >
                  확인하기
                </Button>
              </div>
            )}
            {keyGuide && !ready.handingOver && (
              <KeyGuide
                roomId={roomId}
                keys={ready.keys}
                onDone={() => {
                  rooms.remember({ roomId, showKeyGuide: false });
                  setKeyGuide(false);
                }}
              />
            )}
            <div
              key={tab}
              role="tabpanel"
              id={`panel-${tab}`}
              aria-labelledby={`tab-${tab}`}
              className="flex animate-fade flex-col gap-3"
            >
              {tab === 'expenses' ? (
                <ExpensesTab
                  session={session}
                  onAdd={() => setOverlay({ type: 'expense', target: NEW_EXPENSE })}
                  onEdit={(target) => setOverlay({ type: 'expense', target })}
                />
              ) : (
                <SettlementTab
                  session={session}
                  onSend={(from, to) => setOverlay({ type: 'transfer', from, to })}
                  onPickName={() => setOverlay({ type: 'name' })}
                  onRecord={() => setOverlay({ type: 'record' })}
                />
              )}
            </div>
            <nav
              role="tablist"
              aria-label="방 화면"
              className="fixed inset-x-0 bottom-0 z-10 mx-auto flex max-w-md border-t border-line bg-card pb-[env(safe-area-inset-bottom)]"
            >
              {TABS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  id={`tab-${id}`}
                  aria-controls={`panel-${id}`}
                  aria-selected={tab === id}
                  className={`flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-sm font-semibold ${
                    tab === id ? 'text-accent' : 'text-sub'
                  }`}
                  onClick={() => setTab(id)}
                >
                  <Icon aria-hidden size={22} />
                  {label}
                </button>
              ))}
            </nav>
          </>
        )}
      </main>
      {session && open?.type === 'name' && (
        <NamePicker
          members={activeMembers(session.view.members)}
          isHost={session.isHost}
          selected={session.me}
          onPick={pickName}
          onSkip={() => {
            if (askName) pickName('');
            else close();
          }}
        />
      )}
      {session && open?.type === 'expense' && (
        <ExpenseSheet
          key={open.target}
          session={session}
          target={open.target}
          onClose={close}
          onBatch={(batch) => setOverlay({ type: 'batch', batch })}
          onNotice={notify}
        />
      )}
      {session && open?.type === 'batch' && (
        <RoomBatchSheet session={session} batch={open.batch} onClose={close} onNotice={notify} />
      )}
      {session && open?.type === 'transfer' && canSend(session, open.from) && (
        <TransferSheet
          session={session}
          from={open.from}
          to={open.to}
          onClose={close}
          onNotice={notify}
        />
      )}
      {session && open?.type === 'settings' && (
        <SettingsSheet
          session={session}
          atMembers={open.atMembers === true}
          onClose={close}
          onPickName={() => setOverlay({ type: 'name' })}
          onImport={() => setOverlay({ type: 'import' })}
        />
      )}
      {session && open?.type === 'record' && (
        <RecordSheet session={session} onClose={close} onNotice={notify} />
      )}
      {session && open?.type === 'import' && (
        <ImportSheet session={session} onClose={close} onNotice={notify} />
      )}
    </>
  );
}

export function RoomPage() {
  const { roomId = '' } = useParams();
  // 같은 방의 새 링크로 다시 들어오면 저장된 키를 다시 읽는다.
  const { key } = useLocation();
  // 주소창이나 링크로 hash 만 바뀌면 location.key 가 그대로라, 받은 키가 있는지 따로 본다.
  const [arrivals, setArrivals] = useState(0);
  useEffect(() => {
    const onLink = (): void => {
      // main.tsx 의 링크 수집이 먼저 등록돼 있어 이 시점에는 키가 담겨 있다.
      if (pendingLinks.get(roomId)) setArrivals((count) => count + 1);
    };
    window.addEventListener('hashchange', onLink);
    return () => window.removeEventListener('hashchange', onLink);
  }, [roomId]);
  return <Room key={`${roomId}:${key}:${arrivals}`} roomId={roomId} />;
}
