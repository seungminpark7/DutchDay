// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmountInput } from '../components/AmountInput';
import { NameAdder } from '../components/NameAdder';

afterEach(cleanup);

function Amount({ onEnter }: { onEnter?: () => void }) {
  const [value, setValue] = useState('');
  return (
    <AmountInput label="금액" value={value} onChange={setValue} {...(onEnter && { onEnter })} />
  );
}

/** 브라우저처럼 값과 커서를 바꾼 뒤 input 이벤트를 낸다. */
function type(input: HTMLInputElement, value: string, caret = value.length) {
  fireEvent.input(input, { target: { value, selectionStart: caret, selectionEnd: caret } });
}

describe('AmountInput', () => {
  it('숫자 키패드를 쓰고, 콤마를 넣은 뒤에도 커서 위치를 지킨다', () => {
    render(<Amount />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: /금액/ });
    expect(input.inputMode).toBe('numeric');
    type(input, '1000');
    expect(input.value).toBe('1,000');
    expect(input.selectionStart).toBe(5);
    // "1|,000" 자리에 9 를 끼워 넣는다.
    type(input, '19,000', 2);
    expect(input.value).toBe('19,000');
    expect(input.selectionStart).toBe(2);
  });

  it('받지 않는 입력은 이전 값을 남긴다', () => {
    render(<Amount />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: /금액/ });
    type(input, '5000');
    type(input, '000-000000-000');
    expect(input.value).toBe('5,000');
  });

  it("'-' 를 적으면 값은 그대로 두고 알린다. 계좌번호 붙여넣기는 알리지 않는다", () => {
    const onMinus = vi.fn();
    render(<AmountInput label="금액" value="5,000" onChange={() => {}} onMinus={onMinus} />);
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: /금액/ });
    type(input, '000-0000-0000-00');
    expect(onMinus).not.toHaveBeenCalled();
    type(input, '-5,000');
    expect(onMinus).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('5,000');
  });

  it('조합 중 Enter 는 제출하지 않는다', () => {
    const onEnter = vi.fn();
    render(<Amount onEnter={onEnter} />);
    const input = screen.getByRole('textbox', { name: /금액/ });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onEnter).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onEnter).toHaveBeenCalledTimes(1);
  });
});

describe('NameAdder', () => {
  it('한글 조합 중 Enter 로 중복 등록하지 않는다', () => {
    const onAdd = vi.fn();
    render(
      <NameAdder
        label="닉네임"
        placeholder=""
        value="지영"
        error={null}
        onChange={() => {}}
        onAdd={onAdd}
      />,
    );
    const input = screen.getByRole('textbox', { name: '닉네임' });
    // 한글 IME 는 조합 확정 Enter 뒤에 일반 Enter 를 한 번 더 보낼 수 있다.
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 });
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });
});
