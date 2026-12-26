// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
const TIP =
  '영수증 사진이나 카드·은행 결제내역 캡처를 올리면 자동으로 나눠서 읽어요. 사진은 5장까지 한 번에 고를 수 있고, 영수증은 겹치지 않게 2~3장을 나란히 찍어도 돼요. 모임 외 항목은 확인 화면에서 뺄 수 있어요.';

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

  it('말로 적기를 끈 서버에서는 두 칸이다', () => {
    open(false);
    expect(screen.queryByRole('button', { name: '말로 적기' })).toBeNull();
    const row = screen.getByRole('button', { name: '사진 선택' }).parentElement;
    expect(row?.className).toContain('grid-cols-2');
  });
});

const toggle = () => screen.getByRole('button', { name: /결제내역 캡처.*(안내|접기)$/ });
const panel = () => document.getElementById(toggle().getAttribute('aria-controls') ?? '');

describe('입력 안내 접기', () => {
  it('처음에는 요약 한 줄만 보이고 상세 안내는 숨긴다', () => {
    open(true);
    expect(toggle().textContent).toBe('사진 최대 5장·결제내역 캡처·음성 지원안내');
    expect(toggle().getAttribute('type')).toBe('button');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(panel()?.hidden).toBe(true);
    expect(panel()?.contains(screen.getByText(PRIVACY))).toBe(true);
    expect(panel()?.contains(screen.getByText(TIP))).toBe(true);
  });

  it('누르면 안내 두 문단을 펼치고 다시 누르면 접는다', () => {
    open(true);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().textContent).toContain('접기');
    expect(panel()?.hidden).toBe(false);
    expect([...(panel()?.children ?? [])].map(({ tagName }) => tagName)).toEqual(['P', 'P']);
    expect(screen.getByText(PRIVACY).tagName).toBe('P');
    expect(screen.getAllByText(/Google AI/)).toHaveLength(1);

    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(panel()?.hidden).toBe(true);
  });

  it('말로 적기를 끈 서버의 요약에는 음성이 없다', () => {
    open(false);
    expect(toggle().textContent).toBe('사진 최대 5장·결제내역 캡처 지원안내');
  });
});
