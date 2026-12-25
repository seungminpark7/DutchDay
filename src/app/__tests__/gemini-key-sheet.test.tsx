// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { AutoFill } from '../pages/room/AutoFill';
import { account, geminiKey, ownGeminiKey } from '../services';

/** 진짜 키가 아니다. */
const OWN = `AIza${'-own-test-key'.repeat(2)}`;
const TITLE = '영수증 · 음성 입력 설정';
const CODE_TITLE = '영수증 자동 인식 (시범 기능)';
const SIGN_IN_FIRST = '사용 코드가 없나요? 로그인하고 내 Google API 키 등록하기';
const REGISTER = '사용 코드가 없나요? 내 Google API 키 등록하기';

/** 로그인과 설정 저장만 흉내 낸다. */
let saved: string | null = null;
const cookie = (value: 0 | 1): void => {
  document.cookie = `dutchday_signed_in=${value}; Path=/${value ? '' : '; Max-Age=0'}`;
};
const respond = (url: string, init?: RequestInit): Response => {
  if (url.endsWith('/api/account/login')) {
    cookie(1);
    return Response.json({ username: 'jiyoung' });
  }
  if (url.endsWith('/api/account/logout')) {
    cookie(0);
    return Response.json({ ok: true });
  }
  if (url.endsWith('/api/account/settings')) {
    saved = (JSON.parse(init?.body as string) as { gemini_api_key: string | null }).gemini_api_key;
    return Response.json({ version: Date.now() });
  }
  return Response.json({
    username: 'jiyoung',
    has_recovery_code: true,
    rooms: [],
    unreadable_room_ids: [],
    saved_accounts: { version: 0, accounts: [], unreadable: false },
    people: { version: 0, names: [], groups: [], unreadable: false },
    settings: { version: 1, room_defaults: null, gemini_api_key: saved, unreadable: false },
  });
};

beforeAll(() => {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => Promise.resolve(respond(url, init)));
});
afterAll(() => vi.unstubAllGlobals());
afterEach(async () => {
  cleanup();
  if (account.getSnapshot().username !== null) await account.signOut({ forget: true });
  saved = null;
  // 닫힌 시트의 히스토리 정리(sheet-history 의 타이머)가 jsdom 이 사라지기 전에 끝나게 한다.
  await new Promise((done) => setTimeout(done, 30));
});

const open = () =>
  render(
    <AutoFill
      scan={() => new Promise(() => {})}
      requiresCode={ownGeminiKey() === ''}
      voice
      names={['지영']}
      onStart={vi.fn()}
      onReceipt={() => {}}
      onVoice={() => {}}
      onScanning={() => {}}
      onBatch={() => {}}
    />,
  );
const click = (scope: HTMLElement, name: string | RegExp) =>
  fireEvent.click(within(scope).getByRole('button', { name }));
const gone = (name: string) =>
  waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());

it('로그인하지 않으면 로그인 시트로 안내하고, 로그인하면 키 시트로 이어 등록한다', async () => {
  open();
  click(document.body, '영수증 촬영');
  const code = screen.getByRole('dialog', { name: CODE_TITLE });
  expect(within(code).queryByRole('button', { name: REGISTER })).toBeNull();
  click(code, SIGN_IN_FIRST);

  // 로그인하지 않고 닫으면 사용 코드 시트로 돌아온다. 키 입력 칸은 어디에도 없다.
  const login = screen.getByRole('dialog', { name: '로그인' });
  expect(screen.queryByLabelText('Google API 키')).toBeNull();
  click(login, '닫기');
  await gone('로그인');
  expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
  click(code, SIGN_IN_FIRST);

  const form = screen.getByRole('dialog', { name: '로그인' });
  fireEvent.change(within(form).getByLabelText('아이디'), { target: { value: 'jiyoung' } });
  fireEvent.change(within(form).getByLabelText('비밀번호'), {
    target: { value: 'correct-horse-9' },
  });
  click(form, '로그인하기');
  const sheet = await screen.findByRole('dialog', { name: TITLE });
  await gone('로그인');
  within(code).getByRole('button', { name: REGISTER });

  const input = within(sheet).getByLabelText('Google API 키');
  expect(input.getAttribute('type')).toBe('password');
  fireEvent.change(input, { target: { value: '짧은 키' } });
  click(sheet, '키 저장');
  expect(within(sheet).getByRole('alert').textContent).toContain('형식이 아니에요');
  fireEvent.change(input, { target: { value: ` ${OWN} ` } });
  click(sheet, '키 저장');
  await waitFor(() => within(sheet).getByText('AIza...-key'));
  expect(saved).toBe(OWN);
  expect(sheet.textContent).not.toContain(OWN);
  expect((input as HTMLInputElement).value).toBe('');
  expect(JSON.stringify({ ...window.localStorage })).not.toContain(OWN);
  click(sheet, '닫기');
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
  // 지출 입력에는 관리용 문구를 두지 않는다.
  expect(document.body.textContent).not.toContain('내 API 키로 인식');

  await account.signOut({ forget: false });
  expect([ownGeminiKey(), geminiKey.getSnapshot().value]).toEqual(['', '']);
});

it('무료 발급 안내와 새 탭 링크, 로그인 계정 저장 안내를 보여 준다', async () => {
  await account.signIn('jiyoung', 'correct-horse-9', false);
  open();
  click(document.body, '영수증 촬영');
  click(screen.getByRole('dialog', { name: CODE_TITLE }), REGISTER);
  const dialog = screen.getByRole('dialog', { name: TITLE });
  const guide = within(dialog).getByRole('region', { name: 'API 키 발급 안내' });
  expect(within(guide).getByRole('heading').textContent).toBe(
    '무료로 Google API 키 발급받는 법 (카드 등록 불필요)',
  );
  expect(within(guide).getAllByRole('listitem')).toHaveLength(3);
  const link = within(guide).getByRole('link', { name: 'Google AI Studio 열기' });
  expect(link.getAttribute('href')).toBe('https://aistudio.google.com/apikey');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toContain('noopener');
  expect(dialog.textContent).toContain('계정에 암호화해 저장해요.');
  expect(dialog.textContent).not.toContain('이 기기의 브라우저에 저장');
  // 서버는 요청을 처리할 때 키를 읽으므로 '서버에서도 볼 수 없다'고 쓰지 않는다.
  expect(dialog.textContent).toContain('서버 DB만으로는 키를 볼 수 없어요');
  expect(dialog.textContent).toContain('Google 서비스 개선에 쓰일 수 있으니');
});
