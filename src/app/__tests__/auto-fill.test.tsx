// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AutoFill } from '../pages/room/AutoFill';

afterEach(cleanup);

const open = (voice: boolean) =>
  render(
    <AutoFill
      scan={() => new Promise(() => {})}
      requiresCode={false}
      voice={voice}
      names={['지영']}
      onStart={() => {}}
      onReceipt={() => {}}
      onVoice={() => {}}
      onScanning={() => {}}
      onBatch={() => {}}
    />,
  );

const PRIVACY =
  '사진·음성은 인식을 위해 Google AI로 전송되며, DutchDay에는 저장되지 않아요. 촬영 시 카드번호 등 개인정보는 가려 주세요.';

describe('영수증·말로 적기 버튼', () => {
  it('세 버튼이 같은 줄의 격자에 차례로 놓인다', () => {
    open(true);
    const mic = screen.getByRole('button', { name: '말로 적기' });
    expect(mic.getAttribute('title')).toBe('말로 적기');
    expect(mic.textContent).toBe('');
    const row = mic.parentElement;
    expect(row?.className).toContain('grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px]');
    expect([...(row?.querySelectorAll('button') ?? [])]).toEqual([
      screen.getByRole('button', { name: '영수증 촬영' }),
      screen.getByRole('button', { name: '사진 선택' }),
      mic,
    ]);
  });

  it('AI 전송 안내는 한 문단이다', () => {
    open(true);
    expect(screen.getByText(PRIVACY).tagName).toBe('P');
    expect(screen.getAllByText(/Google AI/)).toHaveLength(1);
  });

  it('말로 적기를 끈 서버에서는 두 칸이다', () => {
    open(false);
    expect(screen.queryByRole('button', { name: '말로 적기' })).toBeNull();
    const row = screen.getByRole('button', { name: '사진 선택' }).parentElement;
    expect(row?.className).toContain('grid-cols-2');
  });
});
