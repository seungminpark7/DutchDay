import { useRef, useState } from 'react';
import { defaultQuickTitle } from '../../lib/format';
import { myDefaultName } from '../../lib/quick';
import type { QuickDraft } from '../../lib/quick';
import { isPristine } from '../../lib/quick-setup';
import { loadRoomDefaults } from '../../lib/room-defaults';
import { ConfirmPanel } from '../components/Confirm';
import { HomeLink } from '../components/HomeLink';
import { RoundingHint } from '../components/RoundingHint';
import { Button, Card, Segmented, Switch } from '../components/ui';
import { storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';
import { showToast } from '../toasts';
import { ExpenseFormCard } from './quick/ExpenseFormCard';
import type { ExpenseFormHandle } from './quick/ExpenseFormCard';
import { ExpenseListCard } from './quick/ExpenseListCard';
import { MembersCard } from './quick/MembersCard';
import { QuickSetup } from './quick/QuickSetup';
import { ResultCard } from './quick/ResultCard';
import { ShareCard } from './quick/ShareCard';

export function QuickPage() {
  const { draft, publishing, update, reset } = useQuickStore();
  const fallbackTitle = defaultQuickTitle(new Date());
  /** 직접 바꾼 계산 방식은 새 방 기본 설정이 덮어쓰지 않는다. */
  const choose = (patch: Partial<QuickDraft>) =>
    update((current) => ({ ...current, ...patch, settingsTouched: true }));
  const [asking, setAsking] = useState(false);
  const expenseForm = useRef<ExpenseFormHandle>(null);
  // 이어서 할 것이 있으면 묻지 않는다. 화면에서 친구를 모두 빼도 위저드로 돌아가지 않는다.
  const [setup, setSetup] = useState(() =>
    isPristine(draft, myDefaultName(loadRoomDefaults(storage))),
  );
  return (
    <main className="flex flex-col gap-3">
      <header className="flex items-center gap-1 py-2">
        <HomeLink />
        <h1 className="mr-auto text-xl font-bold">빠른 정산</h1>
        {!setup && (
          <Button
            variant="plain"
            disabled={publishing || draft.pending !== null}
            onClick={() => setAsking(true)}
          >
            초기화
          </Button>
        )}
      </header>
      {asking && (
        <ConfirmPanel
          question="입력한 내용을 모두 지우고 초기화할까요?"
          confirmLabel="모두 지우기"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            reset();
            setSetup(true);
            showToast('모두 지웠어요. 새로 시작해 보세요.');
          }}
        />
      )}
      {setup ? (
        <QuickSetup onDone={() => setSetup(false)} />
      ) : (
        <>
          {/* 저장을 시작한 뒤에는 보낸 내용과 화면이 달라지지 않게 편집을 막는다. */}
          <fieldset disabled={draft.pending !== null} className="flex min-w-0 flex-col gap-3">
            <MembersCard />
            <ExpenseFormCard ref={expenseForm} />
            <ExpenseListCard />
            <Card title="계산 방식">
              <Segmented
                label="금액 맞춤 단위"
                value={draft.roundingUnit}
                options={[
                  { value: 1, label: '1원' },
                  { value: 10, label: '10원' },
                  { value: 100, label: '100원' },
                  { value: 1000, label: '1000원' },
                ]}
                onChange={(roundingUnit) => choose({ roundingUnit })}
              />
              <Segmented
                label="금액 맞춤 방식"
                disabled={draft.roundingUnit === 1}
                value={draft.roundingMode}
                options={[
                  { value: 'nearest', label: '반올림' },
                  { value: 'floor', label: '내림' },
                  { value: 'ceil', label: '올림' },
                ]}
                onChange={(roundingMode) => choose({ roundingMode })}
              />
              <RoundingHint unit={draft.roundingUnit} mode={draft.roundingMode} />
              <Switch
                label="송금 횟수 줄이기"
                description="켜면 친구끼리 직접 보내 송금 횟수를 줄여요. 끄면 총무 한 명에게 모아서 정산해요."
                checked={draft.mergeTransfers}
                onChange={(mergeTransfers) => choose({ mergeTransfers })}
              />
            </Card>
          </fieldset>
          {draft.expenses.length > 0 && (
            <ResultCard draft={draft} title={draft.title.trim() || fallbackTitle} />
          )}
          <ShareCard
            fallbackTitle={fallbackTitle}
            submitForm={() => expenseForm.current?.submit() ?? false}
          />
        </>
      )}
    </main>
  );
}
