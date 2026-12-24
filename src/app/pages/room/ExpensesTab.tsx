import { Plus } from 'lucide-react';
import type { RoomExpense, RoomMember } from '../../../lib/api-types';
import { createToken } from '../../../lib/ids';
import { namedPayers } from '../../../lib/payers';
import {
  activeMembers,
  canEditExpense,
  dateLabel,
  expenseTags,
  groupExpenses,
  isPending,
  memberName,
  totalOf,
} from '../../../lib/room-view';
import { ConfirmButton } from '../../components/Confirm';
import { PayersLine } from '../../components/PayerPicker';
import { Button, Card, ErrorText, Won } from '../../components/ui';
import { api } from '../../services';
import { showToast } from '../../toasts';
import { useWrite } from './session';
import type { RoomSession } from './session';

/** 누가 냈는지. 나눠 낸 지출은 두 명까지 금액도 보인다. */
function PaidBy({ expense, members }: { expense: RoomExpense; members: readonly RoomMember[] }) {
  const refund = expense.amount_krw < 0;
  const payers = namedPayers(expense, members);
  if (payers) return <PayersLine payers={payers} refund={refund} />;
  return `${memberName(members, expense.payer_id)} ${refund ? '환불받음' : '결제'}`;
}

/** 승인 대기 지출 아래의 총무 전용 버튼. 반려하면 지출을 지운다. */
function ApprovalButtons({ session, expense }: { session: RoomSession; expense: RoomExpense }) {
  const { roomId, keys } = session;
  const { busy, error, run } = useWrite(session);
  const title = expense.title ?? '지출';
  const options = () => ({ opId: createToken(), version: expense.version });
  return (
    <div className="flex flex-col gap-1 pb-2">
      <div className="flex flex-wrap gap-2">
        <ConfirmButton
          before={
            <Button
              className="flex-1 whitespace-nowrap"
              aria-label={`승인: ${title}`}
              disabled={busy}
              onClick={() =>
                void run(() => api.approveExpense(roomId, expense.expense_id, keys, options()))
              }
            >
              승인
            </Button>
          }
          variant="danger"
          className="flex-1 border border-line whitespace-nowrap"
          aria-label={`반려: ${title}`}
          disabled={busy}
          question="이 지출을 반려할까요? 목록에서 지워져요."
          confirmLabel="반려하기"
          onConfirm={() =>
            void run(() => api.deleteExpense(roomId, expense.expense_id, keys, options())).then(
              (ok) => {
                if (ok) showToast('지출을 반려했어요.');
              },
            )
          }
        >
          반려
        </ConfirmButton>
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

export function ExpensesTab({
  session,
  onAdd,
  onEdit,
}: {
  session: RoomSession;
  onAdd: () => void;
  onEdit: (expenseId: string) => void;
}) {
  const { view, isHost } = session;
  const { room, members, expenses } = view;
  const waiting = expenses.filter(isPending).length;
  const locked = room.is_locked;

  return (
    <>
      <Card title="총 지출">
        <p className="text-3xl font-bold">
          <Won amount={totalOf(expenses)} />
        </p>
        <p className="text-sm text-sub">
          {expenses.length - waiting}건 · {activeMembers(members).length}명
        </p>
        {waiting > 0 && (
          <p role="status" className="text-sm font-semibold text-accent">
            승인 대기 {waiting}건은 넣지 않았어요.
            {isHost ? ' 아래에서 승인하거나 반려해 주세요.' : ' 총무가 승인하면 더해져요.'}
          </p>
        )}
      </Card>
      {locked && (
        <p role="status" className="rounded-2xl bg-card p-4 font-semibold text-accent">
          정산이 확정돼 지출을 바꿀 수 없어요.{' '}
          {isHost
            ? '정산 현황 아래에서 확정을 풀어 주세요.'
            : '총무에게 확정 해제를 부탁해 주세요.'}
        </p>
      )}
      {!isHost && !locked && room.require_expense_approval && expenses.length > 0 && (
        <p className="px-4 text-sm text-sub">
          총무가 승인하기 전까지, 이 기기에서 올린 지출만 고치거나 지울 수 있어요.
        </p>
      )}
      {expenses.length === 0 && (
        <Card>
          <p>아직 지출이 없어요. 아래 버튼으로 첫 지출을 적어 주세요.</p>
        </Card>
      )}
      {groupExpenses(expenses).map((group) => (
        <Card
          key={group.date}
          title={
            <>
              {dateLabel(group.date)} · <Won amount={group.total} />
            </>
          }
        >
          {group.rounds.map(({ round, expenses: items }) => (
            <section key={round ?? ''} aria-label={round ?? '차수 없음'}>
              {round !== null && <h3 className="text-sm font-bold text-accent">{round}</h3>}
              <ul className="flex flex-col">
                {items.map((expense) => (
                  <li key={expense.expense_id}>
                    <button
                      type="button"
                      disabled={!canEditExpense(room, isHost, expense)}
                      // 확정됐거나 고칠 수 없는 지출도 읽는 내용이라 흐리게 하지 않는다.
                      className="flex min-h-14 w-full items-center justify-between gap-3 py-1 text-left disabled:opacity-100"
                      onClick={() => onEdit(expense.expense_id)}
                    >
                      <span className="min-w-0">
                        {expense.title ?? (expense.amount_krw < 0 ? '환불' : '지출')}
                        {isPending(expense) && (
                          <span className="ml-2 inline-block rounded-full bg-accent px-2 py-0.5 text-xs font-bold whitespace-nowrap text-white">
                            승인 대기
                          </span>
                        )}
                        <span className="block text-sm text-sub">
                          <PaidBy expense={expense} members={members} /> · {expense.shares.length}명
                          {expenseTags(expense).map((tag) => ` · ${tag}`)}
                          {expense.memo !== null && ` · ${expense.memo}`}
                        </span>
                      </span>
                      <span
                        className={`shrink-0 font-bold ${isPending(expense) ? 'text-sub' : ''}`}
                      >
                        <Won amount={expense.amount_krw} />
                      </span>
                    </button>
                    {isHost && !locked && isPending(expense) && (
                      <ApprovalButtons session={session} expense={expense} />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </Card>
      ))}
      {/* 버튼만 띄우면 스크롤하기 전에 그 줄의 금액만 가려진다. 폭 전체에 바탕을 깔아 줄째로 덮는다.
          맨 아래에서 마지막 줄이 띠 위에 오도록 하는 여백은 RoomPage 의 pb-40 이다. */}
      <div className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+4rem)] z-10 mx-auto flex max-w-md justify-end bg-page px-4 py-2">
        <button
          type="button"
          disabled={locked}
          className="flex min-h-12 items-center gap-2 rounded-full bg-primary px-6 text-base font-bold text-white shadow-lg"
          onClick={onAdd}
        >
          <Plus aria-hidden />
          지출 추가
        </button>
      </div>
    </>
  );
}
