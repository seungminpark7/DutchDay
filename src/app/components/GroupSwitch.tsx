import { Switch } from './ui';

/** 단톡방 글과 정산표 이미지의 옵션. 정산 화면에서는 묶을 것이 있을 때만 낸다. */
export function GroupSwitch({
  checked,
  onChange,
  description = '끄면 한 사람에 한 줄씩 모두 적어요.',
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  description?: string;
}) {
  return (
    <Switch
      label="같은 금액 묶어 보기"
      description={description}
      checked={checked}
      onChange={onChange}
    />
  );
}
