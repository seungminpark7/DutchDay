import { ChevronDown, ChevronUp } from 'lucide-react';
import { useRef, useState } from 'react';
import type { RoomExpense, RoomMember } from '../../../lib/api-types';
import { roomBatchItems, sendBatch } from '../../../lib/expense-batch';
import type { AutoBatch, SentDrafts } from '../../../lib/expense-batch';
import { buildExpenseBody } from '../../../lib/expense-form';
import type { SheetForm } from '../../../lib/expense-form';
import { localDate } from '../../../lib/format';
import { activeMembers, hostId } from '../../../lib/room-view';
import { AmountInput } from '../../components/AmountInput';
import { BatchExpenseSheet } from '../../components/BatchExpenseSheet';
import type { ChangeForm, MoreToggle } from '../../components/BatchExpenseSheet';
import { focusField } from '../../focus-next';
import { api } from '../../services';
import { ExpenseOptions } from './ExpenseOptions';
import { ForeignAmount } from './ForeignAmount';
import { poolChoice } from './pool';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

const noop = (): void => {};

function MoreOptions({
  form,
  members,
  expenses,
  change,
  toggle: { open, onToggle },
}: {
  form: SheetForm;
  members: readonly RoomMember[];
  expenses: readonly RoomExpense[];
  change: ChangeForm;
  toggle: MoreToggle;
}) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-line bg-page px-4 text-left font-semibold text-accent"
        onClick={onToggle}
      >
        외화 · 인분 · 환불 · 날짜 {open ? '접기' : '더 보기'}
        {open ? (
          <ChevronUp aria-hidden size={20} className="shrink-0" />
        ) : (
          <ChevronDown aria-hidden size={20} className="shrink-0" />
        )}
      </button>
      {open && (
        <ExpenseOptions
          form={form}
          members={members}
          expenses={expenses}
          change={change}
          onEnter={() => focusField(null)}
          round={false}
        />
      )}
    </>
  );
}

/** 공유 방: 고른 지출을 한 건씩 서버에 등록한다. 끊기면 등록한 건은 빠지고 남은 건만 시트에 남는다. */
export function RoomBatchSheet({
  session: { roomId, view, keys, isHost, me, refresh },
  batch,
  onClose,
  onNotice,
}: {
  session: RoomSession;
  batch: AutoBatch;
  onClose: () => void;
  onNotice: (message: string, sticky?: boolean) => void;
}) {
  const members = activeMembers(view.members);
  const today = localDate(new Date());
  const [initial] = useState(() =>
    roomBatchItems(batch, {
      members,
      expenses: view.expenses,
      today,
      payerId: me || hostId(members),
      meId: me,
    }),
  );
  /** 다시 눌러도 같은 요청으로 보내기 위한 ID. */
  const sent = useRef<SentDrafts>(new Map());
  const needsApproval = !isHost && view.room.require_expense_approval;

  return (
    <BatchExpenseSheet
      source={batch.source}
      notes={batch.notes}
      initial={initial}
      people={members.map((member) => ({ id: member.member_id, name: member.name }))}
      existing={view.expenses.length}
      blocked={view.room.is_locked ? '정산이 확정돼 지출을 넣을 수 없어요.' : null}
      hint={
        needsApproval && (
          <p className="rounded-xl bg-page p-3 text-sm font-semibold text-accent">
            이 방은 총무가 승인한 지출만 정산에 넣어요. 등록하면 승인 대기로 올라가요.
          </p>
        )
      }
      amountField={(form, change, enterKeyHint) =>
        form.currency === '' ? (
          <AmountInput
            label="금액"
            field="amount"
            value={form.amount}
            enterKeyHint={enterKeyHint}
            onChange={(amount) => change({ amount, amountFromPayers: false })}
          />
        ) : (
          <ForeignAmount form={form} change={change} onMinus={noop} enterKeyHint={enterKeyHint} />
        )
      }
      pool={(form, change) => poolChoice(view, form, change)}
      more={(form, change, toggle) => (
        <MoreOptions
          form={form}
          members={members}
          expenses={view.expenses}
          change={change}
          toggle={toggle}
        />
      )}
      check={(form) => {
        const built = buildExpenseBody(form, members);
        return built.ok ? null : built;
      }}
      onRegister={async (items, { onSaved, shouldStop }) => {
        const entries = items.flatMap(({ id, form }) => {
          const built = buildExpenseBody(form, members);
          return built.ok ? [{ id, form, body: built.value }] : [];
        });
        const { already, failed } = await sendBatch(api, { roomId, keys }, entries, sent.current, {
          onSaved,
          shouldStop,
        });
        const latest = await refresh();
        const arrived = (id: string): boolean =>
          latest?.expenses.some((item) => item.expense_id === sent.current.get(id)?.expenseId) ===
          true;
        // 응답만 잃었고 서버에는 저장된 건이면 남겨 두지 않는다.
        const lost = failed !== null && arrived(failed.id);
        if (lost) onSaved(failed.id);
        if (failed !== null && !(lost && failed.id === entries.at(-1)?.id)) {
          return { id: lost ? null : failed.id, message: writeMessage(failed.error) };
        }
        if (shouldStop()) return null;
        onNotice(
          [
            `지출 ${entries.length}건을 등록했어요.`,
            needsApproval && '총무가 승인하면 정산에 들어가요.',
            already > 0 && `${already}건은 앞서 저장된 내용 그대로예요. 목록에서 확인해 주세요.`,
          ]
            .filter((text) => text !== false)
            .join(' '),
          already > 0,
        );
        return null;
      }}
      onClose={onClose}
    />
  );
}
