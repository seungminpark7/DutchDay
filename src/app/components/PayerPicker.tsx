import { Fragment } from 'react';
import { formatDigits, parseAmount } from '../../lib/amount';
import { payersTotal, restForLast, shortPayers, withPayers } from '../../lib/payers';
import type { NamedPayer, PayerFields } from '../../lib/payers';
import { AmountInput } from './AmountInput';
import { ChipRow, MANY_PEOPLE } from './ChipRow';
import { Button, Chip, PRESS, Won } from './ui';

/** 모아둔 회비가 있는 방의 '회비' 칩. */
export interface PoolChoice {
  readonly selected: boolean;
  readonly note: string;
  readonly onSelect: () => void;
}

/** 결제한 사람 한 명을 고르거나, '분할 결제'로 여러 명과 각자 낸 금액을 적는다. */
export function PayerPicker({
  form,
  people,
  payerId,
  refund = false,
  blocked = null,
  pool,
  onSingle,
  onChange,
  onEnter,
}: {
  form: PayerFields;
  people: readonly { readonly id: string; readonly name: string }[];
  /** 한 명이 낼 때 골라 둔 사람. */
  payerId: string;
  refund?: boolean;
  /** 분할 결제할 수 없는 이유. 있으면 전환 버튼을 끄고 한 줄로 알린다. */
  blocked?: string | null;
  /** 모아둔 회비가 있는 방에서만 넘긴다. 고르면 사람 대신 '회비' 칩 하나만 선택 표시한다. */
  pool?: PoolChoice | undefined;
  onSingle: (payerId: string) => void;
  onChange: (patch: Partial<PayerFields>) => void;
  onEnter: () => void;
}) {
  const label = refund ? '환불받은 사람' : '결제한 사람';
  const payers = blocked === null ? form.payers : null;
  const total = parseAmount(form.amount) ?? 0;
  const rest = total - payersTotal(payers ?? []);
  /** 총액을 직접 적었는데 결제 금액의 합과 다르다. */
  const mismatch = total > 0 && !form.amountFromPayers && rest !== 0;
  const last = restForLast(total, payers ?? []);
  const lastId = (payers?.length ?? 0) > 1 ? payers?.at(-1)?.id : undefined;
  /** '나머지 채우기'가 마지막 칸에 넣을 값. 바꿀 것이 없으면 버튼을 내지 않는다. */
  const fill =
    mismatch && last !== null && lastId !== undefined ? { id: lastId, amount: last } : null;

  const toggle = (): void =>
    payers === null
      ? onChange(withPayers(form, [{ id: payerId, amount: '' }]))
      : onChange({ payers: null, amountFromPayers: false });

  const pick = (id: string): void => {
    if (payers === null) return onSingle(id);
    const kept = payers.filter((payer) => payer.id !== id);
    onChange(
      withPayers(form, kept.length < payers.length ? kept : [...payers, { id, amount: '' }]),
    );
  };

  const write = (id: string, amount: string): void =>
    onChange(
      withPayers(
        form,
        (payers ?? []).map((payer) => (payer.id === id ? { id, amount } : payer)),
      ),
    );

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-semibold text-sub">
          {label}
          {payers !== null && ` ${payers.length}명`}
        </span>
        {/* 누르는 영역은 44px, 보이는 알약은 한 줄 이름표에 맞춰 얇게 그린다. */}
        <button
          type="button"
          aria-pressed={payers !== null}
          disabled={blocked !== null}
          className={`flex min-h-11 min-w-11 shrink-0 items-center whitespace-nowrap disabled:opacity-50 ${PRESS}`}
          onClick={toggle}
        >
          <span
            className={`rounded-full border px-3 py-1 text-sm font-semibold ${
              payers === null
                ? 'border-line bg-card text-accent'
                : 'border-accent bg-accent text-white'
            }`}
          >
            {refund ? '나눠 받기' : '분할 결제'}
          </span>
        </button>
      </div>
      {payers !== null && <p className="text-sm text-sub">함께 낸 사람을 모두 골라 주세요</p>}
      {blocked !== null && <p className="text-sm text-sub">{blocked}</p>}
      <ChipRow
        scroll={people.length >= MANY_PEOPLE}
        reveal={payers === null ? (pool?.selected ? 'pool' : payerId) : undefined}
      >
        {people.map(({ id, name }) => (
          <Chip
            key={id}
            selected={
              !pool?.selected &&
              (payers === null ? id === payerId : payers.some((payer) => payer.id === id))
            }
            onClick={() => pick(id)}
          >
            {name}
          </Chip>
        ))}
        {pool && (
          <Chip selected={pool.selected} onClick={pool.onSelect}>
            회비
          </Chip>
        )}
      </ChipRow>
      {pool?.selected && (
        <p role="status" className="text-sm font-semibold text-accent">
          {pool.note}
        </p>
      )}
      {payers !== null && payers.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          {payers.map(({ id, amount }) => {
            const name = people.find((person) => person.id === id)?.name ?? '?';
            return (
              <div key={id} className="flex">
                <AmountInput
                  label={name}
                  ariaLabel={`${name}${refund ? ' 환불받은 금액' : ' 결제 금액'}`}
                  value={amount}
                  onChange={(value) => write(id, value)}
                  onEnter={onEnter}
                />
              </div>
            );
          })}
          {/* 버튼이 없을 때도 높이를 두어, 숫자를 적는 동안 아래가 밀리지 않게 한다. */}
          <div className="flex min-h-11 items-center justify-between gap-2">
            <p
              role="status"
              aria-label="결제 금액 확인"
              className={`min-w-0 text-sm ${mismatch ? 'font-semibold text-send' : 'text-sub'}`}
            >
              {total === 0 ? (
                '총 금액을 비워 두면 적은 금액의 합으로 채워요.'
              ) : form.amountFromPayers ? (
                <>
                  합계 <Won amount={total} />을 총 금액에 넣었어요.
                </>
              ) : rest === 0 ? (
                '금액이 딱 맞아요.'
              ) : (
                <>
                  {rest > 0 ? '남은 금액' : '초과 금액'} <Won amount={Math.abs(rest)} />
                </>
              )}
            </p>
            {fill && (
              <Button
                className="shrink-0 px-3! text-sm whitespace-nowrap"
                onClick={() => write(fill.id, formatDigits(String(fill.amount)))}
              >
                나머지 채우기
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 여러 명이 낸 지출의 결제자. 두 명까지는 금액도 적고, 더 많으면 목록에서는 '지영 외 2명 분할 결제'로 줄인다.
 * all 이면 몇 명이든 모두 적는다.
 */
export function PayersLine({
  payers,
  refund = false,
  all = false,
}: {
  payers: readonly NamedPayer[];
  refund?: boolean;
  all?: boolean;
}) {
  const verb = refund ? '환불받음' : '결제';
  if (!all && payers.length > 2) {
    return `${shortPayers(payers.map((payer) => payer.name))} ${refund ? '나눠' : '분할'} ${verb}`;
  }
  return (
    <>
      {payers.map(({ name, amountKrw }, index) => (
        <Fragment key={index}>
          {index > 0 && ' · '}
          {name} <Won amount={amountKrw} />
        </Fragment>
      ))}{' '}
      {verb}
    </>
  );
}
