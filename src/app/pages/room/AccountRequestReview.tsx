/** 참여자 한 명에게 온 계좌 요청. 총무가 원문을 지금 계좌와 견줘 보고 승인하거나 거절한다. */
import { useState } from 'react';
import { newAccountLabel, reviewRequest } from '../../../lib/account-request';
import type { AccountLine } from '../../../lib/account-request';
import type {
  AccountRequestDetail,
  AccountRequestsView,
  AccountRequestView,
  RoomMember,
} from '../../../lib/api-types';
import { timeLabel } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { withHonorific } from '../../../lib/names';
import { ConfirmButton } from '../../components/Confirm';
import { Button, ErrorText } from '../../components/ui';
import { api } from '../../services';
import { showToast } from '../../toasts';
import type { RoomSession, useWrite } from './session';
import type { useOriginals } from './useOriginals';

const warning = 'text-sm font-semibold text-send';

function AccountBlock({ title, lines }: { title: string; lines: readonly AccountLine[] }) {
  return (
    <section aria-label={title} className="rounded-xl border border-line bg-card p-3">
      <h4 className="text-sm font-bold text-sub">{title}</h4>
      {lines.length === 0 ? (
        <p className="mt-1">등록된 계좌가 없어요.</p>
      ) : (
        <dl className="mt-1 flex flex-col gap-1">
          {lines.map(({ label, value, changed }) => (
            <div key={label} className="flex items-start gap-2">
              <dt className="w-20 shrink-0 text-sm leading-6 text-sub">{label}</dt>
              <dd className="min-w-0 flex-1 font-semibold wrap-anywhere">{value}</dd>
              {changed && (
                <span className="shrink-0 rounded-full bg-send px-2 py-0.5 text-xs font-bold text-white">
                  변경
                </span>
              )}
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function Comparison({ detail }: { detail: AccountRequestDetail }) {
  const { current, requested, kept, holderChange } = reviewRequest(detail);
  return (
    <>
      <AccountBlock title="지금 계좌" lines={current} />
      <AccountBlock title="새로 요청한 계좌" lines={requested} />
      {kept !== null && <p className="text-sm text-sub">{kept}</p>}
      {holderChange && (
        <p className={warning}>
          예금주가 바뀌어요: {holderChange.from} → {holderChange.to}. 다른 사람의 계좌가 아닌지 꼭
          확인해 주세요.
        </p>
      )}
    </>
  );
}

/** 승인과 거절. 한쪽을 묻는 동안에는 다른 쪽을 숨긴다. */
function RequestActions({
  name,
  detail,
  busy,
  onApprove,
  onReject,
}: {
  name: string;
  detail: AccountRequestDetail | undefined;
  busy: boolean;
  onApprove: (memberVersion: number) => void;
  onReject: () => void;
}) {
  const [asking, setAsking] = useState<'approve' | 'reject' | null>(null);
  const account = detail ? newAccountLabel(detail) : null;
  return (
    <div className="flex flex-wrap gap-2">
      {asking !== 'reject' && (
        <ConfirmButton
          className="flex-1 whitespace-nowrap"
          disabled={busy || !detail}
          danger={false}
          question={
            account === null
              ? `${name}의 카카오페이 링크를 요청한 것으로 바꿀까요?`
              : `${name}의 계좌를 ${account}로 바꿀까요?${
                  detail?.kakaopay_link ? ' 카카오페이 링크도 요청한 것으로 바뀌어요.' : ''
                }`
          }
          confirmLabel="승인하기"
          onAsking={(on) => setAsking(on ? 'approve' : null)}
          onConfirm={() => {
            if (detail) onApprove(detail.member_version);
          }}
        >
          승인
        </ConfirmButton>
      )}
      {asking !== 'approve' && (
        <ConfirmButton
          variant="danger"
          className="flex-1 border border-line bg-card whitespace-nowrap"
          disabled={busy}
          question={`${name}의 계좌 요청을 거절할까요? 요청은 바로 지워져요.`}
          confirmLabel="거절하기"
          onAsking={(on) => setAsking(on ? 'reject' : null)}
          onConfirm={onReject}
        >
          거절
        </ConfirmButton>
      )}
    </div>
  );
}

export function AccountRequestReview({
  session: { roomId, view, keys },
  member,
  requests,
  originals: { data, error, retry },
  write: { busy, run },
}: {
  session: RoomSession;
  member: RoomMember;
  /** 이 참여자에게 온 요청. 하나 이상이다. */
  requests: readonly AccountRequestView[];
  /** 총무 전용 API 로 받은 원문. 받기 전에는 승인할 수 없다. */
  originals: ReturnType<typeof useOriginals<AccountRequestsView>>;
  /** 부모가 들고 있다. 처리한 요청이 사라져도 실패한 까닭이 남는다. */
  write: ReturnType<typeof useWrite>;
}) {
  const name = withHonorific(member.name);
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-page p-3">
      {requests.length > 1 && (
        <p className={warning}>
          이 참여자에게 온 요청이 {requests.length}건이에요. 하나를 승인하면 나머지는 지워져요.
        </p>
      )}
      <p className="text-sm font-semibold">
        초대 링크를 가진 누구나 보낼 수 있어요. 본인에게 확인해 주세요.
      </p>
      {error !== null && (
        <>
          <ErrorText>요청한 계좌를 불러오지 못했어요. {error}</ErrorText>
          <Button onClick={retry}>다시 불러오기</Button>
        </>
      )}
      {requests.map((request) => {
        const detail = data?.requests.find((item) => item.request_id === request.request_id);
        const title = `계좌 요청 · ${timeLabel(request.created_at, new Date())}`;
        return (
          <section
            key={request.request_id}
            aria-label={title}
            className="flex flex-col gap-2 border-t border-line pt-3"
          >
            <h4 className="text-sm font-bold text-accent">{title}</h4>
            {detail ? (
              <Comparison detail={detail} />
            ) : (
              error === null && (
                <p role="status" className="text-sm text-sub">
                  요청한 계좌를 불러오는 중… 불러온 뒤에 승인할 수 있어요.
                </p>
              )
            )}
            <RequestActions
              // 방이 바뀌면 묻던 것을 거둔다. 본 것과 다른 내용을 승인하지 않게 한다.
              key={detail ? view.room.revision : 'waiting'}
              name={name}
              detail={detail}
              busy={busy}
              onApprove={(memberVersion) =>
                void run(() =>
                  api.approveAccountRequest(
                    roomId,
                    request.request_id,
                    keys,
                    createToken(),
                    memberVersion,
                  ),
                ).then((ok) => {
                  if (ok) showToast(`${name}의 계좌를 바꿨어요.`);
                })
              }
              onReject={() =>
                void run(() =>
                  api.removeAccountRequest(roomId, request.request_id, keys, createToken()),
                ).then((ok) => {
                  if (ok) showToast('계좌 요청을 거절했어요.');
                })
              }
            />
          </section>
        );
      })}
    </div>
  );
}
