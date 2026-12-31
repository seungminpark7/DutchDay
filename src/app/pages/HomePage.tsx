import {
  BellOff,
  BellRing,
  CalendarDays,
  ChevronRight,
  CircleUserRound,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import {
  addNames,
  emptyCreateForm,
  loadCreateForm,
  planRoomCreation,
  saveCreateForm,
} from '../../lib/create-form';
import type { CreateForm } from '../../lib/create-form';
import { publishRoom } from '../../lib/flows';
import { formatWon } from '../../lib/format';
import { isSubmitEnter } from '../../lib/ime';
import { parseRoomLink } from '../../lib/links';
import { addPeople } from '../../lib/people';
import { DEFAULT_MY_NAME, MAX_MEMBERS } from '../../lib/quick';
import { firstVisitLabels } from '../../lib/recent-rooms';
import { lossWarning, MAX_REMOVED_ROOMS, REMOVED_ROOM_DAYS } from '../../lib/removed-rooms';
import { loadRoomDefaults } from '../../lib/room-defaults';
import type { RecentRoom } from '../../lib/recent-rooms';
import { STORAGE_KEYS } from '../../lib/storage';
import { putNewHostAccount } from '../../lib/saved-account';
import { TITLE_MAX } from '../../lib/text';
import { FoldedList } from '../components/ChipRow';
import { ConfirmPanel } from '../components/Confirm';
import { MyAccountCheckbox } from '../components/MyAccountCheckbox';
import { NameAdder } from '../components/NameAdder';
import { PeoplePicker } from '../components/PeoplePicker';
import { Sheet } from '../components/Sheet';
import { Button, Card, ErrorText, INPUT_CLASS, PRESS, TextInput } from '../components/ui';
import { useAccount, useMainAccount } from '../hooks';
import { ACCOUNT_LOAD_FAILED, ACCOUNT_LOADING, ACCOUNT_NOT_SAVED } from '../messages';
import { pushPermission } from '../push';
import type { PushTarget } from '../push';
import { useRoomAlerts } from '../push-hooks';
import type { RoomAlerts } from '../push-hooks';
import { leaveSheetHistory } from '../sheet-history';
import {
  account,
  api,
  isHostRoom,
  pendingLinks,
  push,
  rooms,
  storage,
  tabStorage,
} from '../services';
import { useQuickStore } from '../stores/useQuickStore';
import { showToast, toasts } from '../toasts';
import { AccountSheet } from './AccountSheet';
import { InstallGuide } from './InstallGuide';
import { BulkToggle, PushButton, PushSheet, pushUnavailable } from './PushSheet';
import { restoreRoom, restoreRooms } from './RemovedRoomsSheet';

/** 닉네임이 '나' 그대로면 '나' 를 두 번 적지 않는다. */
const hostLabel = (name: string): string =>
  name === DEFAULT_MY_NAME ? `${name} (총무)` : `${name} (나 · 총무)`;

function CreateRoomForm() {
  const navigate = useNavigate();
  const [stored, setForm] = useState(() => loadCreateForm(storage));
  /** 칩을 직접 뺐으면 내 기본 이름을 다시 넣지 않는다. */
  const [removed, setRemoved] = useState(false);
  const { myName } = loadRoomDefaults(storage);
  // 설정 시트에서 이름을 바꾸고 돌아와도 따라가도록 그릴 때마다 채운다.
  const form =
    myName && !removed && !stored.pending && stored.names.length === 0
      ? { ...stored, names: [myName] }
      : stored;
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { mine, waiting, failed } = useMainAccount();
  const [withAccount, setWithAccount] = useState(true);

  const change = (next: CreateForm): void => {
    saveCreateForm(storage, next);
    setForm(next);
  };

  const add = (): void => {
    const names = addNames(form.names, form.input);
    if (!names.ok) return setNameError(names.message);
    setNameError(null);
    change({ ...form, names: names.value, input: '' });
  };

  const create = async (): Promise<void> => {
    const plan = planRoomCreation(form, loadRoomDefaults(storage));
    if (!plan.ok) return setError(plan.message);
    setError(null);
    setBusy(true);
    const added = addNames(form.names, form.input);
    // 응답을 잃어도 같은 요청을 다시 보낼 수 있게 먼저 저장한다.
    change({
      ...form,
      names: added.ok ? added.value : form.names,
      input: '',
      pending: plan.value,
    });
    try {
      await publishRoom(api, rooms, plan.value);
      saveCreateForm(storage, emptyCreateForm());
      const host = plan.value.room.body.members[0];
      if (mine && withAccount && host) {
        const { roomId, inviteKey, hostKey } = plan.value;
        // 방은 이미 만들어졌다. 계좌를 넣지 못해도 방으로 들어간다.
        await putNewHostAccount(
          api,
          { roomId, inviteKey, hostKey, memberId: host.member_id },
          mine,
        ).catch(() => showToast(ACCOUNT_NOT_SAVED));
      }
      // 만드는 동안 연 시트의 엔트리가 방 아래에 남지 않게 한다.
      await leaveSheetHistory();
      await navigate(`/room/${plan.value.roomId}`);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '방을 만들지 못했어요.');
      setBusy(false);
    }
  };

  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
      <TextInput
        label="방 이름"
        placeholder="제주 여행"
        maxLength={TITLE_MAX}
        value={form.title}
        onChange={(event) => change({ ...form, title: event.target.value })}
      />
      {form.names.length > 0 && (
        <FoldedList
          total={form.names.length}
          items={form.names.map((name, index) => (
            <li key={name}>
              <Button
                aria-label={`${name} 빼기`}
                onClick={() => {
                  setRemoved(true);
                  change({ ...form, names: form.names.filter((item) => item !== name) });
                }}
              >
                {index === 0 ? hostLabel(name) : name} ✕
              </Button>
            </li>
          ))}
        />
      )}
      <NameAdder
        label="참여자 닉네임"
        placeholder={form.names.length === 0 ? '내 닉네임부터 입력' : '함께하는 사람'}
        value={form.input}
        error={nameError}
        onChange={(input) => change({ ...form, input })}
        onAdd={add}
      />
      <p className="text-sm text-sub">첫 번째 닉네임이 나(총무)예요.</p>
      <PeoplePicker
        current={form.names}
        onPick={(picked) => {
          const result = addPeople(form.names, picked, MAX_MEMBERS);
          setNameError(null);
          change({ ...form, names: result.names });
          return result;
        }}
      />
      {mine && <MyAccountCheckbox account={mine} checked={withAccount} onChange={setWithAccount} />}
      {failed && <p className="text-sm text-sub">{ACCOUNT_LOAD_FAILED}</p>}
      <ErrorText>{error}</ErrorText>
      <Button variant="primary" disabled={waiting} onClick={() => void create()}>
        {busy ? '만드는 중…' : waiting ? ACCOUNT_LOADING : '방 만들기'}
      </Button>
    </fieldset>
  );
}

function PasteLink() {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const enter = (): void => {
    const link = parseRoomLink(text);
    const known = link && rooms.get(link.roomId);
    if (!link || (!link.inviteKey && !link.hostKey && !known)) {
      return setError('DutchDay 방 링크가 아니에요. 링크 전체를 붙여넣어 주세요.');
    }
    // 틀린 링크가 저장해 둔 키를 덮어쓰지 않도록, 확인은 방 화면에서 한다.
    pendingLinks.put(link);
    void navigate(`/room/${link.roomId}`);
  };

  return (
    <Card title="초대 링크로 들어가기">
      <div className="flex items-end gap-2">
        <input
          type="text"
          aria-label="초대 링크"
          placeholder="공유받은 링크를 붙여 넣어 주세요"
          autoComplete="off"
          className={`${INPUT_CLASS} flex-1 placeholder:text-[13px] placeholder:tracking-tight`}
          value={text}
          enterKeyHint="go"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (isSubmitEnter(event.nativeEvent)) enter();
          }}
        />
        <Button onClick={enter}>들어가기</Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

/** 누르면 바로 이 방의 알림을 켜고 끈다. 켤 수 없는 브라우저에서는 해결 방법을 연다. */
function RoomBell({
  room,
  alerts,
  onGuide,
}: {
  room: RecentRoom;
  alerts: RoomAlerts;
  onGuide: () => void;
}) {
  const bell = alerts.bells.get(room.roomId);
  const target = alerts.rooms.find((item) => item.roomId === room.roomId);
  if (!bell || !target) return null;
  const unavailable = pushUnavailable(alerts.permission);
  const working = alerts.working.has(room.roomId);

  const toggle = async (): Promise<void> => {
    if (unavailable) return onGuide();
    // iOS 는 누른 직후에만 허용을 묻는다. 앞에서 다른 일을 기다리지 않는다.
    const result = await push.setRooms([{ ...target, ...bell }], !bell.on);
    if (!result) return;
    if (pushPermission() === 'blocked') return onGuide();
    showToast(result.message ?? (bell.on ? '알림을 껐어요.' : '알림을 켰어요.'));
  };

  return (
    <button
      type="button"
      aria-label={`${room.title || '방'} 알림`}
      {...(unavailable ? { 'aria-haspopup': 'dialog' } : { 'aria-pressed': bell.on })}
      aria-busy={working}
      disabled={alerts.working.size > 0}
      // 44px 버튼 가운데의 20px 아이콘이 열의 오른쪽 끝에 닿게 한다.
      className={`-mr-3 flex size-11 shrink-0 items-center justify-center rounded-xl ${PRESS} ${
        bell.on ? 'text-accent' : 'text-sub'
      } ${working ? 'animate-pulse' : ''}`}
      onClick={(event) => {
        event.stopPropagation();
        void toggle();
      }}
    >
      {bell.on ? <BellRing aria-hidden size={20} /> : <BellOff aria-hidden size={20} />}
    </button>
  );
}

/** 어디에서 지워지는지. 계정에 합치지 않은 방은 이 기기에서만 지워진다. */
function placeOf(gone: readonly RecentRoom[]): string {
  const here = gone.every(({ roomId }) => {
    const state = account.roomState(roomId);
    return state === null || state === 'local';
  });
  return here ? '이 기기의' : '계정과 이 기기의';
}

/** 보관함이 넘쳐 영구 삭제될 방이 있으면 그 수를 함께 알린다. */
function withLoss(question: string, gone: readonly RecentRoom[]): ReactNode {
  const warning = lossWarning(account.removalLoss(gone.map((room) => room.roomId)));
  return (
    <>
      {question}
      {warning !== null && <span className="mt-2 block text-send">{warning}</span>}
    </>
  );
}

const removeQuestion = (room: RecentRoom): ReactNode =>
  withLoss(
    `${placeOf([room])} 목록에서 지울까요? 방은 남고, 지운 방 보관함에서 ${REMOVED_ROOM_DAYS}일간 복구할 수 있어요.`,
    [room],
  );

const removeAllQuestion = (list: readonly RecentRoom[]): ReactNode =>
  withLoss(
    `최근 정산 방 ${list.length}개를 ${placeOf(list)} 목록에서 모두 지울까요? 방은 남고, 지운 방 보관함에서 ${REMOVED_ROOM_DAYS}일간, 최대 ${MAX_REMOVED_ROOMS}개까지 복구할 수 있어요.`,
    list,
  );

/** 지우면서 끈 알림을 다시 켠다. problem 은 되돌리지 못한 방이 있을 때 이미 보인 안내다. */
async function ringAgain(
  left: Promise<readonly PushTarget[]>,
  problem: string | null,
): Promise<void> {
  const targets = (await left).filter(({ roomId }) => rooms.get(roomId));
  if (targets.length === 0) return;
  const result = await push.setRooms(targets, true).catch(() => null);
  if (result?.failed === 0) return;
  const what =
    result && result.failed < targets.length ? `${result.failed}개 방의 알림을` : '알림을';
  showToast(
    [
      problem,
      `${problem === null ? '방은 되돌렸지만' : '되돌린 방의'} ${what} 다시 켜지 못했어요.`,
      result?.message,
    ]
      .filter(Boolean)
      .join(' '),
  );
}

/** 홈 오른쪽 위 버튼의 이름을 따른다. 로그인하지 않았으면 '로그인'이다. */
const removedNotice = (what: string): string => {
  const entry = account.getSnapshot().username === null ? '로그인' : '내 계정';
  return `${what} ${entry} > 지운 방 보관함에서 ${REMOVED_ROOM_DAYS}일간 복구할 수 있어요.`;
};

/** 방 하나가 아니라 목록 전체를 지울지 묻는 중. 방 ID 와 겹치지 않는다. */
const ALL = 'all';

/**
 * '전체 삭제'와 그 아래 휴지통이 함께 쓰는 열. 폭이 같아야 왼쪽의 '전체 켜기'와 벨도 끝선이 맞는다.
 * 지울 버튼이 없어도 자리를 남긴다.
 */
const REMOVE_COLUMN = 'flex w-17 shrink-0 justify-end';

function RecentRoomList({
  list,
  alerts,
  onGuide,
}: {
  list: readonly RecentRoom[];
  alerts: RoomAlerts;
  onGuide: () => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const removeAll = useRef<HTMLButtonElement>(null);

  /** 앞서 지운 방의 안내가 물음을 가리지 않게 닫는다. 그 방은 보관함에서 복구한다. */
  const ask = (what: string): void => {
    toasts.close();
    setAsking(asking === what ? null : what);
  };

  const remove = (
    gone: readonly RecentRoom[],
    message: string,
    restore: () => string | null,
  ): void => {
    // 벨을 아직 그리지 못한 방도 있으므로 켜져 있었는지는 화면이 아니라 push 에 묻는다.
    const left = push.leaveAll(gone);
    for (const { roomId } of gone) account.removeRoom(roomId);
    showToast(removedNotice(message), {
      label: '되돌리기',
      run: () => void ringAgain(left, restore()),
    });
  };

  if (list.length === 0) return null;
  const dates = firstVisitLabels(list);
  return (
    <Card
      title="최근 정산 방"
      action={
        (alerts.rooms.length > 0 || list.length > 1) && (
          <div className="ml-auto flex shrink-0 items-center">
            {alerts.rooms.length > 0 && <BulkToggle alerts={alerts} onGuide={onGuide} />}
            <div className={REMOVE_COLUMN}>
              {list.length > 1 && (
                <button
                  ref={removeAll}
                  type="button"
                  className={`min-h-11 min-w-11 text-right text-sm font-semibold whitespace-nowrap text-send ${PRESS}`}
                  onClick={() => ask(ALL)}
                >
                  전체 삭제
                </button>
              )}
            </div>
          </div>
        )
      }
    >
      {asking === ALL && list.length > 1 && (
        <ConfirmPanel
          question={removeAllQuestion(list)}
          confirmLabel="모두 지우기"
          // 알림을 켜는 중에 지우면 지운 방의 알림이 켜진 채 남는다.
          disabled={alerts.working.size > 0}
          onCancel={() => {
            setAsking(null);
            removeAll.current?.focus();
          }}
          onConfirm={() => {
            setAsking(null);
            remove(list, `방 ${list.length}개를 목록에서 지웠어요.`, () =>
              restoreRooms(list.map((room) => room.roomId)),
            );
          }}
        />
      )}
      <ul className="flex flex-col gap-1">
        {list.map((room) => (
          <li key={room.roomId} className="flex flex-wrap items-center gap-x-2">
            <Link
              to={`/room/${room.roomId}`}
              className="flex min-h-11 min-w-0 flex-1 flex-col justify-center font-semibold"
            >
              <span className="truncate">{room.title || '이름을 아직 못 불러온 방'}</span>
              {/* 총무 표시는 날짜 줄에 둬 방 이름이 첫 줄을 다 쓰게 한다. */}
              {(dates.has(room.roomId) || isHostRoom(room)) && (
                <span className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-sub">
                  {dates.has(room.roomId) && (
                    <span className="truncate">{dates.get(room.roomId)}</span>
                  )}
                  {isHostRoom(room) && (
                    <span className="shrink-0 rounded-full bg-page px-2 py-0.5 font-semibold text-accent">
                      총무
                    </span>
                  )}
                </span>
              )}
            </Link>
            <div className="flex shrink-0 items-center">
              <RoomBell room={room} alerts={alerts} onGuide={onGuide} />
              <div className={REMOVE_COLUMN}>
                <button
                  type="button"
                  aria-label={`${room.title || '방'} 목록에서 지우기`}
                  // 44px 버튼 가운데의 18px 아이콘이 열의 오른쪽 끝에 닿게 한다.
                  className={`-mr-[13px] flex size-11 shrink-0 items-center justify-center rounded-xl text-sub ${PRESS}`}
                  onClick={() => ask(room.roomId)}
                >
                  <Trash2 aria-hidden size={18} />
                </button>
              </div>
            </div>
            {asking === room.roomId && (
              <ConfirmPanel
                question={removeQuestion(room)}
                confirmLabel="목록에서 지우기"
                disabled={alerts.working.size > 0}
                onCancel={() => setAsking(null)}
                onConfirm={() => {
                  setAsking(null);
                  remove([room], '목록에서 지웠어요.', () => restoreRoom(room.roomId));
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** 로그인하지 않아도 되지만, 방을 잃지 않는 방법을 한 줄로 알린다. 닫으면 이 탭에서는 다시 안 보인다. */
function LoginNudge({ onOpen }: { onOpen: () => void }) {
  const [closed, setClosed] = useState(() => tabStorage.read(STORAGE_KEYS.nudgeClosed) === true);
  if (closed) return null;
  return (
    <aside
      aria-label="로그인 안내"
      className="flex items-center rounded-2xl bg-card pl-4 text-sm font-semibold text-accent"
    >
      <button type="button" className="min-h-11 min-w-0 flex-1 truncate text-left" onClick={onOpen}>
        로그인하면 다른 기기에서도 방이 이어져요
      </button>
      <button
        type="button"
        aria-label="로그인 안내 닫기"
        className="flex size-11 shrink-0 items-center justify-center text-sub"
        onClick={() => {
          tabStorage.write(STORAGE_KEYS.nudgeClosed, true);
          setClosed(true);
        }}
      >
        <X aria-hidden size={18} />
      </button>
    </aside>
  );
}

const MENU_CLASS = 'flex min-h-24 w-full items-center gap-4 rounded-2xl bg-card p-4 text-left';

function MenuLabel({ title, description }: { title: string; description: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-lg font-bold">{title}</span>
      <span className="text-sm text-sub">{description}</span>
    </span>
  );
}

/** 홈에서 다시 들어올 때만 묻는다. 주소로 바로 들어오거나 새로고침하면 그대로 이어서 한다. */
function ResumeQuickSheet({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const { draft, reset } = useQuickStore();
  const total = draft.expenses.reduce((sum, expense) => sum + expense.amountKrw, 0);
  const leave = async (): Promise<void> => {
    await leaveSheetHistory();
    await navigate('/quick');
  };
  return (
    <Sheet
      title="하던 정산이 있어요"
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" onClick={() => void leave()}>
            이어서 하기
          </Button>
          <Button
            onClick={() => {
              reset();
              void leave();
            }}
          >
            지우고 새로 시작
          </Button>
        </>
      }
    >
      <p className="font-semibold">
        {draft.members.length}명 ·{' '}
        {draft.expenses.length === 0
          ? '아직 지출 없음'
          : `지출 ${draft.expenses.length}건 · 총 ${formatWon(total)}`}
      </p>
      <p className="text-sm text-sub">이어서 계산할까요, 새로 시작할까요?</p>
    </Sheet>
  );
}

export function HomePage() {
  // 지출을 적었거나 함께할 사람을 넣었으면 하던 계산이 있다. 카드 문구와 시트가 같은 조건을 쓴다.
  const hasDraft = useQuickStore(
    ({ draft }) => draft.expenses.length > 0 || draft.members.length > 1 || draft.pending !== null,
  );
  // 방으로 옮기던 중(pending)에는 지울 수 없으므로 묻지 않고 그 화면으로 보낸다.
  const pending = useQuickStore(({ draft }) => draft.pending !== null);
  const askResume = hasDraft && !pending;
  const [resuming, setResuming] = useState(false);
  const openQuick = (event: MouseEvent): void => {
    // 새 탭으로 여는 클릭은 브라우저에 맡긴다.
    if (!askResume || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setResuming(true);
  };
  const [creating, setCreating] = useState(() => {
    const form = loadCreateForm(storage);
    return form.title !== '' || form.names.length > 0 || form.input !== '';
  });
  const signedIn = useAccount();
  // 방을 지우거나 되돌리거나 계정에서 새 목록을 받으면 useAccount 가 다시 그린다.
  const recent = rooms.list();
  const [accountOpen, setAccountOpen] = useState(false);
  const openAccount = (): void => {
    // '되돌리기' 안내가 시트의 '지운 방 보관함'을 가리지 않게 한다.
    toasts.close();
    setAccountOpen(true);
  };
  const alerts = useRoomAlerts(recent);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const navigate = useNavigate();
  const openManual = async (): Promise<void> => {
    setAccountOpen(false);
    await leaveSheetHistory();
    await navigate('/manual');
  };
  return (
    <main className="flex flex-col gap-3">
      <header className="py-5">
        <div className="flex items-center justify-between gap-3">
          {/* 로고 원본은 바꾸지 않는다. 강제 다크모드에서는 바깥 바탕(logo-plate)이 먹색 글자를 지킨다. */}
          <h1 className="logo-plate shrink-0">
            <img
              src="/dutchday-logo-header.png"
              alt="DutchDay"
              width={2000}
              height={443}
              className="h-9 w-auto"
            />
          </h1>
          <div className="flex min-w-0 items-center gap-3">
            {/* 이 기기의 알림만 다룬다. 방의 알림을 한꺼번에 바꾸는 것은 '최근 정산 방'의 버튼이 맡는다. */}
            {alerts.rooms.length > 0 && (
              <PushButton alerts={alerts} onClick={() => setAlertsOpen(true)} />
            )}
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={signedIn.username === null ? '로그인' : `내 계정 ${signedIn.username}`}
              className="flex min-h-11 min-w-0 items-center gap-1.5 text-sm font-semibold text-sub"
              onClick={openAccount}
            >
              <CircleUserRound aria-hidden size={20} className="shrink-0" />
              <span className="truncate">{signedIn.username ?? '로그인'}</span>
            </button>
          </div>
        </div>
        <p className="mt-2 text-sm text-sub">모임·여행 정산을 가볍게</p>
      </header>
      {signedIn.username === null && recent.length > 0 && <LoginNudge onOpen={openAccount} />}
      <Link to="/quick" className={MENU_CLASS} onClick={openQuick}>
        <Zap aria-hidden className="shrink-0 text-accent" />
        <MenuLabel
          title="빠른 정산"
          description={hasDraft ? '하던 계산 이어서 하기' : '식사·회식·모임 바로 나누기'}
        />
        <ChevronRight aria-hidden className="shrink-0 text-sub" />
      </Link>
      <div className="rounded-2xl bg-card">
        <button
          type="button"
          aria-expanded={creating}
          className={MENU_CLASS}
          onClick={() => setCreating(!creating)}
        >
          <CalendarDays aria-hidden className="shrink-0 text-accent" />
          <MenuLabel title="여행·모임 정산 방" description="링크로 초대해 함께 기록·정산하기" />
          <ChevronRight
            aria-hidden
            className={`shrink-0 text-sub ${creating ? 'rotate-90' : ''}`}
          />
        </button>
        {creating && (
          <div className="px-4 pb-4">
            <CreateRoomForm />
          </div>
        )}
      </div>
      <PasteLink />
      <RecentRoomList list={recent} alerts={alerts} onGuide={() => setAlertsOpen(true)} />
      <InstallGuide />
      {resuming && <ResumeQuickSheet onClose={() => setResuming(false)} />}
      {alertsOpen && <PushSheet alerts={alerts} onClose={() => setAlertsOpen(false)} />}
      {accountOpen && (
        <AccountSheet
          account={signedIn}
          onClose={() => setAccountOpen(false)}
          onManual={() => void openManual()}
        />
      )}
    </main>
  );
}
