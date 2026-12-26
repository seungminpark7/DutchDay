import type { ExpenseForm, QuickMember } from '../../../lib/quick';
import { AmountInput } from '../../components/AmountInput';
import { Remainder, Segmented } from '../../components/ui';

type SplitForm = Pick<ExpenseForm, 'splitType' | 'exact'>;

/** 균등하게 나눌지, 사람마다 금액을 적을지. */
export function SplitFields({
  form,
  participants,
  remainder,
  change,
  onEnter,
}: {
  form: SplitForm;
  participants: readonly QuickMember[];
  /** 아직 나누지 않은 금액. */
  remainder: number;
  change: (patch: Partial<SplitForm>) => void;
  onEnter: () => void;
}) {
  return (
    <>
      <Segmented
        label="나누기"
        value={form.splitType}
        options={[
          { value: 'equal', label: '균등' },
          { value: 'exact', label: '직접 지정' },
        ]}
        onChange={(splitType) => change({ splitType })}
      />
      {form.splitType === 'exact' && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          {participants.map((member) => (
            <AmountInput
              key={member.id}
              label={member.name}
              value={form.exact[member.id] ?? ''}
              onChange={(value) => change({ exact: { ...form.exact, [member.id]: value } })}
              onEnter={onEnter}
            />
          ))}
          <p
            role="status"
            className={`font-semibold ${remainder === 0 ? 'text-sub' : 'text-send'}`}
          >
            <Remainder remainder={remainder} />
          </p>
        </div>
      )}
    </>
  );
}
