// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AccountSheet } from '../pages/AccountSheet';
import { account } from '../services';

const AVAILABLE = '사용할 수 있는 아이디예요.';
const TAKEN = '이미 사용 중인 아이디예요.';

let requests: { url: string; method: string | undefined; body: unknown }[] = [];
let respond: () => Promise<Response>;

beforeAll(() => {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    requests.push({
      url,
      method: init?.method,
      body: JSON.parse(init?.body as string) as unknown,
    });
    return respond();
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  requests = [];
  respond = () => Promise.resolve(Response.json({ available: true }));
});
afterEach(async () => {
  cleanup();
  // 닫힌 시트가 걸어 둔 history 정리를 window 가 있는 동안 끝낸다.
  await new Promise((done) => setTimeout(done, 0));
});

function open() {
  render(<AccountSheet account={account.getSnapshot()} onClose={() => {}} />);
  const sheet = screen.getByRole('dialog');
  const click = (name: string) => fireEvent.click(within(sheet).getByRole('button', { name }));
  const type = (value: string) =>
    fireEvent.change(within(sheet).getByLabelText('아이디'), { target: { value } });
  const button = () =>
    within(sheet).getByRole('button', { name: '중복 확인' }) as HTMLButtonElement;
  const result = () => within(sheet).getByRole('status').textContent;
  return { sheet, click, type, button, result };
}

it('로그인 탭에는 중복 확인이 없다', () => {
  const { sheet, click } = open();
  const check = () => within(sheet).queryByRole('button', { name: '중복 확인' });
  expect(check()).toBeNull();
  click('새 계정');
  expect(check()).not.toBeNull();
  click('로그인');
  expect(check()).toBeNull();
});

it('형식에 맞을 때만 확인하고, 결과는 아이디를 고치면 지운다', async () => {
  const { click, type, button, result } = open();
  click('새 계정');
  for (const value of ['', 'ab', '1abc', 'a_bc']) {
    type(value);
    expect(button().disabled, value).toBe(true);
  }

  type('JiYoung');
  click('중복 확인');
  await waitFor(() => expect(result()).toBe(AVAILABLE));
  expect(requests).toEqual([
    { url: '/api/account/check-id', method: 'POST', body: { username: 'jiyoung' } },
  ]);
  type('jiyoung1');
  expect(result()).toBe('');

  respond = () => Promise.resolve(Response.json({ available: false }));
  click('중복 확인');
  await waitFor(() => expect(result()).toBe(TAKEN));
  type('jiyoung');
  expect(result()).toBe('');
});

it('한도 초과와 연결 실패는 오류 문구를 보여 준다', async () => {
  const { click, type, result } = open();
  click('새 계정');
  type('jiyoung');
  const limited = '요청이 너무 많아요. 잠시 후 다시 확인해 주세요.';
  respond = () =>
    Promise.resolve(
      Response.json({ error: { code: 'RATE_LIMITED', message: limited } }, { status: 429 }),
    );
  click('중복 확인');
  await waitFor(() => expect(result()).toBe(limited));

  respond = () => Promise.reject(new TypeError('offline'));
  click('중복 확인');
  await waitFor(() => expect(result()).toBe('연결하지 못했어요. 네트워크를 확인해 주세요.'));
});

it('확인하는 사이에 아이디를 고치면 늦게 온 답을 버린다', async () => {
  const { click, type, button, result } = open();
  click('새 계정');
  let answer: (response: Response) => void = () => {};
  respond = () => new Promise((resolve) => (answer = resolve));
  type('jiyoung');
  click('중복 확인');
  expect(button().disabled).toBe(true);
  type('jiyoung2');
  expect(button().disabled).toBe(false);
  answer(Response.json({ available: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(result()).toBe('');
});
