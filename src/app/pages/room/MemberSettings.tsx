/**
 * 참여자와 계좌 관리. 총무만 고칠 수 있고, 참여자는 읽거나 자기 계좌를 총무에게 요청한다.
 * 한 사람은 한 줄이고, 고치는 항목은 '관리'로 한 번에 한 사람만 펼친다.
 * 계좌번호 입력값은 컴포넌트 상태에만 둔다. '계좌 저장하기'를 켜고 저장한 때만 기기(로그인했으면 계정)에 남긴다.
 */
import { useState } from 'react';
import type { RoomKeys } from '../../../lib/api';
import type { AccountRequestView, PatchMemberBody, RoomMember } from '../../../lib/api-types';
import { accountProblem } from '../../../lib/banks';
import { handOver } from '../../../lib/handover';
import { formatWon } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { isSubmitEnter } from '../../../lib/ime';
import { nameProblem } from '../../../lib/quick';
import { isKakaoPayLink, KAKAO_LINK_PROBLEM } from '../../../lib/kakaopay';
import { ONE_PORTION, portionLabel, PORTIONS } from '../../../lib/expense-form';
import { withHonorific } from '../../../lib/names';
import { ALIAS_MAX, MAX_SAVED_ACCOUNTS } from '../../../lib/preset-limits';
import { activeMembers, isPending, poolOf } from '../../../lib/room-view';
import { aliasProblem, memberAccountPatch, putAccount } from '../../../lib/saved-account';
import { NAME_MAX } from '../../../lib/text';
import type { AccountDetails, SavedAccount, SavedAccounts } from '../../../lib/saved-account';
import { AccountFields } from '../../components/AccountFields';
import { ConfirmButton } from '../../components/Confirm';
import { NameAdder } from '../../components/NameAdder';
import { SavedAccountList } from '../../components/SavedAccountList';
import { Button, Checkbox, ErrorText, SelectInput, TextInput, Won } from '../../components/ui';
import { failureMessage, useAccount, usePresets } from '../../hooks';
import { api, handovers, rooms, savedAccounts } from '../../services';
import { showToast } from '../../toasts';
import { accountSummary, requestLabel, requestSummary } from './account-text';
import { AccountRequestReview } from './AccountRequestReview';
import { useWrite } from './session';
import type { RoomSession } from './session';
import { useOriginals } from './useOriginals';

const loadRequests = (roomId: string, keys: RoomKeys) => api.getAccountRequests(roomId, keys);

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
    <div className="flex flex-col gap-2 rounded-xl bg-card p-3">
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

/** 오타나 '친구 1' 같은 임시 이름을 고친다. 지출과 송금은 ID 로 이어져 있어 그대로다. */
function NameForm({
  session: { roomId, keys, view },
  member,
  write: { busy, error, setError, run },
}: {
  session: RoomSession;
  member: RoomMember;
  write: ReturnType<typeof useWrite>;
}) {
  const [name, setName] = useState(member.name);

  const save = (): void => {
    const next = name.trim();
    if (next === member.name) return setError(null);
    const others = activeMembers(view.members)
      .filter((item) => item.member_id !== member.member_id)
      .map((item) => item.name);
    const problem = nameProblem(next, others);
    if (problem) return setError(problem);
    void run(() =>
      api.patchMember(
        roomId,
        member.member_id,
        keys,
        { opId: createToken(), version: member.version },
        { name: next },
      ),
    ).then((ok) => {
      if (ok) showToast('이름을 바꿨어요.');
    });
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-end gap-2">
        <TextInput
          label="새 이름"
          maxLength={NAME_MAX}
          value={name}
          enterKeyHint="done"
          onChange={(event) => {
            setError(null);
            setName(event.target.value);
          }}
          onKeyDown={(event) => {
            if (isSubmitEnter(event.nativeEvent) && !busy) save();
          }}
        />
        <Button className="shrink-0 whitespace-nowrap" disabled={busy} onClick={save}>
          이름 저장
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

/** 새 지출을 적을 때 이 사람에게 먼저 채워 두는 인분. 이미 적은 지출은 바꾸지 않는다. */
function RatioForm({
  session: { roomId, keys },
  member,
  write: { busy, error, run },
  onDone,
}: {
  session: RoomSession;
  member: RoomMember;
  write: ReturnType<typeof useWrite>;
  onDone: () => void;
}) {
  const [weight, setWeight] = useState(member.default_weight);

  const save = (): void => {
    void run(() =>
      api.patchMember(
        roomId,
        member.member_id,
        keys,
        { opId: createToken(), version: member.version },
        { default_weight: weight },
      ),
    ).then((ok) => {
      if (ok) onDone();
    });
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-card p-3">
      <p className="text-sm text-sub">
        이미 적은 지출은 바뀌지 않고, 앞으로 추가하는 새 지출부터 적용돼요.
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
      <Button disabled={busy || weight === member.default_weight} onClick={save}>
        저장
      </Button>
    </div>
  );
}

/** 이 기기에서 보내 승인을 기다리는 요청과 취소 버튼. */
function MyRequest({
  request,
  busy,
  onCancel,
}: {
  request: AccountRequestView;
  busy: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
      <p className="text-sm">
        <span className="mr-2 inline-block rounded-full bg-accent px-2 py-0.5 text-xs font-bold whitespace-nowrap text-white">
          승인 대기
        </span>
        <span className="font-semibold wrap-anywhere">{requestSummary(request)}</span>
      </p>
      <ConfirmButton
        variant="danger"
        className="border border-line bg-card"
        disabled={busy}
        question="보낸 계좌 요청을 취소할까요?"
        confirmLabel="요청 취소하기"
        cancelLabel="그대로 두기"
        onConfirm={onCancel}
      >
        요청 취소
      </ConfirmButton>
      <p className="text-sm text-sub">
        이 기기에서만 취소할 수 있어요. 안 되면 총무에게 거절을 부탁하세요.
      </p>
    </div>
  );
}

export function MemberSettings({
  session,
  onPickName,
  onRequest,
  onHandedOver,
}: {
  session: RoomSession;
  onPickName: () => void;
  /** 참여자가 자기 계좌를 총무에게 보내는 시트를 연다. */
  onRequest: (memberId: string) => void;
  /** 총무를 넘겼다. 새 총무 링크를 전달하는 카드는 방 화면에 있다. */
  onHandedOver: () => void;
}) {
  const { roomId, view, keys, isHost, handingOver, me, keepMe, reload } = session;
  const { room, members, transfers, settlement } = view;
  const waiting = view.expenses.filter(isPending);
  const { busy, error, run } = useWrite(session);
  // 넘기고 나면 총무 키가 바뀌므로 키부터 다시 확인한다.
  const handing = useWrite({
    ...session,
    refresh: async () => {
      await reload();
      return undefined;
    },
  });
  const nameWrite = useWrite(session);
  const account = useWrite(session);
  const ratio = useWrite(session);
  const quickFill = useWrite(session);
  const requestWrite = useWrite(session);
  /** 마지막으로 계좌 요청을 처리한 사람. 요청이 사라진 뒤에도 그 줄에 까닭을 보인다. */
  const [handled, setHandled] = useState('');
  /** 옛 서버는 이 항목을 보내지 않는다. 그때는 계좌 요청을 모두 숨긴다. */
  const requests = view.account_requests;
  const originals = useOriginals(session, isHost && (requests?.length ?? 0) > 0, loadRequests);
  const mine = usePresets(savedAccounts).value[0];
  /** 펼친 사람과, 그 카드 안에서 연 폼. */
  const [open, setOpen] = useState<{ id: string; form: 'account' | 'ratio' | null } | null>(null);
  const poolLeft = poolOf(view).left;
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const active = activeMembers(members);
  const locked = room.is_locked;

  const show = (next: typeof open): void => {
    for (const write of [nameWrite, account, ratio, quickFill]) write.setError(null);
    setOpen(next);
  };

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

  const giveHost = (member: RoomMember): void => {
    const mine = member.member_id === me;
    // 응답을 못 받아도 서버에서는 넘어갔을 수 있어 보내기 전에 정해 둔다.
    keepMe();
    // 역할만 넘기던 옛 화면에서 넘긴 방은 총무 키가 이미 나에게 있다.
    const work =
      mine && !handingOver
        ? () =>
            api.patchRoom(
              roomId,
              keys,
              { opId: createToken(), version: room.version },
              { host_member_id: member.member_id },
            )
        : () => handOver({ api, rooms, handovers }, roomId, keys, room.version, member.member_id);
    void handing.run(work).then((ok) => {
      if (!ok) {
        // 앞서 응답을 잃은 넘기기가 이미 끝나 있었다. 새 총무 링크를 전달하는 카드를 가리지 않게 닫는다.
        const moved = handovers.get(roomId);
        if (moved?.hostKey !== undefined && !moved.next && moved.hostKey !== keys.hostKey) {
          onHandedOver();
        }
        return;
      }
      if (mine) showToast('이제 내가 총무예요.');
      else onHandedOver();
    });
  };
  const handoverQuestion = (member: RoomMember): string =>
    member.member_id === me
      ? `내가 총무를 맡을까요?${handingOver ? ' 앞서 만든 새 총무 링크는 쓸 수 없게 돼요.' : ''}`
      : [
          `${withHonorific(member.name)}에게 총무를 넘길까요? 새 총무 링크가 만들어지고, 지금 총무 링크는 쓸 수 없어요.`,
          view.push && '켜 둔 승인 요청 알림은 모든 기기에서 꺼져요.',
          poolLeft > 0 &&
            `남은 회비 ${formatWon(poolLeft)}도 직접 전해 주고, '미리 보낸 돈'으로 적어 주세요.`,
        ]
          .filter(Boolean)
          .join(' ');

  return (
    <div className="flex flex-col gap-3">
      {requests && !isHost && me === '' && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          <p className="text-sm">내 이름을 고르면 총무에게 내 계좌를 보낼 수 있어요.</p>
          <Button onClick={onPickName}>내 이름 고르기</Button>
        </div>
      )}
      <ul className="flex flex-col gap-3">
        {active.map((member) => {
          const memberRequests =
            requests?.filter((item) => item.member_id === member.member_id) ?? [];
          const mineSent = isHost ? undefined : memberRequests.find((item) => item.is_mine);
          const net =
            settlement.balances.find((row) => row.member_id === member.member_id)?.raw_net_krw ?? 0;
          const pending = transfers.some(
            (item) =>
              item.status === 'pending' &&
              (item.from_member_id === member.member_id || item.to_member_id === member.member_id),
          );
          const inWaiting = waiting.some(
            ({ payer_id, payers = [], shares }) =>
              payer_id === member.member_id ||
              [...payers, ...shares].some((item) => item.member_id === member.member_id),
          );
          const expanded = isHost && open?.id === member.member_id;
          const form = expanded ? open.form : null;
          const hasAccount = Boolean(member.bank) || member.has_kakaopay;
          const toggle = (next: 'account' | 'ratio') =>
            show({ id: member.member_id, form: form === next ? null : next });
          return (
            <li
              key={member.member_id}
              aria-label={member.name}
              className="flex flex-col gap-2 border-b border-line pb-3 last:border-0"
            >
              <div className="flex items-center gap-3">
                <p className="min-w-0 flex-1">
                  <span className="font-semibold break-words">{member.name}</span>
                  {member.is_host && (
                    <span className="ml-2 text-xs font-bold text-accent">총무</span>
                  )}
                  {/* 이름이 '나'면 같은 글자의 배지를 겹쳐 붙이지 않는다. */}
                  {member.member_id === me && member.name !== '나' && (
                    <span className="ml-2 text-xs font-bold text-sub">나</span>
                  )}
                  {/* 길면 계좌 쪽을 줄이고 분담 비율은 남긴다. */}
                  <span className="flex text-sm text-sub">
                    <span className="truncate">
                      {member.bank ? '' : '계좌 없음'}
                      {!member.bank && member.has_kakaopay && ' · '}
                      {accountSummary(member)}
                    </span>
                    {member.default_weight !== ONE_PORTION && (
                      <span className="shrink-0 whitespace-pre">
                        {` · 기본 ${portionLabel(member.default_weight)}`}
                      </span>
                    )}
                  </span>
                </p>
                {isHost && (
                  <Button
                    className="shrink-0 whitespace-nowrap"
                    aria-expanded={expanded}
                    aria-label={`${member.name} ${expanded ? '닫기' : '관리'}`}
                    onClick={() => show(expanded ? null : { id: member.member_id, form: null })}
                  >
                    {expanded ? '닫기' : '관리'}
                  </Button>
                )}
              </div>
              {requests && !isHost && member.member_id === me && !member.is_host && !mineSent && (
                <Button onClick={() => onRequest(member.member_id)}>{requestLabel(member)}</Button>
              )}
              {mineSent && (
                <MyRequest
                  request={mineSent}
                  busy={requestWrite.busy}
                  onCancel={() => {
                    setHandled(member.member_id);
                    void requestWrite
                      .run(() =>
                        api.removeAccountRequest(roomId, mineSent.request_id, keys, createToken()),
                      )
                      .then((ok) => {
                        if (ok) showToast('계좌 요청을 취소했어요.');
                      });
                  }}
                />
              )}
              {isHost && memberRequests.length > 0 && (
                <AccountRequestReview
                  session={session}
                  member={member}
                  requests={memberRequests}
                  originals={originals}
                  write={{
                    ...requestWrite,
                    run: (work) => {
                      setHandled(member.member_id);
                      return requestWrite.run(work);
                    },
                  }}
                />
              )}
              {handled === member.member_id && <ErrorText>{requestWrite.error}</ErrorText>}
              {expanded && (
                <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
                  {/* 아래 폼들은 형제라 key 가 겹치면 칸이 두 벌로 남는다. */}
                  {!locked && (
                    <NameForm
                      key={`name-${member.version}`}
                      session={session}
                      member={member}
                      write={nameWrite}
                    />
                  )}
                  <Button aria-expanded={form === 'account'} onClick={() => toggle('account')}>
                    {hasAccount ? '계좌 · 카카오페이 수정' : '계좌 · 카카오페이 등록'}
                  </Button>
                  {mine && member.member_id === me && !member.bank && (
                    <Button
                      disabled={quickFill.busy}
                      onClick={() =>
                        void quickFill
                          .run(() =>
                            api.patchMember(
                              roomId,
                              member.member_id,
                              keys,
                              { opId: createToken(), version: member.version },
                              memberAccountPatch(mine),
                            ),
                          )
                          .then((ok) => {
                            if (!ok) return;
                            setOpen({ id: member.member_id, form: null });
                            showToast('대표 계좌를 넣었어요.');
                          })
                      }
                    >
                      대표 계좌 바로 넣기
                    </Button>
                  )}
                  {member.member_id === me && <ErrorText>{quickFill.error}</ErrorText>}
                  {form === 'account' && (
                    <AccountForm
                      key={`account-${member.version}`}
                      session={session}
                      member={member}
                      write={account}
                      onDone={() => setOpen({ id: member.member_id, form: null })}
                    />
                  )}
                  <Button aria-expanded={form === 'ratio'} onClick={() => toggle('ratio')}>
                    기본 분담 비율
                  </Button>
                  {form === 'ratio' && (
                    <RatioForm
                      key={`ratio-${member.version}`}
                      session={session}
                      member={member}
                      write={ratio}
                      onDone={() => setOpen({ id: member.member_id, form: null })}
                    />
                  )}
                  {!member.is_host && !locked && (
                    <>
                      <div className="flex flex-wrap gap-2 border-t border-line pt-2">
                        <ConfirmButton
                          variant="plain"
                          className="flex-1 whitespace-nowrap"
                          disabled={busy || handing.busy}
                          danger={false}
                          question={handoverQuestion(member)}
                          confirmLabel={member.member_id === me ? '맡기' : '넘기기'}
                          onConfirm={() => giveHost(member)}
                        >
                          {member.member_id === me ? '내가 총무 맡기' : '총무 넘기기'}
                        </ConfirmButton>
                        <ConfirmButton
                          variant="danger"
                          className="flex-1 whitespace-nowrap disabled:opacity-40"
                          disabled={busy || handing.busy || net !== 0 || pending || inWaiting}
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
                      </div>
                      {(net !== 0 || pending || inWaiting) && (
                        <p className="text-xs text-sub">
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
                    </>
                  )}
                </div>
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
      <ErrorText>{error ?? handing.error}</ErrorText>
    </div>
  );
}
