import { create } from 'zustand';
import { ApiError } from '../../lib/api';
import { publishRoom } from '../../lib/flows';
import type { PublishApi } from '../../lib/publish';
import {
  createDraft,
  myDefaultName,
  planPromotion,
  publishProblem,
  quickDefaults,
  renewIdentity,
} from '../../lib/quick';
import type { QuickDraft, Result } from '../../lib/quick';
import { loadDraft, saveDraft } from '../../lib/quick-storage';
import type { RecentRooms } from '../../lib/recent-rooms';
import { loadRoomDefaults } from '../../lib/room-defaults';
import type { JsonStorage } from '../../lib/storage';

export interface QuickState {
  draft: QuickDraft;
  publishing: boolean;
  /** 저장 중에는 편집을 받지 않는다. */
  update(change: (draft: QuickDraft) => QuickDraft): void;
  /** 받아들이지 못하면 이유를 돌려준다. */
  attempt(change: (draft: QuickDraft) => Result<QuickDraft>): string | null;
  reset(): void;
  /**
   * 새 방 기본 설정이 바뀌었다. 저장을 시작한 초안은 그대로 둔다.
   * 계산 방식은 화면에서 직접 바꾸지 않은 초안이면 진행 중이어도 따른다.
   * 이름은 아직 아무것도 넣지 않은 초안에만 반영한다. previousName 은 바뀌기 전의 내 기본 이름이며,
   * 직접 고친 이름은 덮지 않는다.
   */
  applyDefaults(previousName?: string): void;
  cancelPublish(): void;
  publish(title: string): Promise<Result<string>>;
}

export interface QuickDependencies {
  storage: JsonStorage;
  rooms: RecentRooms;
  api: PublishApi;
}

export function createQuickStore(deps: QuickDependencies) {
  return create<QuickState>((set, get) => {
    const commit = (draft: QuickDraft): void => {
      saveDraft(deps.storage, draft);
      set({ draft });
    };
    let inFlight: Promise<Result<string>> | null = null;
    const fresh = (): QuickDraft => createDraft(loadRoomDefaults(deps.storage));
    /** 저장을 시작하지 않았고 계산 방식을 직접 바꾸지 않았으면 지금의 기본 설정을 따른다. */
    const followDefaults = (draft: QuickDraft): QuickDraft =>
      draft.pending || draft.settingsTouched === true
        ? draft
        : { ...draft, ...quickDefaults(loadRoomDefaults(deps.storage)) };
    const restore = (): QuickDraft => {
      const saved = loadDraft(deps.storage);
      return saved ? followDefaults(saved) : fresh();
    };

    const run = async (title: string): Promise<Result<string>> => {
      let draft = get().draft;
      if (!draft.pending) {
        const problem = publishProblem(draft, title);
        if (problem) return { ok: false, message: problem };
        const pending = planPromotion(draft, title, loadRoomDefaults(deps.storage));
        draft = { ...draft, title: title.trim(), pending };
      }
      const plan = draft.pending;
      if (!plan) return { ok: false, message: '저장할 내용이 없어요.' };
      // 요청을 보내기 전에 ID·키·op_id 를 먼저 저장한다. 응답을 잃어도 같은 요청을 다시 보낼 수 있다.
      commit(draft);
      try {
        await publishRoom(deps.api, deps.rooms, plan, (pending) =>
          commit({ ...get().draft, pending }),
        );
      } catch (error) {
        const message = error instanceof ApiError ? error.message : '저장하지 못했어요.';
        return { ok: false, message };
      }
      commit(fresh());
      return { ok: true, value: plan.roomId };
    };

    return {
      draft: restore(),
      publishing: false,
      update(change) {
        if (!get().draft.pending) commit(change(get().draft));
      },
      attempt(change) {
        if (get().draft.pending) return '저장 중에는 고칠 수 없어요.';
        const result = change(get().draft);
        if (!result.ok) return result.message;
        commit(result.value);
        return null;
      },
      reset() {
        if (!get().publishing) commit(fresh());
      },
      applyDefaults(previousName) {
        const { draft } = get();
        if (draft.pending) return;
        const empty = draft.expenses.length === 0 && draft.members.length === 1;
        const defaults = loadRoomDefaults(deps.storage);
        const members = draft.members.map((member) =>
          empty && member.name === previousName
            ? { ...member, name: myDefaultName(defaults) }
            : member,
        );
        commit(followDefaults({ ...draft, members }));
      },
      cancelPublish() {
        if (!get().publishing) commit(renewIdentity(get().draft));
      },
      publish(title) {
        // 두 번 눌러도 같은 작업 하나만 돈다.
        inFlight ??= (async () => {
          set({ publishing: true });
          try {
            return await run(title);
          } finally {
            inFlight = null;
            set({ publishing: false });
          }
        })();
        return inFlight;
      },
    };
  });
}
