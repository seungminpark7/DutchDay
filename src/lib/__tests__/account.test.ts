import { describe, expect, it } from 'vitest';
import {
  checkRecoveryTail,
  formatRecoveryCode,
  isNewUsername,
  newPasswordProblem,
  normalizeRecoveryCode,
  normalizeUsername,
  passwordProblem,
} from '../account';

describe('아이디', () => {
  it('새 아이디는 영문으로 시작하는 영문·숫자다. 예전 아이디로도 로그인할 수 있다', () => {
    for (const name of ['abc', 'jiyoung1', `a${'1'.repeat(19)}`]) {
      expect(isNewUsername(name)).toBe(true);
    }
    for (const name of ['ab', '1abc', 'a_bc', 'a-bc', `a${'1'.repeat(20)}`, '한글이름']) {
      expect(isNewUsername(name)).toBe(false);
    }
    expect(normalizeUsername(' User_1 ')).toBe('user_1');
    expect(normalizeUsername('1user')).toBe('1user');
  });
});

describe('새 비밀번호', () => {
  it('흔하거나 한 글자만 반복하거나 아이디와 같으면 막는다', () => {
    for (const password of ['12345678', 'Password123', 'QWER1234', '1q2w3e4r', 'aaaaaaaaa']) {
      expect(newPasswordProblem(password, 'jiyoung')).toContain('흔한');
    }
    expect(newPasswordProblem('Jiyoung99', 'jiyoung99')).toContain('아이디와 같은');
    expect(newPasswordProblem('short', 'jiyoung')).toContain('8자');
    expect(newPasswordProblem('correct horse', 'jiyoung')).toBeNull();
    // 전각으로 적어도 같은 비밀번호로 본다.
    expect(newPasswordProblem('１２３４５６７８', 'jiyoung')).toContain('흔한');
  });

  it('로그인할 때는 길이만 본다', () => {
    expect(passwordProblem('12345678')).toBeNull();
  });
});

describe('복구 코드', () => {
  const CODE = '0123456789ABCDEFGHJKMNPQRS';

  it('다섯 글자씩 끊어 보여 주고, 받아 적은 모양이 달라도 읽는다', () => {
    const shown = formatRecoveryCode(CODE);
    expect(shown).toBe('01234-56789-ABCDE-FGHJK-MNPQRS');
    for (const typed of [shown, shown.toLowerCase(), ` ${CODE} `, shown.replaceAll('-', ' – ')]) {
      expect(normalizeRecoveryCode(typed)).toBe(CODE);
    }
    expect(normalizeRecoveryCode(shown.replace('01', 'oL'))).toBe(CODE);
  });

  it('길이나 글자가 틀리면 null', () => {
    for (const wrong of ['', CODE.slice(1), `${CODE}0`, `U${CODE.slice(1)}`, '한글'.repeat(13)]) {
      expect(normalizeRecoveryCode(wrong)).toBeNull();
    }
  });

  it('마지막 묶음은 소문자, 빈칸, 줄표를 섞어 적어도 맞고, 덜 적은 것은 틀렸다고 하지 않는다', () => {
    const shown = formatRecoveryCode(CODE);
    for (const typed of ['MNPQRS', 'mnpqrs', '  mnpqrs ', '-MNPQRS', 'mnp-qrs', 'ＭＮＰＱＲＳ']) {
      expect(checkRecoveryTail(shown, typed)).toBe('match');
    }
    // 헷갈리는 글자는 코드를 다시 넣을 때와 같게 읽는다.
    expect(checkRecoveryTail('AAAAA-BBB011', 'bbbolI')).toBe('match');
    for (const typed of ['', ' - ', 'MNPQR', 'PQRS']) {
      expect(checkRecoveryTail(shown, typed)).toBe('short');
    }
    // 첫 묶음이나 코드 전체로는 확인되지 않는다.
    for (const typed of ['MNPQRT', '012345', 'MNPQRS0', shown]) {
      expect(checkRecoveryTail(shown, typed)).toBe('wrong');
    }
    expect(checkRecoveryTail('', '')).toBe('short');
  });
});
