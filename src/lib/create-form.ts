/** 홈의 "여러 날 함께 기록" 2필드 폼. 첫 번째 닉네임이 나(총무)다. */
import { createToken } from './ids';
import { buildPublishPlan } from './publish';
import type { PublishPlan } from './publish';
import { MAX_MEMBERS, nameProblem } from './quick';
import type { Result } from './quick';
import { PLAIN_DEFAULTS } from './room-defaults';
import type { RoomDefaults } from './room-defaults';
import { isRecord, safeText, STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';
import { textProblem, textProblemMessage, TITLE_MAX } from './text';

export interface CreateForm {
  readonly title: string;
  readonly names: readonly string[];
  /** 아직 추가하지 않은 닉네임 입력값. */
  readonly input: string;
  /** 응답을 못 받은 요청. 같은 내용으로 다시 만들면 그대로 재전송한다. */
  readonly pending: PublishPlan | null;
}

export const emptyCreateForm = (): CreateForm => ({
  title: '',
  names: [],
  input: '',
  pending: null,
});

/** 쉼표로 이어 쓴 닉네임은 나눠 담는다. 하나라도 안 되면 아무것도 넣지 않는다. */
export function addNames(names: readonly string[], input: string): Result<string[]> {
  const next = [...names];
  for (const name of input.split(/[,，、]/).map((part) => part.trim())) {
    if (name === '') continue;
    if (next.length >= MAX_MEMBERS) {
      return { ok: false, message: `${MAX_MEMBERS}명까지 넣을 수 있어요.` };
    }
    const problem = nameProblem(name, next);
    if (problem) return { ok: false, message: problem };
    next.push(name);
  }
  return { ok: true, value: next };
}

const settingsOf = (defaults: RoomDefaults) => ({
  rounding_unit: defaults.roundingUnit,
  rounding_mode: defaults.roundingMode,
  transfer_mode: defaults.mergeTransfers ? ('min' as const) : ('hub' as const),
  require_expense_approval: defaults.requireApproval,
});

const sameRoom = (
  plan: PublishPlan,
  title: string,
  names: readonly string[],
  settings: ReturnType<typeof settingsOf>,
): boolean =>
  plan.room.body.title === title &&
  // 예전 화면이 남긴 요청에는 설정이 없다. 처음 값으로 본다.
  Object.entries(settingsOf(PLAIN_DEFAULTS)).every(
    ([key, plain]) =>
      (plan.room.body[key as keyof typeof settings] ?? plain) ===
      settings[key as keyof typeof settings],
  ) &&
  plan.room.body.members.length === names.length &&
  plan.room.body.members.every((member, index) => member.name === names[index]);

export function planRoomCreation(
  form: CreateForm,
  defaults: RoomDefaults = PLAIN_DEFAULTS,
): Result<PublishPlan> {
  const problem = textProblem(form.title, TITLE_MAX);
  if (problem) {
    const message =
      problem === 'EMPTY'
        ? '방 이름을 입력해 주세요.'
        : `방 이름: ${textProblemMessage(problem, TITLE_MAX)}`;
    return { ok: false, message };
  }
  const names = addNames(form.names, form.input);
  if (!names.ok) return names;
  if (names.value.length === 0) return { ok: false, message: '내 닉네임부터 넣어 주세요.' };
  const title = form.title.trim();
  const settings = settingsOf(defaults);
  if (form.pending && sameRoom(form.pending, title, names.value, settings)) {
    return { ok: true, value: form.pending };
  }
  return {
    ok: true,
    value: buildPublishPlan(
      { roomId: createToken(), inviteKey: createToken(), hostKey: createToken() },
      {
        title,
        mode: 'trip',
        ...settings,
        members: names.value.map((name) => ({ member_id: createToken(), name })),
      },
      [],
    ),
  };
}

export function saveCreateForm(storage: JsonStorage, form: CreateForm): void {
  storage.write(STORAGE_KEYS.createForm, {
    title: safeText(form.title),
    names: form.names.map(safeText),
    input: safeText(form.input),
    pending: form.pending,
  });
}

export function loadCreateForm(storage: JsonStorage): CreateForm {
  const value = storage.read(STORAGE_KEYS.createForm);
  if (!isRecord(value)) return emptyCreateForm();
  return {
    title: safeText(value.title),
    names: Array.isArray(value.names) ? value.names.map(safeText) : [],
    input: safeText(value.input),
    pending: isRecord(value.pending) ? (value.pending as unknown as PublishPlan) : null,
  };
}
