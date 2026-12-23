# DutchDay 백엔드 설계 (Phase 0-C, Phase 2 확장)

| 항목 | 내용 |
| --- | --- |
| 기준 | v1.5 설계서 + Phase 0-C 착수 지시. 둘이 다르면 착수 지시를 따른다(§8) |
| 구현 | `src/worker/`, `migrations/0001_init.sql`, `migrations/0002_phase2.sql`, `migrations/0003_expense_approval.sql`, `migrations/0004_accounts.sql`, `wrangler.toml` |
| 검증 | `src/worker/__tests__/` (메모리 D1 = 실제 workerd SQLite) |

## 1. 요청 규약

| 헤더 | 용도 |
| --- | --- |
| `X-Invite-Key` | 초대키. 조회와 일반 쓰기 |
| `X-Host-Key` | 방장키. 초대키 권한을 포함한다 |
| `X-Client-Version` | 모든 API에 필수. 화면의 API 세대(정수). 서버의 `MIN_CLIENT_VERSION`보다 낮거나 없으면 426 |
| `X-OCR-Passcode` | `receipt-ocr`와 `/api/ocr/verify`에서 사용 코드. 퍼센트 인코딩 |
| `X-Op-Id` | 모든 쓰기에 필수. 클라이언트가 만든 요청 ID(멱등성) |
| `X-Base-Version` | 수정·삭제·잠금·해제·키 재발급. 화면에서 보던 항목의 `version` |
| `X-Base-Revision` | 이체 생성, 잠금. 화면에서 보던 방의 `revision` |

- 키를 URL 쿼리로 보내면 인정하지 않는다.
- ID와 키는 클라이언트가 만든다. base64url 22자 이상(128비트 이상)이며 16진수 32자와 UUID도 된다.
- 키는 SHA-256 해시만 저장하고 상수 시간으로 비교한다. 쓰기는 커밋 시점에 같은 키인지 한 번 더 확인한다.
- 모든 API 응답은 `Cache-Control: no-store`다.
- 오류: `{ "error": { "code", "message" } }`. SQL·스택은 노출하지 않는다.
- 쓰기 성공: `{ op_id, replayed, entity_id, entity_version, room_version, revision }`. 생성은 201, 나머지와 재시도는 200.

## 2. 엔드포인트

| 메서드·경로 (`/api/rooms` 이하) | 키 | 본문 |
| --- | --- | --- |
| `POST` (방 생성) | 새 키 2개를 헤더로 | `room_id, title, mode, members[{member_id, name, default_weight?}]`, 선택: `rounding_unit, rounding_mode, transfer_mode, require_expense_approval`. 첫 멤버가 방장 |
| `GET /:roomId` | 초대 | 멤버별 계좌는 끝 4자리만, 카카오페이는 `has_kakaopay`만 |
| `POST /:roomId/receipt-ocr` | 초대 | 압축한 사진 바이트(`image/webp`, `image/jpeg`, `image/png`, 500KB까지). 지출 초안만 돌려준다. §10.1 |
| `GET /:roomId/transfer-sheet` | 초대 | 송금 계획 + `accounts`(전체 계좌번호), `kakaopay`(링크). 둘 다 계획의 받는 사람 것만 |
| `PATCH /:roomId` | 방장 | `title, mode, rounding_unit, rounding_mode, transfer_mode, require_expense_approval, host_member_id`(방장 위임) 중 일부 |
| `DELETE /:roomId` | 방장 | 없음. 즉시 전부 삭제 |
| `POST /:roomId/lock`, `/unlock` | 방장 | `{}` |
| `POST /:roomId/reissue-keys` | 방장 | `new_invite_key`, `new_host_key` 중 하나 이상 |
| `POST /:roomId/members` | 방장 | `member_id, name` |
| `PATCH /:roomId/members/:id` | 방장 | `bank: {bank_name, account_no, account_holder}` 또는 `null`, `kakaopay_link` 또는 `null`, `default_weight`(1~100) 중 일부 |
| `DELETE /:roomId/members/:id` | 방장 | 없음 |
| `POST /:roomId/expenses` | 초대 | `expense_id, payer_id, amount_krw, split, expense_date`, 선택: `fx, paid_from_pool, title, round_label, memo` |
| `PATCH /:roomId/expenses/:id` | 초대 | `payer_id`, `expense_date`, `title`, `round_label`, `memo`, `paid_from_pool`, `amount_krw`+`split`+`fx`(한 묶음) 중 일부. `approval_status: 'approved'`만 보내면 승인(방장, §11) |
| `DELETE /:roomId/expenses/:id` | 초대 | 없음 |
| `POST /:roomId/transfers` | 초대. `confirmed`로 만들면 방장 | `transfer_id, from_member_id, to_member_id, amount_krw, transfer_type, status?`(기본 `pending`) |
| `PATCH /:roomId/transfers/:id` | 방장. 확인 대기의 취소만 초대 | `status`: `confirmed` 또는 `cancelled` |

방 밖의 경로는 `POST /api/ocr/verify`(§10.1)와 `/api/account`(§12)다.

- `expense_date`는 사용자의 현지 날짜 `YYYY-MM-DD`다. 서버는 시간대를 모르므로 채워 주지 않는다. `title`은 60자, `round_label`은 20자까지이며 `null`로 비운다. 지출은 날짜, 생성 시각 순으로 돌려준다.
- 계좌는 멤버마다 하나다. 방 조회는 `members[].bank`에 `account_no_masked`만 담는다. 멤버를 삭제하면 계좌도 지운다.
- `split`은 `{type:'equal', member_ids, deductions?}`, `{type:'exact', shares:[{member_id, amount_krw}]}`, `{type:'weight', weights:[{member_id, weight}], deductions?}`. `deductions`는 `[{member_id, amount_krw}]`(혼자 먹은 것)이다.
- 키가 없거나 틀리면 방장 작업은 403, 그 밖은 401. 없는 방과 만료된 방은 404.
- `transfer_type`은 `settlement`(정산 송금), `pool_deposit`(모아둔 회비), `advance`(미리 보낸 돈)다. 자세한 규칙은 §9.
- 없는 `/api/*`와 정적 자산에 없는 경로는 JSON 404다. 관리자 API는 없다.

## 3. 쓰기 경로 (`write_ops`)

방 생성·삭제를 뺀 모든 쓰기는 `commitWrite`가 만드는 batch(트랜잭션) 하나로 실행한다.

1. `write_ops` INSERT. `guard`에 "만료 전, 같은 키, 잠금 상태, 버전·revision 일치, 상한 이내"를 한 번에 계산해 넣는다. 1이 아니면 CHECK 위반으로 전부 롤백된다.
2. `rooms.revision + 1`, 만료 시각 갱신, `share_row_count` 갱신(5,000 초과 시 CHECK 위반).
3. `audit_logs`에 변경 이력 한 줄(§9.5).
4. 실제 변경.

실패하면 같은 `op_id`가 이미 처리됐는지 먼저 본다. 요청 해시까지 같으면 성공(`replayed: true`), 다르면 `OP_ID_REUSED`다. 처리된 적이 없으면 어긋난 조건을 찾아 코드로 알린다.

| 코드 (409) | 뜻 |
| --- | --- |
| `VERSION_CONFLICT` | 다른 사람이 그 항목을 먼저 고침 |
| `REVISION_CONFLICT` | 방 내용이 바뀜(이중 송금 방지) |
| `ROOM_LOCKED` / `ROOM_NOT_LOCKED` | 확정된 방 / 확정되지 않은 방 |
| `TRANSFER_EXCEEDS_PLAN` | 확정된 계획에 없거나 남은 금액 초과 |
| `PENDING_TRANSFERS_EXIST` | 확인 대기 이체가 있어 확정 불가 |
| `PENDING_EXPENSES_EXIST` | 승인을 기다리는 지출이 있어 확정 불가 |
| `SHARE_ROW_LIMIT`, `MEMBER_LIMIT`, `EXPENSE_LIMIT`, `TRANSFER_LIMIT` | 상한 5,000행 / 50명 / 500건 / 1,000건 |
| `POOL_RECEIVER_NOT_HOST`, `POOL_PAYER_NOT_HOST` | 회비를 총무가 아닌 사람에게 맡김 / 회비 지출의 결제자가 총무가 아님 |
| `MEMBER_NOT_SETTLED`, `HOST_NOT_REMOVABLE` | 순잔액 ≠ 0 / 방장 삭제 |

방 삭제는 op 기록까지 지우므로 `write_ops`를 쓰지 않는다. 재시도의 404는 삭제 완료를 뜻한다. 키 재발급은 응답을 잃을 수 있으므로 클라이언트가 새 키를 먼저 저장하고, 옛 키가 거부되면 새 키로 같은 요청을 재시도한다.

## 4. 정산 확정 스냅샷

- **잠금**: 방장이 본 `revision`의 상태로 계산해 순잔액과 송금 계획을 `settlement_snapshots`에 저장한다. 저장한 내용은 트리거가 수정을 막는다.
- **확정된 방**: 조회와 송금 시트는 재계산하지 않고 스냅샷을 보여 준다. 줄마다 `confirmed_krw`, `pending_krw`, `remaining_krw`를 붙인다. `balances`는 저장한 원문에 그 스냅샷의 `confirmed` 이체를 더해 돌려준다(원문은 바꾸지 않는다). 그래서 순잔액은 늘 `남은 금액 + 확인 대기`와 같고 다 보내면 0이다. 이체는 계획에 있는 (보내는 사람, 받는 사람)에 대해 남은 금액까지만 기록된다. 나눠 보내도 된다.
- **확정된 방의 수정**: 지출, 멤버, 반올림, 송금 방식, 방장 위임, 확정 전 이체는 `ROOM_LOCKED`로 거부한다. 제목·멤버 계좌·키 재발급·방 삭제는 된다.
- **수정 흐름**: 해제(스냅샷 무효화) → 수정 → 다시 확정(새 스냅샷). 확정 중에 기록한 송금은 실제로 오간 돈이므로 남아서 다음 계산에 반영된다.
- **확인 대기 이체**가 있으면 확정할 수 없다. 계산에서 빠진 이체가 나중에 확인되면 스냅샷이 틀려지기 때문이다.

## 5. 엔진 호출 규칙

- `confirmed` 이체만 `active`로 넘긴다(RULES.md DD-3). `approval_status`가 `pending`인 지출은 넘기지 않는다.
- 방장 본인 회비(from = to)는 스키마가 허용하지만 엔진은 `TRANSFER_SELF`로 거부한다. 순잔액에 영향이 없으므로 호출 전에 뺀다.
- 분담액은 저장된 값을 `exact`로 넘긴다. 나중에 분할 규칙이 바뀌어도 이미 기록한 지출은 바뀌지 않는다.
- 건당 1조 원, 지출 500건, 이체 1,000건 상한 때문에 엔진의 총액 상한(`TOTAL_OVERFLOW`)에는 닿지 않는다.

## 6. DB가 직접 보장하는 것

- 방장 정확히 1명: 부분 UNIQUE(2명 방지) + `rooms.host_member_id`의 지연 외래 키(0명 방지).
- 다른 방의 멤버·지출·스냅샷 참조 불가: `(room_id, id)` 복합 외래 키.
- 잠긴 방 ⇔ 유효 스냅샷 존재: `lock_has_snapshot` CHECK.
- D1은 커밋 시점의 지연 외래 키 위반을 `constraint failed`가 아니라 `internal error`로 알린다. 롤백은 정상이다. 그래서 API는 지연 외래 키가 아니라 `guard`로 오류를 판별한다.

## 7. 만료와 정리

- 열린 방: 마지막 쓰기 + 90일. 조회는 연장하지 않는다. 확정한 방: 잠근 시각 + 30일. 확정 중 송금 기록으로는 늘어나지 않는다.
- 만료된 방은 정리 전에도 404다.
- `purgeExpired()`: 하루 한 번(04:10 KST). `system_meta` 60초 임대 잠금을 얻은 실행만 진행하며, 끝나도 풀지 않는다.
- 만료 후 5분이 지난 방을 오래된 순서로, 하위 행까지 합쳐 회당 5,000행 이내로 지운다. 예산보다 큰 방은 하위 행부터 나눠 지운다.
- 로컬 D1 실측: 분담 행 위주 4,912행 삭제 → `rows_written` 4,912, op 기록 위주 4,921행 삭제 → 4,921. 로컬 값은 인덱스 쓰기를 세지 않는다.
- 인덱스를 모두 세도 행당 쓰기는 `write_ops`·스냅샷 3, 분담·이체 2, `audit_logs` 1, 지출·방 3, 멤버(방당 100행 이하) 최대 5다. 5,000행이면 약 15,000으로 하루 예산 30,000의 절반이다. 실제 값은 Preview 배포 뒤 `system_meta.last_rows_written`으로 확인한다.

## 8. v1.5 설계서와 다른 점

| 항목 | v1.5 | 이번 구현(착수 지시 기준) |
| --- | --- | --- |
| 이체 상태 | `sent`/`received`, 둘 다 계산에 반영 | `pending`/`confirmed`, `confirmed`만 반영 |
| 이체 종류 이름 | `prepayment` | `advance`(엔진과 같음) |
| 추천안 저장 | 저장하지 않음 | 확정한 방만 스냅샷 저장 |
| 결제자 | `expense_payers`(여러 명) | 지출당 1명(RULES.md DD-4) |
| 지출 삭제 | 삭제 표시 | 행 삭제. 멤버는 v1.5대로 삭제 표시 |

## 9. Phase 2 확장

계산 규칙은 `docs/RULES.md` §2.1, §3.3~3.5, §4가 기준이다. 여기에는 저장과 API만 적는다.

### 9.1 권한과 426

- 멤버 추가, 송금 확인(`confirmed`), 확인한 송금의 취소는 방장키가 필요하다(403 `HOST_KEY_REQUIRED`).
- 초대키로는 확인 대기 송금을 만들고, 확인 전의 송금을 취소할 수 있다. 취소하는 사이 방장이 확인했으면 커밋 시점 검사로 403이 된다.
- 초대키는 방에 하나라서 서버는 참여자끼리를 구분하지 못한다. "내가 보낸 것만 취소"는 화면이 고른 이름으로 버튼을 숨기는 것이며 서버 보장이 아니다. 참여자에게 본인 행의 '송금했어요'와 본인의 정산 메시지만 보이는 것도 같다. 계좌 등록·수정은 방장키가 필요하므로 서버가 막는다.
- `X-Client-Version`은 `src/lib/api.ts`의 `CLIENT_VERSION`이다. 옛 화면이 잘못 해석하거나 보낼 수 없는 변경을 하면 `CLIENT_VERSION`과 `src/worker/limits.ts`의 `MIN_CLIENT_VERSION`을 함께 올린다. 화면은 426을 받으면 `src/app/upgrade.ts`의 흐름으로 한 번만 새로고침하며, 작성 중인 지출은 남는다.

### 9.2 회비와 미리 보낸 돈

- 회비(`pool_deposit`)는 받는 사람이 현재 방장이어야 한다. 방장 본인의 회비(from = to)도 기록한다.
- 회비로 낸 지출(`paid_from_pool`)은 결제자가 방장이어야 한다. 계산에서는 방장이 낸 보통 지출과 같고, 화면의 회비 잔액(확인된 회비 − 회비로 낸 지출)에만 쓴다.
- 방장을 넘긴 뒤에도 옛 방장이 회비로 낸 지출은 고칠 수 있다. 남은 회비를 새 방장에게 전하면 `advance`로 기록한다.
- 확정된 방에서는 두 종류 모두 `ROOM_LOCKED`다. 순잔액을 바꾸기 때문이다.

### 9.3 환불·선차감·인분·외화

- 금액은 0이 아닌 ±1조 원이다. 음수는 환불이며 `split`과 `fx`의 금액도 모두 0 이하여야 한다.
- 가중치는 정수이고 10이 1인분이다. `expense_shares`에 `weight`와 `deducted_amount`를 함께 저장하지만, 계산에는 최종 분담액 `amount_krw`만 쓴다(§5).
- `fx`: `{currency, original_amount, fx_rate_snapshot, billed_krw_amount?}`. 환율은 외화 1단위당 원화 × 1,000,000 정수다. 서버는 같은 엔진으로 다시 환산해 `amount_krw`와 다르면 400 `FX_AMOUNT_MISMATCH`로 거부하고 고쳐 쓰지 않는다. `billed_krw_amount`가 있으면 그 값이 `amount_krw`여야 한다.
- 수정할 때 `amount_krw`를 보내면서 `fx`를 빼면 원화 지출이 된다. 환율은 사용자가 적으며 외부 환율 API를 부르지 않는다.

### 9.4 카카오페이 링크

- `https://qr.kakaopay.com/` 뒤에 영문·숫자·`_`·`-` 4~100자만 받는다. 서버와 화면이 `src/lib/kakaopay.ts` 하나를 쓰며, 화면은 버튼을 그리기 직전에 한 번 더 검사한다.
- 원문은 송금 시트에서만 돌려준다. 멤버를 삭제하면 링크도 지운다. 바꾼 지 얼마 안 된 링크는 계좌와 같이 경고한다.

### 9.5 변경 이력 (`audit_logs`)

- 쓰기 하나에 한 줄: `action`(정해진 코드), `entity_id`(무작위 ID), `actor`(`host`/`invite` 키 종류), `revision`, 시각. 이름·금액·계좌·메모를 담을 컬럼이 없고, `action`에는 영문 소문자와 `.`, `_`만 들어간다(CHECK).
- 거부된 쓰기와 재시도는 남지 않는다. 방 생성은 `rooms.created_at`으로 알 수 있어 남기지 않는다.
- 조회 API와 화면은 없다. 방과 함께 지워지며(외래 키 CASCADE) `purgeExpired`의 5,000행 예산에 포함된다.

### 9.6 엑셀·CSV 가져오기

- 서버에는 파일을 받는 API가 없다. 화면이 파일을 읽어 고른 줄을 `POST /expenses`로 한 건씩 보낸다.
- 건마다 `op_id`와 `expense_id`를 미리 정해 두고 1분에 90건까지 보낸다(서버 한도 120). 429와 연결 실패는 같은 요청으로 다시 보낸다.
- 파일은 2MB, 압축을 푼 크기 30MB, 2,000줄까지다. `=`, `+`, `-`, `@`로 시작하는 글자는 앞의 제어 문자를 떼고 `'`를 붙인다.

### 9.7 마이그레이션 0002

- `amount_krw > 0` CHECK를 바꿀 수 없어 `expenses`와 `expense_shares`를 새로 만들어 옮긴다. 부모를 먼저 지우면 CASCADE로 분담 행이 사라지므로 파일의 순서를 지킨다. 빈 DB와 0001 데이터가 있는 DB를 `migration.test.ts`가 확인한다.
- 배포는 마이그레이션 → Worker 순서다. 그 사이 옛 Worker가 새 스키마에서 하는 쓰기는 그대로 동작한다.

## 10. Phase 3

D1 스키마와 `CLIENT_VERSION`은 바꾸지 않았다. 방 조회에 `ocr_enabled`(키 설정 여부)가 늘었고 옛 화면은 무시한다. 그 뒤 배포 전 보완에서 `ocr_requires_code`를 더하고, 확정한 방의 `balances` 뜻이 바뀌어(§4) `CLIENT_VERSION`을 3으로 올렸다.

### 10.1 영수증 OCR

- 순서: 방 확인 → 초대키 이상 → 키 설정(없으면 503 `OCR_DISABLED`) → 확정 여부(409 `ROOM_LOCKED`) → 사용 코드(`OCR_ACCESS_CODE`가 있을 때만, 403 `OCR_CODE_INVALID`) → 형식과 앞부분 바이트(415) → 크기(413) → 호출 상한(429 `RATE_LIMITED`) → Gemini.
- 사진, 인식 결과, Gemini의 응답 원문은 D1·R2·로그에 남기지 않는다. 로그는 `{"event":"ocr_error","code":...}`뿐이다. 키는 `x-goog-api-key` 헤더로만 보낸다.
- 응답은 `{ draft: { total, currency, merchant, date, items[{name, price}] } }`다. 서버가 필드마다 다시 검사하고 9자리 이상 이어지는 숫자는 가린다. 화면은 지출 폼에 채우기만 하며 저장은 사용자가 누를 때 `POST /expenses`로 한다.
- 화면은 코드를 저장하기 전에 `POST /api/ocr/verify`(본문 없음, `X-OCR-Passcode`)로 확인한다. 맞으면 `{ ok: true }`, 틀리면 403 `OCR_CODE_INVALID`이며 D1과 Gemini를 쓰지 않는다. 횟수 제한은 접속 주소당 API 한도뿐이다.
- 사용 코드는 해시끼리 상수 시간으로 비교한다. 틀린 코드는 본문을 읽기 전에 거부하므로 D1 기록과 Gemini 한도를 쓰지 않는다.
- 모델 폴백은 `src/worker/gemini.ts`다. 요청 본문(base64)은 한 번만 만들어 모든 시도가 같이 쓰고, 호출 상한도 한 번만 센다. 규칙과 설정은 `docs/DEPLOY_0C.md` §5.3.
- 오류: 403 `OCR_CODE_INVALID`, 422 `OCR_NO_RECEIPT`, 429 `OCR_QUOTA`(Google 한도), 502 `OCR_FAILED`.

### 10.2 호출 상한

| 기준 | 1분 | 하루 |
| --- | --- | --- |
| 방 | 5 | 30 (최근 24시간) |
| 접속 주소(IP) | 5 | 40 (UTC 날짜) |

- 스키마를 바꾸지 않고 `write_ops`에 호출 한 번당 한 행을 적는다(`request_hash = 'receipt-ocr'`). `commitWrite`를 거치지 않는 예외이며 `write.ts`의 `reserveOcrCall`만 쓴다. 세기와 적기가 한 문장이라 동시 요청도 상한을 넘지 못한다. 방의 `revision`·만료 시각·`audit_logs`는 바뀌지 않는다.
- IP는 저장하지 않는다. `entity_id`는 `ocr:` + HMAC-SHA256(키 = `GEMINI_API_KEY`, `날짜|IP`)다. 날짜가 들어 있어 날이 바뀌면 같은 주소인지 알 수 없다.
- 행은 방과 함께 지워지고 만료 정리의 5,000행 예산과 `admin-stats.sql`의 `write_ops` 수에 포함된다. 방을 지우면 그 방에서 센 IP 횟수도 사라진다. 전체 상한은 Google의 한도다.

### 10.3 전달 메시지와 엑셀

- 서버에는 새 API가 없다. 화면이 방 조회 결과로 만든다. 계좌번호·카카오페이 링크는 사용자가 켠 경우에만 `transfer-sheet`를 받아 메모리에서 글·파일에 넣는다.
- 엑셀은 `write-excel-file`(버전 고정)을 내려받을 때 동적 import한다. 글자 칸은 `neutralizeFormula`를 거치고 수식 칸은 만들지 않는다.

## 11. 참여자 지출 총무 승인

- `rooms.require_expense_approval`(기본 0)이 1이면 초대키로 추가한 지출은 `approval_status = 'pending'`으로 저장한다. 방장키로 추가한 지출과 꺼진 방의 지출은 `approved`다. 승인 여부는 커밋 시점의 방 설정으로 정한다.
- `pending` 지출은 순잔액, 송금 계획, 총 지출, 전달 메시지, 엑셀에서 뺀다. 목록에는 "승인 대기"로 보인다.
- 승인은 방장키로 `PATCH /expenses/:id`에 `{ approval_status: 'approved' }`를 보낸다. 반려는 지출 삭제이며 `rejected` 상태는 두지 않는다. 변경 이력에는 `expense.approve`만 남는다.
- 켜진 방에서 초대키로 승인된 지출을 고치면 다시 `pending`이 된다. 그렇지 않으면 승인받은 뒤 금액을 바꿀 수 있다.
- `pending` 지출이 있으면 확정할 수 없고(409 `PENDING_EXPENSES_EXIST`), 그 지출에 들어 있는 멤버는 삭제할 수 없다.
- 설정을 꺼도 이미 기다리던 지출은 총무가 승인하거나 반려할 때까지 남는다.
- 옛 화면은 기다리는 지출을 총 지출에 더하므로 `CLIENT_VERSION`을 4로 올렸다.

## 12. 선택형 로그인과 동기화

로그인은 선택 사항이다. 로그인하지 않은 화면은 계정 API를 부르지 않고, 방 API는 로그인 여부를 보지 않는다.

| 메서드·경로 (`/api/account` 이하) | 로그인 | 내용 |
| --- | --- | --- |
| `POST /signup`, `/login` | 아니오 | `username, password` → `{ username }`과 세션 쿠키 |
| `POST /logout` | 아니오 | 이 기기의 세션 삭제. 이미 끝났어도 200 |
| `GET` | 예 | `{ username, rooms, saved_account }` |
| `DELETE` | 예 | 탈퇴 |
| `PUT /rooms` | 예 | `rooms[{room_id, title, visited_at, invite_key?, host_key?, my_member_id?}]`(1~100개)를 합친다 |
| `DELETE /rooms/:roomId` | 예 | 목록에서만 뺀다. 방은 그대로다 |
| `PUT /saved-account`, `DELETE /saved-account` | 예 | 내 계좌·카카오페이 링크 저장, 삭제 |

### 12.1 계정과 비밀번호

- 아이디는 앞뒤 공백을 떼고 소문자로 바꾼 뒤 영문 소문자·숫자·밑줄 3~20자만 받는다. 비밀번호는 8~128자다. 이메일·전화번호·실명을 받지 않으므로 비밀번호를 잊으면 복구할 수 없다.
- PBKDF2-SHA256(무작위 16바이트 솔트, 25,000회)에서 나온 값으로 확인용 해시와 데이터 키를 감싸는 키를 따로 만든다. 횟수는 무료 플랜의 CPU 10ms에 맞춘 값이라 OWASP 권고보다 낮다. 그만큼 DB가 유출되면 약한 비밀번호는 맞혀 볼 수 있으므로, 온라인 시도는 아래 제한으로 막고 유료 플랜에서는 횟수를 올린다.
- 없는 아이디와 틀린 비밀번호는 같은 답(401 `LOGIN_FAILED`)이며 없는 아이디도 같은 양을 계산한다. 아이디가 있는지는 가입의 409 `USERNAME_TAKEN`으로는 알 수 있다.
- 실패 제한은 15분 동안 아이디당 10번, 접속 주소당 30번이다(429 `LOGIN_BLOCKED`, `Retry-After`). 계산하기 전에 먼저 세므로 동시에 보내도 넘지 못한다. 성공하면 아이디의 기록은 지우고 주소의 기록은 한 번만 뺀다. `login_attempts`에는 아이디와 주소의 해시만 둔다. 가입은 `CREATE_RATE_LIMITER`(주소당 분당 10건)를 함께 쓴다.

### 12.2 세션

- 쿠키 `__Host-dutchday_session`: 무작위 32바이트, `HttpOnly; Secure; SameSite=Lax; Path=/`, 90일. 로컬 HTTP(localhost)에서만 `Secure`와 `__Host-`를 뺀다. DB에는 SHA-256 해시만 둔다. 한 계정에 20개까지이며 넘으면 오래된 것부터 지운다.
- 쿠키 `dutchday_signed_in=1`은 화면이 로그인 상태인지 아는 표시이며 비밀이 없다.
- 상태를 바꾸는 요청은 모두 `X-Client-Version` 헤더가 필요하다. 다른 사이트는 이 헤더를 붙일 수 없으므로(CORS를 열지 않는다) 쿠키만 실린 위조 요청은 426이다.

### 12.3 동기화 데이터

- 방 이름, 방 키, 고른 이름, 계좌는 계정마다 무작위인 데이터 키로 AES-GCM 암호화한다. 데이터 키는 비밀번호에서 만든 키와 세션 토큰에서 만든 키로 각각 감싸 둔다. DB만으로는 풀 수 없다. 평문으로 남는 것은 아이디, 계정과 방 ID의 연결, 시각이다.
- 합치기: 방마다 나중에 연 기기의 이름과 고른 멤버를 쓰고, 키는 **지금 방에 맞는 것만** 저장한다. 그래서 재발급 전의 옛 키가 새 키를 덮지 못한다. 없는 방과 맞는 키가 없는 방은 저장하지 않으며 그 기기의 목록에는 남는다. 계좌는 나중에 저장한 것이 이긴다.
- 방을 지우거나 방이 만료되어 정리되면 외래 키로 목록에서도 사라진다. 탈퇴하면 세션, 목록, 계좌가 함께 지워지고 방은 남는다.
- 계정 테이블은 `commitWrite`를 거치지 않으며 `routes/account.ts`만 쓴다. `audit_logs`에는 로그인 기록을 남기지 않는다.

### 12.4 화면

- `src/lib/account-sync.ts`가 바뀐 방과 계좌의 표시를 localStorage에 남기고 보낸다. 실패하면 다음에 앱을 열거나 다시 볼 때(1분 간격) 보내고, 모두 보낸 뒤에 계정의 목록을 받는다.
- 로그인·가입 직후 이 기기의 목록과 기억한 계좌를 모두 합친다. 함께 쓰는 기기에서는 앞사람의 목록도 합쳐지므로, 로그아웃할 때 이 기기의 목록까지 지우는 버튼을 둔다.
- 계정에서 받은 계좌는 "기억하기"를 켠 적 없는 기기에서는 메모리에만 두고 폼을 채우는 데만 쓴다.
