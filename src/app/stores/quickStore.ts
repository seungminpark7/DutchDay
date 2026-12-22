import { create } from 'zustand';
import { ApiError } from '../../lib/api';
import { publishRoom } from '../../lib/flows';
import type { PublishApi } from '../../lib/publish';
import { createDraft, planPromotion, publishProblem, renewIdentity } from '../../lib/quick';
import type { QuickDraft, Result } from '../../lib/quick';
import { loadDraft, saveDraft } from '../../lib/quick-storage';
import type { RecentRooms } from '../../lib/recent-rooms';
import type { JsonStorage } from '../../lib/storage';

export interface QuickState {
  draft: QuickDraft;
  publishing: boolean;
  /** 저장 중에는 편집을 받지 않는다. */
  update(change: (draft: QuickDraft) => QuickDraft): void;
  /** 받아들이지 못하면 이유를 돌려준다. */
  attempt(change: (draft: QuickDraft) => Result<QuickDraft>): string | null;
  reset(): void;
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

    const run = async (title: string): Promise<Result<string>> => {
      let draft = get().draft;
      if (!draft.pending) {
        const problem = publishProblem(draft, title);
        if (problem) return { ok: false, message: problem };
        draft = { ...draft, title: title.trim(), pending: planPromotion(draft, title) };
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
      commit(createDraft());
      return { ok: true, value: plan.roomId };
    };

    return {
      draft: loadDraft(deps.storage) ?? createDraft(),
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
        if (!get().publishing) commit(createDraft());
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
