import { useState } from 'react';
import {
  BANK_NAME_MAX,
  BANKS,
  HOLDER_MAX,
  OTHER_BANKS,
  SECURITIES_BANKS,
  TOSS_BANKS,
} from '../../lib/banks';
import type { AccountDetails } from '../../lib/saved-account';
import { focusNextOnEnter } from '../focus-next';
import { SelectInput, TextInput } from './ui';

/** 은행 선택 칸에서 '직접 입력'의 값. */
const DIRECT = 'direct';

const BANK_GROUPS = [
  ['주요 은행', TOSS_BANKS],
  ['증권사', SECURITIES_BANKS],
  ['기타 은행 · 상호금융', OTHER_BANKS],
] as const;

/** 은행, 계좌번호, 예금주, 카카오페이 링크 칸. 입력값은 부르는 쪽의 상태에만 둔다. */
export function AccountFields({
  value,
  onChange,
  accountPlaceholder = '숫자만 또는 하이픈 포함',
  linkPlaceholder = 'https://qr.kakaopay.com/…',
  continued = false,
}: {
  value: AccountDetails;
  onChange: (patch: Partial<AccountDetails>) => void;
  accountPlaceholder?: string;
  linkPlaceholder?: string;
  /** 뒤에 '계좌 별칭' 칸이 이어진다. 그 칸까지 함께 감싼 쪽이 focusNextOnEnter 를 건다. */
  continued?: boolean;
}) {
  /**
   * '직접 입력'에서 적고 있는 이름. 적는 도중에 목록의 이름('하나')이 돼도 칸이 남는다.
   * 밖에서 다른 값을 채우면(불러오기) 값이 달라져 목록 선택으로 돌아간다.
   */
  const [typed, setTyped] = useState<string | null>(null);
  const direct =
    value.bank === typed ||
    (value.bank !== '' && !(BANKS as readonly string[]).includes(value.bank));
  return (
    // 배치는 부르는 쪽의 것을 그대로 쓴다. Enter 로 옮길 범위만 정한다.
    <div className="contents *:shrink-0" onKeyDown={continued ? undefined : focusNextOnEnter}>
      <SelectInput
        label="은행"
        value={direct ? DIRECT : value.bank}
        onChange={(event) => {
          const picked = event.target.value;
          const bank = picked === DIRECT ? '' : picked;
          setTyped(picked === DIRECT ? '' : null);
          onChange({ bank });
        }}
      >
        <option value="">골라 주세요</option>
        {BANK_GROUPS.map(([group, names]) => (
          <optgroup key={group} label={group}>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </optgroup>
        ))}
        <option value={DIRECT}>직접 입력</option>
      </SelectInput>
      {direct && (
        <TextInput
          label="은행 · 증권사 이름"
          maxLength={BANK_NAME_MAX}
          value={value.bank}
          enterKeyHint="next"
          onChange={(event) => {
            setTyped(event.target.value);
            onChange({ bank: event.target.value });
          }}
        />
      )}
      <TextInput
        label="계좌번호"
        inputMode="numeric"
        placeholder={accountPlaceholder}
        value={value.accountNo}
        enterKeyHint="next"
        onChange={(event) => onChange({ accountNo: event.target.value })}
      />
      <TextInput
        label="예금주"
        maxLength={HOLDER_MAX}
        value={value.holder}
        enterKeyHint="next"
        onChange={(event) => onChange({ holder: event.target.value })}
      />
      <TextInput
        label="카카오페이 송금 링크 (선택)"
        type="url"
        inputMode="url"
        placeholder={linkPlaceholder}
        value={value.kakaopayLink}
        enterKeyHint={continued ? 'next' : 'done'}
        onChange={(event) => onChange({ kakaopayLink: event.target.value })}
      />
    </div>
  );
}
