import { useState } from 'react';
import { parseAmount } from '../../../lib/amount';
import { addQuickExpenses, quickBatchItems } from '../../../lib/expense-batch';
import type { AutoBatch } from '../../../lib/expense-batch';
import type { SheetForm } from '../../../lib/expense-form';
import { localDate } from '../../../lib/format';
import { AmountInput } from '../../components/AmountInput';
import { BatchExpenseSheet } from '../../components/BatchExpenseSheet';
import { focusField } from '../../focus-next';
import { useQuickStore } from '../../stores/useQuickStore';
import { showToast } from '../../toasts';
import { SplitFields } from './SplitFields';

/** 빠른 정산: 고른 지출을 이 기기의 목록에 한 번에 넣는다. */
export function QuickBatchSheet({ batch, onClose }: { batch: AutoBatch; onClose: () => void }) {
  const draft = useQuickStore(({ draft }) => draft);
  const attempt = useQuickStore(({ attempt }) => attempt);
  const { members, expenses } = draft;
  const today = localDate(new Date());
  const [initial] = useState(() => quickBatchItems(batch, { members, today }));

  const participants = (form: SheetForm) =>
    members.filter((member) => !form.excludedIds.includes(member.id));
  const remainder = (form: SheetForm): number =>
    participants(form).reduce(
      (rest, member) => rest - (parseAmount(form.exact[member.id] ?? '') ?? 0),
      parseAmount(form.amount) ?? 0,
    );

  return (
    <BatchExpenseSheet
      source={batch.source}
      notes={batch.notes}
      initial={initial}
      people={members}
      existing={expenses.length}
      amountField={(form, change, enterKeyHint) => (
        <AmountInput
          label="금액"
          field="amount"
          value={form.amount}
          enterKeyHint={enterKeyHint}
          onChange={(amount) => change({ amount, amountFromPayers: false })}
        />
      )}
      more={(form, change) => (
        <SplitFields
          form={{ exact: form.exact, splitType: form.splitType === 'exact' ? 'exact' : 'equal' }}
          participants={participants(form)}
          remainder={remainder(form)}
          change={change}
          onEnter={() => focusField(null)}
        />
      )}
      check={(form) => {
        const added = addQuickExpenses(draft, [form], today);
        return added.ok ? null : added;
      }}
      onRegister={(items) => {
        const message = attempt((current) =>
          addQuickExpenses(
            current,
            items.map((item) => item.form),
            today,
            // 두 건부터는 확인 시트가 제목에 차수를 붙인다.
            initial.length < 2,
          ),
        );
        if (message === null) showToast(`지출 ${items.length}건을 넣었어요.`);
        return Promise.resolve(message === null ? null : { id: null, message });
      }}
      onClose={onClose}
    />
  );
}
