import { expect } from 'vitest';
import { CalcError } from '../index';
import type { CalcErrorCode, Member, NetBalance, PlannedTransfer } from '../index';

/** 첫 번째 ID 가 방장인 멤버 목록. */
export function membersOf(...ids: string[]): Member[] {
  return ids.map((memberId, index) => ({ memberId, isHost: index === 0 }));
}

export function toRecord(balances: readonly NetBalance[]): Record<string, number> {
  return Object.fromEntries(balances.map(({ memberId, net }) => [memberId, net]));
}

export function toBalances(record: Record<string, number>): NetBalance[] {
  return Object.entries(record).map(([memberId, net]) => ({ memberId, net }));
}

/** 'A>B 100' 형태로 바꿔 골든 값을 읽기 쉽게 한다. */
export function toLines(transfers: readonly PlannedTransfer[]): string[] {
  return transfers.map(({ fromId, toId, amountKrw }) => `${fromId}>${toId} ${amountKrw}`);
}

/** 송금을 모두 실행한 뒤의 잔액. */
export function settle(
  balances: readonly NetBalance[],
  transfers: readonly PlannedTransfer[],
): number[] {
  const remaining = new Map(balances.map(({ memberId, net }) => [memberId, net]));
  for (const { fromId, toId, amountKrw } of transfers) {
    remaining.set(fromId, (remaining.get(fromId) ?? NaN) + amountKrw);
    remaining.set(toId, (remaining.get(toId) ?? NaN) - amountKrw);
  }
  return [...remaining.values()];
}

export function expectCode(run: () => unknown, code: CalcErrorCode): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(CalcError);
  expect((caught as CalcError).code).toBe(code);
}
