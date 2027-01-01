/** 방 설정. 총무 권한이 없으면 읽기·복사 항목만 보인다. 앱 안에 관리자 기능은 없다. */
import { useEffect, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError } from '../../../lib/api';
import type { PatchRoomBody } from '../../../lib/api-types';
import { buildClonePlan, cloneTooLarge } from '../../../lib/clone';
import { createExpenseDrafts } from '../../../lib/expense-form';
import { publishRoom } from '../../../lib/flows';
import { createToken } from '../../../lib/ids';
import { buildRoomLink } from '../../../lib/links';
import type { PublishPlan } from '../../../lib/publish';
import { publishSteps } from '../../../lib/publish';
import { MAX_MEMBERS } from '../../../lib/quick';
import { reissueKeys } from '../../../lib/reissue';
import type { ReissueTarget } from '../../../lib/reissue';
import { activeMembers, isPending } from '../../../lib/room-view';
import { putNewHostAccount } from '../../../lib/saved-account';
import { textProblem, textProblemMessage, TITLE_MAX } from '../../../lib/text';
import { ConfirmButton } from '../../components/Confirm';
import { CopyButton } from '../../components/CopyButton';
import { MyAccountCheckbox } from '../../components/MyAccountCheckbox';
import { RoundingHint } from '../../components/RoundingHint';
import { ShareButton } from '../../components/ShareButton';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, Segmented, Switch, TextInput } from '../../components/ui';
import { useAccount, useMainAccount, useRoomSave } from '../../hooks';
import { useGoHome } from '../../go-home';
import { ACCOUNT_LOAD_FAILED, ACCOUNT_LOADING, ACCOUNT_NOT_SAVED } from '../../messages';
import { ringNewRoom } from '../../push-hooks';
import { leaveSheetHistory, replaceSheetUrl } from '../../sheet-history';
import { account, api, appUrl, handovers, push, reissues, rooms, storage } from '../../services';
import { showToast } from '../../toasts';
import { AccountRequestSheet } from './AccountRequestSheet';
import { MemberSettings } from './MemberSettings';
import { PushSettings } from './PushSettings';
import { useWrite } from './session';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

function Section({
  title,
  children,
  ref,
}: {
  title: string;
  children: ReactNode;
  ref?: Ref<HTMLElement>;
}) {
  return (
    <section ref={ref} aria-label={title} className="flex flex-col gap-3 border-t border-line pt-3">
      <h3 className="font-bold">{title}</h3>
      {children}
    </section>
  );
}

/** write 는 부모가 들고 있다. 최신화로 폼이 새로 만들어져도 충돌 안내가 남는다. */
function RoomForm({
  session,
  write: { busy, error, setError, run },
  saved,
  onSaved,
}: {
  session: RoomSession;
  write: ReturnType<typeof useWrite>;
  saved: boolean;
  onSaved: (saved: boolean) => void;
}) {
  const { roomId, view, keys } = session;
  const { room } = view;
  const [title, setTitle] = useState(room.title);
  const [unit, setUnit] = useState(room.rounding_unit);
  const [mode, setMode] = useState(room.rounding_mode);
  const [transfer, setTransfer] = useState(room.transfer_mode);
  const [approval, setApproval] = useState(room.require_expense_approval);
  const waiting = view.expenses.some(isPending);
  const locked = room.is_locked;

  const changes: PatchRoomBody = {
    ...(title.trim() !== room.title && { title: title.trim() }),
    ...(unit !== room.rounding_unit && { rounding_unit: unit }),
    ...(mode !== room.rounding_mode && { rounding_mode: mode }),
    ...(transfer !== room.transfer_mode && { transfer_mode: transfer }),
    ...(approval !== room.require_expense_approval && { require_expense_approval: approval }),
  };

  const save = (): void => {
    onSaved(false);
    const problem = textProblem(title, TITLE_MAX);
    if (problem) {
      return setError(
        problem === 'EMPTY' ? '방 이름을 입력해 주세요.' : textProblemMessage(problem, TITLE_MAX),
      );
    }
    void run(() =>
      api.patchRoom(roomId, keys, { opId: createToken(), version: room.version }, changes),
    ).then(onSaved);
  };

  return (
    <>
      <TextInput
        label="방 이름"
        maxLength={TITLE_MAX}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-3">
        <Segmented
          label="금액 맞춤 단위"
          value={unit}
          options={[
            { value: 1, label: '1원' },
            { value: 10, label: '10원' },
            { value: 100, label: '100원' },
            { value: 1000, label: '1000원' },
          ]}
          onChange={setUnit}
        />
        <Segmented
          label="금액 맞춤 방식"
          disabled={unit === 1}
          value={mode}
          options={[
            { value: 'nearest', label: '반올림' },
            { value: 'floor', label: '내림' },
            { value: 'ceil', label: '올림' },
          ]}
          onChange={setMode}
        />
        <RoundingHint unit={unit} mode={mode} />
        <Switch
          label="송금 횟수 줄이기"
          description="켜면 친구끼리 직접 보내 송금 횟수를 줄여요. 끄면 총무 한 명에게 모아서 정산해요."
          checked={transfer === 'min'}
          onChange={(merge) => setTransfer(merge ? 'min' : 'hub')}
        />
        <Switch
          label="참여자 지출 총무 승인"
          description="켜면 참여자가 적거나 고친 지출은 총무가 승인한 뒤 정산에 들어가요."
          checked={approval}
          onChange={setApproval}
        />
        {!approval && waiting && (
          <p className="text-sm text-sub">
            이미 승인을 기다리는 지출은 그대로 남아요. 지출 내역에서 승인하거나 거절해 주세요.
          </p>
        )}
      </fieldset>
      {locked && <p className="text-sm text-sub">확정된 방은 방 이름만 바꿀 수 있어요.</p>}
      <ErrorText>{error}</ErrorText>
      <Button disabled={busy || Object.keys(changes).length === 0} onClick={save}>
        방 설정 저장
      </Button>
      {saved && Object.keys(changes).length === 0 && (
        <p role="status" className="text-sm font-semibold text-receive">
          저장했어요.
        </p>
      )}
    </>
  );
}

/** 설정 시트가 화면을 덮고 있어 결과는 이 구역 안에 알린다. 총무 링크는 보내는 링크가 아니다. */
const REISSUED: Record<ReissueTarget, string> = {
  invite: '새 링크를 만들었어요. 초대 링크를 다시 복사해 보내 주세요.',
  host: '새 링크를 만들었어요. 총무 링크를 다시 보관해 주세요. 다른 사람에게는 보내지 마세요.',
  both: '새 링크를 만들었어요. 초대 링크와 총무 링크를 모두 다시 보관해 주세요.',
};
/** 총무 링크가 계정에 저장되는 방에서는 따로 보관하라고 하지 않는다. */
const REISSUED_IN_ACCOUNT: Record<ReissueTarget, string> = {
  invite: REISSUED.invite,
  host: '새 총무 링크가 내 계정에 자동 저장돼요.',
  both: '새 링크를 만들었어요. 초대 링크를 다시 보내 주세요. 새 총무 링크가 내 계정에 자동 저장돼요.',
};

function LinkSection({ session }: { session: RoomSession }) {
  const { roomId, view, keys, isHost, handingOver, reload } = session;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<ReissueTarget | null>(null);
  const running = useRef(false);
  const { inviteKey, hostKey } = keys;
  const unfinished = reissues.get(roomId) !== undefined;
  const save = useRoomSave(roomId);
  const inAccount = save === 'saved' || save === 'saving';
  const inviteLink = inviteKey ? buildRoomLink(appUrl(), { roomId, inviteKey }) : null;

  const reissue = async (target: ReissueTarget): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await reissueKeys({ api, rooms, reissues }, roomId, keys, view.room.version, target);
      // 주소에 남은 옛 키를 지운다. 새 키는 저장돼 있다.
      replaceSheetUrl(`${window.location.pathname}${window.location.search}#/room/${roomId}`);
      setDone(target);
      // 새 버전을 받기 전에 다른 링크를 또 만들면 내가 한 일이 충돌로 보인다.
      await reload();
    } catch (caught) {
      setError(writeMessage(caught));
      if (caught instanceof ApiError && caught.status === 409) await reload();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      {inviteLink && (
        <CopyButton
          label="초대 링크 복사"
          text={inviteLink}
          aside={<ShareButton label="초대 링크 공유" url={inviteLink} />}
        />
      )}
      {isHost && hostKey && (
        <>
          {handingOver ? (
            <p className="text-sm text-sub">
              새 총무 링크는 방 화면 맨 위의 카드에서 복사해 전달해 주세요.
            </p>
          ) : (
            <>
              <CopyButton
                label={inAccount ? '총무 링크 복사 (백업용)' : '총무 링크 다시 보관'}
                text={buildRoomLink(appUrl(), { roomId, hostKey, ...(inviteKey && { inviteKey }) })}
              />
              <p className="text-sm text-sub">
                {inAccount
                  ? '총무 링크는 내 계정에 저장돼요. 다른 사람에게는 보내지 마세요.'
                  : '총무 링크는 메모장이나 나만의 채팅방 등에 따로 보관하세요.'}
              </p>
            </>
          )}
          {unfinished && (
            <p role="status" className="text-sm font-semibold text-send">
              끝나지 않은 재발급이 있어요. 아래 버튼을 누르면 이어서 해요.
            </p>
          )}
          {/* 누른 버튼이 화면 아래쪽이어도 보이게 버튼 위에 둔다. */}
          {done && (
            <p role="status" className="text-sm font-semibold text-receive">
              {(inAccount ? REISSUED_IN_ACCOUNT : REISSUED)[done]}
            </p>
          )}
          <ConfirmButton
            disabled={busy}
            question={`초대 링크를 새로 만들면 지금 링크로는 들어올 수 없어요.${
              view.account_requests?.length ? ' 승인을 기다리는 계좌 요청도 지워져요.' : ''
            } 만들까요?`}
            confirmLabel="새로 만들기"
            onConfirm={() => void reissue('invite')}
          >
            초대 링크 새로 만들기
          </ConfirmButton>
          {!handingOver && (
            <ConfirmButton
              disabled={busy}
              question={`총무 링크를 새로 만들면 지금 총무 링크는 쓸 수 없어요. ${
                inAccount
                  ? '새 총무 링크가 내 계정에 자동 저장돼요.'
                  : '만든 뒤 꼭 다시 보관해 주세요.'
              }${view.push ? ' 켜 둔 승인 요청 알림은 모든 기기에서 꺼져요.' : ''}`}
              confirmLabel="새로 만들기"
              onConfirm={() => void reissue('host')}
            >
              총무 링크 새로 만들기
            </ConfirmButton>
          )}
          <ErrorText>{error}</ErrorText>
        </>
      )}
    </>
  );
}

const CLONE_TOO_LARGE = `지출에 포함된 이전 참여자까지 합쳐 ${MAX_MEMBERS}명을 넘어 지출과 함께 복사할 수 없어요. 지출 내역 복사를 끄면 지금 참여자만 복사할 수 있어요.`;

function CloneSection({ session: { view } }: { session: RoomSession }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState(() =>
    [...`${view.room.title} 복사`].slice(0, TITLE_MAX).join('').trim(),
  );
  const [includeExpenses, setIncludeExpenses] = useState(false);
  /** 중간에 끊긴 복사. 서버에서 받은 내용이 담겨 있어 메모리에만 둔다. */
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { mine, waiting, failed } = useMainAccount();
  const [withAccount, setWithAccount] = useState(true);
  const tooLarge = plan === null && cloneTooLarge(view, includeExpenses);

  const clone = async (): Promise<void> => {
    const problem = plan ? null : textProblem(title, TITLE_MAX);
    if (problem) return setError(textProblemMessage(problem, TITLE_MAX));
    let current = plan ?? buildClonePlan(view, { title: title.trim(), includeExpenses });
    setBusy(true);
    setError(null);
    try {
      await publishRoom(api, rooms, current, (progress) => {
        current = progress;
        setPlan(progress);
      });
      const host = current.room.body.members[0];
      if (mine && withAccount && host) {
        const { roomId, inviteKey, hostKey } = current;
        // 방은 이미 만들어졌다. 계좌를 넣지 못해도 방으로 들어간다.
        await putNewHostAccount(
          api,
          { roomId, inviteKey, hostKey, memberId: host.member_id },
          mine,
        ).catch(() => showToast(ACCOUNT_NOT_SAVED));
      }
      ringNewRoom(current.roomId, current.hostKey);
      await leaveSheetHistory();
      await navigate(`/room/${current.roomId}`);
    } catch (caught) {
      setPlan(current);
      setError(writeMessage(caught));
      setBusy(false);
    }
  };

  return (
    <>
      <p className="text-sm text-sub">
        같은 참여자와 설정으로 새 방을 만들어요. 원래 방의 계좌, 카카오페이 링크, 계좌 요청, 회비와
        송금 기록, 승인 대기 지출은 옮기지 않아요.
      </p>
      {plan === null ? (
        <>
          <TextInput
            label="새 방 이름"
            maxLength={TITLE_MAX}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Switch
            label="지출 내역도 함께 복사"
            description="끄면 참여자와 설정만 옮겨요."
            checked={includeExpenses}
            onChange={setIncludeExpenses}
          />
        </>
      ) : (
        <p role="status">
          복사 {plan.done}/{publishSteps(plan)}
        </p>
      )}
      {mine && (
        <fieldset disabled={busy} className="min-w-0">
          <MyAccountCheckbox account={mine} checked={withAccount} onChange={setWithAccount} />
        </fieldset>
      )}
      {failed && <p className="text-sm text-sub">{ACCOUNT_LOAD_FAILED}</p>}
      <ErrorText>{tooLarge ? CLONE_TOO_LARGE : error}</ErrorText>
      <Button disabled={busy || tooLarge || waiting} onClick={() => void clone()}>
        {busy ? '복사 중…' : waiting ? ACCOUNT_LOADING : plan ? '이어서 복사' : '새 방으로 복사'}
      </Button>
    </>
  );
}

function DeleteSection({ session: { roomId, keys } }: { session: RoomSession }) {
  const goHome = useGoHome();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteRoom(roomId, keys, createToken());
    } catch (caught) {
      // 404 는 이미 삭제된 것이다(응답을 잃고 다시 누른 경우).
      if (!(caught instanceof ApiError && caught.status === 404)) {
        setError(writeMessage(caught));
        setBusy(false);
        return;
      }
    }
    void push.roomDeleted(roomId);
    rooms.remove(roomId);
    // 서버에서 지운 방은 보관함에도 남기지 않는다.
    account.purgeRemoved(roomId);
    reissues.remove(roomId);
    handovers.remove(roomId);
    createExpenseDrafts(storage, roomId).clearAll();
    showToast('방을 삭제했어요.');
    await goHome();
  };

  return (
    // 안내 문구를 읽다가 누르지 않게 선과 여백으로 떼어 놓는다.
    <div className="mt-3 flex flex-col gap-3 border-t border-line pt-5">
      <ErrorText>{error}</ErrorText>
      <ConfirmButton
        variant="danger"
        className="border border-send/40 bg-send/5"
        disabled={busy}
        question="방을 지금 삭제할까요? 모든 참여자가 더는 볼 수 없어요."
        confirmLabel="삭제하기"
        onConfirm={() => void remove()}
      >
        방 즉시 삭제
      </ConfirmButton>
    </div>
  );
}

export function SettingsSheet({
  session,
  atMembers = false,
  onClose,
  onPickName,
  onImport,
}: {
  session: RoomSession;
  /** 계좌 요청 안내에서 열면 '참여자와 계좌'부터 보인다. */
  atMembers?: boolean;
  onClose: () => void;
  onPickName: () => void;
  onImport: () => void;
}) {
  const { view, isHost, handingOver } = session;
  const { room, account_requests: requests } = view;
  const roomWrite = useWrite(session);
  // RoomForm 은 저장하면 새 버전으로 다시 만들어지므로 결과는 여기서 들고 있는다.
  const [roomSaved, setRoomSaved] = useState(false);
  const signedIn = useAccount().username !== null;
  /** 계좌 요청 시트를 연 참여자. */
  const [requesting, setRequesting] = useState<string | null>(null);
  const requester = activeMembers(view.members).find((item) => item.member_id === requesting);
  const membersSection = useRef<HTMLElement>(null);
  useEffect(() => {
    // scrollIntoView 는 올라오는 중인 시트를 따라 뒤의 화면까지 움직일 수 있어 시트 안만 옮긴다.
    const section = membersSection.current;
    const scroller = section?.closest('.overflow-y-auto');
    if (!atMembers || !section || !scroller) return;
    scroller.scrollTop +=
      section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, [atMembers]);
  return (
    <>
      <Sheet title="설정" onClose={onClose}>
        <Button onClick={onPickName}>내 이름 바꾸기</Button>
        {!isHost && (
          <p className="text-sm text-sub">
            방 설정, 참여자 관리, 정산 확정, 삭제는 총무 링크를 가진 사람만 할 수 있어요.
            {requests && ' 내 계좌는 아래에서 총무에게 요청해 등록하거나 바꿀 수 있어요.'}
          </p>
        )}
        {isHost && (
          <Section title="방 설정">
            <RoomForm
              key={room.version}
              session={session}
              write={roomWrite}
              saved={roomSaved}
              onSaved={setRoomSaved}
            />
          </Section>
        )}
        {/* 곧 내려놓을 권한으로 알림을 켜지 않게 한다. */}
        {isHost && !handingOver && view.push?.enabled && (
          <Section title="승인 요청 알림">
            <PushSettings session={session} publicKey={view.push.public_key} />
          </Section>
        )}
        <Section title="참여자와 계좌" ref={membersSection}>
          <MemberSettings
            session={session}
            onPickName={onPickName}
            onRequest={setRequesting}
            onHandedOver={onClose}
          />
        </Section>
        <Section title="지출 한꺼번에 넣기">
          <p className="text-sm text-sub">
            카드 내역이나 직접 정리한 엑셀·CSV 파일에서 지출을 골라 넣어요.
          </p>
          <Button disabled={room.is_locked} onClick={onImport}>
            엑셀 · CSV 파일로 넣기
          </Button>
        </Section>
        <Section title="링크">
          <LinkSection session={session} />
        </Section>
        {isHost && (
          <Section title="새 방으로 복사">
            <CloneSection session={session} />
          </Section>
        )}
        <Section title="개인정보 안내">
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-sub">
            <li>방 이름, 닉네임, 지출, 계좌 정보, 카카오페이 링크는 서버에 저장돼요.</li>
            <li>
              초대 링크를 가진 사람은 송금 화면에서 받는 사람의 전체 계좌번호와 카카오페이 링크를 볼
              수 있어요.
            </li>
            {requests && (
              <li>
                참여자가 보낸 계좌 요청의 전체 계좌번호와 카카오페이 링크는 총무만 볼 수 있어요.
                승인, 거절, 취소하면 요청은 바로 지워져요.
              </li>
            )}
            {isHost && view.push?.enabled && (
              <li>
                승인 요청 알림을 켜면 이 브라우저의 알림 주소를 서버에 저장해요. 알림에는 방 이름,
                이름, 금액, 계좌를 넣지 않아요. 끄거나 총무 링크를 새로 만들면 바로 지워져요.
              </li>
            )}
            {signedIn ? (
              <>
                <li>
                  저장한 계좌(최대 5개), 자주 쓰는 참여자, 새 방 기본 설정, 내 Google API 키, 최근
                  방 목록은 내 계정에 암호화해 저장해요.
                </li>
                <li>
                  로그인한 동안 계좌와 참여자는 이 브라우저에 남기지 않아요. 계정을 삭제하면 계정에
                  저장한 것은 바로 지워져요.
                </li>
              </>
            ) : (
              <>
                <li>
                  &lsquo;이 기기에 계좌 저장하기&rsquo;를 켜고 저장한 계좌(최대 5개)와 자주 쓰는
                  참여자는 이 기기의 브라우저에 저장해요. 언제든 지울 수 있어요.
                </li>
                <li>
                  로그인(선택)하면 계좌, 자주 쓰는 참여자, 새 방 기본 설정, 내 Google API 키, 최근
                  방 목록을 계정에 암호화해 저장해요.
                </li>
                <li>
                  이때 계좌와 참여자는 브라우저 대신 계정에만 저장해요. 계정을 삭제하면 계정에
                  저장한 것은 바로 지워져요.
                </li>
              </>
            )}
            <li>
              문제를 확인할 수 있게 변경 시각과 종류만 남겨요. 이름, 금액, 계좌는 남기지 않아요.
            </li>
            <li>
              열린 방은 마지막 기록 후 90일, 확정한 방은 확정 후 30일이 지나면 삭제 대상이 돼요.
            </li>
            <li>삭제한 방의 데이터는 서버 백업에 최대 7일간 남아 있다가 완전히 지워져요.</li>
          </ul>
          {isHost && <DeleteSection session={session} />}
        </Section>
      </Sheet>
      {requester && !isHost && (
        // 방을 새로 읽어도 적던 내용이 남도록 version 을 key 에 넣지 않는다.
        <AccountRequestSheet
          key={requester.member_id}
          session={session}
          member={requester}
          onClose={() => setRequesting(null)}
        />
      )}
    </>
  );
}
