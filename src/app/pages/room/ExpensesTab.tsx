import { Plus } from 'lucide-react';
import {
  activeMembers,
  dateLabel,
  expenseTags,
  groupExpenses,
  memberName,
  totalOf,
} from '../../../lib/room-view';
import { Card, Won } from '../../components/ui';
import type { RoomSession } from './session';

export function ExpensesTab({
  session: { view, isHost },
  onAdd,
  onEdit,
}: {
  session: RoomSession;
  onAdd: () => void;
  onEdit: (expenseId: string) => void;
}) {
  const { room, members, expenses } = view;
  const locked = room.is_locked;

  return (
    <>
      <Card title="총 지출">
        <p className="text-3xl font-bold">
          <Won amount={totalOf(expenses)} />
        </p>
        <p className="text-sm text-sub">
          {expenses.length}건 · {activeMembers(members).length}명
        </p>
      </Card>
      {locked && (
        <p role="status" className="rounded-2xl bg-card p-4 font-semibold text-accent">
          정산이 확정돼 지출을 바꿀 수 없어요.{' '}
          {isHost ? '설정에서 확정을 해제해 주세요.' : '총무에게 확정 해제를 부탁해 주세요.'}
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
                      disabled={locked}
                      // 확정돼 잠긴 지출도 읽는 내용이라 흐리게 하지 않는다.
                      className="flex min-h-14 w-full items-center justify-between gap-3 py-1 text-left disabled:opacity-100"
                      onClick={() => onEdit(expense.expense_id)}
                    >
                      <span className="min-w-0">
                        {expense.title ?? (expense.amount_krw < 0 ? '환불' : '지출')}
                        <span className="block text-sm text-sub">
                          {memberName(members, expense.payer_id)}{' '}
                          {expense.amount_krw < 0 ? '환불받음' : '결제'} · {expense.shares.length}명
                          {expenseTags(expense).map((tag) => ` · ${tag}`)}
                          {expense.memo !== null && ` · ${expense.memo}`}
                        </span>
                      </span>
                      <span className="shrink-0 font-bold">
                        <Won amount={expense.amount_krw} />
                      </span>
                    </button>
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
          className="flex min-h-14 items-center gap-2 rounded-full bg-primary px-6 text-[19px] font-bold text-white shadow-lg"
          onClick={onAdd}
        >
          <Plus aria-hidden />
          지출 추가
        </button>
      </div>
    </>
  );
}
