-- 총무가 켠 '승인 요청 알림'의 Web Push 구독. 설계는 docs/BACKEND_0C.md §14.
--
-- 총무 링크로만 넣고 지운다. 방 삭제, 총무 링크 재발급, 만료된 구독(404·410)이면 함께 지운다. 테이블만 더한다.
CREATE TABLE push_subscriptions (
  -- 켤 때마다 새로 만드는 무작위 ID. 같은 기기가 다시 켜면 바뀐다.
  subscription_id TEXT    NOT NULL PRIMARY KEY,
  room_id         TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  -- 브라우저가 준 푸시 서비스 주소와 암호화 키. 아는 사람이 알림을 보내 볼 수 있으므로 API 로 돌려주지 않는다.
  endpoint        TEXT    NOT NULL CHECK (endpoint GLOB 'https://?*'),
  p256dh          TEXT    NOT NULL,
  auth            TEXT    NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (room_id, endpoint)
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_push_subscriptions_room ON push_subscriptions (room_id);
