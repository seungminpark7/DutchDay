import { QrCode, SquarePen } from 'lucide-react';
import { Fragment, useState } from 'react';
import { tossUrl } from '../../../lib/banks';
import { localDate } from '../../../lib/format';
import { heroOf } from '../../../lib/hero';
import { isKakaoPayLink } from '../../../lib/kakaopay';
import { canGroupMembers } from '../../../lib/member-rows';
import type { CardMember } from '../../../lib/member-rows';
import { shortPayers } from '../../../lib/payers';
import { expenseShares, settleDraft } from '../../../lib/quick';
import type { QuickDraft, QuickExpense } from '../../../lib/quick';
import { loadRoomDefaults } from '../../../lib/room-defaults';
import { dateLabel } from '../../../lib/room-view';
import type { SavedAccount } from '../../../lib/saved-account';
import type { ShareCardData } from '../../../lib/share-card';
import { buildSummaryText, payerLabel } from '../../../lib/summary';
import { canGroup, orderTransfers, plainEntry, transferRows } from '../../../lib/transfer-rows';
import { GroupSwitch } from '../../components/GroupSwitch';
import { HeroAmount } from '../../components/Hero';
import { MessageSheet } from '../../components/MessageSheet';
import { PayersLine } from '../../components/PayerPicker';
import { SettlementSummary } from '../../components/SettlementSummary';
import { ShareImageButton } from '../../components/ShareImage';
import { Sheet } from '../../components/Sheet';
import { PayQr, qrMethod } from '../../components/PayQr';
import type { QrMethod } from '../../components/PayQr';
import { Button, Card, Chip, Switch, Won } from '../../components/ui';
import { useAccount, useGrouped, usePresets } from '../../hooks';
import { savedAccounts, storage } from '../../services';

export function quickSummary(draft: QuickDraft, title: string) {
  const { rawBalances, rounding, plan } = settleDraft(draft);
  const name = (id: string): string =>
    draft.members.find((member) => member.id === id)?.name ?? '?';
  const payerName = ({ payerId, payers }: QuickExpense): string =>
    shortPayers((payers?.map((payer) => payer.memberId) ?? [payerId]).map(name));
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
  const memberIds = draft.members.map((member) => member.id);
  const transfers = orderTransfers(plan.transfers, memberIds, (line) => line).map((line) => ({
    fromId: line.fromId,
    toId: line.toId,
    fromName: name(line.fromId),
    toName: name(line.toId),
    amountKrw: line.amountKrw,
  }));
  const entries = transfers.map(plainEntry);
  /** 표와 글에 적는 송금. grouped 면 같은 금액을 묶는다. */
  const rows = (grouped: boolean) => transferRows(entries, { memberIds, grouped });
  /** account 는 내 계좌를 넣기로 한 때만 넘긴다. */
  const text = ({
    account = null,
    includeItems = true,
    grouped = true,
  }: { account?: SavedAccount | null; includeItems?: boolean; grouped?: boolean } = {}): string =>
    buildSummaryText({
      title,
      memberCount: draft.members.length,
      expenses: draft.expenses.map((expense) => ({
        label: [expense.roundLabel, expense.title].filter(Boolean).join(' '),
        amountKrw: expense.amountKrw,
        payerName: payerName(expense),
        participantCount: expenseShares(expense).length,
      })),
      transfers: rows(grouped),
      appliedUnit: rounding.appliedUnit,
      includeItems,
      payment:
        account && draft.members[0]
          ? { name: draft.members[0].name, lines: accountLines(account) }
          : null,
    });
  return {
    balances,
    transfers,
    rows,
    groupable: canGroup(entries),
    rounding,
    text,
    name,
    payerName,
  };
}

const accountLines = (account: SavedAccount): string[] => [
  `${account.bank} ${account.accountNo} (예금주 ${account.holder})`,
  ...(isKakaoPayLink(account.kakaopayLink) ? [`카카오페이 ${account.kakaopayLink}`] : []),
];

type QuickSummary = ReturnType<typeof quickSummary>;

const cardMembers = (balances: QuickSummary['balances']): CardMember[] =>
  balances.map((row) => ({ name: row.name, shareKrw: row.share, netKrw: row.net }));

/** 정산표 이미지에 넣을 값. account 는 내 계좌를 넣기로 한 때만 넘긴다. */
export function quickShareCard(
  draft: QuickDraft,
  title: string,
  { balances, transfers, rows, rounding, payerName }: QuickSummary,
  {
    includeItems,
    account,
    today,
    grouped = true,
  }: { includeItems: boolean; account: SavedAccount | null; today: string; grouped?: boolean },
): ShareCardData {
  const me = draft.members[0];
  return {
    title,
    dateLabel: dateLabel(today),
    totalKrw: draft.expenses.reduce((sum, expense) => sum + expense.amountKrw, 0),
    members: cardMembers(balances),
    groupMembers: grouped,
    transfers: rows(grouped),
    accounts:
      account && me && transfers.some((line) => line.toId === me.id)
        ? [{ name: me.name, lines: accountLines(account) }]
        : [],
    items: includeItems
      ? draft.expenses.map((expense) => ({
          label: [expense.roundLabel, expense.title].filter(Boolean).join(' ') || '지출',
          detail: `${payerLabel(payerName(expense), expense.amountKrw)} · ${expenseShares(expense).length}명`,
          amountKrw: expense.amountKrw,
        }))
      : [],
    notes: rounding.appliedUnit > 1 ? [`※ ${rounding.appliedUnit}원 단위로 맞췄어요`] : [],
  };
}

/** 나에게 보낼 사람마다 내 계좌와 그 금액이 담긴 QR 을 보여 준다. */
function ReceiveQr({
  account,
  summary,
  onClose,
}: {
  account: SavedAccount;
  summary: QuickSummary;
  onClose: () => void;
}) {
  const { balances, transfers } = summary;
  const me = balances[0];
  const incoming = transfers.filter((line) => line.toId === me?.id);
  const [chosen, setChosen] = useState(incoming[0]?.fromId);
  const line = incoming.find((item) => item.fromId === chosen) ?? incoming[0];
  const sender = balances.find((row) => row.id === line?.fromId);
  const url = line ? tossUrl(account.bank, account.accountNo, line.amountKrw) : null;
  const [picked, setPicked] = useState<QrMethod | null>(null);
  return (
    <Sheet title="QR 보여주기" onClose={onClose}>
      {incoming.length > 1 && (
        <div role="group" aria-label="보낼 사람" className="flex flex-wrap gap-2">
          {incoming.map((item) => (
            <Chip
              key={item.fromId}
              selected={item.fromId === line?.fromId}
              onClick={() => setChosen(item.fromId)}
            >
              {item.fromName}
            </Chip>
          ))}
        </div>
      )}
      {line && qrMethod(url, account.kakaopayLink, picked) !== null ? (
        <PayQr
          tossLink={url}
          kakaoLink={account.kakaopayLink}
          picked={picked}
          onPick={setPicked}
          amountKrw={line.amountKrw}
        >
          {(shown) => (
            <>
              <p className="font-semibold">
                {line.fromName} → {line.toName}
              </p>
              {shown === 'toss' && (
                <p className="text-sm">
                  {account.bank} · 예금주 {account.holder}
                </p>
              )}
              {sender && (
                <p className="text-sm text-sub">
                  {sender.name}: 낸 돈 <Won amount={sender.paid} /> · 분담{' '}
                  <Won amount={sender.share} />
                </p>
              )}
            </>
          )}
        </PayQr>
      ) : (
        <p role="status">받을 돈이 없어요.</p>
      )}
    </Sheet>
  );
}

export function ResultCard({ draft, title }: { draft: QuickDraft; title: string }) {
  // 계정의 새 방 기본 설정이 늦게 와도 표의 처음 상태에 반영되게 다시 그린다.
  useAccount();
  const summary = quickSummary(draft, title);
  const { balances, transfers, groupable, rounding, text, name } = summary;
  const meId = draft.members[0]?.id ?? '';
  // 빠른 정산에는 계좌를 적는 칸이 없다. 저장해 둔 대표 계좌가 있으면 내가 받을 때 쓴다.
  const account = usePresets(savedAccounts).value[0] ?? null;
  const receiving = transfers.some((line) => line.toId === meId);
  // 처음 상태는 새 방 기본 설정의 '계좌·카카오페이 넣기'를 따른다.
  const [withAccount, setWithAccount] = useState(() => loadRoomDefaults(storage).includePayInfo);
  const [showQr, setShowQr] = useState(false);
  // 방 정산처럼 손대기 전에는 새 방 기본 설정을 따르고, 여기서 바꾼 값은 저장하지 않는다.
  const [chosenItems, setWithItems] = useState<boolean | null>(null);
  const withItems = chosenItems ?? loadRoomDefaults(storage).includeItems;
  const [composing, setComposing] = useState(false);
  const [grouped, setGrouped] = useGrouped();
  // 송금을 묶을 수 없어도 정산표의 '참여자별 분담'은 묶일 수 있다.
  const cardGroupable = groupable || canGroupMembers(cardMembers(balances));
  const usable = account !== null && receiving;
  /** 요약 글과 표에 넣을 계좌. */
  const shared = usable && withAccount ? account : null;
  const canQr =
    usable &&
    qrMethod(tossUrl(account.bank, account.accountNo, 1), account.kakaopayLink, null) !== null;
  const hero = heroOf(
    transfers.map((line) => ({
      fromId: line.fromId,
      toId: line.toId,
      remainingKrw: line.amountKrw,
    })),
    meId,
    balances[0]?.net ?? 0,
  );
  return (
    <Card title="정산 결과">
      <HeroAmount hero={hero} />
      <SettlementSummary balances={balances} transfers={transfers} meId={meId} />
      {canQr && (
        <Button className="flex items-center justify-center gap-2" onClick={() => setShowQr(true)}>
          <QrCode aria-hidden size={16} />
          QR 보여주기
        </Button>
      )}
      {showQr && canQr && (
        <ReceiveQr account={account} summary={summary} onClose={() => setShowQr(false)} />
      )}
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
              {expense.payers && (
                <>
                  <PayersLine
                    all
                    payers={expense.payers.map((payer) => ({
                      name: name(payer.memberId),
                      amountKrw: payer.amountKrw,
                    }))}
                  />
                  <br />
                  분담:{' '}
                </>
              )}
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
          균등 분할에서 남는 1원은 정해진 순서의 사람이 더 내요.
          {/* 고른 단위가 아니라 실제로 맞춘 단위로 본다. 1원 단위로 되돌렸으면 차액이 없다. */}
          {rounding.appliedUnit > 1 && ' 끝자리 맞춤 차액은 총무가 맡아요.'}
        </p>
      </details>
      {usable && (
        <Switch
          label="내 계좌번호 넣기"
          description="단톡방 메시지와 표(이미지)에 함께 넣어요."
          checked={withAccount}
          onChange={setWithAccount}
        />
      )}
      <Switch
        label="지출 항목 넣기"
        description="단톡방 글과 표(이미지)에 지출 목록을 함께 적어요."
        checked={withItems}
        onChange={setWithItems}
      />
      {cardGroupable && <GroupSwitch checked={grouped} onChange={setGrouped} />}
      <Button className="flex items-center justify-center gap-2" onClick={() => setComposing(true)}>
        <SquarePen aria-hidden size={16} />
        단톡방 메시지 만들기
      </Button>
      {composing && (
        <MessageSheet
          title="단톡방 메시지"
          text={text({ account: shared, includeItems: withItems, grouped })}
          onClose={() => setComposing(false)}
        />
      )}
      <ShareImageButton
        accounts={usable && withAccount}
        build={() =>
          quickShareCard(draft, title, summary, {
            includeItems: withItems,
            account: shared,
            today: localDate(new Date()),
            grouped,
          })
        }
      />
    </Card>
  );
}
