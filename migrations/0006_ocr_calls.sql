-- 방 없이 부르는 영수증 인식(빠른 N빵)의 호출 횟수. 설계는 docs/BACKEND_0C.md §10.1.
-- write_ops 는 방 ID 가 있어야 해서 따로 둔다. 테이블만 더한다.

CREATE TABLE ocr_calls (
  call_id    TEXT    NOT NULL PRIMARY KEY,
  -- write_ops.entity_id 와 같은 값('ocr:' + 접속 주소와 날짜의 HMAC). 주소 원문은 저장하지 않는다.
  client_key TEXT    NOT NULL,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_ocr_calls_client ON ocr_calls (client_key, created_at);
CREATE INDEX idx_ocr_calls_created ON ocr_calls (created_at);
