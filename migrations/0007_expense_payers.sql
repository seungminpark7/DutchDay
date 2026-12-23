-- 복수 결제자: 한 지출을 여러 명이 나눠 냈을 때 사람별로 낸 금액. 규칙은 docs/RULES.md §2.2.
--
-- 여러 명이 낸 지출에만 행이 있다(2명 이상). 한 명이 낸 지출은 expenses.payer_id 만 쓰므로 기존 데이터를
-- 옮기지 않는다. 여러 명이 낸 지출의 expenses.payer_id 는 대표 결제자(첫 번째 결제자)다.
-- 합계가 지출액과 같은지, 2명 이상인지는 여러 행을 함께 봐야 해서 Worker 가 쓰기 전에 확인한다.
CREATE TABLE expense_payers (
  room_id    TEXT    NOT NULL,
  expense_id TEXT    NOT NULL,
  member_id  TEXT    NOT NULL,
  -- 이 사람이 낸 금액. 환불이면 돌려받은 금액이며 음수다.
  amount_krw INTEGER NOT NULL CHECK (
    amount_krw <> 0 AND amount_krw BETWEEN -1000000000000 AND 1000000000000
  ),
  PRIMARY KEY (room_id, expense_id, member_id),
  FOREIGN KEY (room_id, expense_id) REFERENCES expenses (room_id, expense_id) ON DELETE CASCADE,
  FOREIGN KEY (room_id, member_id) REFERENCES members (room_id, member_id)
) STRICT, WITHOUT ROWID;

-- 방을 지울 때 멤버의 외래 키 검사가 표 전체를 훑지 않게 한다.
CREATE INDEX idx_expense_payers_member ON expense_payers (member_id);
