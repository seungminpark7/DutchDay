import { Fragment } from 'react';
import { expenseShares, settleDraft } from '../../../lib/quick';
import type { QuickDraft } from '../../../lib/quick';
import { buildSummaryText } from '../../../lib/summary';
import { CopyButton } from '../../components/CopyButton';
import { SettlementSummary } from '../../components/SettlementSummary';
import { Card, Won } from '../../components/ui';

export function quickSummary(draft: QuickDraft, title: string) {
  const { rawBalances, rounding, plan } = settleDraft(draft);
  const name = (id: string): string =>
    draft.members.find((member) => member.id === id)?.name ?? '?';
  const nets = new Map(rounding.balances.map((balance) => [balance.memberId, balance.net]));
  // 엔진 출력은 ID 순이므로 입력한 순서로 다시 늘어놓는다.
  const balances = draft.members.map((member) => {
    const raw = rawBalances.find((balance) => balance.memberId === member.id);
    return {
      id: member.id,
      name: member.name,
      paid: raw?.paid ?? 0,
      share: raw?.share ?? 0,
      raw: raw?.net ?? 0,
      net: nets.get(member.id) ?? 0,
    };
  });
  const transfers = plan.transfers.map((line) => ({
    fromName: name(line.fromId),
    toName: name(line.toId),
    amountKrw: line.amountKrw,
  }));
  const text = buildSummaryText({
    title,
    memberCount: draft.members.length,
    expenses: draft.expenses.map((expense) => ({
      label: [expense.roundLabel, expense.title].filter(Boolean).join(' '),
      amountKrw: expense.amountKrw,
      payerName: name(expense.payerId),
      participantCount: expenseShares(expense).length,
    })),
    transfers,
    appliedUnit: rounding.appliedUnit,
  });
  return { balances, transfers, rounding, text, name };
}

export function ResultCard({ draft, title }: { draft: QuickDraft; title: string }) {
  const { balances, transfers, rounding, text, name } = quickSummary(draft, title);
  return (
    <Card title="정산 결과">
      <SettlementSummary balances={balances} transfers={transfers} />
      {rounding.fallbackApplied && (
        <p className="text-sm text-sub">
          맞춰서 계산하면 총무가 받을 돈과 보낼 돈이 뒤바뀌어 1원 단위로 계산했어요.
        </p>
      )}
      <details className="border-t border-line">
        <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-accent">
          산출 근거 보기
        </summary>
        <ul className="flex flex-col gap-2 pb-3 text-sm">
          {balances.map((row) => (
            <li key={row.id}>
              <span className="font-semibold">{row.name}</span>: 낸 돈 <Won amount={row.paid} /> −
              쓴 돈 <Won amount={row.share} /> = <Won amount={row.raw} />
              {row.net !== row.raw && (
                <>
                  {' '}
                  → {rounding.appliedUnit}원 단위 <Won amount={row.net} />
                </>
              )}
            </li>
          ))}
        </ul>
        <ul className="flex flex-col gap-2 text-sm text-sub">
          {draft.expenses.map((expense) => (
            <li key={expense.id}>
              <span className="font-semibold">
                {[expense.roundLabel, expense.title].filter(Boolean).join(' ')}{' '}
                <Won amount={expense.amountKrw} />
              </span>
              <br />
              {expenseShares(expense).map((share, index) => (
                <Fragment key={share.memberId}>
                  {index > 0 && ', '}
                  {name(share.memberId)} <Won amount={share.amountKrw} />
                </Fragment>
              ))}
            </li>
          ))}
        </ul>
        <p className="pt-2 text-sm text-sub">
          균등 분할에서 남는 1원은 정해진 순서의 사람이 더 내요. 반올림 잔액은 총무가 맡아요.
        </p>
      </details>
      <CopyButton label="카톡 정산 요약 복사" text={text} />
    </Card>
  );
}
