import { useRef, useState } from 'react';
import { isSubmitEnter } from '../../lib/ime';
import { Button, ErrorText, TextInput } from './ui';

/** 쉼표로 여러 명을 넣는 칸도 있어, 쉼표만 있으면 빈 칸으로 본다. */
const isBlank = (value: string): boolean => /^[\s,，、]*$/.test(value);

/** 닉네임 한 칸 + 추가 버튼. 조합 중인 한글의 Enter 로는 등록하지 않는다. */
export function NameAdder({
  label,
  placeholder,
  value,
  error,
  onChange,
  onAdd,
}: {
  label: string;
  placeholder: string;
  value: string;
  error: string | null;
  onChange: (value: string) => void;
  onAdd: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  /** 비운 채로 추가를 눌렀다. 적기 시작하면 안내를 지운다. */
  const [asked, setAsked] = useState(false);
  const missing = asked && isBlank(value);
  const add = (): void => {
    setAsked(isBlank(value));
    if (!isBlank(value)) return onAdd();
    input.current?.focus();
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-2">
        <TextInput
          ref={input}
          label={label}
          aria-invalid={missing || undefined}
          placeholder={placeholder}
          value={value}
          enterKeyHint="done"
          onChange={(event) => {
            setAsked(false);
            onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (isSubmitEnter(event.nativeEvent)) add();
          }}
        />
        <Button onClick={add}>추가</Button>
      </div>
      <ErrorText>{missing ? '닉네임을 입력해 주세요.' : error}</ErrorText>
    </div>
  );
}
