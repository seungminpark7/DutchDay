/** 함께한 사람 한 명. 이름을 누르면 그 자리에서 고치고, 오른쪽 X 로 뺀다. */
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import { isSubmitEnter } from '../../../lib/ime';
import { NAME_MAX } from '../../../lib/text';
import { PRESS } from '../../components/ui';

export function FriendChip({
  name,
  onRename,
  onCancel,
  onRemove,
}: {
  name: string;
  /** 받아들이지 못하면 false. 이유는 부르는 쪽이 보여 준다. */
  onRename: (next: string) => boolean;
  onCancel: () => void;
  onRemove: () => void;
}) {
  /** 고치는 중인 값. null 이면 이름을 보여 준다. */
  const [value, setValue] = useState<string | null>(null);
  /** Enter·Esc 로 끝낸 뒤 입력 칸이 사라지며 오는 blur 는 무시한다. */
  const editing = useRef(false);
  /** 키보드로 끝냈으면 이름 버튼으로 돌아간다. 다른 곳을 눌러 끝냈으면 초점을 가져오지 않는다. */
  const refocus = useRef(false);

  const close = (): void => {
    editing.current = false;
    setValue(null);
  };
  /** 그대로면 고치지 않는다. */
  const commit = (next: string): boolean => next.trim() === name || onRename(next);

  return (
    <li className="flex max-w-full items-center rounded-xl border border-line bg-card">
      {value === null ? (
        <button
          type="button"
          ref={(button) => {
            if (button && refocus.current) {
              refocus.current = false;
              button.focus();
            }
          }}
          aria-label={`${name} 이름 바꾸기`}
          className={`min-h-11 min-w-11 rounded-l-xl pr-1 pl-4 font-semibold text-accent ${PRESS}`}
          onClick={() => {
            editing.current = true;
            setValue(name);
          }}
        >
          {name}
        </button>
      ) : (
        <input
          autoFocus
          type="text"
          aria-label={`${name} 새 이름`}
          autoComplete="off"
          enterKeyHint="done"
          maxLength={NAME_MAX}
          className="min-h-11 max-w-full min-w-0 rounded-l-xl bg-page pr-1 pl-4 text-base font-semibold"
          style={{ width: `calc(${Math.max([...value].length, 4)}em + 1.5rem)` }}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              refocus.current = true;
              onCancel();
              close();
            } else if (event.key === 'Enter') {
              // 초점을 이름 버튼으로 옮긴 뒤 같은 Enter 가 그 버튼을 누르지 않게 막는다.
              event.preventDefault();
              if (isSubmitEnter(event.nativeEvent) && commit(value)) {
                refocus.current = true;
                close();
              }
            }
          }}
          onBlur={() => {
            if (!editing.current) return;
            // 받아들이지 못한 이름은 버리고 원래 이름을 남긴다. 이유는 화면에 남는다.
            commit(value);
            close();
          }}
        />
      )}
      <button
        type="button"
        aria-label={`${name} 빼기`}
        className={`flex size-11 shrink-0 items-center justify-center rounded-r-xl text-sub ${PRESS}`}
        onClick={onRemove}
      >
        <X aria-hidden size={18} />
      </button>
    </li>
  );
}
