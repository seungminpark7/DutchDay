// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PayerFields } from '../../lib/payers';
import { PayerPicker, PayersLine } from '../components/PayerPicker';

afterEach(cleanup);

const PEOPLE = ['지영', '민수', '수진'].map((name, index) => ({ id: 'abc'[index] ?? '', name }));
const START: PayerFields = { amount: '', payerId: 'a', payers: null, amountFromPayers: false };

let current = START;
function Host({ amount = '', blocked = null }: { amount?: string; blocked?: string | null }) {
  const [form, setForm] = useState<PayerFields>({ ...START, amount });
  useEffect(() => {
    current = form;
  }, [form]);
  return (
    <PayerPicker
      form={form}
      people={PEOPLE}
      payerId={form.payerId}
      blocked={blocked}
      onSingle={(payerId) => setForm({ ...form, payerId, payers: null })}
      onChange={(patch) => setForm({ ...form, ...patch })}
      onEnter={() => {}}
    />
  );
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const status = () => screen.getByRole('status', { name: '결제 금액 확인' }).textContent;

describe('결제한 사람 고르기', () => {
  it('남은 금액과 초과 금액을 보여 주고, 나머지를 마지막 칸에 채운다', () => {
    render(<Host amount="120,000" />);
    click('민수');
    expect(current).toMatchObject({ payerId: 'b', payers: null });
    click('나눠 결제');
    click('지영');
    fill('민수 결제 금액', '70000');
    expect(status()).toBe('남은 금액 50,000원');
    click('나머지 채우기');
    expect(status()).toBe('금액이 딱 맞아요.');
    expect(current.payers).toEqual([
      { id: 'b', amount: '70,000' },
      { id: 'a', amount: '50,000' },
    ]);
    fill('지영 결제 금액', '60000');
    expect(status()).toBe('초과 금액 10,000원');
    // 대표 결제자를 빼면 다음 사람이 대표가 되고, 끄면 그 사람이 혼자 낸 것이 된다.
    click('민수');
    click('나눠 결제');
    expect(current).toMatchObject({ payerId: 'a', payers: null, amount: '120,000' });
  });

  it('총액이 비어 있으면 합계를 총액에 넣는다', () => {
    render(<Host />);
    click('나눠 결제');
    click('민수');
    fill('지영 결제 금액', '70000');
    fill('민수 결제 금액', '50000');
    expect(current.amount).toBe('120,000');
    expect(status()).toBe('합계 120,000원을 총 금액에 넣었어요.');
    expect(screen.queryByRole('button', { name: '나머지 채우기' })).toBeNull();
  });

  it('이름만 보이는 이름표를 붙이고, 채울 것이 있을 때만 나머지 채우기를 낸다', () => {
    render(<Host amount="120,000" />);
    const fillButton = () => screen.queryByRole('button', { name: '나머지 채우기' });
    click('나눠 결제');
    expect(screen.getByText('결제한 사람 1명')).toBeTruthy();
    expect(screen.getByText('함께 낸 사람을 모두 골라 주세요')).toBeTruthy();
    // 혼자면 채우지 않는다.
    expect(fillButton()).toBeNull();
    click('민수');
    const input = screen.getByRole('textbox', { name: '지영 결제 금액' });
    expect(input.closest('label')?.firstChild?.textContent).toBe('지영');
    expect(fillButton()).not.toBeNull();
    click('나머지 채우기');
    expect(fillButton()).toBeNull();
    // 마지막 칸을 줄여도 맞출 수 없는 초과에는 내지 않는다.
    fill('지영 결제 금액', '130000');
    expect(status()).toBe('초과 금액 130,000원');
    expect(fillButton()).toBeNull();
  });

  it('나눠 결제할 수 없으면 버튼을 끄고 이유를 한 줄로 적는다', () => {
    render(<Host blocked="외화 지출은 나눠 결제할 수 없어요." />);
    expect(button('나눠 결제').disabled).toBe(true);
    expect(screen.getByText('외화 지출은 나눠 결제할 수 없어요.')).toBeTruthy();
  });
});

it('목록에는 두 명까지 금액을 적고, 더 많으면 줄이며, 산출 근거에는 모두 적는다', () => {
  const payers = PEOPLE.map(({ name }) => ({ name, amountKrw: 1000 }));
  const text = (element: React.ReactElement) => render(element).container.textContent;
  expect(text(<PayersLine payers={payers.slice(0, 2)} />)).toBe('지영 1,000원 · 민수 1,000원 결제');
  expect(text(<PayersLine payers={payers} />)).toBe('지영 외 2명 나눠 결제');
  expect(text(<PayersLine payers={payers} all />)).toBe(
    '지영 1,000원 · 민수 1,000원 · 수진 1,000원 결제',
  );
});
