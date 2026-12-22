import { Won } from './ui';

export interface BalanceRow {
  readonly id: string;
  readonly name: string;
  readonly net: number;
}

export interface TransferRow {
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
}: {
  balances: readonly BalanceRow[];
  transfers: readonly TransferRow[];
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
        <ul className="flex flex-col gap-2">
          {transfers.map((line) => (
            <li
              key={`${line.fromName}>${line.toName}`}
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
      )}
    </>
  );
}
