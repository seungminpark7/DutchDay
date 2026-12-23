import { groupByMe } from '../../lib/hero';
import { Won } from './ui';

export interface BalanceRow {
  readonly id: string;
  readonly name: string;
  readonly net: number;
}

export interface TransferRow {
  readonly fromId: string;
  readonly toId: string;
  readonly fromName: string;
  readonly toName: string;
  readonly amountKrw: number;
}

/** 색만으로 구분하지 않도록 "받을 돈"·"보낼 돈"을 함께 적는다. */
function NetAmount({ net }: { net: number }) {
  if (net === 0) return <span className="text-sub">주고받을 돈 없음</span>;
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

export function SettlementSummary({
  balances,
  transfers,
  meId,
}: {
  balances: readonly BalanceRow[];
  transfers: readonly TransferRow[];
  /** 내 것과 친구끼리를 나눠 보인다. */
  meId: string;
}) {
  return (
    <>
      <ul className="flex flex-col gap-2">
        {balances.map((row) => (
          <li key={row.id} className="flex justify-between gap-3">
            <span className="min-w-0">{row.name}</span>
            <NetAmount net={row.net} />
          </li>
        ))}
      </ul>
      <h3 className="border-t border-line pt-3 font-bold">이렇게 보내세요</h3>
      {transfers.length === 0 ? (
        <p className="text-sub">보낼 돈이 없어요.</p>
      ) : (
        groupByMe(transfers, meId, (line) => line).map((group) => (
          <section
            key={group.title}
            aria-label={group.title ?? '송금'}
            className="flex flex-col gap-2"
          >
            {group.title !== null && <h4 className="text-sm font-bold text-sub">{group.title}</h4>}
            <ul className="flex flex-col gap-2">
              {group.lines.map((line) => (
                <li
                  key={`${line.fromId}>${line.toId}`}
                  className="flex justify-between gap-3 rounded-xl bg-page p-3"
                >
                  <span className="min-w-0">
                    {line.fromName} → {line.toName}
                  </span>
                  <span className="font-bold">
                    <Won amount={line.amountKrw} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
