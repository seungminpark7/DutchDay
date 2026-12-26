-- 참여자가 보낸 계좌 등록·변경 요청. 총무가 승인하면 members 로 복사한다. 설계는 docs/BACKEND_0C.md §13.
--
-- 기다리는 요청만 있다. 승인·거절·취소하면 행을 바로 지우므로 상태 컬럼을 두지 않는다. 테이블만 더한다.
CREATE TABLE member_account_requests (
  request_id      TEXT    NOT NULL PRIMARY KEY,
  room_id         TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  member_id       TEXT    NOT NULL,
  -- NULL 은 '그대로 두기'다. 지우기 요청은 없다. 원문은 총무 전용 API 만 반환한다.
  bank_name       TEXT,
  account_no      TEXT,
  account_holder  TEXT,
  kakaopay_link   TEXT    CHECK (kakaopay_link GLOB 'https://qr.kakaopay.com/?*'),
  -- 요청한 기기의 키(X-Author-Key) SHA-256. 취소할 수 있는 기기를 알아보는 데만 쓴다.
  author_key_hash TEXT    NOT NULL CHECK (length(author_key_hash) = 64),
  created_at      INTEGER NOT NULL,
  CONSTRAINT request_account_all_or_none CHECK (
    (bank_name IS NULL) = (account_no IS NULL) AND (bank_name IS NULL) = (account_holder IS NULL)
  ),
  CONSTRAINT request_not_empty CHECK (account_no IS NOT NULL OR kakaopay_link IS NOT NULL),
  FOREIGN KEY (room_id, member_id) REFERENCES members (room_id, member_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_member_account_requests_member ON member_account_requests (room_id, member_id);
-- 한 기기는 한 멤버에게 한 건만 기다리게 할 수 있다.
CREATE UNIQUE INDEX uq_member_account_requests_author
  ON member_account_requests (member_id, author_key_hash);
