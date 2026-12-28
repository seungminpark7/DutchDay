// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Toast, TOAST_ACTION_MS, TOAST_MS } from '../components/Toast';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pass = (ms: number): void => act(() => void vi.advanceTimersByTime(ms));

it('성공 안내는 3~4초 뒤 스스로 닫히고, 화면이 다시 그려져도 시간을 처음부터 세지 않는다', () => {
  expect(TOAST_MS).toBeGreaterThanOrEqual(3000);
  expect(TOAST_MS).toBeLessThanOrEqual(4000);
  const onClose = vi.fn();
  const notice = { message: '기록했어요.' };
  const { rerender } = render(<Toast notice={notice} onClose={() => onClose()} />);
  expect(screen.getByRole('status').textContent).toBe('기록했어요.');
  pass(TOAST_MS - 1);
  rerender(<Toast notice={notice} onClose={() => onClose()} />);
  expect(onClose).not.toHaveBeenCalled();
  pass(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('같은 문구라도 새 안내면 다시 센다', () => {
  const onClose = vi.fn();
  const { rerender } = render(<Toast notice={{ message: '기록했어요.' }} onClose={onClose} />);
  pass(TOAST_MS - 100);
  rerender(<Toast notice={{ message: '기록했어요.' }} onClose={onClose} />);
  pass(200);
  expect(onClose).not.toHaveBeenCalled();
});

it('확인이 필요한 안내는 남고, 닫기 버튼으로 닫는다', () => {
  const onClose = vi.fn();
  render(<Toast notice={{ message: '이미 저장된 지출이에요.', sticky: true }} onClose={onClose} />);
  pass(TOAST_MS * 10);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '안내 닫기' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('할 일이 있는 안내는 더 오래 남고, 누르면 닫은 뒤에 한 번 실행한다', () => {
  const calls: string[] = [];
  const action = { label: '되돌리기', run: () => calls.push('run') };
  const props = { notice: { message: '지웠어요.', action }, onClose: () => calls.push('close') };
  render(<Toast {...props} />);
  pass(TOAST_ACTION_MS - 1);
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
  expect(calls).toEqual(['close', 'run']);
});
