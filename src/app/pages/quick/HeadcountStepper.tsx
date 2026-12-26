/** 인원 고르기. 버튼으로 한 명씩 바꾸거나, 가운데 숫자를 눌러 바로 적는다. */
import { Minus, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { MAX_MEMBERS } from '../../../lib/quick';
import { clampHeadcount, headcountDigits, MIN_HEADCOUNT } from '../../../lib/quick-setup';
import { Button } from '../../components/ui';

export function HeadcountStepper({
  value,
  onChange,
}: {
  value: number;
  onChange: (count: number) => void;
}) {
  /** 적는 중인 글. null 이면 적는 중이 아니라 지금 인원을 보여 준다. */
  const [typed, setTyped] = useState<string | null>(null);
  /** 범위 밖의 수를 적어 바꿔 넣었다. */
  const [adjusted, setAdjusted] = useState(false);
  /** 적기 전의 인원. 모두 지우면 이 값으로 돌아간다. */
  const before = useRef(value);
  const input = useRef<HTMLInputElement>(null);

  const step = (next: number): void => {
    // iOS 에서는 버튼을 눌러도 초점이 남는다. 그대로 두면 다음 숫자가 지금 인원 뒤에 붙는다.
    input.current?.blur();
    setTyped(null);
    setAdjusted(false);
    onChange(clampHeadcount(next));
  };
  // 적는 대로 반영한다. iOS 에서는 다른 버튼을 눌러도 초점이 남아 blur 를 기다릴 수 없다.
  const type = (text: string): void => {
    const digits = headcountDigits(text);
    const count = digits === '' ? before.current : Number(digits);
    setTyped(digits);
    setAdjusted(clampHeadcount(count) !== count);
    onChange(clampHeadcount(count));
  };

  return (
    <div role="group" aria-label="인원" className="flex flex-col items-center gap-1 py-2">
      <div className="flex items-center justify-center gap-6">
        <Button
          aria-label="인원 줄이기"
          className="flex size-14 items-center justify-center rounded-full!"
          disabled={value <= MIN_HEADCOUNT}
          onClick={() => step(value - 1)}
        >
          <Minus aria-hidden />
        </Button>
        <label className="flex min-w-24 items-baseline justify-center text-4xl font-extrabold">
          <input
            ref={input}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="done"
            aria-label="인원 직접 입력"
            className="min-h-11 w-[2.4ch] border-b-2 border-dashed border-line bg-transparent text-center placeholder:text-sub"
            placeholder={String(value)}
            value={typed ?? String(value)}
            // 빈 칸에서 적기 시작한다. select() 는 WebKit 에서 탭이 끝날 때 풀려 숫자가 뒤에 붙는다.
            onFocus={() => {
              before.current = value;
              setTyped('');
            }}
            onChange={(event) => type(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
            onBlur={() => setTyped(null)}
          />
          <span aria-hidden>명</span>
        </label>
        <Button
          aria-label="인원 늘리기"
          className="flex size-14 items-center justify-center rounded-full!"
          disabled={value >= MAX_MEMBERS}
          onClick={() => step(value + 1)}
        >
          <Plus aria-hidden />
        </Button>
      </div>
      <output aria-live="polite" className="sr-only">
        {value}명
      </output>
      {adjusted && (
        <p className="text-sm font-semibold text-accent">
          {MIN_HEADCOUNT}~{MAX_MEMBERS}명만 넣을 수 있어 {value}명으로 맞췄어요.
        </p>
      )}
    </div>
  );
}
