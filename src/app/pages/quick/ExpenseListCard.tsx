import { formatWon } from '../../../lib/format';
import { deleteExpense, editExpense } from '../../../lib/quick';
import { Button, Card } from '../../components/ui';
import { useQuickStore } from '../../stores/useQuickStore';

export function ExpenseListCard() {
  const { expenses, members } = useQuickStore(({ draft }) => draft);
  const update = useQuickStore(({ update }) => update);
  if (expenses.length === 0) return null;
  const name = (id: string): string => members.find((member) => member.id === id)?.name ?? '?';
  return (
    <Card title={`지출 ${expenses.length}건`}>
      <ul className="flex flex-col divide-y divide-line">
        {expenses.map((expense) => {
          const count =
            expense.split.type === 'equal'
              ? expense.split.memberIds.length
              : expense.split.shares.length;
          const label = [expense.roundLabel, expense.title].filter(Boolean).join(' · ');
          return (
            <li key={expense.id} className="py-2">
              <div className="flex justify-between gap-3">
                <span className="min-w-0 font-semibold">{label}</span>
                <span className="font-bold">{formatWon(expense.amountKrw)}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 text-sm text-sub">
                  {name(expense.payerId)} 결제 · {count}명 ·{' '}
                  {expense.split.type === 'equal' ? '균등' : '직접 지정'}
                </span>
                <span className="flex shrink-0">
                  <Button
                    variant="plain"
                    aria-label={`${label} 수정`}
                    onClick={() => update((draft) => editExpense(draft, expense.id))}
                  >
                    수정
                  </Button>
                  <Button
                    variant="danger"
                    aria-label={`${label} 삭제`}
                    onClick={() => {
                      if (window.confirm(`${label} 지출을 지울까요?`)) {
                        update((draft) => deleteExpense(draft, expense.id));
                      }
                    }}
                  >
                    삭제
                  </Button>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
