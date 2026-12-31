/**
 * 인식한 지출 여러 건을 한 화면에서 고치고, 고른 것만 한 번에 등록한다. 방과 빠른 정산이 함께 쓴다.
 * 등록하는 방법과 통화·나누기 같은 나머지 칸은 부르는 쪽이 넘긴다.
 */
import { ChevronDown, ChevronUp, ZoomIn } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  batchBadges,
  batchItemTitle,
  batchRounds,
  batchTotal,
  editItem,
  withRound,
} from '../../lib/expense-batch';
import type { AutoBatch, BatchItem } from '../../lib/expense-batch';
import { amountOf, splitPayBlocked } from '../../lib/expense-form';
import type { SheetForm } from '../../lib/expense-form';
import type { FieldProblem } from '../../lib/form-field';
import { NO_PAYERS, shortPayers } from '../../lib/payers';
import { MAX_EXPENSES } from '../../lib/quick';
import { ROUND_LABEL_MAX, TITLE_MAX } from '../../lib/text';
import { focusField, focusNextOnEnter, focusProblem, problemField } from '../focus-next';
import { ConfirmButton, ConfirmPanel } from './Confirm';
import { ParticipantPicker } from './ParticipantPicker';
import { PayerPicker } from './PayerPicker';
import type { PoolChoice } from './PayerPicker';
import { PhotoImage, photoLabel, PhotoSheet } from './ReceiptPhoto';
import { Sheet } from './Sheet';
import { Button, ErrorText, TextInput, Won } from './ui';

export interface BatchPerson {
  readonly id: string;
  readonly name: string;
}

export type ChangeForm = (patch: Partial<SheetForm>) => void;
/** 금액 칸. 카드에서는 다음 칸(내용)이 있고, 원본 사진 시트에서는 혼자다. */
type AmountField = (
  form: SheetForm,
  change: ChangeForm,
  enterKeyHint: 'next' | 'done',
) => ReactNode;
/** '더 보기'가 펼쳐졌는지. 검증에 걸린 칸이 그 안에 있으면 시트가 펼친다. */
export interface MoreToggle {
  readonly open: boolean;
  readonly onToggle: () => void;
}
type MoreFields = (form: SheetForm, change: ChangeForm, toggle: MoreToggle) => ReactNode;
type PoolField = (form: SheetForm, change: ChangeForm) => PoolChoice | undefined;

/** 등록이 멈췄으면 그 까닭. id 는 멈춘 지출이다. */
export interface BatchFailure {
  readonly id: string | null;
  readonly message: string;
}

/** '철수 결제 · 3명 (민수 빼고)' */
function summary(form: SheetForm, people: readonly BatchPerson[]): string {
  const name = (id: string): string => people.find((person) => person.id === id)?.name ?? '?';
  const payer = form.fromPool
    ? '회비'
    : shortPayers(
        form.payers?.length ? form.payers.map(({ id }) => name(id)) : [name(form.payerId)],
      );
  const out = people.filter((person) => form.excludedIds.includes(person.id));
  const left =
    out.length === 0
      ? ''
      : ` (${out.length > 2 ? `${out[0]?.name} 외 ${out.length - 1}명` : out.map((person) => person.name).join(', ')} 빼고)`;
  return `${payer} ${form.refund ? '환불받음' : '결제'} · ${people.length - out.length}명${left}`;
}

function BatchCard({
  item,
  index,
  people,
  checked,
  open,
  moreOpen,
  error,
  round,
  amountField,
  pool,
  more,
  onCheck,
  onOpen,
  onMore,
  onChange,
  onRemove,
  onPhoto,
}: {
  item: BatchItem;
  index: number;
  people: readonly BatchPerson[];
  checked: boolean;
  open: boolean;
  moreOpen: boolean;
  error: string | undefined;
  /** 등록할 때 제목 앞에 붙을 차수. */
  round: string | undefined;
  amountField: AmountField;
  pool: PoolField | undefined;
  more: MoreFields;
  onCheck: (checked: boolean) => void;
  onOpen: () => void;
  onMore: () => void;
  onChange: ChangeForm;
  onRemove: () => void;
  onPhoto: () => void;
}) {
  const { form, warnings, photo, time } = item;
  const title = batchItemTitle(item, index);
  const amount = amountOf(form);
  const badges = batchBadges(item);
  return (
    <li
      aria-label={`지출 ${index + 1}`}
      className={`flex flex-col gap-2 rounded-xl border p-3 ${error === undefined ? 'border-line' : 'border-send'}`}
    >
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          aria-label={`${title} 등록`}
          className="size-6 shrink-0"
          checked={checked}
          onChange={(event) => onCheck(event.target.checked)}
        />
        <span className={`min-w-0 flex-1 break-words ${checked ? '' : 'text-sub'}`}>
          {round !== undefined && (
            <span className="mr-1.5 rounded-full bg-accent px-2 py-0.5 text-xs font-bold whitespace-nowrap text-white">
              {round}
            </span>
          )}
          <span className="font-semibold">{title}</span>
          <span className="block text-sm text-sub">{summary(form, people)}</span>
        </span>
        <span className={`shrink-0 font-bold ${checked ? '' : 'text-sub'}`}>
          {amount === null ? '금액 없음' : <Won amount={form.refund ? -amount : amount} />}
        </span>
      </label>
      {badges.length > 0 && (
        <p className="flex flex-wrap gap-1">
          {badges.map((badge) => (
            <span
              key={badge}
              className="rounded-full border border-send px-2 py-0.5 text-xs font-bold whitespace-nowrap text-send"
            >
              {badge}
            </span>
          ))}
        </p>
      )}
      {warnings.length > 0 && (
        <p className="text-sm break-words text-send">
          {warnings.map((warning) => (
            <span key={warning} className="block">
              {warning}
            </span>
          ))}
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      {photo && (
        <button
          type="button"
          aria-label={`${title} 원본 사진 크게 보기`}
          className="flex min-h-14 items-center gap-3 rounded-xl bg-page p-1.5 text-left"
          onClick={onPhoto}
        >
          <PhotoImage
            blob={photo.blob}
            alt=""
            className="size-11 shrink-0 rounded-lg object-cover"
          />
          <span className="min-w-0 flex-1 text-sm text-sub">
            {photoLabel(photo)}
            {time !== undefined && ` · ${time}`}
          </span>
          <span className="flex shrink-0 items-center gap-1 pr-2 text-sm font-semibold text-accent">
            <ZoomIn aria-hidden size={18} />
            크게 보기
          </span>
        </button>
      )}
      <div className="flex flex-wrap gap-2">
        <ConfirmButton
          before={
            <Button
              className="flex flex-1 items-center justify-center gap-1 whitespace-nowrap"
              aria-label={`${title} ${open ? '접기' : '수정'}`}
              aria-expanded={open}
              onClick={onOpen}
            >
              {open ? '접기' : '수정'}
              {open ? <ChevronUp aria-hidden size={18} /> : <ChevronDown aria-hidden size={18} />}
            </Button>
          }
          variant="danger"
          className="flex-1 border border-line whitespace-nowrap"
          aria-label={`${title} 삭제`}
          question={`${title} 초안을 지울까요? 등록하지 않고 목록에서 빠져요.`}
          confirmLabel="지우기"
          onConfirm={onRemove}
        >
          삭제
        </ConfirmButton>
      </div>
      {open && (
        <div className="flex flex-col gap-3 pt-1">
          {/*
           * 한 건씩 적는 지출 입력과 같은 순서(금액 → 내용 → 차수)다. Enter 와 iOS 키패드의 ∨ 도 이대로 옮긴다.
           * 등록은 버튼으로만 하므로 마지막 칸인 차수에서는 키보드만 닫는다.
           */}
          <div className="contents" onKeyDown={focusNextOnEnter}>
            {amountField(form, onChange, 'next')}
            <div className="flex gap-2">
              <TextInput
                label="내용"
                data-field="title"
                placeholder="저녁, 택시…"
                maxLength={TITLE_MAX}
                value={form.title}
                enterKeyHint="next"
                onChange={(event) => onChange({ title: event.target.value })}
              />
              <div className="w-24 shrink-0">
                <TextInput
                  label="차수"
                  data-field="roundLabel"
                  placeholder="1차"
                  maxLength={ROUND_LABEL_MAX}
                  value={form.roundLabel}
                  enterKeyHint="done"
                  onChange={(event) => onChange({ roundLabel: event.target.value })}
                />
              </div>
            </div>
          </div>
          <PayerPicker
            form={form}
            people={people}
            payerId={form.payerId}
            refund={form.refund}
            blocked={splitPayBlocked(form)}
            pool={pool?.(form, onChange)}
            onSingle={(payerId) => onChange({ payerId, fromPool: false, ...NO_PAYERS })}
            onChange={onChange}
            onEnter={() => focusField(null)}
          />
          <ParticipantPicker
            people={people}
            excludedIds={form.excludedIds}
            onChange={(excludedIds) => onChange({ excludedIds })}
          />
          {more(form, onChange, { open: moreOpen, onToggle: onMore })}
        </div>
      )}
    </li>
  );
}

export function BatchExpenseSheet({
  source,
  notes,
  initial,
  people,
  existing,
  blocked = null,
  hint,
  amountField,
  pool,
  more,
  check,
  onRegister,
  onClose,
}: {
  source: AutoBatch['source'];
  notes: readonly string[];
  initial: readonly BatchItem[];
  people: readonly BatchPerson[];
  /** 이미 등록된 지출 수. */
  existing: number;
  /** 지금 등록할 수 없는 까닭. */
  blocked?: string | null;
  hint?: ReactNode;
  amountField: AmountField;
  pool?: PoolField;
  /** 통화, 나누기 등 부르는 쪽마다 다른 칸. */
  more: MoreFields;
  /** 지출 폼과 같은 검증. 문제가 없으면 null. */
  check: (form: SheetForm) => FieldProblem | null;
  /**
   * 고른 지출을 등록한다. 한 건이 끝날 때마다 onSaved 를 부르면 목록에서 빠진다. 다 끝났으면 null.
   * shouldStop 이 참이면 다음 건을 보내지 않는다.
   */
  onRegister: (
    items: readonly BatchItem[],
    control: { onSaved: (id: string) => void; shouldStop: () => boolean },
  ) => Promise<BatchFailure | null>;
  onClose: () => void;
}) {
  const [items, setItems] = useState(initial);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  /** 금액이 없는 것처럼 그대로는 넣을 수 없는 건은 펼쳐 둔다. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(
    () => new Set(initial.filter(({ form }) => check(form) !== null).map(({ id }) => id)),
  );
  /** '더 보기'를 펼친 건. 확인해야 할 환율과 직접 나눈 금액은 접어 두지 않는다. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        initial
          .filter(({ form }) => form.currency !== '' || form.splitType === 'exact')
          .map(({ id }) => id),
      ),
  );
  const list = useRef<HTMLUListElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; of: number; before: number } | null>(
    null,
  );
  /** 제목 앞에 차수를 붙일지. 한 건뿐이면 묻지 않고 붙이지 않는다. */
  const [numbered, setNumbered] = useState(initial.length > 1);
  /** 이 시트를 연 때의 지출 수와 여기서 등록한 수. 목록을 새로 받지 못해도 번호가 되돌아가지 않는다. */
  const [startedWith] = useState(existing);
  const [saved, setSaved] = useState(0);
  const [leaving, setLeaving] = useState(false);
  /** 사진을 크게 보는 건. */
  const [viewing, setViewing] = useState<string | null>(null);
  const running = useRef(false);
  const stopped = useRef(false);
  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  const busy = progress !== null;
  const selected = items.filter((item) => !skipped.has(item.id));
  const { total, missing } = batchTotal(selected);
  // 등록하는 동안에는 누른 때의 번호를 그대로 보인다.
  const before = progress
    ? progress.before + progress.done
    : Math.max(existing, startedWith + saved);
  const rounds: ReadonlyMap<string, string> = numbered ? batchRounds(selected, before) : new Map();
  const viewed = items.findIndex((item) => item.id === viewing);
  const shown = items[viewed];
  const photos = new Set(initial.flatMap(({ photo }) => photo?.at ?? [])).size;

  const toggle = (set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };
  const clearError = (id: string): void => {
    setError(null);
    setErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([other]) => other !== id)),
    );
  };
  const change = (id: string, patch: Partial<SheetForm>): void => {
    if (running.current) return;
    clearError(id);
    setItems((current) => current.map((item) => (item.id === id ? editItem(item, patch) : item)));
  };
  const remove = (id: string): void => {
    const rest = items.filter((item) => item.id !== id);
    if (rest.length === 0) return onClose();
    clearError(id);
    setItems(rest);
  };

  /** 까닭을 카드마다 보이고, 처음 걸린 건의 고칠 칸으로 데려간다. */
  const reject = (problems: readonly { id: string; problem: FieldProblem }[]): void => {
    const [first] = problems;
    const at = first?.problem.at;
    // 접어 둔 카드를 먼저 그린다. 키보드가 열리도록 누른 그 순간에 초점을 옮긴다.
    flushSync(() => setOpened(new Set([...opened, ...problems.map(({ id }) => id)])));
    if (first && at) {
      const card = list.current?.children[items.findIndex(({ id }) => id === first.id)];
      const root = card instanceof HTMLElement ? card : null;
      if (!problemField(root, at)) {
        flushSync(() => setExpanded((current) => toggle(current, first.id, true)));
      }
      focusProblem(root, at);
    }
    // 외화 칸은 초점을 잃을 때 값을 다듬으며 오류를 지운다. 초점을 옮긴 뒤에 적는다.
    setErrors(Object.fromEntries(problems.map(({ id, problem }) => [id, problem.message])));
    setError(`${problems.length}건에 확인할 것이 있어요. 고치거나 선택을 풀어 주세요.`);
  };

  const register = async (): Promise<void> => {
    if (running.current || blocked !== null) return;
    if (selected.length === 0) return setError('등록할 지출을 골라 주세요.');
    if (existing + selected.length > MAX_EXPENSES) {
      return setError(
        `지출은 ${MAX_EXPENSES}건까지예요. ${Math.max(0, MAX_EXPENSES - existing)}건만 더 넣을 수 있어요.`,
      );
    }
    // 하나라도 받을 수 없으면 아무것도 보내지 않는다.
    const problems = selected.flatMap(({ id, form }) => {
      const problem = check(form);
      return problem === null ? [] : [{ id, problem }];
    });
    if (problems.length > 0) return reject(problems);
    setErrors({});
    running.current = true;
    setError(null);
    let done = 0;
    setProgress({ done, of: selected.length, before });
    try {
      const outgoing = selected.map((item) => withRound(item, rounds.get(item.id)));
      const failure = await onRegister(outgoing, {
        onSaved: (id) => {
          done += 1;
          setSaved((count) => count + 1);
          setProgress({ done, of: selected.length, before });
          setItems((current) => current.filter((item) => item.id !== id));
        },
        shouldStop: () => stopped.current,
      });
      if (stopped.current) return;
      if (failure === null) return onClose();
      const { id, message } = failure;
      if (id !== null && done < selected.length) {
        setErrors({ [id]: message });
        setOpened((current) => toggle(current, id, true));
      }
      setError(
        done > 0
          ? `${selected.length}건 중 ${done}건은 등록했어요. 남은 ${selected.length - done}건은 등록하지 못했어요. ${message}`
          : message,
      );
    } finally {
      running.current = false;
      setProgress(null);
    }
  };

  const close = (): void => {
    if (leaving) onClose();
    else setLeaving(true);
  };

  return (
    <>
      <Sheet
        title="지출 여러 건 확인"
        animateClose={false}
        onClose={close}
        footer={
          <>
            <ErrorText>{error}</ErrorText>
            {leaving && (
              <ConfirmPanel
                question={
                  progress
                    ? `등록하는 중이에요. 여기서 그만할까요? 이미 등록한 ${progress.done}건은 남아요.`
                    : `등록하지 않은 지출 ${items.length}건이 사라져요. 닫을까요?`
                }
                confirmLabel={busy ? '그만하기' : '닫기'}
                cancelLabel="계속 확인하기"
                onCancel={() => setLeaving(false)}
                onConfirm={onClose}
              />
            )}
            <p role="status" aria-label="선택한 지출" className="font-semibold">
              {progress ? (
                `${Math.min(progress.done + 1, progress.of)}/${progress.of}건 등록 중…`
              ) : (
                <>
                  선택한 {selected.length}건 합계 <Won amount={total} />
                  {missing > 0 && (
                    <span className="text-sm text-send"> · 금액 없는 {missing}건 빼고</span>
                  )}
                </>
              )}
            </p>
            <Button
              variant="primary"
              disabled={busy || blocked !== null || selected.length === 0}
              onClick={() => void register()}
            >
              {busy ? '등록 중…' : `${selected.length}건 한 번에 등록`}
            </Button>
          </>
        }
      >
        <p role="status" className="font-semibold">
          {source === 'voice'
            ? `말한 내용에서 지출 ${initial.length}건을 찾았어요. 금액과 사람을 확인해 주세요.`
            : `${photos > 0 && photos !== initial.length ? `사진 ${photos}장에서 ` : ''}지출 ${initial.length}건을 읽었어요. 금액을 꼭 확인해 주세요.`}
        </p>
        {notes.length > 0 && (
          <ul
            aria-label="읽지 못한 내용"
            className="flex flex-col gap-1 rounded-xl border border-send p-3 text-sm font-semibold break-words text-send"
          >
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
        {blocked !== null && (
          <p role="alert" className="font-semibold text-accent">
            {blocked}
          </p>
        )}
        {hint}
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
          {initial.length > 1 && (
            <label className="flex min-h-11 items-center gap-3 font-semibold">
              <input
                type="checkbox"
                className="size-6 shrink-0"
                checked={numbered}
                onChange={(event) => setNumbered(event.target.checked)}
              />
              제목 앞에 1차·2차 붙이기
            </label>
          )}
          <ul ref={list} aria-label="지출 초안" className="flex flex-col gap-3">
            {items.map((item, index) => (
              <BatchCard
                key={item.id}
                item={item}
                index={index}
                people={people}
                checked={!skipped.has(item.id)}
                open={opened.has(item.id)}
                moreOpen={expanded.has(item.id)}
                error={errors[item.id]}
                round={rounds.get(item.id)}
                amountField={amountField}
                pool={pool}
                more={more}
                onCheck={(checked) => {
                  clearError(item.id);
                  setSkipped(toggle(skipped, item.id, !checked));
                }}
                onOpen={() => setOpened(toggle(opened, item.id, !opened.has(item.id)))}
                onMore={() => setExpanded(toggle(expanded, item.id, !expanded.has(item.id)))}
                onChange={(patch) => change(item.id, patch)}
                onRemove={() => remove(item.id)}
                onPhoto={() => setViewing(item.id)}
              />
            ))}
          </ul>
        </fieldset>
      </Sheet>
      {shown?.photo && (
        <PhotoSheet
          photo={shown.photo}
          title={batchItemTitle(shown, viewed)}
          form={shown.form}
          amountField={(form, change) => amountField(form, change, 'done')}
          onChange={(patch) => change(shown.id, patch)}
          onClose={() => setViewing(null)}
        />
      )}
    </>
  );
}
