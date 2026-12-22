import type { ApiClient } from './api';
import { runPublishPlan } from './publish';
import type { PublishPlan } from './publish';
import type { RecentRooms } from './recent-rooms';

/** 방이 만들어지는 즉시 최근 방에 남긴다. 지출 등록이 중간에 끊겨도 키를 잃지 않는다. */
export function publishRoom(
  api: ApiClient,
  rooms: RecentRooms,
  plan: PublishPlan,
  onProgress: (plan: PublishPlan) => void = () => {},
): Promise<PublishPlan> {
  return runPublishPlan(api, plan, (progress) => {
    if (progress.done === 1) {
      const { roomId, inviteKey, hostKey } = progress;
      const { title } = progress.room.body;
      rooms.remember({ roomId, inviteKey, hostKey, title, showKeyGuide: true });
    }
    onProgress(progress);
  });
}
