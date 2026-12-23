import { describe, expect, it } from 'vitest';
import { loadCreateForm, planRoomCreation, saveCreateForm } from '../create-form';
import { addMember, createDraft, emptyForm, submitExpense } from '../quick';
import { loadDraft, saveDraft } from '../quick-storage';
import { createRecentRooms, MAX_RECENT_ROOMS } from '../recent-rooms';
import { createJsonStorage, STORAGE_KEYS } from '../storage';
import { memoryStore, token } from './memory';

/** 숫자를 모두 0 으로 쓴 가짜 계좌 꼴. */
const ACCOUNTS = ['000-0000-0000-00', '00000000000000', '000 000000 000'];
const DIGIT_RUN = /\d(?:[- ]?\d){8,}/;

/** 토큰은 무작위라 우연히 숫자가 이어질 수 있으므로 빼고 본다. */
const withoutTokens = (dump: string): string => dump.replace(/"[A-Za-z0-9_-]{22,86}"/g, '""');

describe('localStorage 에 계좌번호를 남기지 않는다', () => {
  it('빠른 정산 임시 저장의 모든 글자 칸을 가린다', () => {
    for (const account of ACCOUNTS) {
      const backend = memoryStore();
      const storage = createJsonStorage(backend);
      const draft = createDraft();
      saveDraft(storage, {
        ...draft,
        title: `송금 ${account}`,
        members: [{ id: draft.members[0]?.id ?? '', name: account }],
        form: { ...emptyForm(), title: account, roundLabel: account },
        expenses: [
          {
            id: token('expense'),
            amountKrw: 1000,
            title: `국민 ${account}`,
            roundLabel: account,
            payerId: draft.members[0]?.id ?? '',
            date: '2026-12-22',
            split: { type: 'equal', memberIds: [draft.members[0]?.id ?? ''] },
          },
        ],
        // 모르는 필드는 저장되지 않는다.
        ...{ bank: { account_no: account } },
      });
      const dump = backend.dump();
      expect(dump).not.toContain(account);
      expect(withoutTokens(dump)).not.toMatch(DIGIT_RUN);
      expect(dump).not.toContain('account_no');
    }
  });

  it('최근 방 목록과 방 만들기 폼도 가린다', () => {
    const backend = memoryStore();
    const storage = createJsonStorage(backend);
    const account = ACCOUNTS[0] ?? '';
    createRecentRooms(storage).remember({
      roomId: token('room'),
      inviteKey: token('invite'),
      title: `계좌 ${account}`,
      ...{ account_no: account, bank: { account_no: account } },
    });
    saveCreateForm(storage, { title: account, names: [account], input: account, pending: null });
    expect(backend.dump()).not.toContain(account);
    expect(backend.dump()).not.toContain('account_no');
  });

  it('계좌번호 꼴은 지출·참여자·방 이름으로 받지 않는다', () => {
    const account = ACCOUNTS[0] ?? '';
    const draft = createDraft();
    expect(addMember(draft, account)).toMatchObject({ ok: false });
    const form = { ...emptyForm(), amount: '1,000', title: account };
    expect(submitExpense({ ...draft, form }, '2026-12-22')).toMatchObject({ ok: false });
    expect(planRoomCreation({ title: account, names: ['나'], input: '', pending: null }).ok).toBe(
      false,
    );
  });
});

describe('저장소', () => {
  it('임시 저장을 그대로 되살리고, 망가진 값은 버린다', () => {
    const backend = memoryStore();
    const storage = createJsonStorage(backend);
    const draft = createDraft();
    saveDraft(storage, draft);
    expect(loadDraft(storage)).toEqual(draft);
    backend.setItem(STORAGE_KEYS.quickDraft, '{"roomId":1}');
    expect(loadDraft(storage)).toBeNull();
    backend.setItem(STORAGE_KEYS.quickDraft, 'not json');
    expect(loadDraft(storage)).toBeNull();
    expect(loadCreateForm(storage).names).toEqual([]);
  });

  it('계산할 수 없는 임시 저장은 버린다', () => {
    const storage = createJsonStorage(memoryStore());
    const draft = createDraft();
    saveDraft(storage, {
      ...draft,
      expenses: [
        {
          id: token('expense'),
          amountKrw: 1000,
          title: '',
          roundLabel: '1차',
          payerId: token('stranger'),
          date: '2026-12-22',
          split: { type: 'equal', memberIds: [draft.members[0]?.id ?? ''] },
        },
      ],
    });
    expect(loadDraft(storage)).toBeNull();
  });

  it('저장이 막혀도 이 탭에서는 동작하고 알려 준다', () => {
    const storage = createJsonStorage({
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
      key: () => null,
      length: 0,
    });
    expect(storage.isPersistent()).toBe(true);
    storage.write('k', { a: 1 });
    expect(storage.read('k')).toEqual({ a: 1 });
    expect(storage.isPersistent()).toBe(false);
  });

  it('최근 방은 링크에 없는 총무 키를 유지하고, 넘치면 총무 방을 남긴다', () => {
    let now = 0;
    const rooms = createRecentRooms(createJsonStorage(memoryStore()), () => (now += 1));
    const roomId = token('host-room');
    rooms.remember({ roomId, inviteKey: token('invite'), hostKey: token('host') });
    rooms.remember({ roomId, inviteKey: token('invite2'), title: '여행' });
    expect(rooms.get(roomId)).toMatchObject({
      inviteKey: token('invite2'),
      hostKey: token('host'),
      title: '여행',
    });
    for (let index = 0; index < MAX_RECENT_ROOMS + 5; index += 1) {
      rooms.remember({ roomId: token(`guest${index}`), inviteKey: token('invite') });
    }
    expect(rooms.list()).toHaveLength(MAX_RECENT_ROOMS);
    expect(rooms.get(roomId)?.hostKey).toBe(token('host'));
    rooms.remove(roomId);
    expect(rooms.get(roomId)).toBeUndefined();
  });
});

describe('방 만들기 폼', () => {
  const form = { title: '제주', names: ['나'], input: '지영, 민수', pending: null };

  it('첫 닉네임이 방장이고 쉼표로 여러 명을 넣는다', () => {
    const plan = planRoomCreation(form);
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.value.room.body.members.map(({ name }) => name)).toEqual(['나', '지영', '민수']);
    expect(plan.value.room.body.mode).toBe('trip');
    expect(plan.value.expenses).toEqual([]);
  });

  it('같은 내용이면 보내던 요청을 다시 쓰고, 바뀌면 ID 를 새로 만든다', () => {
    const first = planRoomCreation(form);
    if (!first.ok) throw new Error(first.message);
    const retry = planRoomCreation({ ...form, pending: first.value });
    expect(retry).toEqual(first);
    const changed = planRoomCreation({ ...form, title: '부산', pending: first.value });
    if (!changed.ok) throw new Error(changed.message);
    expect(changed.value.roomId).not.toBe(first.value.roomId);
    expect(changed.value.room.body.members[0]?.member_id).not.toBe(
      first.value.room.body.members[0]?.member_id,
    );
  });
});
