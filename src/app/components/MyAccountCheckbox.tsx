import { shortAccount } from '../../lib/saved-account';
import type { SavedAccount } from '../../lib/saved-account';
import { Checkbox } from './ui';

/** 새 방을 만들 때 대표 계좌를 총무 계좌로 함께 넣을지 고른다. */
export function MyAccountCheckbox({
  account,
  checked,
  onChange,
}: {
  account: SavedAccount;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Checkbox
      label={`내 대표 계좌 함께 넣기 (${shortAccount(account)})`}
      checked={checked}
      onChange={onChange}
    />
  );
}
