import { useState } from 'react';
import {
  normalizeUsername,
  passwordProblem,
  USERNAME_MAX,
  USERNAME_PROBLEM,
} from '../../lib/account';
import type { AccountSnapshot } from '../../lib/account-sync';
import { ApiError } from '../../lib/api';
import { Sheet } from '../components/Sheet';
import { Button, ErrorText, Segmented, TextInput } from '../components/ui';
import { account } from '../services';

type Mode = 'signIn' | 'signUp';

const MODES = [
  { value: 'signIn', label: '로그인' },
  { value: 'signUp', label: '처음이에요' },
] as const;

function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (task: () => Promise<void>, onDone: () => void): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await task();
      onDone();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '잠시 뒤에 다시 해 주세요.');
    }
    setBusy(false);
  };
  return { busy, error, setError, run };
}

function SignInForm({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<Mode>('signIn');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { busy, error, setError, run } = useTask();
  const joining = mode === 'signUp';

  const submit = (): void => {
    const name = normalizeUsername(username);
    if (name === null) return setError(USERNAME_PROBLEM);
    const problem = passwordProblem(password);
    if (problem) return setError(problem);
    if (joining && password !== again) return setError('비밀번호가 서로 달라요.');
    void run(
      () => (joining ? account.signUp(name, password) : account.signIn(name, password)),
      onDone,
    );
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
          로그인하지 않아도 모든 기능을 쓸 수 있어요. 로그인하면 최근 정산 방과 저장한 내 계좌가
          다른 기기에서도 이어져요.
        </p>
        <Segmented
          label="로그인 방법"
          value={mode}
          options={MODES}
          onChange={(next) => {
            setError(null);
            setMode(next);
          }}
        />
        <TextInput
          label="아이디"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={USERNAME_MAX}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
        {joining && (
          <p className="text-sm text-sub">
            영문 소문자, 숫자, 밑줄(_)로 3~20자. 실명이나 전화번호는 쓰지 마세요.
          </p>
        )}
        <TextInput
          key={mode}
          label="비밀번호"
          type="password"
          name="password"
          autoComplete={joining ? 'new-password' : 'current-password'}
          placeholder="8자 이상"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {joining && (
          <>
            <TextInput
              label="비밀번호 확인"
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(event) => setAgain(event.target.value)}
            />
            <p className="text-sm font-semibold text-send">
              이메일을 받지 않아 비밀번호를 잊으면 복구할 수 없어요.
            </p>
          </>
        )}
        <p className="text-sm text-sub">
          {joining ? '가입하면' : '로그인하면'} 이 기기의 최근 정산 방과 기억한 계좌를 계정에
          합쳐요.
        </p>
        <ErrorText>{error}</ErrorText>
        <Button variant="primary" type="submit">
          {busy ? '잠시만요…' : joining ? '가입하기' : '로그인하기'}
        </Button>
      </fieldset>
    </form>
  );
}

function SignedIn({ waiting, onDone }: { waiting: boolean; onDone: () => void }) {
  const { busy, error, run } = useTask();
  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-sub">
        최근 정산 방(방 이름과 링크)과 저장한 내 계좌·카카오페이 링크를 이 계정에 암호화해 저장해요.
        다른 기기에서 같은 아이디로 로그인하면 그대로 이어져요.
      </p>
      <p role="status" className="text-sm font-semibold">
        {waiting ? '아직 보내지 못한 변경이 있어요. 연결되면 다시 보내요.' : '모두 맞춰져 있어요.'}
      </p>
      <ErrorText>{error}</ErrorText>
      <Button onClick={() => void run(() => account.signOut({ forget: false }), onDone)}>
        로그아웃
      </Button>
      <Button
        onClick={() => {
          const question =
            '로그아웃하고 이 기기의 최근 방 목록과 기억한 계좌를 지울까요? 계정과 방에는 그대로 남아요.';
          if (window.confirm(question)) void run(() => account.signOut({ forget: true }), onDone);
        }}
      >
        로그아웃하고 이 기기 목록 지우기
      </Button>
      <p className="text-sm text-sub">함께 쓰는 기기라면 목록까지 지워 주세요.</p>
      <Button
        variant="danger"
        onClick={() => {
          const question = [
            '계정을 없앨까요? 되돌릴 수 없어요.',
            '계정에 저장한 방 목록과 계좌가 지워지고 모든 기기에서 로그아웃돼요.',
            '만든 방과 이 기기의 목록은 그대로 남아요.',
          ].join('\n');
          if (window.confirm(question)) void run(() => account.deleteAccount(), onDone);
        }}
      >
        회원 탈퇴
      </Button>
    </fieldset>
  );
}

export function AccountSheet({
  account: { username: current, waiting },
  onClose,
}: {
  account: AccountSnapshot;
  onClose: () => void;
}) {
  // 로그인·로그아웃이 끝나고 닫히기 전에 반대쪽 화면이 비치지 않게, 열 때의 상태를 유지한다.
  const [username] = useState(current);
  return (
    <Sheet title={username ?? '로그인 (선택)'} onClose={onClose}>
      {username === null ? (
        <SignInForm onDone={onClose} />
      ) : (
        <SignedIn waiting={waiting} onDone={onClose} />
      )}
    </Sheet>
  );
}
