/**
 * 멤버와 계좌 관리. 총무만 고칠 수 있고, 참여자는 읽기만 한다.
 * 계좌번호 입력값은 컴포넌트 상태에만 두고 저장하지 않는다.
 */
import { useState } from 'react';
import type { PatchMemberBody, RoomMember } from '../../../lib/api-types';
import { accountProblem, BANKS, HOLDER_MAX } from '../../../lib/banks';
import { formatWon } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { nameProblem } from '../../../lib/quick';
import { isKakaoPayLink } from '../../../lib/kakaopay';
import { ONE_PORTION, portionLabel, PORTIONS } from '../../../lib/expense-form';
import { activeMembers, poolOf } from '../../../lib/room-view';
import { NameAdder } from '../../components/NameAdder';
import { Button, ErrorText, SelectInput, TextInput, Won } from '../../components/ui';
import { api } from '../../services';
import { useWrite } from './session';
import type { RoomSession } from './session';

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

  const patch = (value: Parameters<typeof api.patchMember>[4]): void => {
    void run(() =>
      api.patchMember(
        roomId,
        member.member_id,
        keys,
        { opId: createToken(), version: member.version },
        value,
      ),
    ).then((ok) => {
      if (ok) onDone();
    });
  };

  const save = (): void => {
    const problem = accountProblem({ bank, accountNo, holder });
    if (problem) return setError(problem);
    patch({
      bank: { bank_name: bank, account_no: accountNo.trim(), account_holder: holder.trim() },
    });
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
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
      <ErrorText>{error}</ErrorText>
      <Button disabled={busy} onClick={save}>
        계좌 저장
      </Button>
      {member.bank && (
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`${member.name} 님의 계좌를 지울까요?`)) patch({ bank: null });
          }}
        >
          계좌 삭제
        </Button>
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

  const patch = (body: PatchMemberBody): void => {
    void run(() =>
      api.patchMember(
        roomId,
        member.member_id,
        keys,
        { opId: createToken(), version: member.version },
        body,
      ),
    ).then((ok) => {
      if (ok) onDone();
    });
  };

  const save = (): void => {
    const text = link.trim();
    if (text !== '' && !isKakaoPayLink(text)) {
      return setError('https://qr.kakaopay.com/ 으로 시작하는 링크만 넣을 수 있어요.');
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
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`${member.name} 님의 카카오페이 링크를 지울까요?`)) {
              patch({ kakaopay_link: null });
            }
          }}
        >
          카카오페이 링크 삭제
        </Button>
      )}
    </div>
  );
}

export function MemberSettings({ session }: { session: RoomSession }) {
  const { roomId, view, keys, isHost, me } = session;
  const { room, members, transfers, settlement } = view;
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
                      <Button
                        disabled={busy || locked}
                        onClick={() => {
                          const warning =
                            poolLeft > 0
                              ? ` 남은 회비 ${formatWon(poolLeft)}도 직접 전해 주고, '미리 보낸 돈'으로 적어 주세요.`
                              : '';
                          if (!window.confirm(`${member.name} 님에게 총무를 넘길까요?${warning}`)) {
                            return;
                          }
                          void run(() =>
                            api.patchRoom(
                              roomId,
                              keys,
                              { opId: createToken(), version: room.version },
                              { host_member_id: member.member_id },
                            ),
                          );
                        }}
                      >
                        총무 넘기기
                      </Button>
                      <Button
                        variant="danger"
                        disabled={busy || locked || net !== 0 || pending}
                        onClick={() => {
                          if (!window.confirm(`${member.name} 님을 방에서 뺄까요?`)) return;
                          void run(() =>
                            api.removeMember(roomId, member.member_id, keys, {
                              opId: createToken(),
                              version: member.version,
                            }),
                          );
                        }}
                      >
                        삭제
                      </Button>
                    </>
                  )}
                </div>
              )}
              {isHost && !member.is_host && (net !== 0 || pending) && (
                <p className="text-sm text-sub">
                  {net !== 0 ? (
                    <>
                      주고받을 돈(
                      <Won amount={Math.abs(net)} />
                      )이 남아 있어 삭제할 수 없어요.
                    </>
                  ) : (
                    '확인 대기 송금이 있어 삭제할 수 없어요.'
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
          label="멤버 추가"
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
