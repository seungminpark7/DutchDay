/** 지출 시트의 '더 보기': 날짜·차수, 통화, 나누기, 혼자 먹은 것, 환불, 메모. 회비는 결제한 사람 칩에서 고른다. */
import { Fragment, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import type { RoomExpense, RoomMember } from '../../../lib/api-types';
import {
  CURRENCIES,
  formatRate,
  isFxCurrency,
  parseRate,
  quoteLabel,
  rateHint,
} from '../../../lib/currency';
import {
  changeCurrency,
  MEMO_MAX,
  participantsOf,
  PORTIONS,
  portionLabel,
  portionOf,
  previewShares,
  remainderOf,
} from '../../../lib/expense-form';
import type { SheetForm } from '../../../lib/expense-form';
import { isSubmitEnter } from '../../../lib/ime';
import { ROUND_LABEL_MAX } from '../../../lib/text';
import { AmountInput, AmountList } from '../../components/AmountInput';
import {
  Segmented,
  SelectBox,
  SelectInput,
  Switch,
  TextInput,
  Won,
  Remainder,
} from '../../components/ui';
import { focusField } from '../../focus-next';

/** 표에 없는 인분(API 로 넣은 값)도 그대로 보여 준다. */
const portionOptions = (current: number) =>
  PORTIONS.some((item) => item.value === current)
    ? PORTIONS
    : [...PORTIONS, { value: current, label: portionLabel(current) }];

export function ExpenseOptions({
  form,
  members,
  expenses,
  change,
  onEnter,
  round = true,
}: {
  form: SheetForm;
  members: readonly RoomMember[];
  /** 마지막에 쓴 환율을 찾는 데 쓴다. */
  expenses: readonly RoomExpense[];
  change: (patch: Partial<SheetForm>) => void;
  onEnter: () => void;
  /** 차수 칸을 다른 곳에 둔 화면에서는 끈다. */
  round?: boolean;
}) {
  const participants = participantsOf(form, members);
  const remainder = remainderOf(form, members);
  const hasDeduction = participants.some((member) => form.deductions[member.member_id]);
  /** 입력 도중에 접히지 않게, 처음 펼칠지만 정한다. */
  const [deductionOpen] = useState(hasDeduction);
  const preview = form.splitType === 'weight' || hasDeduction ? previewShares(form, members) : null;
  const enter = (event: KeyboardEvent): void => {
    if (!isSubmitEnter(event.nativeEvent)) return;
    event.preventDefault();
    onEnter();
  };

  const hint = form.currency === '' ? null : rateHint(form.rate, form.currency);

  const rateInput = useRef<HTMLInputElement>(null);
  /** 사용자가 직접 고를 때만 불린다. 시트를 열거나 영수증·음성으로 채울 때는 초점을 옮기지 않는다. */
  const pickCurrency = (value: string): void => {
    const currency = isFxCurrency(value) ? value : '';
    // 환율 칸은 외화일 때만 있다. 키보드가 열리도록 고른 그 순간에 먼저 그리고 초점을 옮긴다.
    flushSync(() => change(changeCurrency(form, currency, expenses)));
    if (currency !== '') focusField(rateInput.current);
  };

  return (
    <>
      <div className={round ? 'grid grid-cols-2 gap-2' : 'flex'}>
        <TextInput
          label="날짜"
          data-field="date"
          type="date"
          value={form.date}
          onChange={(event) => change({ date: event.target.value })}
        />
        {round && (
          <TextInput
            label="차수"
            data-field="roundLabel"
            placeholder="1차"
            maxLength={ROUND_LABEL_MAX}
            value={form.roundLabel}
            enterKeyHint="done"
            onChange={(event) => change({ roundLabel: event.target.value })}
            onKeyDown={enter}
          />
        )}
      </div>

      <SelectInput
        label="통화"
        value={form.currency}
        onChange={(event) => pickCurrency(event.target.value)}
      >
        <option value="">원화 (KRW)</option>
        {CURRENCIES.map(({ code, name }) => (
          <option key={code} value={code}>
            {name} ({code})
          </option>
        ))}
      </SelectInput>
      {form.currency !== '' && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          <TextInput
            ref={rateInput}
            label={`환율 (${quoteLabel(form.currency)}에 몇 원)`}
            data-field="rate"
            inputMode="decimal"
            placeholder="은행 앱이나 검색으로 확인한 값"
            maxLength={20}
            value={form.rate}
            enterKeyHint="done"
            onChange={(event) => change({ rate: event.target.value.replace(/[^\d.,]/g, '') })}
            onBlur={() => {
              const scaled = form.currency === '' ? null : parseRate(form.rate, form.currency);
              if (scaled !== null && form.currency !== '') {
                change({ rate: formatRate(scaled, form.currency) });
              }
            }}
            onKeyDown={enter}
          />
          {hint !== null && (
            <p role="status" className="text-sm font-semibold text-send">
              {hint}
            </p>
          )}
          <AmountInput
            label="실제 카드 청구액 (나중에 적어도 돼요)"
            field="billed"
            value={form.billed}
            onChange={(billed) => change({ billed })}
            onEnter={onEnter}
          />
          <p className="text-sm text-sub">
            환율은 저장하면 고정돼요. 청구액을 적으면 그 금액으로 나눠요.
          </p>
        </div>
      )}

      <Segmented
        label="나누기"
        value={form.splitType}
        options={[
          { value: 'equal', label: '균등' },
          { value: 'weight', label: '인분' },
          { value: 'exact', label: '직접 지정' },
        ]}
        onChange={(splitType) => change({ splitType })}
      />
      {form.splitType === 'weight' && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          {participants.map((member) => {
            const portion = portionOf(form, member);
            return (
              <label key={member.member_id} className="flex items-center justify-between gap-3">
                <span className="min-w-0 font-semibold">{member.name}</span>
                <SelectBox
                  aria-label={`${member.name} 인분`}
                  value={portion}
                  className="max-w-36"
                  onChange={(event) =>
                    change({
                      portions: {
                        ...form.portions,
                        [member.member_id]: Number(event.target.value),
                      },
                    })
                  }
                >
                  {portionOptions(portion).map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </SelectBox>
              </label>
            );
          })}
        </div>
      )}
      {form.splitType === 'exact' ? (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          <AmountList
            items={participants.map(({ member_id: id, name }) => ({
              id,
              label: `${name} 몫`,
              value: form.exact[id] ?? '',
              field: `exact:${id}`,
              onChange: (value) => change({ exact: { ...form.exact, [id]: value } }),
            }))}
            onEnter={onEnter}
          />
          <p
            role="status"
            className={`font-semibold ${remainder === 0 ? 'text-sub' : 'text-send'}`}
          >
            <Remainder remainder={remainder} />
          </p>
        </div>
      ) : (
        <details open={deductionOpen}>
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-accent">
            혼자 먹은 것 빼기
          </summary>
          <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
            <p className="text-sm text-sub">
              혼자 먹은 금액은 그 사람이 내고, 나머지만 함께 나눠요.
            </p>
            <AmountList
              items={participants.map(({ member_id: id, name }) => ({
                id,
                label: `${name} 혼자 먹은 금액`,
                value: form.deductions[id] ?? '',
                field: `deduction:${id}`,
                onChange: (value) => change({ deductions: { ...form.deductions, [id]: value } }),
              }))}
              onEnter={onEnter}
            />
          </div>
        </details>
      )}
      {preview && (
        <p role="status" className="text-sm font-semibold">
          각자 몫:{' '}
          {participants.map((member, index) => (
            <Fragment key={member.member_id}>
              {index > 0 && ' · '}
              {member.name} <Won amount={preview.get(member.member_id) ?? 0} />
            </Fragment>
          ))}
        </p>
      )}

      <Switch
        label="환불·취소된 돈 (지출에서 빼기)"
        description="보증금 환급·부분 취소처럼 돌려받은 돈일 때 켜세요. 총 지출에서 빼서 각자 부담을 줄여요."
        checked={form.refund}
        onChange={(refund) => change({ refund })}
      />
      <TextInput
        label="메모"
        data-field="memo"
        maxLength={MEMO_MAX}
        value={form.memo}
        enterKeyHint="done"
        onChange={(event) => change({ memo: event.target.value })}
        onKeyDown={enter}
      />
    </>
  );
}
