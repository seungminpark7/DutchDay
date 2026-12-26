import { SquarePen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  PlanLineView,
  RoomTransfer,
  TransferStatus,
  TransferType,
} from '../../../lib/api-types';
import { formatWon, localDate } from '../../../lib/format';
import { groupByMe, heroOf } from '../../../lib/hero';
import { createToken } from '../../../lib/ids';
import { buildGroupMessage, buildPersonalMessage, transferEntries } from '../../../lib/messages';
import { namedPayers } from '../../../lib/payers';
import {
  approvedOf,
  breakdownOf,
  dateLabel,
  expenseLabel,
  isPaid,
  isSettled,
  memberName,
  pendingOf,
  poolOf,
  progressTotals,
  transferAction,
  transferGap,
  transferLabel,
  unpaidOf,
} from '../../../lib/room-view';
import { canGroupMembers } from '../../../lib/member-rows';
import { roomCardMembers, roomShareCard } from '../../../lib/share-card-data';
import { canGroup } from '../../../lib/transfer-rows';
import { ConfirmButton } from '../../components/Confirm';
import { GroupSwitch } from '../../components/GroupSwitch';
import { HeroAmount } from '../../components/Hero';
import { MessageSheet } from '../../components/MessageSheet';
import { PayersLine } from '../../components/PayerPicker';
import { ShareImageButton } from '../../components/ShareImage';
import { Button, Card, Chip, ErrorText, Switch, Won } from '../../components/ui';
import { useAccount, useGrouped } from '../../hooks';
import { api, storage } from '../../services';
import { showToast } from '../../toasts';
import { ExportCard } from './ExportCard';
import { LockCard } from './LockCard';
import { canSend, useWrite } from './session';
import type { RoomSession } from './session';
import { usePayInfo } from './usePayInfo';
import { loadRoomDefaults } from '../../../lib/room-defaults';

const STATUS_LABEL: Record<TransferStatus, string> = {
  pending: '확인 대기',
  confirmed: '확인 완료',
  cancelled: '취소됨',
};

const TYPE_LABEL: Record<TransferType, string | null> = {
  settlement: null,
  pool_deposit: '모아둔 회비',
  advance: '미리 보낸 돈',
};

function Net({ net, settled = false }: { net: number; settled?: boolean }) {
  if (net === 0) {
    return settled ? (
      <span className="font-semibold text-receive">송금 완료</span>
    ) : (
      <span className="text-sub">주고받을 돈 없음</span>
    );
  }
  return net > 0 ? (
    <span className="font-bold text-receive">
      받을 돈 <Won amount={net} />
    </span>
  ) : (
    <span className="font-bold text-send">
      보낼 돈 <Won amount={-net} />
    </span>
  );
}

/** 순잔액에는 확인된 송금만 들어 있다. 이미 보냈다고 적은 금액을 함께 보여 송금 목록과 맞춘다. */
function PendingNote({ amount }: { amount: number }) {
  if (amount === 0) return null;
  return (
    <span className="block text-sm font-semibold text-sub">
      확인 대기 <Won amount={amount} />
    </span>
  );
}

function MyShare({ session, onPickName }: { session: RoomSession; onPickName: () => void }) {
  const { view, me } = session;
  const balance = view.settlement.balances.find((row) => row.member_id === me);
  if (me === '' || !balance) {
    return (
      <Card title="내 몫">
        <p className="text-sub">내 이름을 고르면 내 몫과 산출 근거를 보여 드려요.</p>
        <Button onClick={onPickName}>내 이름 고르기</Button>
      </Card>
    );
  }
  const adjusted = balance.net_krw - balance.raw_net_krw;
  const hero = heroOf(
    view.settlement.transfers
      .filter((line) => unpaidOf(line) > 0)
      .map((line) => ({
        fromId: line.from_member_id,
        toId: line.to_member_id,
        remainingKrw: line.remaining_krw,
      })),
    me,
    balance.net_krw,
    view.room.is_locked && isSettled(view.settlement.transfers, me),
  );
  return (
    <Card title={`내 몫 · ${memberName(view.members, me)}`}>
      <HeroAmount hero={hero}>
        <PendingNote amount={pendingOf(view.settlement.transfers, me)} />
      </HeroAmount>
      <dl className="grid grid-cols-2 gap-x-3 text-sm text-sub">
        <dt>내가 낸 돈</dt>
        <dd className="text-right">
          <Won amount={balance.paid_krw} />
        </dd>
        <dt>내 분담</dt>
        <dd className="text-right">
          <Won amount={balance.share_krw} />
        </dd>
        {balance.sent_krw > 0 && (
          <>
            <dt>보낸 송금</dt>
            <dd className="text-right">
              <Won amount={balance.sent_krw} />
            </dd>
          </>
        )}
        {balance.received_krw > 0 && (
          <>
            <dt>받은 송금</dt>
            <dd className="text-right">
              <Won amount={balance.received_krw} />
            </dd>
          </>
        )}
        {adjusted !== 0 && (
          <>
            <dt>금액 맞춤</dt>
            <dd className="text-right">
              {adjusted > 0 ? '+' : '-'}
              <Won amount={Math.abs(adjusted)} />
            </dd>
          </>
        )}
      </dl>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-accent">
          항목별 산출 근거
        </summary>
        <ul className="flex flex-col gap-2">
          {breakdownOf(view.expenses, me).map(({ expense, shareKrw, paidKrw }) => {
            const payers = namedPayers(expense, view.members);
            const refund = expense.amount_krw < 0;
            return (
              <li key={expense.expense_id} className="flex justify-between gap-3 text-sm">
                <span className="min-w-0">
                  {dateLabel(expense.expense_date)} {expenseLabel(expense)}
                  <span className="block text-sub">
                    총 <Won amount={expense.amount_krw} />
                    {payers === null &&
                      paidKrw !== null &&
                      (refund ? ' · 내가 환불받음' : ' · 내가 결제')}
                  </span>
                  {payers && (
                    <span className="block text-sub">
                      <PayersLine all payers={payers} refund={refund} />
                    </span>
                  )}
                </span>
                <span className="shrink-0 font-semibold">
                  {shareKrw === null ? (
                    '분담 없음'
                  ) : (
                    <>
                      내 몫 <Won amount={shareKrw} />
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      </details>
    </Card>
  );
}

function PlanLine({
  session,
  line,
  onSend,
}: {
  session: RoomSession;
  line: PlanLineView;
  onSend: (from: string, to: string) => void;
}) {
  const { view } = session;
  const from = memberName(view.members, line.from_member_id);
  const to = memberName(view.members, line.to_member_id);
  const snapshot = view.settlement.basis === 'snapshot';
  const paid = isPaid(line);
  const action = transferAction(session.me, line.from_member_id, line.to_member_id);
  return (
    <li aria-label={`${from} → ${to}`} className="flex flex-col gap-2 rounded-xl bg-page p-3">
      <p className="flex justify-between gap-3">
        <span className="min-w-0 font-semibold">
          {from} → {to}
        </span>
        <span className="font-bold">
          <Won amount={snapshot ? line.amount_krw : unpaidOf(line)} />
        </span>
      </p>
      {paid && (
        <p className="text-sm font-semibold text-receive">
          송금 완료 · 총무가 <Won amount={line.confirmed_krw} />을 확인했어요
        </p>
      )}
      {!paid && (snapshot || line.pending_krw > 0) && (
        <p className="text-sm text-sub">
          {snapshot && (
            <>
              확인 완료 <Won amount={line.confirmed_krw} /> ·{' '}
            </>
          )}
          확인 대기 <Won amount={line.pending_krw} /> · 남은 금액{' '}
          <Won amount={line.remaining_krw} />
        </p>
      )}
      {line.remaining_krw > 0 && canSend(session, line.from_member_id) && (
        <Button
          aria-label={`${from} → ${to} ${action}`}
          onClick={() => onSend(line.from_member_id, line.to_member_id)}
        >
          {action}
        </Button>
      )}
    </li>
  );
}

/** 회비를 쓰지 않는 방에서는 한 줄 안내와 버튼만 보인다. */
function PoolCard({ session: { view }, onRecord }: { session: RoomSession; onRecord: () => void }) {
  const { deposited, spent, left } = poolOf(view);
  if (view.room.is_locked && deposited === 0) return null;
  return (
    <Card title="회비 · 미리 보낸 돈">
      {deposited > 0 ? (
        <dl aria-label="회비 현황" className="grid grid-cols-3 gap-2 text-center text-sm">
          {(
            [
              ['모은 회비', deposited],
              ['쓴 회비', spent],
              ['남은 회비', left],
            ] as const
          ).map(([label, amount]) => (
            <div key={label} className="rounded-xl bg-page p-2">
              <dt className="text-sub">{label}</dt>
              <dd className={`font-bold ${amount < 0 ? 'text-send' : ''}`}>
                <Won amount={amount} />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-sub">미리 모은 회비나 먼저 보낸 돈이 있으면 적어 주세요.</p>
      )}
      {left < 0 && (
        <p className="text-sm font-semibold text-send">
          회비보다 <Won amount={-left} /> 더 썼어요. 모자란 돈은 총무가 낸 것으로 정산해요.
        </p>
      )}
      {!view.room.is_locked && <Button onClick={onRecord}>회비 · 미리 보낸 돈 적기</Button>}
    </Card>
  );
}

/** 좁은 화면에서도 버튼 글자가 두 줄로 쪼개지지 않게 한다. */
const ACTION = 'shrink-0 whitespace-nowrap';

function TransferRecords({ session }: { session: RoomSession }) {
  const { roomId, view, keys, isHost, me } = session;
  const { busy, error, run } = useWrite(session);
  const { room, members, transfers, settlement } = view;
  if (transfers.length === 0) return null;

  const change = (transfer: RoomTransfer, status: 'confirmed' | 'cancelled'): void => {
    void run(() =>
      api.patchTransfer(
        roomId,
        transfer.transfer_id,
        keys,
        { opId: createToken(), version: transfer.version },
        status,
      ),
    ).then((ok) => {
      if (ok && status === 'cancelled') showToast('송금 기록을 취소했어요.');
    });
  };

  return (
    <Card title="송금 기록">
      <ul className="flex flex-col gap-3">
        {[...transfers].reverse().map((transfer) => {
          const label = `${transferLabel(members, transfer)} ${formatWon(transfer.amount_krw)}`;
          const type = TYPE_LABEL[transfer.transfer_type];
          // 확정된 방에서는 지금 계획에 대한 송금만 바꿀 수 있다. 참여자는 내가 보낸 확인 대기만 취소한다.
          const editable =
            (isHost || (transfer.status === 'pending' && transfer.from_member_id === me)) &&
            (!room.is_locked || transfer.snapshot_id === settlement.snapshot_id);
          return (
            <li key={transfer.transfer_id} aria-label={label} className="flex flex-col gap-1">
              <p className="flex justify-between gap-3">
                <span className="min-w-0">
                  {label}
                  {type !== null && <span className="block text-sm text-sub">{type}</span>}
                </span>
                <span
                  className={`shrink-0 text-sm font-semibold ${
                    transfer.status === 'confirmed' ? 'text-receive' : 'text-sub'
                  }`}
                >
                  {STATUS_LABEL[transfer.status]}
                </span>
              </p>
              {editable && transfer.status !== 'cancelled' && (
                <div className="flex flex-wrap gap-2">
                  {isHost && transfer.status === 'pending' && (
                    <Button
                      className={ACTION}
                      disabled={busy}
                      onClick={() => change(transfer, 'confirmed')}
                    >
                      받음 확인
                    </Button>
                  )}
                  {transfer.status === 'pending' ? (
                    <Button
                      variant="danger"
                      className={ACTION}
                      disabled={busy}
                      onClick={() => change(transfer, 'cancelled')}
                    >
                      취소
                    </Button>
                  ) : (
                    <ConfirmButton
                      variant="danger"
                      className={ACTION}
                      disabled={busy}
                      question="이 송금 기록을 취소할까요? 확인 대기로 돌아가지 않고 기록이 무효가 돼요."
                      confirmLabel="기록 취소하기"
                      onConfirm={() => change(transfer, 'cancelled')}
                    >
                      기록 취소
                    </ConfirmButton>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

/** 열어 둔 글. memberId 가 있으면 그 사람에게 보내는 글이다. */
type Composing = { kind: 'group' } | { kind: 'personal'; memberId: string };

/** 단톡방 전체용 글과, 잔액 목록의 한 사람용 글. 계좌를 넣는 설정은 여기서 함께 정한다. */
function ShareMessages({ session }: { session: RoomSession }) {
  const { view, isHost, me } = session;
  const { members, settlement } = view;
  // 손대기 전에는 새 방 기본 설정을 따른다. 계정의 설정이 늦게 와도 반영되게 useAccount 로 다시 그린다.
  useAccount();
  const [chosen, setWithAccounts] = useState<boolean | null>(null);
  const [chosenItems, setWithItems] = useState<boolean | null>(null);
  const defaults = loadRoomDefaults(storage);
  const withAccounts = chosen ?? defaults.includePayInfo;
  const withItems = chosenItems ?? defaults.includeItems;
  const { payInfo, pending, error, retry } = usePayInfo(session, withAccounts);
  const balances = members.flatMap((member) =>
    settlement.balances.filter((row) => row.member_id === member.member_id),
  );
  // 다른 사람에게 보내는 글은 총무만 만든다.
  const recipients = balances
    .map((row) => row.member_id)
    .filter((memberId) => isHost || memberId === me);
  const [composing, setComposing] = useState<Composing | null>(null);
  const [grouped, setGrouped] = useGrouped();
  const groupable = canGroup(transferEntries(view));
  // 송금을 묶을 수 없어도 정산표의 '참여자별 분담'은 묶일 수 있다.
  const cardGroupable = groupable || canGroupMembers(roomCardMembers(view));
  const groupSwitch = <GroupSwitch checked={grouped} onChange={setGrouped} />;
  const recipient =
    composing?.kind === 'personal' && recipients.includes(composing.memberId)
      ? composing.memberId
      : null;

  return (
    <>
      <Card title="전달 메시지">
        <p className="text-sm text-sub">링크 없이도 글이나 표로 보낼 수 있어요.</p>
        <Switch
          label="계좌번호 · 카카오페이 링크 넣기"
          description="보내는 글과 표에만 넣고 저장하지 않아요."
          checked={withAccounts}
          onChange={setWithAccounts}
        />
        <Switch
          label="지출 항목 넣기"
          description="단톡방 글과 표(이미지)에 지출 목록을 함께 적어요."
          checked={withItems}
          onChange={setWithItems}
        />
        {/* 문단을 넣었다 빼면 아래 버튼이 출렁인다. 기다리는 동안은 표 버튼이 흐려지고, 말로만 알린다. */}
        <p role="status" className="sr-only">
          {pending && !error && '계좌 정보를 불러오는 중…'}
        </p>
        <ErrorText>{error}</ErrorText>
        {error && <Button onClick={retry}>다시 불러오기</Button>}
        <Button
          variant="primary"
          className="flex items-center justify-center gap-2"
          onClick={() => setComposing({ kind: 'group' })}
        >
          <SquarePen aria-hidden size={16} />
          단톡방 메시지 만들기
        </Button>
        <ShareImageButton
          defaultIncludeItems={withItems}
          accounts={withAccounts}
          pending={pending}
          options={cardGroupable && groupSwitch}
          build={(includeItems) =>
            roomShareCard(view, { includeItems, payInfo, today: localDate(new Date()), grouped })
          }
        />
      </Card>
      <Card title="전체 잔액">
        <ul className="flex flex-col gap-3">
          {balances.map((row) => {
            const name = memberName(members, row.member_id);
            return (
              <li key={row.member_id} aria-label={`${name} 잔액`} className="flex flex-col gap-1">
                <p className="flex justify-between gap-3">
                  <span className="min-w-0">{name}</span>
                  <span className="shrink-0 text-right">
                    <Net
                      net={row.net_krw}
                      settled={
                        view.room.is_locked && isSettled(settlement.transfers, row.member_id)
                      }
                    />
                    <PendingNote amount={pendingOf(settlement.transfers, row.member_id)} />
                  </span>
                </p>
                {recipients.includes(row.member_id) && (
                  <Button
                    className="flex items-center justify-center gap-2"
                    aria-label={`${name} 개인 메시지 만들기`}
                    onClick={() => setComposing({ kind: 'personal', memberId: row.member_id })}
                  >
                    <SquarePen aria-hidden size={16} />
                    개인 메시지 만들기
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
      {composing?.kind === 'group' && (
        <MessageSheet
          title="단톡방 메시지"
          text={buildGroupMessage(view, { includeItems: withItems, payInfo, grouped })}
          pending={pending}
          error={error}
          onRetry={retry}
          onClose={() => setComposing(null)}
        >
          {groupable && groupSwitch}
        </MessageSheet>
      )}
      {recipient !== null && (
        <MessageSheet
          title={`${memberName(members, recipient)}에게 보낼 메시지`}
          text={buildPersonalMessage(view, recipient, { payInfo })}
          draftKey={recipient}
          pending={pending}
          error={error}
          onRetry={retry}
          onClose={() => setComposing(null)}
        >
          {recipients.length > 1 && (
            <RecipientChips
              members={recipients.map((id) => ({ id, name: memberName(members, id) }))}
              selected={recipient}
              onSelect={(memberId) => setComposing({ kind: 'personal', memberId })}
            />
          )}
        </MessageSheet>
      )}
    </>
  );
}

/** 사람이 많아도 글칸이 밀려 내려가지 않게 한 줄에서 옆으로 넘긴다. */
function RecipientChips({
  members,
  selected,
  onSelect,
}: {
  members: readonly { id: string; name: string }[];
  selected: string;
  onSelect: (memberId: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  // 목록의 뒤쪽 사람으로 열었어도 고른 칩이 보이게 한다.
  useEffect(() => {
    row.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selected]);
  return (
    <div
      ref={row}
      role="group"
      aria-label="받는 사람"
      className="flex gap-2 overflow-x-auto *:shrink-0 *:whitespace-nowrap"
    >
      {members.map((member) => (
        <Chip key={member.id} selected={member.id === selected} onClick={() => onSelect(member.id)}>
          {member.name}
        </Chip>
      ))}
    </div>
  );
}

export function SettlementTab({
  session,
  onSend,
  onPickName,
  onRecord,
}: {
  session: RoomSession;
  onSend: (from: string, to: string) => void;
  onPickName: () => void;
  /** 회비·미리 보낸 돈을 적는 시트를 연다. */
  onRecord: () => void;
}) {
  const { roomId, view, keys, isHost } = session;
  const { busy, error, run } = useWrite(session);
  const { room, settlement } = view;
  const expenses = approvedOf(view.expenses);
  const waiting = view.expenses.length - expenses.length;
  const gap = transferGap(view);
  const totals = progressTotals(settlement.transfers);
  // 확정 전에는 확인된 송금이 이미 순잔액에 반영돼 있다. 확정한 계획은 끝난 줄도 보여 준다.
  const lines = settlement.transfers.filter((line) => room.is_locked || unpaidOf(line) > 0);

  return (
    <>
      {gap > 0 && (
        <p role="alert" className="rounded-2xl bg-card p-4 font-bold text-send">
          송금한 뒤 내용이 바뀌었어요 · 차액 <Won amount={gap} />
          <span className="block text-sm font-semibold">아래 송금 목록을 다시 확인해 주세요.</span>
        </p>
      )}
      {waiting > 0 && (
        <p role="status" className="rounded-2xl bg-card p-4 font-semibold text-accent">
          총무 승인을 기다리는 지출 {waiting}건은 아직 정산에 넣지 않았어요.
        </p>
      )}
      {expenses.length === 0 && view.transfers.length === 0 ? (
        <>
          <Card>
            <p>{waiting > 0 ? '아직 승인된 지출이 없어요.' : '아직 지출이 없어요.'}</p>
          </Card>
          <PoolCard session={session} onRecord={onRecord} />
        </>
      ) : (
        <>
          <MyShare session={session} onPickName={onPickName} />
          <Card title="이렇게 보내세요">
            {room.is_locked ? (
              <>
                <p className="text-sm text-sub">
                  정산 확정됨 · {dateLabel(localDate(new Date(room.expires_at)))}까지 보관
                </p>
                <dl aria-label="송금 현황" className="grid grid-cols-3 gap-2 text-center text-sm">
                  {(
                    [
                      ['확인 완료', totals.confirmed],
                      ['확인 대기', totals.pending],
                      ['남은 금액', totals.remaining],
                    ] as const
                  ).map(([label, amount]) => (
                    <div key={label} className="rounded-xl bg-page p-2">
                      <dt className="text-sub">{label}</dt>
                      <dd className="font-bold">
                        <Won amount={amount} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : (
              <p className="text-sm text-sub">
                확정 전이라 금액이 바뀔 수 있어요.
                {isHost && ' 받기 전에 아래에서 확정하세요.'}
              </p>
            )}
            {isHost && !room.is_locked ? (
              <Switch
                label="송금 횟수 줄이기"
                description="켜면 친구끼리 직접 보내 송금 횟수를 줄여요. 끄면 총무 한 명에게 모아서 정산해요."
                checked={room.transfer_mode === 'min'}
                onChange={(merge) => {
                  if (busy) return;
                  void run(() =>
                    api.patchRoom(
                      roomId,
                      keys,
                      { opId: createToken(), version: room.version },
                      { transfer_mode: merge ? 'min' : 'hub' },
                    ),
                  );
                }}
              />
            ) : (
              <p className="text-sm font-semibold text-sub">
                {room.transfer_mode === 'min'
                  ? '송금 횟수를 줄인 방식이에요.'
                  : '총무에게 모아서 주고받는 방식이에요.'}
              </p>
            )}
            <ErrorText>{error}</ErrorText>
            {!isHost && lines.some((line) => line.remaining_krw > 0) && (
              <p className="text-sm text-sub">
                {session.me === ''
                  ? '송금하려면 먼저 위에서 내 이름을 골라 주세요.'
                  : '송금하기는 내가 보낼 줄에만 보여요.'}
              </p>
            )}
            {lines.length === 0 ? (
              <p className="text-sub">보낼 돈이 없어요.</p>
            ) : (
              groupByMe(lines, session.me, (line) => ({
                fromId: line.from_member_id,
                toId: line.to_member_id,
              })).map((group) => (
                <section
                  key={group.title}
                  aria-label={group.title ?? '송금'}
                  className="flex flex-col gap-2"
                >
                  {group.title !== null && (
                    <h3 className="text-sm font-bold text-sub">{group.title}</h3>
                  )}
                  <ul className="flex flex-col gap-2">
                    {group.lines.map((line) => (
                      <PlanLine
                        key={`${line.from_member_id}>${line.to_member_id}`}
                        session={session}
                        line={line}
                        onSend={onSend}
                      />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </Card>
          <PoolCard session={session} onRecord={onRecord} />
          <TransferRecords session={session} />
          <ShareMessages session={session} />
          <ExportCard session={session} />
        </>
      )}
      {isHost && <LockCard session={session} />}
    </>
  );
}
