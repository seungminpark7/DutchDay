import { useState } from 'react';
import { addMember, removeMember, renameMember } from '../../../lib/quick';
import { NAME_MAX } from '../../../lib/text';
import { NameAdder } from '../../components/NameAdder';
import { Button, Card, ErrorText, TextInput } from '../../components/ui';
import { useQuickStore } from '../../stores/useQuickStore';

export function MembersCard() {
  const members = useQuickStore(({ draft }) => draft.members);
  const attempt = useQuickStore(({ attempt }) => attempt);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** 고치는 중인 내 닉네임. 아직 쓸 수 없는 값일 수 있다. */
  const [myName, setMyName] = useState<string | null>(null);
  const [me, ...others] = members;
  if (!me) return null;

  const add = (): void => {
    const problem = attempt((draft) => addMember(draft, input));
    setError(problem);
    if (problem === null) setInput('');
  };

  return (
    <Card title={`함께한 사람 ${members.length}명`}>
      <TextInput
        label="내 닉네임 (총무)"
        maxLength={NAME_MAX}
        value={myName ?? me.name}
        onChange={(event) => {
          const name = event.target.value;
          setMyName(name);
          setError(attempt((draft) => renameMember(draft, me.id, name)));
        }}
        onBlur={() => {
          setMyName(null);
          setError(null);
        }}
      />
      {others.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {others.map((member) => (
            <li key={member.id}>
              <Button
                aria-label={`${member.name} 빼기`}
                onClick={() => setError(attempt((draft) => removeMember(draft, member.id)))}
              >
                {member.name} ✕
              </Button>
            </li>
          ))}
        </ul>
      )}
      <NameAdder
        label="사람 추가"
        placeholder="닉네임"
        value={input}
        error={null}
        onChange={setInput}
        onAdd={add}
      />
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
