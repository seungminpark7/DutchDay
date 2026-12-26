/** 총무의 '승인 요청 알림' 켜기와 끄기. 설계는 docs/BACKEND_0C.md §14. */
import type { Env } from '../env';
import { badRequest, errorCode, HttpError } from '../http';
import { MAX_PUSH_SUBSCRIPTIONS } from '../limits';
import { importSubscriptionKey, logFailure, vapidOf, vapidSigningKey } from '../push';
import { asBase64Url, asFields, asPushEndpoint } from '../validate';
import { commitWrite } from '../write';
import type { WriteContext } from '../write';

/** 이 기기의 알림을 켠다. 이미 켠 기기면 키를 새 값으로 바꾼다. 확정된 방에서도 된다. */
export async function putPushSubscription(
  context: WriteContext,
  body: unknown,
  env: Env,
): Promise<Response> {
  const { db, now, room } = context;
  const disabled = new HttpError(503, 'PUSH_DISABLED', '지금은 승인 요청 알림을 쓸 수 없어요.');
  const vapid = vapidOf(env);
  if (!vapid) throw disabled;
  // 모양만 맞고 쓸 수 없는 키면 켜진 것으로 보이는데 알림이 오지 않는다. 켜기 전에 거부한다.
  await vapidSigningKey(vapid).catch((error: unknown) => {
    logFailure(errorCode(error));
    throw disabled;
  });
  const fields = asFields(body, '본문', ['endpoint', 'p256dh', 'auth']);
  const endpoint = asPushEndpoint(fields.endpoint);
  const p256dh = asBase64Url(fields.p256dh, 'p256dh', 65);
  const auth = asBase64Url(fields.auth, 'auth', 16);
  await importSubscriptionKey(p256dh).catch(() => {
    throw badRequest('p256dh 는 P-256 공개키여야 합니다.');
  });
  // 켤 때마다 ID 를 새로 만든다. 옛 구독의 만료 정리가 방금 켠 구독을 지우지 못한다.
  const subscriptionId = crypto.randomUUID();
  return commitWrite(context, {
    action: 'push_subscription.upsert',
    entityId: subscriptionId,
    baseVersion: 0,
    conditions: [
      {
        sql: `(SELECT COUNT(*) FROM push_subscriptions p
               WHERE p.room_id = r.room_id AND p.endpoint <> ?) < ?`,
        params: [endpoint, MAX_PUSH_SUBSCRIPTIONS],
        error: new HttpError(
          409,
          'PUSH_SUBSCRIPTION_LIMIT',
          `이 방의 알림은 기기 ${MAX_PUSH_SUBSCRIPTIONS}대까지 켤 수 있어요. 쓰지 않는 기기에서 먼저 꺼 주세요.`,
        ),
      },
    ],
    statements: [
      db
        .prepare(
          `INSERT INTO push_subscriptions (subscription_id, room_id, endpoint, p256dh, auth,
             created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
           ON CONFLICT (room_id, endpoint) DO UPDATE SET
             subscription_id = excluded.subscription_id, p256dh = excluded.p256dh,
             auth = excluded.auth, updated_at = excluded.updated_at`,
        )
        .bind(subscriptionId, room.room_id, endpoint, p256dh, auth, now),
    ],
  });
}

/** 이 기기의 알림을 끈다. 이미 지워진 구독이어도 성공으로 답한다. 시크릿을 지운 뒤에도 끌 수 있다. */
export async function deletePushSubscription(
  context: WriteContext,
  body: unknown,
): Promise<Response> {
  const { db, room } = context;
  const fields = asFields(body, '본문', ['endpoint']);
  const endpoint = asPushEndpoint(fields.endpoint);
  return commitWrite(context, {
    action: 'push_subscription.delete',
    // 구독은 주소로 찾는다. 이력에는 주소 대신 무작위 ID 를 남긴다.
    entityId: crypto.randomUUID(),
    baseVersion: 1,
    conditions: [],
    statements: [
      db
        .prepare('DELETE FROM push_subscriptions WHERE room_id = ? AND endpoint = ?')
        .bind(room.room_id, endpoint),
    ],
  });
}
