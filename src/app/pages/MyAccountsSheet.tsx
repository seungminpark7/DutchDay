/** 홈에서 내 계좌 · 카카오페이를 더하고 고친다. 저장은 방 설정과 같은 savedAccounts 를 쓴다. */
import { useState } from 'react';
import { accountProblem, BANKS, HOLDER_MAX } from '../../lib/banks';
import { isKakaoPayLink } from '../../lib/kakaopay';
import { ALIAS_MAX } from '../../lib/preset-limits';
import { aliasProblem, putAccount } from '../../lib/saved-account';
import type { SavedAccount } from '../../lib/saved-account';
import { SavedAccountList } from '../components/SavedAccountList';
import { Sheet } from '../components/Sheet';
import { Button, Checkbox, ErrorText, SelectInput, TextInput } from '../components/ui';
import { useAccount, usePresets, useTask } from '../hooks';
import { savedAccounts } from '../services';
import { showToast } from '../toasts';

const EMPTY = {
  bank: '',
  accountNo: '',
  holder: '',
  kakaopayLink: '',
  alias: '',
  isDefault: false,
};

export function MyAccountsSheet({ onClose }: { onClose: () => void }) {
  const presets = usePresets(savedAccounts);
  const signedIn = useAccount().username !== null;
  const [form, setForm] = useState(EMPTY);
  /** 고치는 계좌. 없으면 새로 더한다. */
  const [editing, setEditing] = useState<string | undefined>();
  const { busy, error, setError, run } = useTask();

  const change = (patch: Partial<typeof EMPTY>): void => {
    setError(null);
    setForm((now) => ({ ...now, ...patch }));
  };
  const clear = (): void => {
    setError(null);
    setForm(EMPTY);
    setEditing(undefined);
  };
  const load = ({ id, ...saved }: SavedAccount): void => {
    setError(null);
    setForm(saved);
    setEditing(id);
  };

  const save = (): void => {
    const next = { ...form, kakaopayLink: form.kakaopayLink.trim() };
    if (next.kakaopayLink !== '' && !isKakaoPayLink(next.kakaopayLink)) {
      return setError('https://qr.kakaopay.com/ 으로 시작하는 링크만 넣을 수 있어요.');
    }
    const problem = accountProblem(next) ?? aliasProblem(next.alias);
    if (problem) return setError(problem);
    void run(() => savedAccounts.change((now) => putAccount(now, { ...next, id: editing }))).then(
      (ok) => {
        if (!ok) return;
        clear();
        showToast('계좌를 저장했어요.');
      },
    );
  };

  return (
    <Sheet title="내 계좌 · 카카오페이" onClose={onClose}>
      <p className="text-sm text-sub">
        {signedIn
          ? '내 계정에 암호화해 저장해요. 방에는 직접 불러와 저장할 때만 올라가요.'
          : '이 기기의 브라우저에 저장해요. 방에는 직접 불러와 저장할 때만 올라가요.'}
      </p>
      <SavedAccountList
        loadLabel="수정"
        disabled={busy}
        signedIn={signedIn}
        onLoad={load}
        onRemoved={(id) => {
          if (id === editing) clear();
        }}
      />
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2 rounded-xl bg-page p-3">
        <h3 className="font-bold">{editing === undefined ? '계좌 추가' : '계좌 수정'}</h3>
        <SelectInput
          label="은행"
          value={form.bank}
          onChange={(event) => change({ bank: event.target.value })}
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
          placeholder="숫자만 또는 하이픈 포함"
          value={form.accountNo}
          onChange={(event) => change({ accountNo: event.target.value })}
        />
        <TextInput
          label="예금주"
          maxLength={HOLDER_MAX}
          value={form.holder}
          onChange={(event) => change({ holder: event.target.value })}
        />
        <TextInput
          label="카카오페이 송금 링크 (선택)"
          type="url"
          inputMode="url"
          placeholder="https://qr.kakaopay.com/…"
          value={form.kakaopayLink}
          onChange={(event) => change({ kakaopayLink: event.target.value })}
        />
        <TextInput
          label="계좌 별칭 (선택)"
          placeholder="모임통장"
          maxLength={ALIAS_MAX}
          value={form.alias}
          onChange={(event) => change({ alias: event.target.value })}
        />
        <Checkbox
          label="대표 계좌로 지정"
          checked={form.isDefault}
          onChange={(isDefault) => change({ isDefault })}
        />
        <ErrorText>{error}</ErrorText>
        <Button disabled={presets.loading} onClick={save}>
          계좌 저장
        </Button>
        {editing !== undefined && (
          <Button variant="plain" onClick={clear}>
            수정 그만두기
          </Button>
        )}
      </fieldset>
    </Sheet>
  );
}
