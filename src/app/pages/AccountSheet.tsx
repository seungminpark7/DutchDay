/**
 * 로그인(선택), 새 계정, 복구 코드, 동기화, 로그아웃과 계정 삭제.
 * 비밀번호와 복구 코드는 컴포넌트 상태에만 둔다.
 */
import { ChevronRight } from 'lucide-react';
import { Fragment, useId, useRef, useState } from 'react';
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from 'react';
import {
  checkRecoveryTail,
  isNewUsername,
  NEW_PASSWORD_HINT,
  NEW_USERNAME_PROBLEM,
  newPasswordProblem,
  newUsernameTypingProblem,
  normalizeRecoveryCode,
  normalizeUsername,
  PASSWORD_MIN,
  passwordProblem,
  recoveryGroups,
  USERNAME_MAX,
  USERNAME_PROBLEM,
} from '../../lib/account';
import type { AccountSnapshot } from '../../lib/account-sync';
import { syncedLabel } from '../../lib/format';
import { ConfirmButton, ConfirmPanel } from '../components/Confirm';
import { CopyButton } from '../components/CopyButton';
import { PasswordInput } from '../components/PasswordInput';
import { PeopleSheet } from '../components/PeoplePicker';
import { Sheet } from '../components/Sheet';
import { Button, Checkbox, ErrorText, Segmented, TextInput } from '../components/ui';
import { failureMessage, useTask } from '../hooks';
import { account, handovers } from '../services';
import { showToast } from '../toasts';
import { GeminiKeySheet } from './GeminiKeySheet';
import { MyAccountsSheet } from './MyAccountsSheet';
import { RemovedRoomsSheet } from './RemovedRoomsSheet';
import { RoomDefaultsSheet } from './RoomDefaultsSheet';

const MERGE_LABEL = '이 기기 기록을 계정에 함께 저장';

const MODES = [
  { value: 'signIn', label: '로그인' },
  { value: 'signUp', label: '새 계정' },
] as const;
type Mode = (typeof MODES)[number]['value'];

function UsernameInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <TextInput
      label="아이디"
      name="username"
      autoComplete="username"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      maxLength={USERNAME_MAX}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

/** 새로 정하는 비밀번호 칸. 조건을 아래에 적고 화면 낭독기에도 칸의 설명으로 읽어 준다. */
function NewPasswordInput(
  props: Omit<
    ComponentProps<typeof PasswordInput>,
    'autoComplete' | 'placeholder' | 'aria-describedby'
  >,
) {
  const hintId = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <PasswordInput
        {...props}
        autoComplete="new-password"
        placeholder={`${PASSWORD_MIN}자 이상`}
        aria-describedby={hintId}
      />
      <p id={hintId} className="text-sm text-sub">
        {NEW_PASSWORD_HINT}
      </p>
    </div>
  );
}

type IdCheck = { kind: 'checking' } | { kind: 'ok' | 'bad'; text: string } | null;

/** 아이디 중복 확인. 아이디를 고치면 결과를 지우고, 늦게 온 이전 아이디의 답은 버린다. */
function useIdCheck() {
  const [result, setResult] = useState<IdCheck>(null);
  const latest = useRef(0);
  const reset = (): void => {
    latest.current += 1;
    setResult(null);
  };
  const check = async (name: string): Promise<void> => {
    const id = (latest.current += 1);
    setResult({ kind: 'checking' });
    let next: IdCheck;
    try {
      next = (await account.checkUsername(name))
        ? { kind: 'ok', text: '사용할 수 있는 아이디예요.' }
        : { kind: 'bad', text: '이미 사용 중인 아이디예요.' };
    } catch (error) {
      next = { kind: 'bad', text: failureMessage(error) };
    }
    if (id === latest.current) setResult(next);
  };
  return { result, check, reset };
}

function SignInForm({
  mode,
  onMode,
  recovered,
  onForgot,
  onCode,
  onDone,
}: {
  /** 시트의 제목도 따라 바뀌므로 부모가 들고 있다. */
  mode: Mode;
  onMode: (mode: Mode) => void;
  /** 방금 비밀번호를 다시 정한 아이디. */
  recovered: string;
  onForgot: (username: string) => void;
  onCode: (code: string, username: string) => void;
  onDone: () => void;
}) {
  const [username, setUsername] = useState(recovered);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  // 함께 쓰는 기기에서 남의 방과 계좌가 내 계정에 섞이지 않도록 늘 꺼 두고 묻는다.
  const [merge, setMerge] = useState(false);
  const [hasLocalData] = useState(() => account.hasLocalData());
  const { busy, error, setError, run } = useTask();
  const joining = mode === 'signUp';
  const idCheck = useIdCheck();
  const newName = normalizeUsername(username);
  const checkable = newName !== null && isNewUsername(newName) ? newName : null;
  const typingProblem = joining ? newUsernameTypingProblem(username) : null;
  const checked = idCheck.result && 'text' in idCheck.result ? idCheck.result : null;

  const changeUsername = (value: string): void => {
    idCheck.reset();
    setUsername(value);
  };

  const submit = (): void => {
    const name = normalizeUsername(username);
    if (joining) {
      // 가입의 답(이미 쓰는 아이디)과 앞선 확인 결과가 함께 보이지 않게 한다.
      idCheck.reset();
      if (name === null || !isNewUsername(name)) return setError(NEW_USERNAME_PROBLEM);
      const problem = newPasswordProblem(password, name);
      if (problem) return setError(problem);
      if (password !== again) return setError('비밀번호가 서로 달라요.');
      void run(async () => onCode(await account.signUp(name, password, merge), name));
      return;
    }
    if (name === null) return setError(USERNAME_PROBLEM);
    const problem = passwordProblem(password);
    if (problem) return setError(problem);
    void run(() => account.signIn(name, password, merge)).then((ok) => {
      if (!ok) return;
      showToast('로그인했어요.');
      onDone();
    });
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) submit();
      }}
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        {recovered !== '' && (
          <p role="status" className="text-sm font-semibold text-receive">
            비밀번호를 다시 정했어요. 새 비밀번호로 로그인해 주세요.
          </p>
        )}
        <p className="text-sm text-sub">로그인하면 다른 기기에서도 방·계좌·참여자가 이어져요.</p>
        <Segmented
          hideLabel
          label="로그인 방법"
          value={mode}
          options={MODES}
          onChange={(next) => {
            setError(null);
            idCheck.reset();
            onMode(next);
          }}
        />
        <div className="flex flex-col gap-1">
          <div className="flex items-end gap-2">
            <UsernameInput value={username} onChange={changeUsername} />
            {joining && (
              <Button
                className="shrink-0 whitespace-nowrap"
                disabled={checkable === null || idCheck.result?.kind === 'checking'}
                onClick={() => {
                  if (checkable !== null) void idCheck.check(checkable);
                }}
              >
                중복 확인
              </Button>
            )}
          </div>
          {/* 결과가 늦게 채워져도 읽어 주도록 자리를 먼저 둔다. 적는 중의 안내도 이 자리를 쓴다. */}
          {joining && (
            <p
              role="status"
              className={`text-sm font-semibold ${typingProblem === null && checked?.kind === 'ok' ? 'text-receive' : 'text-send'}`}
            >
              {typingProblem ?? checked?.text ?? ''}
            </p>
          )}
        </div>
        {joining && (
          <p className="text-sm text-sub">
            영문 소문자로 시작하고 영문 소문자와 숫자로 3~20자. 실명이나 전화번호는 쓰지 마세요.
          </p>
        )}
        {joining ? (
          <NewPasswordInput
            label="비밀번호"
            name="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        ) : (
          <PasswordInput
            label="비밀번호"
            name="password"
            autoComplete="current-password"
            placeholder="비밀번호 입력"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        )}
        {joining && (
          <>
            <PasswordInput
              label="비밀번호 확인"
              autoComplete="new-password"
              value={again}
              onChange={(event) => setAgain(event.target.value)}
            />
            <p className="text-sm font-semibold text-send">
              이메일을 받지 않아요. 비밀번호를 잊으면 다음 화면에서 드리는 복구 코드로만 다시 정할
              수 있어요.
            </p>
          </>
        )}
        {hasLocalData && (
          <Checkbox
            label={MERGE_LABEL}
            hint="내 폰일 때만 체크하세요. 체크하지 않으면 이 기기 기록은 계정에 섞이지 않아요."
            checked={merge}
            onChange={setMerge}
          />
        )}
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit">
          {busy ? '잠시만요…' : joining ? '새 계정 만들기' : '로그인하기'}
        </Button>
        {!joining && (
          <Button variant="plain" onClick={() => onForgot(username)}>
            비밀번호를 잊으셨나요?
          </Button>
        )}
      </fieldset>
    </form>
  );
}

function RecoverForm({
  initial,
  onBack,
  onCode,
}: {
  initial: string;
  onBack: () => void;
  onCode: (code: string, username: string) => void;
}) {
  const [username, setUsername] = useState(initial);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { busy, error, setError, run } = useTask();

  const submit = (): void => {
    const name = normalizeUsername(username);
    if (name === null) return setError(USERNAME_PROBLEM);
    const cleaned = normalizeRecoveryCode(code);
    if (cleaned === null) return setError('복구 코드를 다시 확인해 주세요. 26자예요.');
    const problem = newPasswordProblem(password, name);
    if (problem) return setError(problem);
    if (password !== again) return setError('비밀번호가 서로 달라요.');
    void run(async () => onCode(await account.recover(name, cleaned, password), name));
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) submit();
      }}
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <p className="text-sm text-sub">
          보관해 둔 복구 코드로 비밀번호를 다시 정해요. 다시 정하면 모든 기기에서 로그아웃되고 새
          복구 코드를 드려요.
        </p>
        <UsernameInput value={username} onChange={setUsername} />
        <TextInput
          label="복구 코드"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          maxLength={60}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        <NewPasswordInput
          label="새 비밀번호"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <PasswordInput
          label="새 비밀번호 확인"
          autoComplete="new-password"
          value={again}
          onChange={(event) => setAgain(event.target.value)}
        />
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit">
          {busy ? '잠시만요…' : '비밀번호 다시 정하기'}
        </Button>
        <Button variant="plain" onClick={onBack}>
          로그인으로 돌아가기
        </Button>
      </fieldset>
    </form>
  );
}

/** 묶음 안에서는 줄을 바꾸지 않는다. 좁거나 글자가 큰 화면에서도 글자 하나만 떨어지지 않는다. */
function RecoveryCode({ code }: { code: string }) {
  const groups = recoveryGroups(code);
  return (
    <p className="rounded-xl bg-page p-3 font-mono text-[15px] font-bold select-all">
      {groups.map((group, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          <span className="whitespace-nowrap">
            {index < groups.length - 1 ? `${group}-` : group}
          </span>
        </Fragment>
      ))}
    </p>
  );
}

/** 복구 코드는 한 번만 보여 준다. 마지막 묶음을 적어 확인하기 전에는 바로 닫히지 않는다. */
function RecoveryCodePanel({
  code,
  blocked,
  typed,
  onType,
  onDone,
  onLeave,
}: {
  code: string;
  /** 확인하지 않고 닫으려고 했다. */
  blocked: boolean;
  typed: string;
  onType: (typed: string) => void;
  onDone: () => void;
  /** 확인하지 않고 나간다. */
  onLeave: () => void;
}) {
  const errorId = useId();
  const length = recoveryGroups(code).at(-1)?.length ?? 0;
  const check = checkRecoveryTail(code, typed);
  const problem =
    check === 'wrong'
      ? `저장한 코드의 마지막 ${length}글자와 달라요. 다시 확인해 주세요.`
      : blocked && check === 'short'
        ? `아직 확인하지 않았어요. 코드를 저장하고 마지막 ${length}글자를 적어 주세요.`
        : null;
  return (
    <section aria-label="복구 코드" className="flex flex-col gap-3">
      <p className="font-bold">복구 코드를 보관해 주세요</p>
      <p className="text-sm text-sub">
        비밀번호를 잊으면 이 코드로만 다시 정할 수 있어요. 지금 한 번만 보여 드려요. 비밀번호 관리
        앱이나 메모에 적어 두고 다른 사람에게는 보여 주지 마세요.
      </p>
      <RecoveryCode code={code} />
      <CopyButton label="복구 코드 복사" text={code} />
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (check === 'match') onDone();
        }}
      >
        <TextInput
          label={`저장한 코드의 마지막 ${length}글자`}
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          maxLength={60}
          aria-invalid={check === 'wrong'}
          aria-describedby={problem === null ? undefined : errorId}
          value={typed}
          onChange={(event) => onType(event.target.value)}
        />
        <div id={errorId} className="empty:hidden">
          <ErrorText>{problem}</ErrorText>
        </div>
        <Button variant="primary" type="submit" disabled={check !== 'match'}>
          완료
        </Button>
        {blocked && check !== 'match' && (
          <Button variant="plain" onClick={onLeave}>
            확인하지 않고 닫기
          </Button>
        )}
      </form>
    </section>
  );
}

/** 되돌릴 수 없는 일 앞에서 비밀번호를 다시 받는다. */
function PasswordGate({
  question,
  description,
  confirmLabel,
  danger = false,
  onConfirm,
  onCancel,
}: {
  question: string;
  description: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: (password: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const { busy, error, setError, run } = useTask();
  return (
    <form
      noValidate
      role="alertdialog"
      aria-label={question}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        if (password === '') return setError('비밀번호를 입력해 주세요.');
        void run(() => onConfirm(password));
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onCancel();
      }}
    >
      <fieldset
        disabled={busy}
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-page p-3"
      >
        <p className="font-bold">{question}</p>
        <p className="text-sm text-sub">{description}</p>
        <PasswordInput
          autoFocus
          label="비밀번호 다시 입력"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <ErrorText>{error}</ErrorText>
        <div className="flex gap-2">
          <Button className="flex-1" onClick={onCancel}>
            취소
          </Button>
          <Button
            type="submit"
            variant={danger ? 'danger' : 'secondary'}
            className="flex-1 border border-line bg-card"
          >
            {confirmLabel}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

const SETTINGS = [
  { id: 'accounts', label: '내 계좌 · 카카오페이' },
  { id: 'people', label: '자주 쓰는 참여자 · 그룹' },
  { id: 'defaults', label: '새 방 기본 설정' },
  { id: 'key', label: '영수증 · 음성 입력 설정' },
] as const;
type Setting = (typeof SETTINGS)[number]['id'] | 'removed';

/** 다른 화면이나 시트를 여는 한 줄. */
function MenuRow({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Button className="flex items-center justify-between gap-3 text-left" {...props}>
      {children}
      <ChevronRight aria-hidden size={16} className="shrink-0 text-sub" />
    </Button>
  );
}

/** 방에 들어가지 않고 고치는 것들. */
function MySettings({ onOpen }: { onOpen: (setting: Setting) => void }) {
  return (
    <section aria-label="내 설정" className="flex flex-col gap-2 border-b border-line pb-3">
      <h3 className="font-bold">내 설정</h3>
      {SETTINGS.map(({ id, label }) => (
        <MenuRow key={id} aria-haspopup="dialog" onClick={() => onOpen(id)}>
          {label}
        </MenuRow>
      ))}
    </section>
  );
}

function syncLabel({ busy, waiting, syncedAt }: AccountSnapshot): string {
  if (busy) return '동기화 중…';
  if (waiting) return '아직 저장되지 않은 변경이 있어요. 연결되면 다시 저장해요.';
  return syncedAt === null ? '아직 동기화하지 못했어요.' : syncedLabel(syncedAt, new Date());
}

function SignedIn({
  state,
  onCode,
  onDone,
  onOpen,
  help,
}: {
  state: AccountSnapshot;
  onOpen: (setting: Setting) => void;
  /** '내 설정' 바로 아래에 놓는 지운 방 보관함과 매뉴얼 버튼. */
  help: ReactNode;
  onCode: (code: string) => void;
  onDone: () => void;
}) {
  const { busy, error, run } = useTask();
  const [gate, setGate] = useState<'recovery' | 'delete' | null>(null);
  /** 로그아웃하고 지우기가 실패했다. 연결 없이 이 기기만 지울지 묻는다. */
  const [force, setForce] = useState(false);
  const left = [
    state.heldRooms > 0 && `최근 방 ${state.heldRooms}개`,
    state.localRemoved > 0 && `지운 방 ${state.localRemoved}개`,
    state.localPresets && '저장 계좌·자주 쓰는 참여자',
    state.localSettings && '새 방 기본 설정',
  ].filter((item) => item !== false);

  const finish = (message: string): void => {
    showToast(message);
    onDone();
  };
  const forgetDevice = (): void => {
    account.forgetDevice();
    finish('이 기기의 데이터를 지웠어요.');
  };
  const wipeWarning = [
    state.heldRooms > 0 &&
      ` 계정에 합치지 않은 방 ${state.heldRooms}개는 링크를 따로 보관하지 않았다면 다시 들어갈 수 없어요.`,
    // 넘기는 중인 총무 키는 계정에 넣지 않으므로 이 기기에만 있다.
    handovers.hasUndelivered() && ' 아직 전달하지 않은 새 총무 링크도 함께 지워져요.',
  ]
    .filter(Boolean)
    .join('');

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {state.recoveryUnconfirmed && (
        <ErrorText>
          복구 코드를 저장했는지 확인하지 않았어요. 새 코드를 받아 저장해 주세요.
        </ErrorText>
      )}
      <MySettings onOpen={onOpen} />
      {help}
      <p className="text-sm text-sub">
        최근 정산 방과 지운 방 보관함(방 이름과 링크), 저장한 계좌, 자주 쓰는 참여자, 새 방 기본
        설정, 내 Google API 키를 이 계정에 암호화해 저장해요. 다른 기기에서 같은 아이디로 로그인하면
        그대로 이어져요.
      </p>
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="min-w-0 flex-1 text-sm font-semibold">
          {syncLabel(state)}
        </p>
        <Button
          className="shrink-0 whitespace-nowrap"
          disabled={busy || state.busy}
          onClick={() => void run(() => account.sync())}
        >
          동기화
        </Button>
      </div>
      {left.length > 0 && !state.keepLocal && (
        <div className="flex flex-col gap-2 rounded-xl bg-page p-3">
          <p className="text-sm">
            계정에 합치지 않은 {left.join(', ')} 항목이 이 기기에 있어요. 내 것일 때만 합쳐 주세요.
          </p>
          <Button
            disabled={busy}
            onClick={() =>
              void run(() => account.mergeLocal()).then((ok) => {
                if (ok) showToast('계정에 합쳤어요.');
              })
            }
          >
            계정에 합치기
          </Button>
          <Button
            variant="plain"
            disabled={busy}
            onClick={(event) => {
              // 누른 버튼이 사라져도 초점은 시트에 남아야 Esc 로 닫을 수 있다.
              event.currentTarget
                .closest<HTMLElement>('[role=dialog]')
                ?.focus({ preventScroll: true });
              account.declineMerge();
              showToast('이 기기에만 그대로 둘게요. 합치려면 다시 로그인할 때 고를 수 있어요.');
            }}
          >
            합치지 않기
          </Button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {gate === 'recovery' ? (
        <PasswordGate
          question="새 복구 코드를 만들까요?"
          description="만들면 지금까지 쓰던 복구 코드는 더 쓸 수 없어요."
          confirmLabel="새로 만들기"
          onCancel={() => setGate(null)}
          onConfirm={async (password) => onCode(await account.renewRecoveryCode(password))}
        />
      ) : (
        <>
          {state.hasRecoveryCode === false && (
            <p role="alert" className="text-sm font-semibold text-send">
              복구 코드가 아직 없어요. 비밀번호를 잊으면 계정을 되찾을 수 없으니 지금 만들어 주세요.
            </p>
          )}
          <Button disabled={busy} onClick={() => setGate('recovery')}>
            {state.hasRecoveryCode === false ? '복구 코드 만들기' : '복구 코드 다시 만들기'}
          </Button>
        </>
      )}
      <ConfirmButton
        disabled={busy}
        question="이 기기만 남기고 다른 모든 기기에서 로그아웃할까요?"
        confirmLabel="모두 로그아웃"
        onConfirm={() =>
          void run(() => account.signOutOthers()).then((ok) => {
            if (ok) showToast('다른 기기에서 모두 로그아웃했어요.');
          })
        }
      >
        다른 기기 모두 로그아웃
      </ConfirmButton>
      <Button
        disabled={busy}
        onClick={() =>
          void run(() => account.signOut({ forget: false })).then((ok) => {
            if (ok) finish('로그아웃했어요.');
          })
        }
      >
        로그아웃
      </Button>
      {force ? (
        <ConfirmPanel
          question={`연결하지 못했어요. 이 기기의 데이터만 지금 지울까요? 계정에 저장되지 않은 변경은 사라지고, 로그아웃은 다시 연결되면 끝내요.${wipeWarning}`}
          confirmLabel="이 기기 데이터 지금 지우기"
          onCancel={() => setForce(false)}
          onConfirm={forgetDevice}
        />
      ) : (
        <ConfirmButton
          disabled={busy}
          question={`로그아웃하고 이 기기의 최근 방 목록과 저장한 내용을 지울까요? 계정과 방에는 그대로 남아요.${wipeWarning}`}
          confirmLabel="로그아웃하고 지우기"
          onConfirm={() =>
            void run(() => account.signOut({ forget: true })).then((ok) => {
              if (ok) finish('로그아웃하고 이 기기의 데이터를 지웠어요.');
              else setForce(true);
            })
          }
        >
          로그아웃하고 이 기기 데이터 지우기
        </ConfirmButton>
      )}
      <p className="text-sm text-sub">함께 쓰는 기기라면 이 기기 데이터까지 지워 주세요.</p>
      {gate === 'delete' ? (
        <PasswordGate
          danger
          question="계정을 삭제할까요?"
          description="되돌릴 수 없어요. 계정에 저장한 방 목록, 지운 방 보관함, 계좌, 자주 쓰는 참여자, 설정과 API 키가 바로 지워지고 모든 기기에서 로그아웃돼요. 만든 방과 이 기기의 목록은 그대로 남아요."
          confirmLabel="계정 삭제"
          onCancel={() => setGate(null)}
          onConfirm={async (password) => {
            await account.deleteAccount(password);
            finish('계정을 삭제했어요.');
          }}
        />
      ) : (
        <Button variant="danger" disabled={busy} onClick={() => setGate('delete')}>
          계정 삭제
        </Button>
      )}
    </div>
  );
}

type View = 'home' | 'recover' | 'code';

export function AccountSheet({
  account: state,
  onClose,
  onManual,
}: {
  account: AccountSnapshot;
  onClose: () => void;
  /** 매뉴얼로 옮긴다. 지출을 적다가 연 시트에서는 적던 것이 사라지므로 넘기지 않는다. */
  onManual?: () => void;
}) {
  // 로그인·로그아웃이 끝나고 닫히기 전에 반대쪽 화면이 비치지 않게, 열 때의 상태를 유지한다.
  const [username] = useState(state.username);
  const [view, setView] = useState<View>('home');
  const [mode, setMode] = useState<Mode>('signIn');
  /** 방금 받은 복구 코드와 그 계정의 아이디. */
  const [issued, setIssued] = useState({ code: '', username: '' });
  /** 저장한 코드를 보고 적은 마지막 묶음. */
  const [tail, setTail] = useState('');
  const [blocked, setBlocked] = useState(false);
  /** 비밀번호를 잊은 아이디. 코드를 다시 정하면 로그인 폼에 채운다. */
  const [forgotten, setForgotten] = useState('');
  const [recovered, setRecovered] = useState('');
  /** 계정 시트 위에 연 관리 시트. */
  const [setting, setSetting] = useState<Setting | null>(null);
  const closeSetting = (): void => setSetting(null);

  const confirmed = checkRecoveryTail(issued.code, tail) === 'match';
  const showCode = (code: string, owner: string): void => {
    setIssued({ code, username: owner });
    setTail('');
    setBlocked(false);
    setView('code');
  };
  const close = (): void => {
    if (view === 'code' && !confirmed) return setBlocked(true);
    // 맞게 적고 '완료' 대신 닫기를 눌러도 확인한 것이다.
    if (view === 'code') account.confirmRecoveryCode(issued.username);
    onClose();
  };
  const finishCode = (): void => {
    account.confirmRecoveryCode(issued.username);
    setIssued({ code: '', username: '' });
    setTail('');
    if (username === null && recovered === '') {
      showToast('새 계정을 만들었어요.');
      onClose();
    } else {
      setView('home');
    }
  };

  const removedCount = account.listRemoved().length;
  const help = (
    <div className="flex flex-col gap-2">
      <MenuRow aria-haspopup="dialog" onClick={() => setSetting('removed')}>
        <span>
          지운 방 보관함
          {removedCount > 0 && <span className="ml-2 text-sm text-sub">{removedCount}개</span>}
        </span>
      </MenuRow>
      {onManual && <MenuRow onClick={onManual}>사용자 매뉴얼 · 도움말</MenuRow>}
    </div>
  );

  const content = (): ReactNode => {
    if (view === 'code') {
      return (
        <RecoveryCodePanel
          code={issued.code}
          blocked={blocked}
          typed={tail}
          onType={setTail}
          onDone={finishCode}
          onLeave={onClose}
        />
      );
    }
    if (username !== null) {
      return (
        <SignedIn
          state={state}
          onCode={(value) => showCode(value, username)}
          onDone={onClose}
          onOpen={setSetting}
          help={help}
        />
      );
    }
    if (view === 'recover') {
      return (
        <RecoverForm
          initial={forgotten}
          onBack={() => {
            setMode('signIn');
            setView('home');
          }}
          onCode={(value, name) => {
            // 새 비밀번호로 바로 로그인할 수 있게 로그인 탭으로 돌아간다.
            setMode('signIn');
            setRecovered(name);
            showCode(value, name);
          }}
        />
      );
    }
    return (
      <>
        <SignInForm
          mode={mode}
          onMode={setMode}
          recovered={recovered}
          onForgot={(name) => {
            setForgotten(name);
            setView('recover');
          }}
          onCode={(value, name) => {
            setRecovered('');
            showCode(value, name);
          }}
          onDone={onClose}
        />
        <div className="border-t border-line pt-3">{help}</div>
      </>
    );
  };

  const signedOutTitle =
    view === 'recover' ? '비밀번호 다시 정하기' : mode === 'signUp' ? '새 계정' : '로그인';

  return (
    <>
      <Sheet
        title={username ?? signedOutTitle}
        onClose={close}
        // 복구 코드를 확인하기 전에는 닫기를 거절한다.
        animateClose={view !== 'code' || confirmed}
      >
        {content()}
      </Sheet>
      {setting === 'accounts' && <MyAccountsSheet onClose={closeSetting} />}
      {setting === 'people' && <PeopleSheet current={[]} onClose={closeSetting} />}
      {setting === 'defaults' && <RoomDefaultsSheet onClose={closeSetting} />}
      {setting === 'removed' && <RemovedRoomsSheet onClose={closeSetting} />}
      {setting === 'key' && <GeminiKeySheet onClose={closeSetting} />}
    </>
  );
}
