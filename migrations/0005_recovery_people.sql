-- 복구 코드, 자주 쓰는 참여자, 지출을 올린 기기의 확인. 설계는 docs/BACKEND_0C.md §11, §12.
-- 컬럼과 테이블만 더한다. 기존 계정은 복구 코드가 없고, 기존 지출은 올린 기기를 알 수 없다(NULL).

-- 복구 코드의 SHA-256. 원문은 저장하지 않는다. 다시 만들거나 한 번 쓰면 새 값으로 바뀐다.
ALTER TABLE users ADD COLUMN recovery_code_hash TEXT
  CHECK (recovery_code_hash IS NULL OR length(recovery_code_hash) = 64);
-- data_key 와 같은 데이터 키를 복구 코드에서 만든 키로 감싼 값.
ALTER TABLE users ADD COLUMN recovery_data_key TEXT;

-- 승인 방에서 참여자가 자기가 올린 대기 지출만 고치고 지우게 한다. 기기가 만든 무작위 키의 SHA-256.
ALTER TABLE expenses ADD COLUMN author_key_hash TEXT
  CHECK (author_key_hash IS NULL OR length(author_key_hash) = 64);

CREATE TABLE user_people (
  user_id  TEXT    PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
  -- 자주 쓰는 참여자와 그룹의 이름을 데이터 키로 암호화한 값.
  sealed   TEXT    NOT NULL,
  -- 저장할 때마다 커지는 값. 동시에 고친 것을 알아낸다.
  saved_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
