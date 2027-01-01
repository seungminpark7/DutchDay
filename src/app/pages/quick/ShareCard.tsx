import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { publishSteps } from '../../../lib/publish';
import { putNewHostAccount } from '../../../lib/saved-account';
import { TITLE_MAX } from '../../../lib/text';
import { ConfirmButton, ConfirmPanel } from '../../components/Confirm';
import { MyAccountCheckbox } from '../../components/MyAccountCheckbox';
import { Button, Card, ErrorText, TextInput } from '../../components/ui';
import { useMainAccount } from '../../hooks';
import { ACCOUNT_LOAD_FAILED, ACCOUNT_LOADING, ACCOUNT_NOT_SAVED } from '../../messages';
import { ringNewRoom } from '../../push-hooks';
import { api } from '../../services';
import { leaveSheetHistory } from '../../sheet-history';
import { useQuickStore } from '../../stores/useQuickStore';
import { showToast } from '../../toasts';

export function ShareCard({
  fallbackTitle,
  submitForm,
}: {
  fallbackTitle: string;
  /** 입력 중인 지출을 목록에 넣는다. 넣지 못하면 까닭을 보이고 고칠 칸으로 옮긴 뒤 false 를 돌려준다. */
  submitForm: () => boolean;
}) {
  const navigate = useNavigate();
  const { draft, publishing, publish, update, cancelPublish } = useQuickStore();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const { pending } = draft;
  const { mine, waiting, failed } = useMainAccount();
  const [withAccount, setWithAccount] = useState(true);
  /** 방을 만든 뒤 계좌를 넣는 동안. 그 사이에 방이 하나 더 만들어지지 않게 막는다. */
  const [finishing, setFinishing] = useState(false);
  const busy = publishing || finishing;

  const save = async (): Promise<void> => {
    setAsking(false);
    setError(null);
    // 저장이 끝나면 초안이 비워지므로 총무의 ID 와 키를 먼저 잡아 둔다.
    const { inviteKey, hostKey, members } = draft;
    const host = members[0];
    setFinishing(true);
    const result = await publish(draft.title.trim() || fallbackTitle);
    if (!result.ok) {
      setFinishing(false);
      return setError(result.message);
    }
    if (mine && withAccount && host) {
      // 방은 이미 만들어졌다. 계좌를 넣지 못해도 방으로 들어간다.
      await putNewHostAccount(
        api,
        { roomId: result.value, inviteKey, hostKey, memberId: host.id },
        mine,
      ).catch(() => showToast(ACCOUNT_NOT_SAVED));
    }
    ringNewRoom(result.value, hostKey);
    // 비워진 빠른 정산 화면은 기록에 남기지 않는다. 방에서 뒤로가기를 누르면 그 전 화면이다.
    await leaveSheetHistory();
    await navigate(`/room/${result.value}`, { replace: true });
  };

  return (
    <Card title="공유 방으로 저장">
      {pending === null ? (
        <>
          <p className="text-sm text-sub">
            {draft.expenses.length > 0
              ? '저장하면 링크로 함께 볼 수 있어요.'
              : '지출이 없어도 지금 참여자로 방을 만들 수 있어요. 저장하면 링크로 함께 기록해요.'}
          </p>
          <TextInput
            label="방 이름"
            placeholder={fallbackTitle}
            maxLength={TITLE_MAX}
            value={draft.title}
            onChange={(event) => {
              const title = event.target.value;
              update((current) => ({ ...current, title }));
            }}
          />
        </>
      ) : (
        <p role="status">
          {publishing ? '저장하는 중이에요' : '저장이 끝나지 않았어요'} ({pending.done}/
          {publishSteps(pending)})
        </p>
      )}
      {mine && (
        <fieldset disabled={busy} className="min-w-0">
          <MyAccountCheckbox account={mine} checked={withAccount} onChange={setWithAccount} />
        </fieldset>
      )}
      {failed && <p className="text-sm text-sub">{ACCOUNT_LOAD_FAILED}</p>}
      <ErrorText>{error}</ErrorText>
      {asking ? (
        <ConfirmPanel
          question="입력 중인 지출은 저장되지 않아요. 그래도 저장할까요?"
          confirmLabel="그대로 저장"
          danger={false}
          onCancel={() => setAsking(false)}
          onConfirm={() => void save()}
          extra={{
            // 고치던 지출이면 새로 더하지 않고 고친 내용을 넣는다.
            label: draft.form.editingId ? '지출 수정 후 저장' : '지출 추가 후 저장',
            onClick: () => {
              setAsking(false);
              if (submitForm()) void save();
            },
          }}
        />
      ) : (
        <Button
          variant="primary"
          disabled={busy || waiting}
          onClick={() => {
            // "지출 추가"를 누르지 않은 입력은 저장되지 않으므로 먼저 알린다.
            if (pending === null && draft.form.amount !== '') setAsking(true);
            else void save();
          }}
        >
          {busy
            ? '저장 중…'
            : waiting
              ? ACCOUNT_LOADING
              : pending
                ? '이어서 저장'
                : '공유 방으로 저장'}
        </Button>
      )}
      {pending && !publishing && (
        <ConfirmButton
          variant="plain"
          question="저장을 그만두고 다시 고칠까요? 일부가 저장된 방은 최근 정산 방에 남을 수 있어요."
          confirmLabel="그만두고 고치기"
          onConfirm={cancelPublish}
        >
          저장 취소하고 수정하기
        </ConfirmButton>
      )}
    </Card>
  );
}
