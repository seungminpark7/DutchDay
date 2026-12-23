-- 참여자 지출 총무 승인(선택 옵션). 설계는 docs/BACKEND_0C.md §11.
-- 컬럼만 더하므로 테이블을 새로 만들지 않는다. 기존 방은 꺼짐, 기존 지출은 모두 승인됨이다.

-- 1 이면 초대키로 적은 지출은 총무가 승인한 뒤에 정산에 들어간다.
ALTER TABLE rooms ADD COLUMN require_expense_approval INTEGER NOT NULL DEFAULT 0
  CHECK (require_expense_approval IN (0, 1));

-- pending 은 순잔액, 송금 계획, 총 지출에서 뺀다. 반려하면 행을 지우므로 rejected 상태는 없다.
ALTER TABLE expenses ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'
  CHECK (approval_status IN ('approved', 'pending'));
