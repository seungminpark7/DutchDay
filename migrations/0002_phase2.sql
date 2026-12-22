-- Phase 2: 회비 지출, 외화, 환불, 선차감, 기본 인분, 카카오페이 링크, 변경 이력.
-- 규칙은 docs/RULES.md §2.1·§3.3~3.5·§4, 설계는 docs/BACKEND_0C.md §9.
--
-- 환불(음수 지출)을 받으려면 expenses.amount_krw > 0 CHECK 를 바꿔야 한다. SQLite 는 CHECK 를 고칠 수
-- 없으므로 두 테이블을 새로 만들어 옮긴다. D1 은 외래 키 검사를 끌 수 없고, expenses 를 먼저 지우면
-- ON DELETE CASCADE 로 분담 행까지 사라진다. 그래서 반드시 다음 순서를 지킨다.
--   새 테이블 2개 → 복사 2번 → 자식(expense_shares) 삭제 → 부모(expenses) 삭제 → 이름 변경

CREATE TABLE expenses_v2 (
  expense_id      TEXT    NOT NULL PRIMARY KEY,
  room_id         TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  -- 환불이면 환불금을 받은 사람.
  payer_id        TEXT    NOT NULL,
  -- 정산에 쓰는 금액. 음수는 환불이다. 절댓값 상한은 0001 과 같은 1조 원.
  amount_krw      INTEGER NOT NULL CHECK (
    amount_krw <> 0 AND amount_krw BETWEEN -1000000000000 AND 1000000000000
  ),
  split_type      TEXT    NOT NULL CHECK (split_type IN ('equal', 'exact', 'weight')),
  -- 모아둔 회비에서 낸 지출. 결제자는 총무다. 회비 잔액 표시에만 쓴다.
  paid_from_pool  INTEGER NOT NULL DEFAULT 0 CHECK (paid_from_pool IN (0, 1)),
  -- 외화 지출. currency 가 NULL 이면 원화다. original_amount 는 통화 최소 단위 정수(환불이면 음수),
  -- fx_rate_snapshot 은 입력 당시 환율(외화 1단위당 원화) × 1,000,000 정수다.
  currency              TEXT,
  original_amount       INTEGER,
  original_minor_digits INTEGER CHECK (original_minor_digits BETWEEN 0 AND 4),
  fx_rate_snapshot      INTEGER CHECK (fx_rate_snapshot BETWEEN 1 AND 9007199254740991),
  -- 실제 카드 청구액. 있으면 환산값 대신 이 금액이 amount_krw 다.
  billed_krw_amount     INTEGER,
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
    (currency IS NULL) = (original_amount IS NULL)
    AND (currency IS NULL) = (original_minor_digits IS NULL)
    AND (currency IS NULL) = (fx_rate_snapshot IS NULL)
  ),
  CONSTRAINT fx_same_sign CHECK (
    original_amount IS NULL
    OR (original_amount <> 0 AND (original_amount < 0) = (amount_krw < 0))
  ),
  CONSTRAINT billed_is_amount CHECK (
    billed_krw_amount IS NULL OR (currency IS NOT NULL AND billed_krw_amount = amount_krw)
  ),
  FOREIGN KEY (room_id, payer_id) REFERENCES members (room_id, member_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE expense_shares_v2 (
  room_id    TEXT    NOT NULL,
  expense_id TEXT    NOT NULL,
  member_id  TEXT    NOT NULL,
  -- 최종 분담액(선차감 포함). 환불이면 0 이하다.
  amount_krw INTEGER NOT NULL CHECK (amount_krw BETWEEN -1000000000000 AND 1000000000000),
  -- split_type = 'weight' 일 때의 가중치. 화면은 10 을 1인분으로 쓴다(반인분 5, 2인분 20).
  weight     INTEGER CHECK (weight >= 0),
  -- 혼자 먹은 것(선차감). amount_krw 에 이미 들어 있는 금액 중 이 사람만 내는 부분이다.
  deducted_amount INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, expense_id, member_id),
  CONSTRAINT deduction_within_share CHECK (
    CASE WHEN amount_krw < 0
      THEN deducted_amount BETWEEN amount_krw AND 0
      ELSE deducted_amount BETWEEN 0 AND amount_krw
    END
  ),
  FOREIGN KEY (room_id, expense_id) REFERENCES expenses_v2 (room_id, expense_id) ON DELETE CASCADE,
  FOREIGN KEY (room_id, member_id) REFERENCES members (room_id, member_id)
) STRICT, WITHOUT ROWID;

-- 0001 의 외화 컬럼은 API 가 쓴 적이 없지만, 값이 있으면 그대로 옮긴다. fx_rate 는 소수 6자리까지의
-- 10진 문자열이므로 정수부와 소수부를 따로 읽어 부동소수점 오차 없이 × 1,000,000 한다.
INSERT INTO expenses_v2 (
  expense_id, room_id, payer_id, amount_krw, split_type,
  currency, original_amount, original_minor_digits, fx_rate_snapshot,
  memo, expense_date, round_label, title, version, created_at, updated_at
)
SELECT
  expense_id, room_id, payer_id, amount_krw, split_type,
  fx_currency, fx_amount_minor, fx_minor_digits,
  CASE
    WHEN fx_rate IS NULL THEN NULL
    WHEN instr(fx_rate, '.') = 0 THEN CAST(fx_rate AS INTEGER) * 1000000
    ELSE CAST(substr(fx_rate, 1, instr(fx_rate, '.') - 1) AS INTEGER) * 1000000
      + CAST(substr(substr(fx_rate, instr(fx_rate, '.') + 1) || '000000', 1, 6) AS INTEGER)
  END,
  memo, expense_date, round_label, title, version, created_at, updated_at
FROM expenses;

INSERT INTO expense_shares_v2 (room_id, expense_id, member_id, amount_krw, weight)
SELECT room_id, expense_id, member_id, amount_krw, weight FROM expense_shares;

DROP TABLE expense_shares;
DROP TABLE expenses;
-- 이름을 바꾸면 expense_shares_v2 의 외래 키도 새 이름을 따라간다.
ALTER TABLE expenses_v2 RENAME TO expenses;
ALTER TABLE expense_shares_v2 RENAME TO expense_shares;

CREATE INDEX idx_expenses_room_date ON expenses (room_id, expense_date);
CREATE INDEX idx_expense_shares_member ON expense_shares (member_id);

-- 새 지출의 기본 인분. 10 = 1인분. 이미 적은 지출에는 영향을 주지 않는다.
ALTER TABLE members ADD COLUMN default_weight INTEGER NOT NULL DEFAULT 10
  CHECK (default_weight BETWEEN 1 AND 100);
-- 카카오페이 개인 송금 링크. 원문은 transfer-sheet API 만 반환한다.
ALTER TABLE members ADD COLUMN kakaopay_link TEXT
  CHECK (kakaopay_link GLOB 'https://qr.kakaopay.com/?*');
ALTER TABLE members ADD COLUMN kakaopay_updated_at INTEGER;

-- 경량 변경 이력. 누가(총무/참여자 키) 무엇을 언제 했는지만 남긴다.
-- 이름·금액·계좌·메모 같은 값을 담을 컬럼을 두지 않는다. revision 은 쓰기마다 1씩 늘므로 방 안에서 고유하다.
CREATE TABLE audit_logs (
  room_id    TEXT    NOT NULL REFERENCES rooms (room_id) ON DELETE CASCADE,
  revision   INTEGER NOT NULL,
  -- 'expense.create' 처럼 정해진 코드만 쓴다. 숫자나 한글이 들어갈 수 없다.
  action     TEXT    NOT NULL CHECK (length(action) <= 32 AND action NOT GLOB '*[^a-z._]*'),
  -- 무작위 ID. 지운 항목도 가리키므로 외래 키를 두지 않는다.
  entity_id  TEXT    NOT NULL,
  actor      TEXT    NOT NULL CHECK (actor IN ('host', 'invite')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, revision)
) STRICT, WITHOUT ROWID;
