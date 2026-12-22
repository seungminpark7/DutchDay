-- DutchDay 초기 스키마 (Phase 0-C). 규칙과 근거는 docs/BACKEND_0C.md.
-- 적용된 마이그레이션은 고치지 않는다. 변경은 0002 부터 새 파일로 추가한다.
--
-- 시각은 모두 UTC 밀리초 정수, 금액은 원 단위 정수다.
-- 자식 테이블은 모두 room_id 를 갖고 (room_id, id) 복합 외래 키를 쓰므로 다른 방의 ID 를 참조할 수 없다.

CREATE TABLE rooms (
  room_id            TEXT    NOT NULL PRIMARY KEY,
  title              TEXT    NOT NULL,
  mode               TEXT    NOT NULL CHECK (mode IN ('quick', 'trip')),
  -- 원문 키는 저장하지 않는다. SHA-256 16진수만 저장한다.
  invite_key_hash    TEXT    NOT NULL CHECK (length(invite_key_hash) = 64),
  host_key_hash      TEXT    NOT NULL CHECK (length(host_key_hash) = 64),
  rounding_unit      INTEGER NOT NULL DEFAULT 1 CHECK (rounding_unit IN (1, 10, 100, 1000)),
  rounding_mode      TEXT    NOT NULL DEFAULT 'nearest' CHECK (rounding_mode IN ('floor', 'ceil', 'nearest')),
  transfer_mode      TEXT    NOT NULL DEFAULT 'hub' CHECK (transfer_mode IN ('hub', 'min')),
  -- 방장 정확히 1명: 커밋 시점에 is_host = 1 인 같은 방 멤버를 반드시 가리킨다(0명 방지).
  host_member_id     TEXT    NOT NULL,
  host_flag          INTEGER NOT NULL DEFAULT 1 CHECK (host_flag = 1),
  version            INTEGER NOT NULL DEFAULT 1,
  revision           INTEGER NOT NULL DEFAULT 1,
  share_row_count    INTEGER NOT NULL DEFAULT 0,
  is_locked          INTEGER NOT NULL DEFAULT 0 CHECK (is_locked IN (0, 1)),
  locked_at          INTEGER,
  active_snapshot_id TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,
  CONSTRAINT share_row_limit CHECK (share_row_count BETWEEN 0 AND 5000),
  -- 잠긴 방에는 반드시 유효 스냅샷이 있고, 열린 방에는 없다.
  CONSTRAINT lock_has_snapshot CHECK (
    (is_locked = 1) = (locked_at IS NOT NULL) AND (is_locked = 1) = (active_snapshot_id IS NOT NULL)
  ),
  FOREIGN KEY (room_id, host_member_id, host_flag)
    REFERENCES members (room_id, member_id, is_host) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (room_id, active_snapshot_id)
    REFERENCES settlement_snapshots (room_id, snapshot_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE INDEX idx_rooms_expires_at ON rooms (expires_at);

CREATE TABLE members (
  member_id  TEXT    NOT NULL PRIMARY KEY,
  room_id    TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  is_host    INTEGER NOT NULL DEFAULT 0 CHECK (is_host IN (0, 1)),
  sort_order INTEGER NOT NULL,
  -- 계좌는 평문이다. 전체 번호는 transfer-sheet API 만 반환하고 나머지는 끝 4자리만 반환한다.
  bank_name          TEXT,
  account_no         TEXT,
  account_holder     TEXT,
  -- 계좌를 바꾸거나 지운 시각. 계좌 변경 경고의 근거다.
  account_updated_at INTEGER,
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  -- 과거 지출·이체가 남은 멤버도 계산에 필요하므로 행을 지우지 않고 표시만 한다.
  deleted_at INTEGER,
  UNIQUE (room_id, member_id),
  UNIQUE (room_id, member_id, is_host),
  CONSTRAINT host_not_deleted CHECK (is_host = 0 OR deleted_at IS NULL),
  CONSTRAINT account_all_or_none CHECK (
    (bank_name IS NULL) = (account_no IS NULL) AND (bank_name IS NULL) = (account_holder IS NULL)
  )
) STRICT, WITHOUT ROWID;

-- 방장 2명 방지.
CREATE UNIQUE INDEX uq_members_host ON members (room_id) WHERE is_host = 1;
CREATE UNIQUE INDEX uq_members_name ON members (room_id, name) WHERE deleted_at IS NULL;

CREATE TABLE expenses (
  expense_id      TEXT    NOT NULL PRIMARY KEY,
  room_id         TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  payer_id        TEXT    NOT NULL,
  -- 1조 원 상한 × (지출 500건 + 이체 1,000건) 이 엔진 총액 상한(9,000조 원)보다 작다.
  amount_krw      INTEGER NOT NULL CHECK (amount_krw > 0 AND amount_krw <= 1000000000000),
  split_type      TEXT    NOT NULL CHECK (split_type IN ('equal', 'exact', 'weight')),
  -- 외화 컬럼은 Phase 2 용이다. 지금 API 는 쓰지 않는다. fx_rate 는 소수 6자리까지의 10진 문자열이다.
  fx_currency     TEXT,
  fx_amount_minor INTEGER CHECK (fx_amount_minor > 0),
  fx_minor_digits INTEGER CHECK (fx_minor_digits BETWEEN 0 AND 4),
  fx_rate         TEXT,
  memo            TEXT,
  -- 사용자의 현지 날짜(YYYY-MM-DD). 서버는 시간대를 모르므로 클라이언트가 보낸다.
  expense_date    TEXT    NOT NULL CHECK (date(expense_date, '+0 days') IS expense_date),
  round_label     TEXT,
  title           TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (room_id, expense_id),
  CONSTRAINT fx_all_or_none CHECK (
    (fx_currency IS NULL) = (fx_amount_minor IS NULL)
    AND (fx_currency IS NULL) = (fx_minor_digits IS NULL)
    AND (fx_currency IS NULL) = (fx_rate IS NULL)
  ),
  FOREIGN KEY (room_id, payer_id) REFERENCES members (room_id, member_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_expenses_room_date ON expenses (room_id, expense_date);

CREATE TABLE expense_shares (
  room_id    TEXT    NOT NULL,
  expense_id TEXT    NOT NULL,
  member_id  TEXT    NOT NULL,
  amount_krw INTEGER NOT NULL CHECK (amount_krw >= 0),
  weight     INTEGER CHECK (weight >= 0),
  PRIMARY KEY (room_id, expense_id, member_id),
  FOREIGN KEY (room_id, expense_id) REFERENCES expenses (room_id, expense_id) ON DELETE CASCADE,
  FOREIGN KEY (room_id, member_id) REFERENCES members (room_id, member_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_expense_shares_member ON expense_shares (member_id);

-- 정산 확정 시점의 순잔액과 송금 계획. 확정된 방은 재계산하지 않고 이 값을 쓴다.
CREATE TABLE settlement_snapshots (
  snapshot_id      TEXT    NOT NULL PRIMARY KEY,
  room_id          TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  rules_version    TEXT    NOT NULL,
  base_revision    INTEGER NOT NULL,
  algorithm        TEXT    NOT NULL,
  applied_unit     INTEGER NOT NULL,
  fallback_applied INTEGER NOT NULL CHECK (fallback_applied IN (0, 1)),
  balances_json    TEXT    NOT NULL CHECK (json_valid(balances_json)),
  plan_json        TEXT    NOT NULL CHECK (json_valid(plan_json)),
  created_at       INTEGER NOT NULL,
  invalidated_at   INTEGER,
  UNIQUE (room_id, snapshot_id)
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX uq_snapshots_active ON settlement_snapshots (room_id) WHERE invalidated_at IS NULL;

-- 확정한 내용은 바꿀 수 없다. 허용하는 변경은 유효 → 무효 한 번뿐이다.
CREATE TRIGGER trg_snapshots_immutable
BEFORE UPDATE ON settlement_snapshots
WHEN OLD.invalidated_at IS NOT NULL
  OR NEW.snapshot_id IS NOT OLD.snapshot_id
  OR NEW.room_id IS NOT OLD.room_id
  OR NEW.rules_version IS NOT OLD.rules_version
  OR NEW.base_revision IS NOT OLD.base_revision
  OR NEW.algorithm IS NOT OLD.algorithm
  OR NEW.applied_unit IS NOT OLD.applied_unit
  OR NEW.fallback_applied IS NOT OLD.fallback_applied
  OR NEW.balances_json IS NOT OLD.balances_json
  OR NEW.plan_json IS NOT OLD.plan_json
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'snapshot_immutable');
END;

CREATE TABLE transfers (
  transfer_id    TEXT    NOT NULL PRIMARY KEY,
  room_id        TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  from_member_id TEXT    NOT NULL,
  to_member_id   TEXT    NOT NULL,
  amount_krw     INTEGER NOT NULL CHECK (amount_krw > 0 AND amount_krw <= 1000000000000),
  transfer_type  TEXT    NOT NULL CHECK (transfer_type IN ('settlement', 'pool_deposit', 'advance')),
  status         TEXT    NOT NULL CHECK (status IN ('pending', 'confirmed', 'cancelled')),
  -- 확정된 방에서 기록한 송금은 어느 스냅샷의 계획을 이행한 것인지 남긴다.
  snapshot_id    TEXT,
  version        INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  CONSTRAINT transfer_self CHECK (from_member_id <> to_member_id OR transfer_type = 'pool_deposit'),
  FOREIGN KEY (room_id, from_member_id) REFERENCES members (room_id, member_id),
  FOREIGN KEY (room_id, to_member_id) REFERENCES members (room_id, member_id),
  FOREIGN KEY (room_id, snapshot_id) REFERENCES settlement_snapshots (room_id, snapshot_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_transfers_room_from ON transfers (room_id, from_member_id);

-- 모든 쓰기 batch 의 첫 문장. guard 가 1 이 아니면 CHECK 위반으로 batch 전체가 롤백된다.
CREATE TABLE write_ops (
  op_id        TEXT    NOT NULL PRIMARY KEY,
  -- 방 생성 batch 에서는 rooms 행보다 먼저 들어가므로 커밋 시점에 검사한다.
  room_id      TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  entity_id    TEXT    NOT NULL,
  base_version INTEGER NOT NULL,
  request_hash TEXT    NOT NULL,
  guard        INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  UNIQUE (entity_id, base_version),
  CONSTRAINT write_guard CHECK (guard = 1)
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_write_ops_room ON write_ops (room_id);

-- 운영 메타 1행. 방 ID 나 오류 원문은 저장하지 않는다.
CREATE TABLE system_meta (
  key               TEXT    NOT NULL PRIMARY KEY CHECK (key = 'purge'),
  lease_until       INTEGER NOT NULL DEFAULT 0,
  last_started_at   INTEGER,
  last_success_at   INTEGER,
  last_deleted_rooms INTEGER NOT NULL DEFAULT 0,
  last_deleted_rows INTEGER NOT NULL DEFAULT 0,
  last_rows_written INTEGER NOT NULL DEFAULT 0,
  last_error_code   TEXT
) STRICT, WITHOUT ROWID;

INSERT INTO system_meta (key) VALUES ('purge');
