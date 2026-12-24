/** 첫 진입: 인원을 고르고 바로 시작하거나, 이름을 넣고 시작한다. */
import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import {
  clampHeadcount,
  DEFAULT_HEADCOUNT,
  fillSlots,
  friendSlots,
  MIN_HEADCOUNT,
  startDraft,
} from '../../../lib/quick-setup';
import { DEFAULT_MY_NAME, MAX_MEMBERS } from '../../../lib/quick';
import { NAME_MAX } from '../../../lib/text';
import { PeoplePicker } from '../../components/PeoplePicker';
import { Button, Card, ErrorText, TextInput } from '../../components/ui';
import { useQuickStore } from '../../stores/useQuickStore';

export function QuickSetup({ onDone }: { onDone: () => void }) {
  const attempt = useQuickStore(({ attempt }) => attempt);
  const [headcount, setHeadcount] = useState(DEFAULT_HEADCOUNT);
  const [naming, setNaming] = useState(false);
  // 새 계산의 첫 사람에는 내 기본 이름(없으면 '나')이 들어 있다.
  const defaultName = useQuickStore(({ draft }) => draft.members[0]?.name ?? DEFAULT_MY_NAME);
  const [myName, setMyName] = useState(defaultName);
  const [names, setNames] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const slots = friendSlots(names, headcount);

  const start = (name: string, friends: readonly string[]): void => {
    const problem = attempt((draft) => startDraft(draft, name, friends));
    setError(problem);
    if (problem === null) onDone();
  };
  const count = (next: number): void => {
    setError(null);
    setHeadcount(clampHeadcount(next));
  };

  const stepper = (
    <div role="group" aria-label="인원" className="flex items-center justify-center gap-6 py-2">
      <Button
        aria-label="인원 줄이기"
        className="flex size-14 items-center justify-center rounded-full!"
        disabled={headcount <= MIN_HEADCOUNT}
        onClick={() => count(headcount - 1)}
      >
        <Minus aria-hidden />
      </Button>
      <output aria-live="polite" className="min-w-24 text-center text-4xl font-extrabold">
        {headcount}명
      </output>
      <Button
        aria-label="인원 늘리기"
        className="flex size-14 items-center justify-center rounded-full!"
        disabled={headcount >= MAX_MEMBERS}
        onClick={() => count(headcount + 1)}
      >
        <Plus aria-hidden />
      </Button>
    </div>
  );

  if (!naming) {
    return (
      <Card title="몇 명이서 나눠요?">
        {stepper}
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" onClick={() => start(defaultName, friendSlots([], headcount))}>
          바로 시작
        </Button>
        <Button onClick={() => setNaming(true)}>이름 넣고 시작</Button>
        <p className="text-center text-sm text-sub">
          바로 시작하면 ‘친구 1, 2…’로 넣어요. 이름은 나중에 바꿀 수 있어요.
        </p>
      </Card>
    );
  }
  return (
    <Card title="이름을 넣어 주세요">
      {stepper}
      <TextInput
        label="내 닉네임 (총무)"
        maxLength={NAME_MAX}
        value={myName}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setMyName(event.target.value)}
      />
      {slots.map((slot, index) => (
        <TextInput
          key={index}
          label={`친구 ${index + 1} 이름`}
          placeholder={`친구 ${index + 1}`}
          maxLength={NAME_MAX}
          value={slot}
          enterKeyHint="next"
          onChange={(event) => {
            setError(null);
            const value = event.target.value;
            setNames(slots.map((name, other) => (other === index ? value : name)));
          }}
        />
      ))}
      <PeoplePicker
        current={[myName, ...slots].map((name) => name.trim()).filter(Boolean)}
        onPick={(picked) => {
          const filled = fillSlots(myName, slots, picked);
          setError(null);
          setNames(filled.slots);
          setHeadcount(clampHeadcount(filled.slots.length + 1));
          return filled.result;
        }}
      />
      <ErrorText>{error}</ErrorText>
      <Button variant="primary" onClick={() => start(myName, slots)}>
        시작하기
      </Button>
      <Button variant="plain" onClick={() => setNaming(false)}>
        뒤로
      </Button>
    </Card>
  );
}
