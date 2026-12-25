import { Switch } from './ui';

/** 정산표 이미지와 단톡방 메시지 시트의 옵션. 묶을 것이 있을 때만 낸다. */
export function GroupSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Switch
      label="같은 금액 묶어 보기"
      description="끄면 한 사람에 한 줄씩 모두 적어요."
      checked={checked}
      onChange={onChange}
    />
  );
}
