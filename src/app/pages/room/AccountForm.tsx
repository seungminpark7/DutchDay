/**
 * 총무가 방에 계좌와 카카오페이 링크를 넣는 폼. 참여자 관리와 송금 시트의 '내 계좌 등록하기'가 함께 쓴다.
 * 계좌번호 입력값은 컴포넌트 상태에만 둔다. '계좌 저장하기'를 켜고 저장한 때만 기기(로그인했으면 계정)에 남긴다.
 */
import { useState } from 'react';
import type { PatchMemberBody, RoomMember } from '../../../lib/api-types';
import { accountProblem } from '../../../lib/banks';
import { createToken } from '../../../lib/ids';
import { isKakaoPayLink, KAKAO_LINK_PROBLEM } from '../../../lib/kakaopay';
import { withHonorific } from '../../../lib/names';
import { ALIAS_MAX, MAX_SAVED_ACCOUNTS } from '../../../lib/preset-limits';
import { aliasProblem, putAccount } from '../../../lib/saved-account';
import type { AccountDetails, SavedAccount, SavedAccounts } from '../../../lib/saved-account';
import { AccountFields } from '../../components/AccountFields';
import { ConfirmButton } from '../../components/Confirm';
import { SavedAccountList } from '../../components/SavedAccountList';
import { Button, Checkbox, ErrorText, TextInput } from '../../components/ui';
import { focusNextOnEnter } from '../../focus-next';
import { failureMessage, useAccount, usePresets } from '../../hooks';
import { api, savedAccounts } from '../../services';
import { showToast } from '../../toasts';
import type { RoomSession, useWrite } from './session';

export function AccountForm({
  session,
  member,
  write: { busy, error, setError, run },
  removable = true,
  onDone,
}: {
  session: RoomSession;
  member: RoomMember;
  /** 부모가 들고 있다. 최신화로 폼이 새로 만들어져도 충돌 안내가 남는다. */
  write: ReturnType<typeof useWrite>;
  /** 등록만 하는 화면에서는 삭제 버튼을 뺀다. */
  removable?: boolean;
  onDone: () => void;
}) {
  const { roomId, keys } = session;
  const [form, setForm] = useState<AccountDetails>({
    bank: member.bank?.bank_name ?? '',
    accountNo: '',
    holder: member.bank?.account_holder ?? '',
    kakaopayLink: '',
  });
  const [remember, setRemember] = useState(false);
  const [alias, setAlias] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  /** 불러온 계좌. 고쳐서 다시 저장하면 그 자리에 바꿔 쓴다. */
  const [loadedId, setLoadedId] = useState<string | undefined>();
  const presets = usePresets(savedAccounts);
  const signedIn = useAccount().username !== null;

  const change = (next: Partial<AccountDetails>): void => {
    setError(null);
    setForm((now) => ({ ...now, ...next }));
  };

  const patch = (value: PatchMemberBody, onSaved?: () => void): void => {
    void run(() =>
      api.patchMember(
        roomId,
        member.member_id,
        keys,
        { opId: createToken(), version: member.version },
        value,
      ),
    ).then((ok) => {
      if (!ok) return;
      onSaved?.();
      onDone();
    });
  };

  const save = (): void => {
    const account = {
      bank: form.bank.trim(),
      accountNo: form.accountNo.trim(),
      holder: form.holder.trim(),
      kakaopayLink: form.kakaopayLink.trim(),
    };
    if (account.kakaopayLink !== '' && !isKakaoPayLink(account.kakaopayLink)) {
      return setError(KAKAO_LINK_PROBLEM);
    }
    // 계좌 칸을 건드리지 않았으면 카카오페이 링크만 바꾼다. 가려진 계좌번호를 다시 적게 하지 않는다.
    const accountUntouched =
      account.accountNo === '' &&
      account.bank === (member.bank?.bank_name ?? '') &&
      form.holder === (member.bank?.account_holder ?? '');
    if (accountUntouched && account.kakaopayLink !== '' && !remember) {
      return patch({ kakaopay_link: account.kakaopayLink });
    }
    const problem = accountProblem(form);
    if (problem) return setError(problem);
    const keep = (now: SavedAccounts): SavedAccounts =>
      putAccount(now, { ...account, id: loadedId, alias, ...(isDefault && { isDefault }) });
    if (remember) {
      const badAlias = aliasProblem(alias);
      if (badAlias) return setError(badAlias);
      try {
        // 방에 저장한 뒤에야 '더 저장할 수 없다'고 알리지 않도록 먼저 해 본다.
        keep(presets.value);
      } catch (caught) {
        return setError(failureMessage(caught));
      }
    }
    patch(
      {
        bank: {
          bank_name: account.bank,
          account_no: account.accountNo,
          account_holder: account.holder,
        },
        ...(account.kakaopayLink !== '' && { kakaopay_link: account.kakaopayLink }),
      },
      // 방에 저장된 뒤에만, 켠 사람만 남긴다.
      remember
        ? () =>
            void savedAccounts.change(keep).catch((caught: unknown) => {
              showToast(
                `방에는 등록했지만 내 계좌로는 저장하지 못했어요. ${failureMessage(caught)}`,
              );
            })
        : undefined,
    );
  };

  /** 폼만 채운다. 저장은 확인하고 직접 누른다. */
  const load = (saved: SavedAccount): void => {
    const { bank, accountNo, holder, kakaopayLink } = saved;
    change({ bank, accountNo, holder, kakaopayLink });
    setAlias(saved.alias);
    setIsDefault(saved.isDefault);
    setLoadedId(saved.id);
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-xl bg-card p-3"
      // 별칭 칸이 보이면 계좌 칸에서 별칭까지 이어서 옮긴다.
      onKeyDown={remember ? focusNextOnEnter : undefined}
    >
      <SavedAccountList
        disabled={busy}
        signedIn={signedIn}
        onLoad={load}
        onRemoved={(id) => {
          if (id === loadedId) setLoadedId(undefined);
        }}
      />
      <AccountFields
        value={form}
        onChange={change}
        continued={remember}
        {...(member.bank && { accountPlaceholder: '새 번호를 다시 입력' })}
        {...(member.has_kakaopay && { linkPlaceholder: '바꾸려면 새 링크 붙여넣기' })}
      />
      <p className="text-sm text-sub">
        카카오페이의 내 송금 코드에서 링크를 복사해 붙여넣어 주세요. 링크만 저장해도 돼요.
      </p>
      <Checkbox
        label={signedIn ? '내 계정에 계좌 저장하기' : '이 기기에 계좌 저장하기'}
        hint={
          signedIn
            ? `켜고 저장하면 계좌번호와 카카오페이 링크를 내 계정에 암호화해 저장해요. 이 브라우저에는 남기지 않아요. 최대 ${MAX_SAVED_ACCOUNTS}개.`
            : `켜고 저장하면 계좌번호와 카카오페이 링크를 이 기기의 브라우저에 저장해요. 내 계좌이고 나만 쓰는 기기일 때만 켜 주세요. 최대 ${MAX_SAVED_ACCOUNTS}개.`
        }
        checked={remember}
        onChange={(checked) => {
          setError(null);
          setRemember(checked);
        }}
      />
      {remember && (
        <>
          <TextInput
            label="계좌 별칭 (선택)"
            placeholder="모임통장"
            maxLength={ALIAS_MAX}
            value={alias}
            enterKeyHint="done"
            onChange={(event) => setAlias(event.target.value)}
          />
          <Checkbox label="대표 계좌로 지정" checked={isDefault} onChange={setIsDefault} />
        </>
      )}
      <ErrorText>{error}</ErrorText>
      <Button disabled={busy || (remember && presets.loading)} onClick={save}>
        계좌 저장
      </Button>
      {removable && member.bank && (
        <ConfirmButton
          variant="danger"
          disabled={busy}
          question={`${withHonorific(member.name)}의 계좌를 지울까요?`}
          confirmLabel="지우기"
          onConfirm={() => patch({ bank: null }, () => showToast('계좌를 삭제했어요.'))}
        >
          계좌 삭제
        </ConfirmButton>
      )}
      {removable && member.has_kakaopay && (
        <ConfirmButton
          variant="danger"
          disabled={busy}
          question={`${withHonorific(member.name)}의 카카오페이 링크를 지울까요?`}
          confirmLabel="지우기"
          onConfirm={() =>
            patch({ kakaopay_link: null }, () => showToast('카카오페이 링크를 삭제했어요.'))
          }
        >
          카카오페이 링크 삭제
        </ConfirmButton>
      )}
    </div>
  );
}
