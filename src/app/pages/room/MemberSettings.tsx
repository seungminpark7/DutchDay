/**
 * 참여자와 계좌 관리. 총무만 고칠 수 있고, 참여자는 읽기만 한다.
 * 계좌번호 입력값은 컴포넌트 상태에만 둔다. '계좌 저장하기'를 켜고 저장한 때만 기기(로그인했으면 계정)에 남긴다.
 */
import { useState } from 'react';
import type { PatchMemberBody, RoomMember } from '../../../lib/api-types';
import { accountProblem, BANKS, HOLDER_MAX } from '../../../lib/banks';
import { formatWon } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { nameProblem } from '../../../lib/quick';
import { isKakaoPayLink } from '../../../lib/kakaopay';
import { ONE_PORTION, portionLabel, PORTIONS } from '../../../lib/expense-form';
import { withHonorific } from '../../../lib/names';
import { ALIAS_MAX, MAX_SAVED_ACCOUNTS } from '../../../lib/preset-limits';
import { activeMembers, isPending, poolOf } from '../../../lib/room-view';
import { accountLabel, aliasProblem, putAccount, removeAccount } from '../../../lib/saved-account';
import type { SavedAccount, SavedAccounts } from '../../../lib/saved-account';
import { ConfirmButton } from '../../components/Confirm';
import { NameAdder } from '../../components/NameAdder';
import { Button, Checkbox, ErrorText, SelectInput, TextInput, Won } from '../../components/ui';
import { failureMessage, useAccount, usePresets, useTask } from '../../hooks';
import { api, savedAccounts } from '../../services';
import { showToast } from '../../toasts';
import { useWrite } from './session';
import type { RoomSession } from './session';

const KAKAO_PROBLEM = 'https://qr.kakaopay.com/ 으로 시작하는 링크만 넣을 수 있어요.';

/** 저장한 계좌를 골라 폼에 넣는다. 대표 계좌가 맨 위에 온다. */
function SavedAccountList({
  disabled,
  signedIn,
  onLoad,
  onRemoved,
}: {
  disabled: boolean;
  signedIn: boolean;
  onLoad: (saved: SavedAccount) => void;
  onRemoved: (id: string) => void;
}) {
  const { value, loading, unreadable } = usePresets(savedAccounts);
  const { busy, error, run } = useTask();
  if (loading) {
    return (
      <p role="status" className="text-sm text-sub">
        계정에 저장한 계좌를 불러오는 중…
      </p>
    );
  }
  if (unreadable) {
    return (
      <p role="alert" className="text-sm font-semibold text-send">
        계정에 저장한 계좌를 읽지 못했어요. 다시 저장하면 새 내용으로 바뀌어요.
      </p>
    );
  }
  if (value.length === 0) return null;
  const place = signedIn ? '내 계정' : '이 기기';
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-sub">
        저장한 계좌 {value.length}/{MAX_SAVED_ACCOUNTS}
      </p>
      <ul aria-label="저장한 계좌" className="flex flex-col gap-2">
        {value.map((saved) => {
          const label = accountLabel(saved);
          return (
            <li
              key={saved.id}
              aria-label={label}
              className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3"
            >
              <p className="font-semibold">
                {label}
                {saved.isDefault && (
                  <span className="ml-2 text-xs font-bold text-accent">대표 계좌</span>
                )}
                <span className="block text-sm font-normal text-sub">
                  {saved.bank} · {saved.holder}
                  {saved.kakaopayLink !== '' && ' · 카카오페이'}
                </span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  className="shrink-0 whitespace-nowrap"
                  disabled={disabled || busy}
                  aria-label={`${label} 불러오기`}
                  onClick={() => onLoad(saved)}
                >
                  불러오기
                </Button>
                {!saved.isDefault && (
                  <Button
                    variant="plain"
                    className="shrink-0 whitespace-nowrap"
                    disabled={disabled || busy}
                    aria-label={`${label} 대표로 지정`}
                    onClick={() =>
                      void run(() =>
                        savedAccounts.change((now) => {
                          const target = now.find((item) => item.id === saved.id);
                          return target ? putAccount(now, { ...target, isDefault: true }) : now;
                        }),
                      )
                    }
                  >
                    대표로 지정
                  </Button>
                )}
                <ConfirmButton
                  variant="danger"
                  className="shrink-0 whitespace-nowrap"
                  disabled={disabled || busy}
                  aria-label={`${label} ${signedIn ? '계정에서 삭제' : '기기에서 삭제'}`}
                  question={`${place}에 저장한 계좌를 지울까요? 방에 등록한 계좌는 남아요.`}
                  confirmLabel="지우기"
                  onConfirm={() =>
                    void run(() =>
                      savedAccounts.change((now) => removeAccount(now, saved.id)),
                    ).then((ok) => {
                      if (!ok) return;
                      onRemoved(saved.id);
                      showToast('저장한 계좌를 삭제했어요.');
                    })
                  }
                >
                  {signedIn ? '계정에서 삭제' : '기기에서 삭제'}
                </ConfirmButton>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

function AccountForm({
  session,
  member,
  write: { busy, error, setError, run },
  onDone,
}: {
  session: RoomSession;
  member: RoomMember;
  /** 부모가 들고 있다. 최신화로 폼이 새로 만들어져도 충돌 안내가 남는다. */
  write: ReturnType<typeof useWrite>;
  onDone: () => void;
}) {
  const { roomId, keys } = session;
  const [bank, setBank] = useState(member.bank?.bank_name ?? '');
  const [accountNo, setAccountNo] = useState('');
  const [holder, setHolder] = useState(member.bank?.account_holder ?? '');
  const [link, setLink] = useState('');
  const [remember, setRemember] = useState(false);
  const [alias, setAlias] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  /** 불러온 계좌. 고쳐서 다시 저장하면 그 자리에 바꿔 쓴다. */
  const [loadedId, setLoadedId] = useState<string | undefined>();
  const presets = usePresets(savedAccounts);
  const signedIn = useAccount().username !== null;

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
    const problem = accountProblem({ bank, accountNo, holder });
    if (problem) return setError(problem);
    const account = {
      bank,
      accountNo: accountNo.trim(),
      holder: holder.trim(),
      kakaopayLink: link.trim(),
    };
    if (account.kakaopayLink !== '' && !isKakaoPayLink(account.kakaopayLink)) {
      return setError(KAKAO_PROBLEM);
    }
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
        bank: { bank_name: bank, account_no: account.accountNo, account_holder: account.holder },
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
    setError(null);
    setBank(saved.bank);
    setAccountNo(saved.accountNo);
    setHolder(saved.holder);
    setLink(saved.kakaopayLink);
    setAlias(saved.alias);
    setIsDefault(saved.isDefault);
    setLoadedId(saved.id);
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
      <SavedAccountList
        disabled={busy}
        signedIn={signedIn}
        onLoad={load}
        onRemoved={(id) => {
          if (id === loadedId) setLoadedId(undefined);
        }}
      />
      <SelectInput label="은행" value={bank} onChange={(event) => setBank(event.target.value)}>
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
        placeholder={member.bank ? '새 번호를 다시 입력' : '숫자만 또는 하이픈 포함'}
        value={accountNo}
        onChange={(event) => setAccountNo(event.target.value)}
      />
      <TextInput
        label="예금주"
        maxLength={HOLDER_MAX}
        value={holder}
        onChange={(event) => setHolder(event.target.value)}
      />
      <TextInput
        label="카카오페이 송금 링크 (선택)"
        type="url"
        inputMode="url"
        placeholder={
          member.has_kakaopay ? '바꾸려면 새 링크 붙여넣기' : 'https://qr.kakaopay.com/…'
        }
        value={link}
        onChange={(event) => {
          setError(null);
          setLink(event.target.value);
        }}
      />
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
            onChange={(event) => setAlias(event.target.value)}
          />
          <Checkbox label="대표 계좌로 지정" checked={isDefault} onChange={setIsDefault} />
        </>
      )}
      <ErrorText>{error}</ErrorText>
      <Button disabled={busy || (remember && presets.loading)} onClick={save}>
        계좌 저장
      </Button>
      {member.bank && (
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
    </div>
  );
}

/** 카카오페이 송금 링크와 기본 인분. 링크 원문은 송금 화면에서만 받으므로 여기서는 새로 적기만 한다. */
function ExtraForm({
  session: { roomId, keys },
  member,
  write: { busy, error, setError, run },
  onDone,
}: {
  session: RoomSession;
  member: RoomMember;
  write: ReturnType<typeof useWrite>;
  onDone: () => void;
}) {
  const [link, setLink] = useState('');
  const [weight, setWeight] = useState(member.default_weight);

  const patch = (body: PatchMemberBody, onSaved?: () => void): void => {
    void run(() =>
      api.patchMember(
        roomId,
        member.member_id,
        keys,
        { opId: createToken(), version: member.version },
        body,
      ),
    ).then((ok) => {
      if (!ok) return;
      onSaved?.();
      onDone();
    });
  };

  const save = (): void => {
    const text = link.trim();
    if (text !== '' && !isKakaoPayLink(text)) {
      return setError(KAKAO_PROBLEM);
    }
    patch({
      ...(text !== '' && { kakaopay_link: text }),
      ...(weight !== member.default_weight && { default_weight: weight }),
    });
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
      <TextInput
        label="카카오페이 송금 링크"
        type="url"
        inputMode="url"
        placeholder={
          member.has_kakaopay ? '바꾸려면 새 링크 붙여넣기' : 'https://qr.kakaopay.com/…'
        }
        value={link}
        onChange={(event) => {
          setError(null);
          setLink(event.target.value);
        }}
      />
      <p className="text-sm text-sub">
        카카오페이의 내 송금 코드에서 링크를 복사해 붙여넣어 주세요.
      </p>
      <SelectInput
        label="새 지출의 기본 인분"
        value={weight}
        onChange={(event) => setWeight(Number(event.target.value))}
      >
        {(PORTIONS.some((item) => item.value === member.default_weight)
          ? PORTIONS
          : [
              ...PORTIONS,
              { value: member.default_weight, label: portionLabel(member.default_weight) },
            ]
        ).map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectInput>
      <ErrorText>{error}</ErrorText>
      <Button
        disabled={busy || (link.trim() === '' && weight === member.default_weight)}
        onClick={save}
      >
        저장
      </Button>
      {member.has_kakaopay && (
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

export function MemberSettings({ session }: { session: RoomSession }) {
  const { roomId, view, keys, isHost, me } = session;
  const { room, members, transfers, settlement } = view;
  const waiting = view.expenses.filter(isPending);
  const { busy, error, run } = useWrite(session);
  const account = useWrite(session);
  const [editing, setEditing] = useState<{ id: string; form: 'account' | 'extra' } | null>(null);
  const poolLeft = poolOf(view).left;
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const active = activeMembers(members);
  const locked = room.is_locked;

  const add = (): void => {
    const problem = nameProblem(
      name,
      active.map((member) => member.name),
    );
    if (problem) return setNameError(problem);
    setNameError(null);
    void run(() =>
      api.addMember(
        roomId,
        keys,
        { opId: createToken() },
        { member_id: createToken(), name: name.trim() },
      ),
    ).then((ok) => {
      if (ok) setName('');
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {active.map((member) => {
          const net =
            settlement.balances.find((row) => row.member_id === member.member_id)?.raw_net_krw ?? 0;
          const pending = transfers.some(
            (item) =>
              item.status === 'pending' &&
              (item.from_member_id === member.member_id || item.to_member_id === member.member_id),
          );
          const inWaiting = waiting.some(
            ({ payer_id, shares }) =>
              payer_id === member.member_id ||
              shares.some((share) => share.member_id === member.member_id),
          );
          return (
            <li
              key={member.member_id}
              aria-label={member.name}
              className="flex flex-col gap-2 border-b border-line pb-3 last:border-0"
            >
              <p>
                <span className="font-semibold">{member.name}</span>
                {member.is_host && <span className="ml-2 text-xs font-bold text-accent">총무</span>}
                {member.member_id === me && (
                  <span className="ml-2 text-xs font-bold text-sub">나</span>
                )}
                <span className="block text-sm text-sub">
                  {member.bank
                    ? `${member.bank.bank_name} ${member.bank.account_no_masked} · ${member.bank.account_holder}`
                    : '계좌 없음'}
                  {member.has_kakaopay && ' · 카카오페이'}
                  {member.default_weight !== ONE_PORTION &&
                    ` · 기본 ${portionLabel(member.default_weight)}`}
                </span>
              </p>
              {isHost && (
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ['account', member.bank ? '계좌 수정' : '계좌 등록'],
                      ['extra', '카카오페이 · 인분'],
                    ] as const
                  ).map(([form, label]) => {
                    const expanded = editing?.id === member.member_id && editing.form === form;
                    return (
                      <Button
                        key={form}
                        aria-expanded={expanded}
                        onClick={() => {
                          account.setError(null);
                          setEditing(expanded ? null : { id: member.member_id, form });
                        }}
                      >
                        {label}
                      </Button>
                    );
                  })}
                  {!member.is_host && (
                    <>
                      <ConfirmButton
                        disabled={busy || locked}
                        danger={false}
                        question={`${withHonorific(member.name)}에게 총무를 넘길까요?${
                          poolLeft > 0
                            ? ` 남은 회비 ${formatWon(poolLeft)}도 직접 전해 주고, '미리 보낸 돈'으로 적어 주세요.`
                            : ''
                        }`}
                        confirmLabel="넘기기"
                        onConfirm={() =>
                          void run(() =>
                            api.patchRoom(
                              roomId,
                              keys,
                              { opId: createToken(), version: room.version },
                              { host_member_id: member.member_id },
                            ),
                          )
                        }
                      >
                        총무 넘기기
                      </ConfirmButton>
                      <ConfirmButton
                        variant="danger"
                        disabled={busy || locked || net !== 0 || pending || inWaiting}
                        question={`${withHonorific(member.name)}을 방에서 뺄까요?`}
                        confirmLabel="빼기"
                        onConfirm={() =>
                          void run(() =>
                            api.removeMember(roomId, member.member_id, keys, {
                              opId: createToken(),
                              version: member.version,
                            }),
                          ).then((ok) => {
                            if (ok) showToast('참여자를 방에서 뺐어요.');
                          })
                        }
                      >
                        삭제
                      </ConfirmButton>
                    </>
                  )}
                </div>
              )}
              {isHost && !member.is_host && (net !== 0 || pending || inWaiting) && (
                <p className="text-sm text-sub">
                  {net !== 0 ? (
                    <>
                      주고받을 돈(
                      <Won amount={Math.abs(net)} />
                      )이 남아 있어 삭제할 수 없어요.
                    </>
                  ) : pending ? (
                    '확인 대기 송금이 있어 삭제할 수 없어요.'
                  ) : (
                    '승인 대기 지출이 있어 삭제할 수 없어요.'
                  )}
                </p>
              )}
              {isHost && editing?.id === member.member_id && editing.form === 'extra' && (
                <ExtraForm
                  key={member.version}
                  session={session}
                  member={member}
                  write={account}
                  onDone={() => setEditing(null)}
                />
              )}
              {isHost && editing?.id === member.member_id && editing.form === 'account' && (
                <AccountForm
                  key={member.version}
                  session={session}
                  member={member}
                  write={account}
                  onDone={() => setEditing(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {isHost && !locked && (
        <NameAdder
          label="참여자 추가"
          placeholder="닉네임"
          value={name}
          error={nameError}
          onChange={setName}
          onAdd={add}
        />
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
