/** 참여자가 자기 계좌를 총무에게 보내는 시트. 초안은 이 컴포넌트의 메모리에만 있고 닫으면 사라진다. */
import { useRef, useState } from 'react';
import { EMPTY_ACCOUNT, requestContent } from '../../../lib/account-request';
import type { RoomMember } from '../../../lib/api-types';
import { createToken } from '../../../lib/ids';
import { accountLabel } from '../../../lib/saved-account';
import type { AccountDetails, SavedAccount } from '../../../lib/saved-account';
import { AccountFields } from '../../components/AccountFields';
import { SavedAccountList } from '../../components/SavedAccountList';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText } from '../../components/ui';
import { useAccount } from '../../hooks';
import { api } from '../../services';
import { showToast } from '../../toasts';
import { accountSummary, requestLabel } from './account-text';
import { useWrite } from './session';
import type { RoomSession } from './session';

/**
 * 부르는 쪽은 key 를 member_id 로만 정한다. 은행 앱에 다녀오면 방을 새로 읽는데, 그때 version 이 바뀌어도
 * 적던 내용이 남아야 한다.
 */
export function AccountRequestSheet({
  session,
  member,
  onClose,
}: {
  session: RoomSession;
  member: RoomMember;
  onClose: () => void;
}) {
  const { roomId, keys } = session;
  const { busy, error, setError, run } = useWrite(session);
  const signedIn = useAccount().username !== null;
  const [form, setForm] = useState<AccountDetails>(EMPTY_ACCOUNT);
  const [loaded, setLoaded] = useState<string | null>(null);
  /** 응답만 잃고 같은 내용을 다시 누르면 같은 ID 로 보낸다. 요청이 두 건 생기지 않는다. */
  const sent = useRef<{ content: string; opId: string; requestId: string } | null>(null);
  const summary = accountSummary(member);

  const change = (patch: Partial<AccountDetails>): void => {
    setError(null);
    setLoaded(null);
    setForm((now) => ({ ...now, ...patch }));
  };

  /** 폼만 채운다. 보내기는 확인하고 직접 누른다. */
  const load = (saved: SavedAccount): void => {
    const { bank, accountNo, holder, kakaopayLink } = saved;
    change({ bank, accountNo, holder, kakaopayLink });
    setLoaded(accountLabel(saved));
  };

  const send = (): void => {
    const result = requestContent(form);
    if ('problem' in result) return setError(result.problem);
    const content = JSON.stringify(result.content);
    if (sent.current?.content !== content) {
      sent.current = { content, opId: createToken(), requestId: createToken() };
    }
    const { opId, requestId } = sent.current;
    void run(() =>
      api.createAccountRequest(roomId, keys, opId, {
        request_id: requestId,
        member_id: member.member_id,
        ...result.content,
      }),
    ).then((ok) => {
      if (!ok) return;
      showToast('요청을 보냈어요. 총무가 승인하면 바뀌어요.');
      onClose();
    });
  };

  return (
    <Sheet
      title={requestLabel(member)}
      onClose={onClose}
      footer={
        <>
          <ErrorText>{error}</ErrorText>
          <Button variant="primary" disabled={busy} onClick={send}>
            {busy ? '보내는 중…' : '총무에게 요청 보내기'}
          </Button>
        </>
      }
    >
      <p className="text-sm text-sub">
        총무가 확인하고 승인하면 방의 계좌로 쓰여요. 승인하기 전에는 총무와 이 기기에서만 보여요.
      </p>
      {summary !== null && (
        <p className="text-sm font-semibold">
          지금 계좌: {summary}
          <span className="block font-normal text-sub">비워 둔 것은 지금 그대로 남아요.</span>
        </p>
      )}
      <SavedAccountList loadOnly disabled={busy} signedIn={signedIn} onLoad={load} />
      {loaded !== null && (
        <p role="status" className="text-sm font-semibold text-receive">
          {loaded} 계좌를 채웠어요. 확인하고 요청을 보내 주세요.
        </p>
      )}
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2 rounded-xl bg-page p-3">
        <AccountFields value={form} onChange={change} />
        <p className="text-sm text-sub">
          계좌와 카카오페이 링크 중 하나만 보내도 돼요. 링크는 카카오페이의 내 송금 코드에서 복사해
          주세요.
        </p>
      </fieldset>
    </Sheet>
  );
}
