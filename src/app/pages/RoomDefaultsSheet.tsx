import { useState } from 'react';
import { DEFAULT_MY_NAME, myDefaultName, nameProblem } from '../../lib/quick';
import { loadRoomDefaults, saveRoomDefaults } from '../../lib/room-defaults';
import type { RoomDefaults } from '../../lib/room-defaults';
import { RoundingHint } from '../components/RoundingHint';
import { Sheet } from '../components/Sheet';
import { ErrorText, Segmented, Switch, TextInput } from '../components/ui';
import { NAME_MAX } from '../../lib/text';
import { storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

export function RoomDefaultsSheet({ onClose }: { onClose: () => void }) {
  const [value, setValue] = useState(() => loadRoomDefaults(storage));
  const change = (patch: Partial<RoomDefaults>): void => {
    const next = { ...value, ...patch };
    saveRoomDefaults(storage, next);
    setValue(next);
    useQuickStore.getState().applyDefaults(myDefaultName(value));
  };
  // 입력 중인 글은 따로 둔다. 쓸 수 있는 이름과 빈 값만 저장한다.
  const [name, setName] = useState(value.myName);
  const [nameError, setNameError] = useState<string | null>(null);
  const rename = (input: string): void => {
    setName(input);
    const problem = input.trim() === '' ? null : nameProblem(input, []);
    setNameError(problem);
    if (problem === null) change({ myName: input.trim() });
  };

  return (
    <Sheet title="새 방 기본 설정" onClose={onClose}>
      <p className="text-sm text-sub">
        앞으로 새로 만드는 방에 적용돼요. 이미 만든 방은 바뀌지 않아요.
      </p>
      <p className="text-sm text-sub">바꾸면 바로 저장돼요. 이 기기에만 저장해요.</p>
      <TextInput
        label="내 기본 이름"
        placeholder={`비워 두면 "${DEFAULT_MY_NAME}"로 표시돼요`}
        aria-describedby="default-name-hint"
        maxLength={NAME_MAX}
        value={name}
        onChange={(event) => rename(event.target.value)}
      />
      <p id="default-name-hint" className="text-sm text-sub">
        새 방의 총무와 빠른 정산의 첫 번째 사람 이름으로 채워요.
      </p>
      <ErrorText>{nameError}</ErrorText>
      <Segmented
        label="금액 맞춤 단위"
        value={value.roundingUnit}
        options={[
          { value: 1, label: '1원' },
          { value: 10, label: '10원' },
          { value: 100, label: '100원' },
          { value: 1000, label: '1000원' },
        ]}
        onChange={(roundingUnit) => change({ roundingUnit })}
      />
      {value.roundingUnit === 1000 && (
        <p className="text-sm text-sub">빠른 정산에는 100원까지 적용해요.</p>
      )}
      <Segmented
        label="금액 맞춤 방식"
        value={value.roundingMode}
        options={[
          { value: 'nearest', label: '반올림' },
          { value: 'floor', label: '내림' },
          { value: 'ceil', label: '올림' },
        ]}
        onChange={(roundingMode) => change({ roundingMode })}
      />
      <RoundingHint unit={value.roundingUnit} mode={value.roundingMode} />
      <Switch
        label="송금 횟수 줄이기"
        description="켜면 친구끼리 직접 보내 송금 횟수를 줄여요. 끄면 총무 한 명에게 모아서 정산해요."
        checked={value.mergeTransfers}
        onChange={(mergeTransfers) => change({ mergeTransfers })}
      />
      <Switch
        label="참여자 지출 총무 승인"
        description="켜면 참여자가 적거나 고친 지출은 총무가 승인한 뒤 정산에 들어가요."
        checked={value.requireApproval}
        onChange={(requireApproval) => change({ requireApproval })}
      />
    </Sheet>
  );
}
