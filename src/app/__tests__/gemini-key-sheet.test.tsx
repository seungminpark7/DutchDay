// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AutoFill } from '../pages/room/AutoFill';
import { geminiKey } from '../services';

/** 진짜 키가 아니다. */
const OWN = `AIza${'-own-test-key'.repeat(2)}`;
const TITLE = 'AI 인식 · 내 API 키';

afterEach(async () => {
  cleanup();
  await geminiKey.change(() => '');
});

const open = () =>
  render(
    <AutoFill
      scan={() => new Promise(() => {})}
      requiresCode={geminiKey.getSnapshot().value === ''}
      voice
      names={['지영']}
      onStart={vi.fn()}
      onReceipt={() => {}}
      onVoice={() => {}}
    />,
  );
const click = (scope: HTMLElement, name: string | RegExp) =>
  fireEvent.click(within(scope).getByRole('button', { name }));

it('사용 코드 시트의 버튼으로 키를 등록하고 닫으면 두 시트가 닫힌다. 관리에서 지운다', async () => {
  open();
  click(document.body, '영수증 촬영');
  const code = screen.getByRole('dialog', { name: '영수증 자동 인식 (시범 기능)' });
  expect(within(code).getAllByRole('textbox')).toHaveLength(1);
  expect(within(code).queryByText(/발급/)).toBeNull();
  click(code, '사용 코드가 없나요? 내 Gemini API 키 등록하기');

  // 등록하지 않고 닫으면 사용 코드 시트로 돌아온다.
  click(screen.getByRole('dialog', { name: TITLE }), '닫기');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull());
  click(code, '사용 코드가 없나요? 내 Gemini API 키 등록하기');

  const sheet = screen.getByRole('dialog', { name: TITLE });
  const input = within(sheet).getByLabelText('Gemini API 키');
  expect(input.getAttribute('type')).toBe('password');
  fireEvent.change(input, { target: { value: '짧은 키' } });
  click(sheet, '키 저장');
  expect(within(sheet).getByRole('alert').textContent).toContain('형식이 아니에요');
  fireEvent.change(input, { target: { value: ` ${OWN} ` } });
  click(sheet, '키 저장');
  await waitFor(() => within(sheet).getByText('AIza...-key'));
  expect(sheet.textContent).not.toContain(OWN);
  expect((input as HTMLInputElement).value).toBe('');
  click(sheet, '닫기');
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));

  click(document.body, '내 API 키로 인식하고 있어요 · 관리');
  const manage = screen.getByRole('dialog', { name: TITLE });
  click(manage, '키 삭제');
  click(within(manage).getByRole('alertdialog'), '삭제');
  await waitFor(() => expect(geminiKey.getSnapshot().value).toBe(''));
  expect(window.localStorage.getItem('dutchday:gemini-key:v1')).toBeNull();
});

it('무료 발급 안내와 새 탭 링크, 보안 안내를 보여 준다', async () => {
  await geminiKey.change(() => OWN);
  open();
  click(document.body, /관리$/);
  const guide = screen.getByRole('region', { name: 'API 키 발급 안내' });
  expect(within(guide).getByRole('heading').textContent).toBe(
    '무료로 Gemini API 키 발급받는 법 (카드 등록 불필요)',
  );
  expect(within(guide).getAllByRole('listitem')).toHaveLength(3);
  const link = within(guide).getByRole('link', { name: 'Google AI Studio 열기' });
  expect(link.getAttribute('href')).toBe('https://aistudio.google.com/apikey');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toContain('noopener');
  // 서버는 요청을 처리할 때 키를 읽으므로 볼 수 없다고 쓰지 않는다.
  const dialog = screen.getByRole('dialog', { name: TITLE });
  expect(dialog.textContent).toContain('서버 DB만으로는 볼 수 없어요');
  expect(dialog.textContent).toContain('Google 서비스 개선에 쓰일 수 있으니');
});
