import { isSubmitEnter } from '../../lib/ime';
import { Button, ErrorText, TextInput } from './ui';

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
  const add = (): void => {
    if (value.trim() !== '') onAdd();
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-2">
        <TextInput
          label={label}
          placeholder={placeholder}
          value={value}
          enterKeyHint="done"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (isSubmitEnter(event.nativeEvent)) add();
          }}
        />
        <Button onClick={add}>추가</Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
