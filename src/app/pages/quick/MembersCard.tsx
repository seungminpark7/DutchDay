import { useState } from 'react';
import { addMember, addMembers, removeMember, renameMember } from '../../../lib/quick';
import { NAME_MAX } from '../../../lib/text';
import type { AddedPeople } from '../../../lib/people';
import { FoldedList } from '../../components/ChipRow';
import { NameAdder } from '../../components/NameAdder';
import { PeoplePicker } from '../../components/PeoplePicker';
import { Card, ErrorText, TextInput } from '../../components/ui';
import { useQuickStore } from '../../stores/useQuickStore';
import { FriendChip } from './FriendChip';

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
        placeholder="단톡방에 표시될 이름"
        aria-describedby="my-name-hint"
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
      <p id="my-name-hint" className="text-sm text-sub">
        단톡방에 보내는 정산 글에 이 이름으로 표시돼요.
      </p>
      {others.length > 0 && (
        <FoldedList
          total={members.length}
          items={others.map((member) => (
            <FriendChip
              key={member.id}
              name={member.name}
              onRename={(name) => {
                const problem = attempt((draft) => renameMember(draft, member.id, name));
                setError(problem);
                return problem === null;
              }}
              onCancel={() => setError(null)}
              onRemove={() => setError(attempt((draft) => removeMember(draft, member.id)))}
            />
          ))}
        />
      )}
      <NameAdder
        label="사람 추가"
        placeholder="닉네임"
        value={input}
        error={null}
        onChange={(value) => {
          setInput(value);
          setError(null);
        }}
        onAdd={add}
      />
      <PeoplePicker
        // 내 이름(기본값 '나')은 '지금 넣은 참여자 저장'에 끼지 않게 뺀다. 겹치는 이름은 addMembers 가 거른다.
        current={others.map((member) => member.name)}
        onPick={(picked) => {
          let result: AddedPeople | null = null;
          const problem = attempt((draft) => {
            const added = addMembers(draft, picked);
            result = added.result;
            return { ok: true, value: added.draft };
          });
          setError(null);
          return problem ?? result ?? '';
        }}
      />
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
