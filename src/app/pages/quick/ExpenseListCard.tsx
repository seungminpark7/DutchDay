import { deleteExpense, editExpense } from '../../../lib/quick';
import { ConfirmButton } from '../../components/Confirm';
import { PayersLine } from '../../components/PayerPicker';
import { Button, Card, Won } from '../../components/ui';
import { useQuickStore } from '../../stores/useQuickStore';
import { showToast } from '../../toasts';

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
                <span className="font-bold">
                  <Won amount={expense.amountKrw} />
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <span className="min-w-0 flex-1 text-sm text-sub">
                  {expense.payers ? (
                    <PayersLine
                      payers={expense.payers.map((payer) => ({
                        name: name(payer.memberId),
                        amountKrw: payer.amountKrw,
                      }))}
                    />
                  ) : (
                    `${name(expense.payerId)} 결제`
                  )}{' '}
                  · {count}명 · {expense.split.type === 'equal' ? '균등' : '직접 지정'}
                </span>
                <span className="contents">
                  <Button
                    variant="plain"
                    className="shrink-0 whitespace-nowrap"
                    aria-label={`${label} 수정`}
                    onClick={() => update((draft) => editExpense(draft, expense.id))}
                  >
                    수정
                  </Button>
                  <ConfirmButton
                    variant="danger"
                    className="shrink-0 whitespace-nowrap"
                    aria-label={`${label} 삭제`}
                    question={`${label} 지출을 지울까요?`}
                    confirmLabel="지우기"
                    onConfirm={() => {
                      update((draft) => deleteExpense(draft, expense.id));
                      showToast('지출을 지웠어요.');
                    }}
                  >
                    삭제
                  </ConfirmButton>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
