import { BANKS, HOLDER_MAX } from '../../lib/banks';
import type { AccountDetails } from '../../lib/saved-account';
import { SelectInput, TextInput } from './ui';

/** 은행, 계좌번호, 예금주, 카카오페이 링크 칸. 입력값은 부르는 쪽의 상태에만 둔다. */
export function AccountFields({
  value,
  onChange,
  accountPlaceholder = '숫자만 또는 하이픈 포함',
  linkPlaceholder = 'https://qr.kakaopay.com/…',
}: {
  value: AccountDetails;
  onChange: (patch: Partial<AccountDetails>) => void;
  accountPlaceholder?: string;
  linkPlaceholder?: string;
}) {
  return (
    <>
      <SelectInput
        label="은행"
        value={value.bank}
        onChange={(event) => onChange({ bank: event.target.value })}
      >
        <option value="">골라 주세요</option>
        {BANKS.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </SelectInput>
      <TextInput
        label="계좌번호"
        inputMode="numeric"
        placeholder={accountPlaceholder}
        value={value.accountNo}
        onChange={(event) => onChange({ accountNo: event.target.value })}
      />
      <TextInput
        label="예금주"
        maxLength={HOLDER_MAX}
        value={value.holder}
        onChange={(event) => onChange({ holder: event.target.value })}
      />
      <TextInput
        label="카카오페이 송금 링크 (선택)"
        type="url"
        inputMode="url"
        placeholder={linkPlaceholder}
        value={value.kakaopayLink}
        onChange={(event) => onChange({ kakaopayLink: event.target.value })}
      />
    </>
  );
}
