import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { publishSteps } from '../../../lib/publish';
import { TITLE_MAX } from '../../../lib/text';
import { ConfirmButton, ConfirmPanel } from '../../components/Confirm';
import { Button, Card, ErrorText, TextInput } from '../../components/ui';
import { useQuickStore } from '../../stores/useQuickStore';

export function ShareCard({ fallbackTitle }: { fallbackTitle: string }) {
  const navigate = useNavigate();
  const { draft, publishing, publish, update, cancelPublish } = useQuickStore();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const { pending } = draft;

  const save = async (): Promise<void> => {
    setAsking(false);
    setError(null);
    const result = await publish(draft.title.trim() || fallbackTitle);
    if (result.ok) await navigate(`/room/${result.value}`);
    else setError(result.message);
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
      <ErrorText>{error}</ErrorText>
      {asking ? (
        <ConfirmPanel
          question="입력 중인 지출은 저장되지 않아요. 그래도 저장할까요?"
          confirmLabel="그대로 저장"
          danger={false}
          onCancel={() => setAsking(false)}
          onConfirm={() => void save()}
        />
      ) : (
        <Button
          variant="primary"
          disabled={publishing}
          onClick={() => {
            // "지출 추가"를 누르지 않은 입력은 저장되지 않으므로 먼저 알린다.
            if (pending === null && draft.form.amount !== '') setAsking(true);
            else void save();
          }}
        >
          {publishing ? '저장 중…' : pending ? '이어서 저장' : '공유 방으로 저장'}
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
