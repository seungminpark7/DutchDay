import { describe, expect, it } from 'vitest';
import { createSavedAccount } from '../saved-account';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore } from './memory';
import { FAKE_ACCOUNT, KAKAO } from './view-fixture';

const ACCOUNT = { bank: '국민', accountNo: FAKE_ACCOUNT, holder: '김지영', kakaopayLink: KAKAO };

describe('이 기기에 기억한 내 계좌', () => {
  it('전용 키에만 적고, 지우면 남지 않는다', () => {
    const backend = memoryStore();
    const saved = createSavedAccount(createJsonStorage(backend));
    expect(saved.get()).toBeNull();
    saved.save(ACCOUNT);
    expect(saved.get()).toEqual(ACCOUNT);
    expect(backend.getItem('dutchday:saved-account:v1')).toContain(FAKE_ACCOUNT);
    saved.clear();
    expect(backend.getItem(STORAGE_KEYS.savedAccount)).toBeNull();
    expect(saved.get()).toBeNull();
  });

  it('새로 기억하면 예전 카카오페이 링크가 섞이지 않는다', () => {
    const saved = createSavedAccount(createJsonStorage(memoryStore()));
    saved.save(ACCOUNT);
    saved.save({ ...ACCOUNT, holder: '박민수', kakaopayLink: '' });
    expect(saved.get()).toEqual({ ...ACCOUNT, holder: '박민수', kakaopayLink: '' });
  });

  it('손상된 값은 폼에 넣지 않는다', () => {
    const storage = createJsonStorage(memoryStore());
    const saved = createSavedAccount(storage);
    for (const broken of [
      '글자',
      [],
      { ...ACCOUNT, bank: '없는은행' },
      { ...ACCOUNT, accountNo: 1 },
    ]) {
      storage.write(STORAGE_KEYS.savedAccount, broken);
      expect(saved.get()).toBeNull();
    }
    storage.write(STORAGE_KEYS.savedAccount, { ...ACCOUNT, kakaopayLink: 'https://evil.test/x' });
    expect(saved.get()?.kakaopayLink).toBe('');
  });
});
