-- 선택형 아이디·비밀번호 로그인과 기기 간 동기화. 설계는 docs/BACKEND_0C.md §12.
-- 로그인하지 않는 사용자의 데이터는 이 테이블들에 남지 않는다. 이메일·전화번호·실명 컬럼을 두지 않는다.

CREATE TABLE users (
  user_id             TEXT    PRIMARY KEY,
  -- 소문자로 고친 값만 넣으므로 UNIQUE 가 곧 대소문자를 가리지 않는 중복 검사다.
  username            TEXT    NOT NULL UNIQUE
    CHECK (length(username) BETWEEN 3 AND 20 AND username NOT GLOB '*[^a-z0-9_]*'),
  password_salt       TEXT    NOT NULL,
  -- 반복 횟수를 나중에 바꿔도 기존 계정이 로그인할 수 있게 함께 적는다.
  password_iterations INTEGER NOT NULL CHECK (password_iterations >= 1000),
  password_verifier   TEXT    NOT NULL CHECK (length(password_verifier) = 64),
  -- 동기화 데이터의 키를 비밀번호에서 만든 키로 감싼 값.
  data_key            TEXT    NOT NULL,
  created_at          INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE user_sessions (
  -- 쿠키 값의 SHA-256. 원문은 저장하지 않는다.
  token_hash TEXT    PRIMARY KEY CHECK (length(token_hash) = 64),
  user_id    TEXT    NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
  -- 같은 데이터 키를 쿠키 값에서 만든 키로 감싼 값.
  data_key   TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX idx_user_sessions_user ON user_sessions (user_id, created_at);
CREATE INDEX idx_user_sessions_expiry ON user_sessions (expires_at);

CREATE TABLE user_rooms (
  user_id    TEXT    NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
  -- 방이 지워지면 목록에서도 사라진다.
  room_id    TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  -- 방 이름, 방 키, 내 멤버 ID 를 데이터 키로 암호화한 값.
  sealed     TEXT    NOT NULL,
  visited_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, room_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX idx_user_rooms_room ON user_rooms (room_id);

CREATE TABLE user_saved_accounts (
  user_id  TEXT    PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
  -- 은행, 계좌번호, 예금주, 카카오페이 링크를 데이터 키로 암호화한 값.
  sealed   TEXT    NOT NULL,
  saved_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- 로그인 시도 수. 아이디와 접속 주소의 해시만 짧게(15분) 둔다.
CREATE TABLE login_attempts (
  subject  TEXT    PRIMARY KEY,
  attempts INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX idx_login_attempts_reset ON login_attempts (reset_at);
