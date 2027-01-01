import { useState } from 'react';
import { DEFAULT_MY_NAME, nameProblem } from '../../lib/quick';
import { loadRoomDefaults } from '../../lib/room-defaults';
import { GroupSwitch } from '../components/GroupSwitch';
import { RoundingHint } from '../components/RoundingHint';
import { Sheet } from '../components/Sheet';
import { ErrorText, Segmented, Switch, TextInput } from '../components/ui';
import { NAME_MAX } from '../../lib/text';
import { useAccount, useGrouped } from '../hooks';
import { useNewRoomAlerts } from '../push-hooks';
import { account, storage } from '../services';
import { PushGuide, pushUnavailable } from './PushSheet';

/** 허용과 지원 여부가 브라우저마다 달라 계정이 아니라 이 기기에만 저장한다. */
function NewRoomAlerts() {
  const { permission, on, guided, asking, error, change } = useNewRoomAlerts();
  return (
    <>
      <fieldset disabled={asking} className="min-w-0">
        <Switch
          label="이 기기에서 알림 받기"
          description="켜면 새 방을 만들 때 승인·송금 알림을 이 기기에서 바로 받아요. 지금 기기에만 적용돼요."
          checked={on}
          onChange={(next) => void change(next)}
        />
      </fieldset>
      {guided && pushUnavailable(permission) && <PushGuide permission={permission} />}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

export function RoomDefaultsSheet({ onClose }: { onClose: () => void }) {
  // 바꾸거나 다른 기기의 값을 받으면 useAccount 가 다시 그린다.
  const signedIn = useAccount().username !== null;
  const value = loadRoomDefaults(storage);
  const change = account.changeRoomDefaults;
  // 정산 화면의 토글과 같은 값이다.
  const [grouped, setGrouped] = useGrouped();
  // 입력 중인 글은 따로 둔다. 쓸 수 있는 이름과 빈 값만 저장한다.
  const [typed, setName] = useState<string | null>(null);
  const name = typed ?? value.myName;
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
        방 설정은 앞으로 새로 만드는 방에 적용돼요. 전달 메시지 기본값은 기존 방에도 바로 적용돼요.
      </p>
      <p className="text-sm text-sub">
        {signedIn
          ? '계정에 암호화해 저장해요. 다른 기기에서도 그대로 이어져요.'
          : '바꾸면 바로 저장돼요. 이 기기에만 저장해요.'}
      </p>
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
      <Segmented
        label="금액 맞춤 방식"
        disabled={value.roundingUnit === 1}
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
      <NewRoomAlerts />
      <section
        aria-labelledby="message-defaults"
        className="mt-2 flex flex-col gap-3 border-t border-line pt-4"
      >
        <h3 id="message-defaults" className="text-sm font-bold text-sub">
          전달 메시지 기본값
        </h3>
        <Switch
          label="계좌·카카오페이 넣기"
          description="단체·개인 메시지와 빠른 정산에 계좌·링크를 기본으로 넣어요."
          checked={value.includePayInfo}
          onChange={(includePayInfo) => change({ includePayInfo })}
        />
        <Switch
          label="지출 항목 넣기"
          description="단체 메시지와 정산표 이미지에 지출 내역을 기본으로 넣어요."
          checked={value.includeItems}
          onChange={(includeItems) => change({ includeItems })}
        />
        <GroupSwitch
          checked={grouped}
          onChange={setGrouped}
          description="4명 이상 같은 금액일 때 단톡방 글과 정산표에서 묶어 보여요."
        />
      </section>
    </Sheet>
  );
}
