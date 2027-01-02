/** 아이디·비밀번호·복구 코드 규칙. 화면과 서버(src/worker/routes/account.ts)가 함께 쓴다. */

export const USERNAME_MAX = 20;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

/** 서버가 함께 주는 표시용 쿠키. 비밀은 없으며, 화면이 로그인 상태인지 미리 아는 데만 쓴다. */
export const SIGNED_IN_COOKIE = 'dutchday_signed_in';

/** 로그인용. 예전 규칙으로 만든 아이디(밑줄, 숫자로 시작)도 받는다. 규칙에 맞지 않으면 null. */
export function normalizeUsername(value: string): string | null {
  const name = value.trim().toLowerCase();
  return /^[a-z0-9_]{3,20}$/.test(name) ? name : null;
}

export const USERNAME_PROBLEM = '아이디를 다시 확인해 주세요. 영문 소문자와 숫자로 3~20자예요.';

/** 새 계정에 쓸 수 있는 아이디인지. value 는 normalizeUsername 을 거친 값이다. */
export const isNewUsername = (value: string): boolean => /^[a-z][a-z0-9]{2,19}$/.test(value);

export const NEW_USERNAME_PROBLEM =
  '아이디는 영문 소문자로 시작하고, 영문 소문자와 숫자로 3~20자여야 해요.';

/**
 * 새 아이디를 적는 도중에 바로 알릴 문제. 더 적어도 풀리지 않는 것(쓸 수 없는 글자, 첫 글자)만 말하고,
 * 짧은 것은 아직 적는 중일 수 있어 말하지 않는다. 없으면 null.
 */
export function newUsernameTypingProblem(value: string): string | null {
  const name = value.trim().toLowerCase();
  if (name.includes('_')) return '밑줄(_)은 쓸 수 없어요. 영문 소문자와 숫자만 써 주세요.';
  if (/[^a-z0-9]/.test(name)) return '영문 소문자와 숫자만 쓸 수 있어요.';
  return /^[0-9]/.test(name) ? '첫 글자는 영문 소문자여야 해요.' : null;
}

/** 새 비밀번호 칸 아래의 조건. newPasswordProblem 이 막는 것과 맞춘다. */
export const NEW_PASSWORD_HINT = `${PASSWORD_MIN}자 이상으로 정해 주세요. 아이디와 같거나 너무 흔한 비밀번호는 쓸 수 없어요.`;

/** 문제가 없으면 null. */
export function passwordProblem(value: string): string | null {
  const { length } = [...value];
  if (length < PASSWORD_MIN) return `비밀번호는 ${PASSWORD_MIN}자 이상이어야 해요.`;
  return length > PASSWORD_MAX ? `비밀번호는 ${PASSWORD_MAX}자까지 쓸 수 있어요.` : null;
}

/** 유출 목록에 늘 나오는 8자 이상의 비밀번호와 한국에서 흔한 자판 배열. 모두 소문자로 적는다. */
const COMMON_PASSWORDS = new Set(
  `12345678 123456789 1234567890 0123456789 01234567 87654321 987654321 9876543210 0987654321
  12341234 123412341234 11223344 1122334455 12121212 123123123 123123123123 11112222 12344321
  123321123 147258369 159357159 789456123 11111112 10203040 13579246 24681012 88888889
  password password1 password12 password123 password1234 password! passw0rd p@ssw0rd p@ssword
  passwords mypassword changeme changeme1 letmein1 letmein123 welcome1 welcome123 admin123
  admin1234 administrator iloveyou iloveyou1 ilovekorea sunshine princess football baseball
  basketball superman batman123 starwars pokemon123 dragon123 monkey123 michael1 jennifer
  whatever trustno1 computer internet samsung1 samsung123 google123 hello123 helloworld
  abcdefgh abcdefghi abcd1234 abcd12345 abc12345 abc123456 abc123abc 1234abcd a1234567 a12345678
  a123456789 aa123456 aa12345678 aaaa1111 asdf1234 asdfasdf asdfghjk asdfghjkl asdfqwer 1234asdf
  qwer1234 qwer12345 qwerasdf qwerqwer qwerty12 qwerty123 qwerty1234 qwertyui qwertyuiop 1234qwer
  zxcv1234 zxcvbnm1 zxcvasdf zxcvbnm123 1q2w3e4r 1q2w3e4r5t 1q2w3e4r! q1w2e3r4 q1w2e3r4t5 q1w2e3r4!
  1qaz2wsx 1qaz2wsx3edc zaq12wsx zaq1xsw2 qazwsxedc qwe123qwe qwe12345 dkssud12 dkssud123
  dkssudgktpdy tkfkdgo12 tkfkdgo1 dhfnfl123 gksrnr123 korea123 korea1234 seoul123 dutchday
  dutchday1 dutchday123 dutchpay`.split(/\s+/),
);

/** 새로 정하는 비밀번호(가입, 재설정)에만 쓴다. 이미 쓰던 비밀번호로 로그인하는 것은 막지 않는다. */
export function newPasswordProblem(value: string, username: string): string | null {
  const problem = passwordProblem(value);
  if (problem !== null) return problem;
  const plain = value.normalize('NFKC').toLowerCase();
  if (plain === username.trim().toLowerCase()) return '아이디와 같은 비밀번호는 쓸 수 없어요.';
  return COMMON_PASSWORDS.has(plain) || new Set(plain).size === 1
    ? '너무 흔한 비밀번호예요. 다른 사람이 짐작하기 어려운 비밀번호를 써 주세요.'
    : null;
}

/** 헷갈리는 글자(I, L, O, U)를 뺀 32자. 한 글자가 5비트라 26자는 130비트다. */
export const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const RECOVERY_LENGTH = 26;

/** 다섯 글자마다 줄표를 넣는다. */
export const formatRecoveryCode = (code: string): string => code.replace(/(.{5})(?=.{5})/g, '$1-');

/** 받아 적으며 바뀌기 쉬운 것(소문자, 빈칸, 줄표, O·I·L)을 되돌린다. */
const cleanRecoveryText = (value: string): string =>
  value
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s\p{Pd}]/gu, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1');

/** 모양이 틀리면 null. */
export function normalizeRecoveryCode(value: string): string | null {
  const code = cleanRecoveryText(value);
  return code.length === RECOVERY_LENGTH &&
    [...code].every((char) => RECOVERY_ALPHABET.includes(char))
    ? code
    : null;
}

/** 줄표로 나눈 묶음. 마지막 묶음만 여섯 글자다. */
export const recoveryGroups = (shown: string): string[] => shown.split('-');

/**
 * 저장한 코드를 보고 적은 마지막 묶음이 맞는지. short 는 아직 덜 적은 것이라 틀렸다고 알리지 않는다.
 */
export function checkRecoveryTail(shown: string, typed: string): 'short' | 'wrong' | 'match' {
  const tail = cleanRecoveryText(recoveryGroups(shown).at(-1) ?? '');
  const text = cleanRecoveryText(typed);
  if (text.length < tail.length || tail === '') return 'short';
  return text === tail ? 'match' : 'wrong';
}
