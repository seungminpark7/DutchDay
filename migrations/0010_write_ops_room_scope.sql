-- write_ops 의 고유 제약을 방 안으로 좁힌다. 설계는 docs/BACKEND_0C.md §3.
--
-- 0001 의 UNIQUE (entity_id, base_version) 은 DB 전체에 걸려 있었다. 다른 방에서 피해 방의 ID 를 자기 지출이나
-- 요청의 ID 로 써서 (ID, 버전)을 먼저 차지하면, 피해 방의 설정 변경·키 재발급·정산 확정이 막혔다.
-- 이제 entity_id 에는 Worker 가 'room:', 'expense:' 같은 종류를 붙이므로 같은 방의 다른 종류끼리도 겹치지 않는다.
--
-- SQLite 는 UNIQUE 를 고칠 수 없어 새로 만들어 옮긴다. write_ops 를 참조하는 테이블은 없다.

CREATE TABLE write_ops_v2 (
  op_id        TEXT    NOT NULL PRIMARY KEY,
  -- 방 생성 batch 에서는 rooms 행보다 먼저 들어가므로 커밋 시점에 검사한다.
  room_id      TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  -- '종류:ID'. 0010 이전에 적은 행에는 종류가 없을 수 있다(아래의 계좌 요청은 붙여서 옮긴다).
  entity_id    TEXT    NOT NULL,
  base_version INTEGER NOT NULL,
  request_hash TEXT    NOT NULL,
  guard        INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (room_id, entity_id, base_version),
  CONSTRAINT write_guard CHECK (guard = 1)
) STRICT, WITHOUT ROWID;

-- 쓴 request_id 는 지운 뒤에도 다시 쓸 수 없어야 한다(총무가 본 요청이 같은 ID 로 바뀌는 것을 막는다).
-- 그래서 계좌 요청의 행에만 새 종류를 붙인다. 나머지 종류는 guard 가 지금 버전을 확인하므로 그대로 옮긴다.
INSERT INTO write_ops_v2 (op_id, room_id, entity_id, base_version, request_hash, guard, created_at)
SELECT
  op_id, room_id,
  CASE
    WHEN (room_id, entity_id) IN (
      SELECT room_id, entity_id FROM audit_logs WHERE action GLOB 'account_request.*'
    ) THEN 'account_request:' || entity_id
    ELSE entity_id
  END,
  base_version, request_hash, guard, created_at
FROM write_ops;

DROP TABLE write_ops;
ALTER TABLE write_ops_v2 RENAME TO write_ops;

CREATE INDEX idx_write_ops_room ON write_ops (room_id);
-- 접속 주소의 영수증 인식 상한은 방을 가리지 않고 센다. 옛 고유 제약의 색인을 대신하며 인식 기록만 담는다.
CREATE INDEX idx_write_ops_ocr ON write_ops (entity_id, created_at) WHERE request_hash = 'receipt-ocr';
