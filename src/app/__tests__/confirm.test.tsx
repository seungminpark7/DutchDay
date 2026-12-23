// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmButton } from '../components/Confirm';
import { PasswordInput } from '../components/PasswordInput';

afterEach(cleanup);

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('ConfirmButton', () => {
  const setUp = () => {
    const onConfirm = vi.fn();
    const onOuterEscape = vi.fn();
    render(
      <div onKeyDown={onOuterEscape}>
        <ConfirmButton question="지울까요?" confirmLabel="지우기" onConfirm={onConfirm}>
          삭제
        </ConfirmButton>
      </div>,
    );
    return { onConfirm, onOuterEscape };
  };

  it('한 번 더 물은 뒤에만 실행하고, 물음으로 초점을 옮긴다', () => {
    const { onConfirm } = setUp();
    press('삭제');
    expect(onConfirm).not.toHaveBeenCalled();
    const panel = screen.getByRole('alertdialog');
    expect(panel.textContent).toContain('지울까요?');
    expect(document.activeElement).toBe(panel);
    press('지우기');
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('취소와 Esc 는 물음만 닫고 버튼으로 초점을 돌려준다', () => {
    const { onConfirm, onOuterEscape } = setUp();
    press('삭제');
    press('취소');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '삭제' }));
    press('삭제');
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onOuterEscape).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('PasswordInput', () => {
  it('보기를 누르면 보이고, 보내면 다시 가린다', () => {
    render(
      <form onSubmit={(event) => event.preventDefault()}>
        <PasswordInput label="비밀번호" />
        <button type="submit">보내기</button>
      </form>,
    );
    const input = screen.getByLabelText<HTMLInputElement>('비밀번호');
    expect(input.type).toBe('password');
    press('비밀번호 보기');
    expect(input.type).toBe('text');
    press('보내기');
    expect(input.type).toBe('password');
    expect(screen.getByRole('button', { name: '비밀번호 보기' })).toBeTruthy();
  });
});
