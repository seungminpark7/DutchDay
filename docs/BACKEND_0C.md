# DutchDay 백엔드 설계 (Phase 0-C, Phase 2 확장)

| 항목 | 내용 |
| --- | --- |
| 기준 | v1.5 설계서 + Phase 0-C 착수 지시. 둘이 다르면 착수 지시를 따른다(§8) |
| 구현 | `src/worker/`, `migrations/0001_init.sql`, `migrations/0002_phase2.sql`, `migrations/0003_expense_approval.sql`, `migrations/0004_accounts.sql`, `migrations/0005_recovery_people.sql`, `migrations/0006_ocr_calls.sql`, `migrations/0007_expense_payers.sql`, `migrations/0008_member_account_requests.sql`, `migrations/0009_push_subscriptions.sql`, `migrations/0010_write_ops_room_scope.sql`, `wrangler.toml` |
| 검증 | `src/worker/__tests__/` (메모리 D1 = 실제 workerd SQLite) |

## 1. 요청 규약

| 헤더 | 용도 |
| --- | --- |
| `X-Invite-Key` | 초대키. 조회와 일반 쓰기 |
| `X-Host-Key` | 방장키. 초대키 권한을 포함한다 |
| `X-Client-Version` | 모든 API에 필수. 화면의 API 세대(정수). 서버의 `MIN_CLIENT_VERSION`보다 낮거나 없으면 426 |
| `X-Author-Key` | 선택. 지출 추가·수정·삭제와 방 조회. 기기가 방마다 만든 무작위 키이며 자기가 올린 지출인지 확인한다(§11). 계좌 요청을 보낼 때는 필수(§13) |
| `X-OCR-Passcode` | `receipt-ocr`, `/api/ocr/scan`, `/api/ocr/verify`, `/api/voice/token`에서 사용 코드. 퍼센트 인코딩 |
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
| `GET /:roomId` | 초대 | 멤버별 계좌는 끝 4자리만, 카카오페이는 `has_kakaopay`만. `account_requests`는 총무와 요청한 기기에만(§13). `push`는 알림을 켠 서버의 총무에게만(§14) |
| `POST /:roomId/receipt-ocr` | 초대 | 압축한 사진 바이트(`image/webp`, `image/jpeg`, `image/png`, 500KB까지). 지출 초안만 돌려준다. §10.1 |
| `GET /:roomId/transfer-sheet` | 초대 | 송금 계획 + `accounts`(전체 계좌번호), `kakaopay`(링크). 둘 다 계획의 받는 사람 것만 |
| `GET /:roomId/account-requests` | 방장 | 승인을 기다리는 계좌 요청과 그 멤버의 지금 계좌. 둘 다 원문(§13) |
| `POST /:roomId/account-requests` | 초대 + `X-Author-Key` | `request_id, member_id`와 `bank: {bank_name, account_no, account_holder}`, `kakaopay_link` 중 하나 이상(§13) |
| `PATCH /:roomId/account-requests/:id` | 방장 | `member_version`. 승인(§13) |
| `DELETE /:roomId/account-requests/:id` | 초대 | 없음. 총무의 거절 또는 요청한 기기의 취소(§13) |
| `POST /:roomId/push-subscriptions` | 방장 | `endpoint, p256dh, auth`. 이 기기의 승인 요청 알림 켜기(§14) |
| `DELETE /:roomId/push-subscriptions` | 방장 | `endpoint`. 끄기(§14) |
| `PATCH /:roomId` | 방장 | `title, mode, rounding_unit, rounding_mode, transfer_mode, require_expense_approval, host_member_id`(방장 위임) 중 일부. `new_host_key`는 `host_member_id`와 함께만(§3.1) |
| `DELETE /:roomId` | 방장 | 없음. 즉시 전부 삭제 |
| `POST /:roomId/lock`, `/unlock` | 방장 | `{}` |
| `POST /:roomId/reissue-keys` | 방장 | `new_invite_key`, `new_host_key` 중 하나 이상 |
| `POST /:roomId/members` | 방장 | `member_id, name` |
| `PATCH /:roomId/members/:id` | 방장 | `name`(1~20자, 방 안에서 중복 불가, 확정된 방은 거부), `bank: {bank_name, account_no, account_holder}` 또는 `null`, `kakaopay_link` 또는 `null`, `default_weight`(1~100) 중 일부 |
| `DELETE /:roomId/members/:id` | 방장 | 없음 |
| `POST /:roomId/expenses` | 초대 | `expense_id, payer_id, amount_krw, split, expense_date`, 선택: `payers[{member_id, amount_krw}]`(§9.8), `fx, paid_from_pool, title, round_label, memo` |
| `PATCH /:roomId/expenses/:id` | 초대 | `payer_id`, `expense_date`, `title`, `round_label`, `memo`, `paid_from_pool`, `amount_krw`+`split`+`fx`+`payers`(한 묶음) 중 일부. `approval_status: 'approved'`만 보내면 승인(방장, §11). 승인 방의 초대키는 자기가 올린 대기 지출만 |
| `DELETE /:roomId/expenses/:id` | 초대 | 없음. 승인 방의 초대키는 자기가 올린 대기 지출만 |
| `POST /:roomId/transfers` | 초대. `confirmed`로 만들면 방장 | `transfer_id, from_member_id, to_member_id, amount_krw, transfer_type, status?`(기본 `pending`) |
| `PATCH /:roomId/transfers/:id` | 방장. 확인 대기의 취소만 초대 | `status`: `confirmed` 또는 `cancelled` |

방 밖의 경로는 `POST /api/ocr/verify`, `GET /api/ocr/status`, `POST /api/ocr/scan`(§10.1), `POST /api/voice/token`(§10.4)과 `/api/account`(§12)다.

- `expense_date`는 사용자의 현지 날짜 `YYYY-MM-DD`다. 서버는 시간대를 모르므로 채워 주지 않는다. `title`은 60자, `round_label`은 20자까지이며 `null`로 비운다. 지출은 날짜, 생성 시각 순으로 돌려준다.
- 계좌는 멤버마다 하나다. 방 조회는 `members[].bank`에 `account_no_masked`만 담는다. 멤버를 삭제하면 계좌도 지운다.
- `split`은 `{type:'equal', member_ids, deductions?}`, `{type:'exact', shares:[{member_id, amount_krw}]}`, `{type:'weight', weights:[{member_id, weight}], deductions?}`. `deductions`는 `[{member_id, amount_krw}]`(혼자 먹은 것)이다.
- 키가 없거나 틀리면 방장 작업은 403, 그 밖은 401. 없는 방과 만료된 방은 404.
- `transfer_type`은 `settlement`(정산 송금), `pool_deposit`(모아둔 회비), `advance`(미리 보낸 돈)다. 자세한 규칙은 §9.
- 없는 `/api/*`와 정적 자산에 없는 경로는 JSON 404다. 관리자 API는 없다.

## 3. 쓰기 경로 (`write_ops`)

방 생성·삭제를 뺀 모든 쓰기는 `commitWrite`가 만드는 batch(트랜잭션) 하나로 실행한다.

1. `write_ops` INSERT. `guard`에 "만료 전, 같은 키, 잠금 상태, 버전·revision 일치, 상한 이내"를 한 번에 계산해 넣는다. 1이 아니면 CHECK 위반으로 전부 롤백된다.
2. `rooms.revision + 1`, 만료 시각 갱신, `share_row_count`(분담 행 + 결제자 행) 갱신(5,000 초과 시 CHECK 위반).
3. `audit_logs`에 변경 이력 한 줄(§9.5).
4. 실제 변경.

`UNIQUE (room_id, entity_id, base_version)`이 같은 항목의 같은 버전을 두 번 고치지 못하게 한다(마이그레이션 0010).

- ID는 클라이언트가 만들므로 고유 범위를 방으로 좁혔다. 0010 전에는 DB 전체에서 고유해, 피해 방의 `room_id`를 아는 사람이 자기 방에서 그 값을 지출이나 계좌 요청의 ID로 쓰고 고쳐 (ID, 버전)을 먼저 차지하면 피해 방의 설정 변경·키 재발급·확정이 409로 막혔다.
- `entity_id`에는 종류를 붙인다: `room:`, `member:`, `expense:`, `transfer:`, `account_request:`, `push:`. 같은 방에서 멤버나 지출의 ID로 `room_id`를 써도 겹치지 않는다. 종류는 `commitWrite`가 `action`에서 정하므로 호출하는 쪽이 빠뜨릴 수 없다. 응답과 `audit_logs`의 `entity_id`에는 붙이지 않는다.
- 0010 이전의 행은 계좌 요청에만 종류를 붙여 옮겼다(쓴 `request_id`를 다시 못 쓰게 하는 규칙, §13.1). 나머지는 종류 없이 남으며, 멱등 재시도는 둘 다 읽는다.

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
| `PAYERS_WITH_POOL` | 그사이 회비 지출로 바뀐 지출에 복수 결제자를 넣거나 그 반대(본문 안의 충돌은 400) |
| `MEMBER_NOT_SETTLED`, `HOST_NOT_REMOVABLE` | 순잔액 ≠ 0 / 방장 삭제 |
| `ACCOUNT_REQUEST_EXISTS` | 이 기기가 그 멤버에게 보낸 요청이 아직 기다리는 중 |
| `ACCOUNT_REQUEST_LIMIT` | 기다리는 계좌 요청이 멤버당 3건 또는 방당 50건을 넘음 |
| `ACCOUNT_REQUEST_HOST_MEMBER` | 총무의 계좌는 요청으로 바꿀 수 없음(요청과 승인 모두) |
| `ACCOUNT_REQUEST_CHANGED` | 그 요청이 이미 승인·거절·취소됨 |
| `PUSH_SUBSCRIPTION_LIMIT` | 알림을 켠 기기가 방당 5대를 넘음 |
| `DELETED_MEMBER_BALANCE_NONZERO` | 송금 기록·확인·취소, 지출 수정·승인·삭제로 삭제한 멤버의 순잔액이 0에서 멀어짐 |

삭제한 멤버는 계좌가 지워지고 새 지출에 넣을 수 없어 잔액이 다시 생기면 정산할 방법이 없다. 그래서 `src/worker/deleted-balance.ts`가 커밋 시점의 반올림 전 순잔액과 이번 변경분을 SQL로 더해 본다. 그 멤버의 몫이 그대로인 수정은 된다. 이 검사가 생기기 전에 이미 잔액이 남은 방은 0에 가까워지는 변경으로 정리할 수 있다.

방 삭제는 op 기록까지 지우므로 `write_ops`를 쓰지 않는다. 재시도의 404는 삭제 완료를 뜻한다. 키 재발급은 응답을 잃을 수 있으므로 클라이언트가 새 키를 먼저 저장하고, 옛 키가 거부되면 새 키로 같은 요청을 재시도한다.

### 3.1 총무 넘기기

화면의 '총무 넘기기'는 `PATCH /:roomId`에 `host_member_id`와 `new_host_key`를 함께 보낸다. 역할과 방장키가 한 batch에서 바뀌므로 하나만 바뀐 상태는 없다. 같은 batch에서 새 총무의 계좌 요청(§13.3)과 방의 푸시 구독(§14)을 지운다. 이력은 `room.delegate` 한 줄이다. `host_member_id`만 보내는 옛 화면의 요청도 받으며, 그때는 역할만 바뀐다.

- **기록**: 새 키는 보내기 전에 `dutchday:handover:v1`에 적고, 서버가 받아들이면 '전달했어요'를 누를 때까지 남긴다(`src/lib/handover.ts`). 그동안 이 기기는 그 키로 총무 권한을 유지하고, 방을 새로 열어도 새 총무 링크를 전달하는 카드가 다시 보인다.
- **계정**: 넘기는 중인 키는 최근 방 목록과 계정에 넣지 않는다. 계정의 방 목록 합치기(§12.3)는 맞는 키를 남기므로, 한 번 보내면 거둘 수 없고 다른 기기로도 퍼진다. 넘긴 직후 목록에서 옛 키를 빼고 계정에 다시 보내면 서버가 무효인 옛 키를 지운다. 초대키 없이 총무 키만 있던 방은 맞는 키가 남지 않으므로 계정의 그 줄을 지운다.
- **복구**: 응답을 잃으면 다시 누르거나 방을 열 때 옛 키, 새 키 순서로 확인한다. 옛 키가 막혔고 새 키가 맞으면 넘긴 것이다. 옛 키가 맞고 방의 `version`이 바뀌었으면 그 요청은 더는 적용될 수 없으므로 새 키를 버린다. 결과를 모르는 채 다른 사람에게 다시 넘기면 같은 새 키를 써서, 어느 요청이 적용돼도 키를 잃지 않는다. 앞의 요청이 이미 적용돼 이번 것이 거절되면(400 '새 키가 필요합니다.') 화면이 키부터 다시 확인해 전달하는 카드를 바로 보여 준다.
- **취소**: '전달했어요'를 누르기 전에는 다른 사람에게 다시 넘기거나, 카드의 '총무 넘기기 취소' 또는 설정의 '내가 총무 맡기'로 되돌릴 수 있다. 모두 방장키를 다시 바꿔 앞서 복사한 링크를 막는다. 이 기기의 '나'를 모르거나 이미 총무면 카드에 취소 버튼을 내지 않는다. 새 총무가 먼저 총무 링크를 바꿨으면(401·403) 되돌리지 못하고, 화면이 키부터 다시 확인해 참여자로 연다.
- **한계**: 전달하기 전에 이 기기의 저장소를 지우고 복사해 둔 링크도 없으면 총무 권한을 되찾을 수 없다. 그래서 '로그아웃하고 이 기기 데이터 지우기'는 전달하지 않은 새 총무 링크가 있으면 함께 지워진다고 알린다. 같은 계정의 다른 기기에 남은 옛 총무 키는 이미 쓸 수 없고, 그 기기가 다음에 동기화할 때 지워진다(§12.4). 그 전까지는 홈에 '총무' 표시가 남을 수 있다. '전달했어요' 뒤에도 보낸 링크를 이 기기에서 다시 열면 총무가 된다(링크를 가진 사람이 총무다).

## 4. 정산 확정 스냅샷

- **잠금**: 방장이 본 `revision`의 상태로 계산해 순잔액과 송금 계획을 `settlement_snapshots`에 저장한다. 저장한 내용은 트리거가 수정을 막는다.
- **확정된 방**: 조회와 송금 시트는 재계산하지 않고 스냅샷을 보여 준다. 줄마다 `confirmed_krw`, `pending_krw`, `remaining_krw`를 붙인다. `balances`는 저장한 원문에 그 스냅샷의 `confirmed` 이체를 더해 돌려준다(원문은 바꾸지 않는다). 그래서 순잔액은 늘 `남은 금액 + 확인 대기`와 같고 다 보내면 0이다. 이체는 계획에 있는 (보내는 사람, 받는 사람)에 대해 남은 금액까지만 기록된다. 나눠 보내도 된다.
- **확정된 방의 수정**: 지출, 멤버, 반올림, 송금 방식, 방장 위임, 확정 전 이체는 `ROOM_LOCKED`로 거부한다. 제목·멤버 계좌·키 재발급·방 삭제는 된다.
- **수정 흐름**: 해제(스냅샷 무효화) → 수정 → 다시 확정(새 스냅샷). 확정 중에 기록한 송금은 실제로 오간 돈이므로 남아서 다음 계산에 반영된다.
- **확인 대기 이체**가 있으면 확정할 수 없다. 계산에서 빠진 이체가 나중에 확인되면 스냅샷이 틀려지기 때문이다.

## 5. 엔진 호출 규칙

- `confirmed` 이체만 `active`로 넘긴다(RULES.md DD-3). `approval_status`가 `pending`인 지출은 넘기지 않는다.
- 방장 본인 회비(from = to)는 스키마가 허용하지만 엔진은 `TRANSFER_SELF`로 거부한다. 순잔액에 영향이 없으므로 호출 전에 뺀다.
- `expense_payers`에 행이 있는 지출은 그 행을 `payers`로 넘긴다. 없으면 `payer_id`가 전액을 낸 것이다.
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
- 만료 후 5분이 지난 방을 오래된 순서로, 하위 행까지 합쳐 회당 5,000행 이내로 지운다. 예산보다 큰 방은 하위 행부터 나눠 지운다(`trimRoom`). 방에 딸린 테이블을 더하면 후보의 `row_count`와 `trimRoom`에 함께 넣는다. 한쪽에만 있으면 그 방에서 정리가 멈춰 뒤의 만료 방이 남는다. 테스트가 `room_id` 컬럼이 있는 모든 테이블을 확인한다.
- 끝난 세션, 지난 로그인 시도, 하루 지난 `ocr_calls`는 방을 지우고 **남은 예산**으로 오래된 것부터 지운다. 만료된 방이 밀려 예산을 다 써도 표마다 200행(`PURGE_MIN_BATCH`)은 지운다.
- 로컬 D1 실측: 분담 행 위주 4,912행 삭제 → `rows_written` 4,912, op 기록 위주 4,921행 삭제 → 4,921. 로컬 값은 인덱스 쓰기를 세지 않는다.
- 인덱스를 모두 세도 행당 쓰기는 `write_ops`·스냅샷·계좌 요청·푸시 구독(방당 5행 이하) 3, 분담·결제자·이체 2, `audit_logs` 1, 지출·방 3, 멤버(방당 100행 이하) 최대 5다. 5,000행이면 약 15,000으로 하루 예산 30,000의 절반이다. 실제 값은 Preview 배포 뒤 `system_meta.last_rows_written`으로 확인한다.

## 8. v1.5 설계서와 다른 점

| 항목 | v1.5 | 이번 구현(착수 지시 기준) |
| --- | --- | --- |
| 이체 상태 | `sent`/`received`, 둘 다 계산에 반영 | `pending`/`confirmed`, `confirmed`만 반영 |
| 이체 종류 이름 | `prepayment` | `advance`(엔진과 같음) |
| 추천안 저장 | 저장하지 않음 | 확정한 방만 스냅샷 저장 |
| 결제자 | `expense_payers`(여러 명) | 같음. 한 명이 낸 지출은 행 없이 `payer_id`만 쓴다(§9.8) |
| 지출 삭제 | 삭제 표시 | 행 삭제. 멤버는 v1.5대로 삭제 표시 |

## 9. Phase 2 확장

계산 규칙은 `docs/RULES.md` §2.1, §3.3~3.5, §4가 기준이다. 여기에는 저장과 API만 적는다.

### 9.1 권한과 426

- 멤버 추가, 송금 확인(`confirmed`), 확인한 송금의 취소는 방장키가 필요하다(403 `HOST_KEY_REQUIRED`).
- 총무가 자기가 받을 돈의 시트에서 누르는 '받았어요'는 `status: 'confirmed'`로 바로 저장한다. 다른 사람의 송금을 총무가 대신 적으면 전처럼 확인 대기다.
- 초대키로는 확인 대기 송금을 만들고, 확인 전의 송금을 취소할 수 있다. 취소하는 사이 방장이 확인했으면 커밋 시점 검사로 403이 된다.
- 초대키는 방에 하나라서 서버는 참여자끼리를 구분하지 못한다. "내가 보낸 것만 취소"는 화면이 고른 이름으로 버튼을 숨기는 것이며 서버 보장이 아니다. 참여자에게 본인 행의 '송금했어요'와 본인의 정산 메시지만 보이는 것도 같다. 계좌 등록·수정은 방장키가 필요하므로 서버가 막는다. 참여자는 요청만 보낼 수 있다(§13).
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

### 9.8 복수 결제자 (마이그레이션 0007)

- `expense_payers(room_id, expense_id, member_id, amount_krw)`는 여러 명이 나눠 낸 지출에만 행이 있다. 한 명이 낸 지출은 `expenses.payer_id`만 쓰므로 기존 데이터는 옮기지 않는다. 지출을 지우면 CASCADE로 함께 지워진다.
- 요청의 `payers`는 선택이다(없거나 `null`이면 `payer_id`가 전액). 보낼 때의 규칙은 아래와 같고, 화면과 서버가 같은 엔진 함수 `resolvePayers`로 확인한다. 어긋나면 고쳐 쓰지 않고 400으로 거부한다.

| 코드 (400) | 규칙 |
| --- | --- |
| `PAYERS_TOO_FEW` | 2명 이상 |
| `PAYER_DUPLICATED` | 같은 `member_id`를 두 번 쓰지 않음 |
| `PAYER_AMOUNT_INVALID` | 0이 아니고 `amount_krw`와 부호가 같음(환불이면 모두 음수) |
| `PAYERS_SUM_MISMATCH` | 합계 = `amount_krw` |
| `PAYER_NOT_FIRST` | `payer_id`는 대표 결제자, 곧 `payers`의 첫 번째 사람 |
| `PAYERS_WITH_FX`, `PAYERS_WITH_POOL` | 외화 지출, 회비에서 낸 지출과 함께 쓰지 않음 |

- 수정할 때 `payers`는 `amount_krw`·`split`과 한 묶음이다. `amount_krw`나 `payer_id`를 보내면서 `payers`를 빼면 한 명이 낸 지출이 되고 결제자 행을 지운다. 내용·날짜·메모만 고치면 그대로 남는다.
- 방 조회의 `expenses[].payers`는 여러 명이 냈을 때만 있다. 대표 결제자가 먼저고 나머지는 멤버 순서다.
- 멤버 삭제는 `payer_id`와 같은 규칙이다. 순잔액이 0이 아니거나 기다리는 지출의 결제자면 거부하고, 삭제한 뒤에도 기록과 이름은 남는다.
- 옛 화면은 대표 결제자가 전액을 냈다고 보여 주고 고치면 내역을 잃으므로 `CLIENT_VERSION`을 6으로 올렸다.

## 10. Phase 3

D1 스키마와 `CLIENT_VERSION`은 바꾸지 않았다. 방 조회에 `ocr_enabled`(키 설정 여부)가 늘었고 옛 화면은 무시한다. 그 뒤 배포 전 보완에서 `ocr_requires_code`를 더하고, 확정한 방의 `balances` 뜻이 바뀌어(§4) `CLIENT_VERSION`을 3으로 올렸다.

### 10.1 영수증 OCR

- 순서: 방 확인 → 초대키 이상 → 키 설정(없으면 503 `OCR_DISABLED`) → 확정 여부(409 `ROOM_LOCKED`) → 사용 코드(`OCR_ACCESS_CODE`가 있을 때만, 403 `OCR_CODE_INVALID`) → 형식과 앞부분 바이트(415) → 크기(413) → 호출 상한(429 `RATE_LIMITED`) → Gemini.
- 사진, 인식 결과, Gemini의 응답 원문은 D1·R2·로그에 남기지 않는다. 로그는 `{"event":"ocr_error","code":...}`뿐이다. 키는 `x-goog-api-key` 헤더로만 보낸다.
- 응답은 `{ draft, drafts: [{ total, currency, merchant, date, time, paid_at, uncertain, items[{name, price}] }] }`다. `drafts`는 사진에 보이는 영수증마다 하나이고 `draft`는 그 첫 번째다(여러 건을 모르는 옛 화면용, `CLIENT_VERSION` 유지). 서버가 필드마다 다시 검사하고 9자리 이상 이어지는 숫자는 가린다. 화면은 지출 폼에 채우기만 하며 저장은 사용자가 누를 때 `POST /expenses`로 한다.
- 화면은 코드를 저장하기 전에 `POST /api/ocr/verify`(본문 없음, `X-OCR-Passcode`)로 확인한다. 맞으면 `{ ok: true }`, 틀리면 `{ ok: false }`(둘 다 200)이며 D1과 Gemini를 쓰지 않는다. 접속 대역당 분당 5회(`OCR_VERIFY_RATE_LIMITER`)까지다.
- 사용 코드는 해시끼리 상수 시간으로 비교한다. 틀린 코드는 본문을 읽기 전에 거부하므로 D1 기록과 Gemini 한도를 쓰지 않는다.
- 모델 폴백은 `src/worker/gemini.ts`다. 요청 본문(base64)은 한 번만 만들어 모든 시도가 같이 쓰고, 호출 상한도 한 번만 센다. 규칙과 설정은 `docs/DEPLOY_0C.md` §5.3.
- 오류: 403 `OCR_CODE_INVALID`, 422 `OCR_NO_RECEIPT`, 429 `OCR_QUOTA`(Google 한도), 502 `OCR_FAILED`.
- **방 없는 인식**(빠른 정산): `POST /api/ocr/scan`은 방 확인·키·확정 여부만 빼고 `receipt-ocr`과 같은 함수(`routes/receipt.ts`의 `recognize`)를 거친다. 본문과 응답 형식도 같다. 화면은 내용과 원화 금액만 채우며 외화 영수증은 금액을 비워 두고 알린다.
- `GET /api/ocr/status`는 `{ ocr_enabled, voice_enabled, ocr_requires_code }`만 돌려준다. `voice_enabled`는 `ocr_enabled`처럼 키 설정 여부이며 방 조회에도 있다. 빠른 정산이 버튼을 보일지 정하며 D1과 Gemini를 쓰지 않는다.

- **사진 한 장의 여러 영수증**: 모델에 영수증마다 따로 적고 금액을 합치지 말라고 지시하고 `receipts` 배열로 받는다. 모델이 객체 하나, 바깥이 배열인 답, 마크다운 펜스가 섞인 답을 보내도 배열로 맞춘다(`toDrafts`, `parseAnswer`). 읽은 것이 없는 항목과 0원·음수 금액은 빼고 20건까지만 받으며, 하나도 없으면 422 `OCR_NO_RECEIPT`다. 금액만 읽지 못한 항목은 금액을 비워 남긴다. 한 건이면 지출 폼에 바로 채우고 두 건부터는 §10.6의 시트를 연다. 옛 화면은 첫 영수증만 채운다.
- **결제내역 캡처**: 카드·은행·간편결제 앱의 이용내역 목록 화면도 같은 API와 응답 형식으로 읽는다. 결제 행마다 한 건이며, 합계·잔액·포인트와 취소·환불·입금·충전 행은 빼라고 지시한다. 마이너스(-)는 화면에 따라 뜻이 달라 나눠 지시한다. 통장 거래내역(입출금이 +와 -로 나뉘고 행마다 잔액이 있다)에서는 출금이므로 부호를 떼어 지출로 읽고, 카드·간편결제 이용내역에서는 취소이므로 뺀다. 서버는 부호가 남은 금액을 늘 버린다. 연도가 없거나 '어제'로 적힌 날짜는 요청에 넣은 오늘(한국 날짜)로 푼다. `maxOutputTokens`는 정하지 않아 모델의 최대치를 쓴다.
- **결제한 때**: `paid_at`은 `YYYY-MM-DD HH:mm`이고 날짜를 모르면 `HH:mm`, 시각을 모르면 `null`이다. 화면이 여러 건을 시간순으로 놓는 데만 쓰고 저장하지 않는다(§10.6).
- **확인 필요**: 글자가 흐리거나 잘려 금액이 불확실하면 `uncertain`이 `true`다. 화면은 안내와 '금액 확인 필요' 표시만 하며 등록을 막지 않는다. `time`(`HH:MM`)은 영수증을 구별하는 힌트로 보여 주기만 하고 저장하지 않는다.
- **사진 크기**: 화면은 긴 변을 2048px까지 줄이고 WebP(지원하지 않으면 JPEG) 품질을 0.8에서 0.5까지 낮춘다. 그래도 500KB를 넘으면 크기를 0.8배씩 줄인다(`src/lib/receipt-image.ts`).
- **여러 장**: 화면은 갤러리에서 한 번에 5장까지 고르게 하고, 한 요청에 묶지 않고 장마다 압축해 같은 API를 차례로 부른다(`src/lib/receipt-queue.ts`). 요청당 CPU 상한(10ms)과 §10.2의 호출 상한이 한 장일 때와 같다. 한 장의 실패(422·502 등)는 건너뛰고, 다음 장도 실패할 오류(401·403·404·409·426·429, `OCR_DISABLED`, `GEMINI_KEY_INVALID`)나 사용자의 취소면 남은 장을 보내지 않는다. 이미 읽은 초안은 버리지 않고 §10.6의 시트로 넘긴다.

### 10.2 호출 상한

| 기준 | 1분 | 하루 |
| --- | --- | --- |
| 방 | 5 | 30 (최근 24시간) |
| 접속 주소(IP) | 5 | 40 (UTC 날짜) |

- 접속 주소의 상한은 방의 `receipt-ocr`, 방 없는 `/api/ocr/scan`, `/api/voice/token`을 합쳐 센다. 사용 코드를 짐작하지 못하게 하는 `OCR_VERIFY_RATE_LIMITER`도 세 경로가 같은 키를 쓴다.
- 방 없는 호출은 `write_ops`가 방 ID를 요구해서 `ocr_calls`(마이그레이션 `0006`)에 한 행을 적는다. 열은 무작위 ID, `entity_id`와 같은 값, 시각뿐이다. 만료 정리가 하루 지난 행을 지운다(Cron이 없는 Preview에는 남는다).
- 방의 호출은 `write_ops`에 호출 한 번당 한 행을 적는다(`request_hash = 'receipt-ocr'`). `commitWrite`를 거치지 않는 예외이며 `write.ts`의 `reserveOcrCall`만 쓴다. 접속 주소로 셀 때는 부분 색인 `idx_write_ops_ocr`을 쓴다. 세기와 적기가 한 문장이라 동시 요청도 상한을 넘지 못한다. 방의 `revision`·만료 시각·`audit_logs`는 바뀌지 않는다.
- IP는 저장하지 않는다. `entity_id`는 `ocr:` + HMAC-SHA256(키 = `GEMINI_API_KEY`, `날짜|IP`)다. 날짜가 들어 있어 날이 바뀌면 같은 주소인지 알 수 없다.
- 행은 방과 함께 지워지고 만료 정리의 5,000행 예산과 `admin-stats.sql`의 `write_ops` 수에 포함된다. 방을 지우면 그 방에서 센 IP 횟수도 사라진다. 전체 상한은 Google의 한도다.

### 10.3 전달 메시지와 엑셀

- 서버에는 새 API가 없다. 화면이 방 조회 결과로 만든다. 계좌번호·카카오페이 링크는 사용자가 켠 경우에만 `transfer-sheet`를 받아 메모리에서 글·파일에 넣는다.
- 엑셀은 `write-excel-file`(버전 고정)을 내려받을 때 동적 import한다. 글자 칸은 `neutralizeFormula`를 거치고 수식 칸은 만들지 않는다.

### 10.4 말로 적기 (Gemini Live API)

정산 방과 빠른 정산의 지출 입력에서 말한 내용으로 폼을 채운다. 저장은 사용자가 확인하고 누를 때만 한다. D1 스키마와 `CLIENT_VERSION`은 바꾸지 않았다.

1. 화면이 마이크를 켠 뒤 `POST /api/voice/token`에 `{ members: [이름, …] }`(1~50개, 이름마다 20자)을 보낸다. 방 키는 받지 않는다.
2. Worker는 키 설정(503 `OCR_DISABLED`) → 사용 코드(403 `OCR_CODE_INVALID`) → 본문(400) → 호출 상한(§10.2, 429 `RATE_LIMITED`) 순서로 확인하고 `v1beta/auth_tokens`로 토큰을 만들어 `{ token, model, expiresAt }`을 돌려준다. Google의 한도는 429 `OCR_QUOTA`, 나머지 실패는 502 `OCR_FAILED`다. 로그는 `VOICE_`로 시작하는 코드뿐이다.
3. 화면은 토큰으로 `BidiGenerateContentConstrained`에 직접 붙어 16kHz PCM을 보낸다(`src/app/voice-live.ts`). 음성은 Worker를 거치지 않는다. 최대 60초이며, 끝나면(성공·실패·취소) 마이크·AudioContext·WebSocket을 모두 닫는다.
4. 함수 호출 `fill_expense`의 인자를 `src/lib/voice-draft.ts`가 다시 검사해 폼에 채운다. 참여자와 맞지 않는 이름, 외화, 맞지 않는 합계는 채우지 않거나 안내로 알린다.
5. 한 건은 예전처럼 함수의 바깥 칸에, 두 건부터는 같은 칸을 가진 `expenses` 배열에 받는다(최대 20건). 그래서 새 버전으로 바꾸기 전의 화면도 한 건은 그대로 채우며 `CLIENT_VERSION`을 올리지 않았다. 그런 화면에서 여러 건을 말하면 알아듣지 못했다고 나온다. 한 건이면 폼에 바로 채우고 두 건부터는 §10.6의 시트를 연다.

- 토큰은 한 번만 쓸 수 있고 1분 안에 연결해야 하며 3분 뒤 만료된다. 모델·지시문·함수를 `bidiGenerateContentSetup`으로 묶고 `fieldMask`를 비워, 화면이 보낸 설정은 쓰이지 않는다. 키는 응답에 없다.
- **응답 형식은 `TEXT`가 아니라 `AUDIO`다.** 공식 문서는 native audio 모델(`gemini-4-live` 포함)이 `AUDIO`만 지원한다고 적는다([capabilities](https://aistudio.google.com/docs/live-api/capabilities)의 Limitations, 2026-12-24 확인). 결과는 함수 호출의 JSON으로 받고 소리 데이터는 재생하지 않고 버리므로 현장에서 소리가 나지 않는다. Live API는 `responseSchema`도 지원하지 않는다.
- **말의 끝은 `audioStreamEnd`가 아니라 `activityEnd`로 알린다.** 자동 음성 감지는 약 0.8초만 쉬어도 말이 끝난 것으로 보므로 껐다. 끈 상태에서는 `audioStreamEnd`를 보내지 않고 `activityStart`·`activityEnd`를 쓴다.
- 정적 자산의 CSP `connect-src`에 `wss://generativelanguage.googleapis.com`, `Permissions-Policy`에 `microphone=(self)`를 더했다. AudioWorklet은 CSP 때문에 `blob:`이 아니라 파일(`voice-worklet.js`)로 읽고, 쓸 수 없으면 ScriptProcessorNode를 쓴다.

### 10.5 내 Gemini API 키

`receipt-ocr`, `/api/ocr/scan`, `/api/voice/token`에 `X-Gemini-Api-Key`가 있으면 그 요청에만 그 키를 쓴다(`src/worker/gemini.ts`의 `secretOf`). 헤더가 없으면 §10.1~10.4와 같다.

- 형식은 공백과 제어 문자가 없는 ASCII 20~200자다. 어긋나면 400 `GEMINI_KEY_INVALID`이며 운영자의 키로 넘어가지 않는다. Google이 키의 앞글자를 바꿔 왔으므로 `AIza`인지는 보지 않는다.
- 사용 코드와 §10.2의 호출 상한을 건너뛰고 `write_ops`와 `ocr_calls`에 적지 않는다. 모든 API가 함께 쓰는 `API_RATE_LIMITER`만 적용한다. 방의 인식은 초대키와 확정 여부를 그대로 확인한다.
- Google의 401·403과 400 `API_KEY_INVALID`는 403 `GEMINI_KEY_INVALID`, 모든 모델의 한도 초과는 429 `GEMINI_KEY_QUOTA`다. Google은 틀린 키에 400으로도 답한다.
- 키는 로그, 오류 응답, URL에 넣지 않는다. Google에는 `x-goog-api-key` 헤더로만 보낸다.
- 화면에서 키의 등록·저장·사용은 로그인 전용이다. 서버는 헤더의 키로 부를 때 세션을 확인하지 않는다(부른 사람 자신의 키와 한도다).
- `/api/ocr/status`와 방 조회는 운영자의 설정만 알린다. 화면이 자기 키를 함께 보고 버튼과 사용 코드를 정한다(`src/lib/gemini-key.ts`의 `autoFillAccess`). 상태를 물으려고 키를 보내지 않는다.

### 10.6 여러 건 한 번에 확인

`src/app/components/BatchExpenseSheet.tsx`를 방(`RoomBatchSheet`)과 빠른 정산(`QuickBatchSheet`)이 함께 쓴다. 규칙은 `src/lib/expense-batch.ts`다. 서버 API와 D1 스키마는 바꾸지 않았다.

- 초안은 메모리에만 있다. 새로고침하면 사라지며, 닫을 때 한 번 더 묻는다.
- 결제 시각을 아는 건이 둘 이상이면 오래된 순으로 놓는다(`src/lib/paid-order.ts`). 시각만 알 때 18시 이후와 6시 전이 함께 있으면 새벽을 뒤에 둔다. 시각을 모르는 건은 제자리에 둔다.
- 두 건 이상이면 '제목 앞에 1차·2차 붙이기'가 켜져 있다. 고른 건만 위에서부터, 이미 등록한 지출 수에 이어 세어 `title` 앞에 붙인다. `round_label`은 쓰지 않는다. 제목이나 차수 칸에 이미 차수가 있으면 붙이지 않고 순서에만 넣는다. 끄면 제목 그대로 넣고, 빠른 정산도 차수를 저절로 채우지 않는다.
- 영수증은 사진의 순서대로, 사진 안에서는 읽은 순서대로 한 목록에 이어 붙인다. 카드마다 어느 사진의 몇 번째 지출인지 보이고, 누르면 사진을 키워 보며 금액을 고친다. 사진은 인식에 보낸 압축본이며 시트를 닫을 때까지 메모리에만 있다.
- 고른 건을 모두 지출 폼과 같은 함수(`buildExpenseBody`, `submitExpense`)로 확인하고, 하나라도 받을 수 없으면 아무것도 보내지 않는다. 처음 걸린 건의 카드를 펼치고 고칠 칸으로 초점을 옮긴다.
- 카드의 칸은 한 건 입력과 같은 금액 → 내용 → 차수 순서다. Enter도 이 순서로 옮기며 차수에서는 키보드만 닫는다. 등록은 버튼으로만 한다.
- 방은 기존 `POST /expenses`를 건마다 다른 `X-Op-Id`로 차례로 부르고 실패한 곳에서 멈춘다. 등록한 건은 시트에서 빠진다. 다시 누르면 본문이 그대로인 건은 같은 `X-Op-Id`로, 고친 건은 같은 `expense_id`로 보내므로 응답만 잃은 건도 두 번 등록되지 않는다.
- 빠른 정산은 모두 한 번에 넣거나 아무것도 넣지 않는다.

## 11. 참여자 지출 총무 승인

- `rooms.require_expense_approval`(기본 0)이 1이면 초대키로 추가한 지출은 `approval_status = 'pending'`으로 저장한다. 방장키로 추가한 지출과 꺼진 방의 지출은 `approved`다. 승인 여부는 커밋 시점의 방 설정으로 정한다.
- `pending` 지출은 순잔액, 송금 계획, 총 지출, 전달 메시지, 엑셀에서 뺀다. 목록에는 "승인 대기"로 보인다.
- 승인은 방장키로 `PATCH /expenses/:id`에 `{ approval_status: 'approved' }`를 보낸다. 거절은 지출 삭제이며 `rejected` 상태는 두지 않는다. 변경 이력에는 `expense.approve`만 남는다.
- 켜진 방에서 초대키는 **자기 기기에서 올린 `pending` 지출만** 고치고 지울 수 있다. 다른 사람이 올렸거나 이미 승인된 지출은 403 `EXPENSE_NOT_EDITABLE`이다. 참여자가 승인된 지출을 지우거나 대기로 되돌려 정산에서 빼내는 것을 막는다.
- 누가 올렸는지는 `X-Author-Key`로 확인한다. 기기가 방마다 만든 무작위 키이고 DB에는 SHA-256 해시(`expenses.author_key_hash`)만 둔다. 방 조회는 해시를 내보내지 않고 `is_mine`만 알려 준다. 키가 없던 옛 지출은 `is_mine = false`라 총무만 고친다. 저장소를 지웠거나 다른 기기로 들어온 참여자도 총무에게 부탁해야 한다.
- `pending` 지출이 있으면 확정할 수 없고(409 `PENDING_EXPENSES_EXIST`), 그 지출에 들어 있는 멤버는 삭제할 수 없다.
- 설정을 꺼도 이미 기다리던 지출은 총무가 승인하거나 거절할 때까지 남는다.
- 옛 화면은 기다리는 지출을 총 지출에 더하므로 `CLIENT_VERSION`을 4로 올렸다. 위 403 규칙과 `is_mine`이 생기며 5로 올렸다.

## 12. 선택형 로그인과 동기화

로그인은 선택 사항이다. 로그인하지 않은 화면은 계정 API를 부르지 않고, 방 API는 로그인 여부를 보지 않는다.

| 메서드·경로 (`/api/account` 이하) | 로그인 | 내용 |
| --- | --- | --- |
| `POST /check-id` | 아니오 | `username` → `{ available }`. 새 아이디 규칙에 맞지 않으면 400. 아이디를 잡아 두지 않는다 |
| `POST /signup` | 아니오 | `username, password` → `{ username, recovery_code }`와 세션 쿠키 |
| `POST /login` | 아니오 | `username, password` → `{ username }`과 세션 쿠키 |
| `POST /recover` | 아니오 | `username, recovery_code, new_password` → `{ username, recovery_code }`. 모든 세션을 끝내며 로그인은 따로 한다 |
| `POST /logout` | 아니오 | 이 기기의 세션 삭제. 이미 끝났어도 200 |
| `POST /recovery-code` | 예 | `password` → 새 `recovery_code`. 옛 코드는 바로 못 쓴다 |
| `POST /logout-others` | 예 | 지금 세션만 남기고 모두 끝낸다 |
| `GET` | 예 | `{ username, has_recovery_code, rooms, unreadable_room_ids, saved_accounts, people, settings }` |
| `DELETE` | 예 | `password`. 계정 삭제 |
| `PUT /rooms` | 예 | `rooms[{room_id, title, visited_at, invite_key?, host_key?, my_member_id?}]`(1~100개)를 합친다 → `{ saved, savedRoomIds }` |
| `DELETE /rooms/:roomId` | 예 | 목록에서만 뺀다. 방은 그대로다 |
| `PUT /saved-accounts` | 예 | `base_version, accounts`(최대 5개, 대표 1개). 통째로 바꾼다. 버전이 다르면 409 |
| `PUT /people` | 예 | `base_version, names`(최대 100명), `groups[{name, members}]`(최대 30개, `members`는 `names`의 번호) |
| `PUT /settings` | 예 | `room_defaults{rounding_unit, rounding_mode, merge_transfers, require_approval, my_name}`, `gemini_api_key`(`null`이면 삭제), `removed_rooms{put, drop}` 중 보낸 것만 바꾼다. 나중에 저장한 것이 이긴다. `removed_rooms`는 방마다 합친다(§12.5) |

### 12.1 계정과 비밀번호

- 새 아이디는 `^[a-z][a-z0-9]{2,19}$`다. 로그인은 예전 규칙(밑줄, 숫자로 시작)으로 만든 아이디도 받는다. 비밀번호는 8~128자이며, 새로 정할 때는 흔한 비밀번호와 아이디와 같은 비밀번호를 거절한다. 이메일·전화번호·실명을 받지 않는다.
- PBKDF2-SHA256(무작위 16바이트 솔트, 15,000회)에서 나온 값으로 확인용 해시와 데이터 키를 감싸는 키를 따로 만든다. 횟수는 무료 플랜의 CPU 10ms에 여유를 둔 값이라 OWASP 권고보다 훨씬 낮다. 한계와 올리는 방법은 `DEPLOY_0C.md` §3.2에 있다. 계정마다 횟수를 저장하므로 예전 계정(25,000회)도 그대로 로그인한다.
- 없는 아이디와 틀린 비밀번호는 같은 답(401 `LOGIN_FAILED`)이며 없는 아이디도 같은 양을 계산한다. 아이디가 있는지는 가입의 409 `USERNAME_TAKEN`과 `/check-id`로는 알 수 있다.
- 실패 제한은 15분 동안 **아이디 + 접속 대역 10번**, 접속 대역 30번, 아이디 전체 100번이다(429 `LOGIN_BLOCKED`, `Retry-After`). 다른 사람이 일부러 틀려도 주인은 자기 대역에서 로그인할 수 있다. 계산하기 전에 먼저 세므로 동시에 보내도 넘지 못한다. 성공하면 조합의 기록은 지우고 나머지는 한 번만 뺀다. 복구 코드는 따로 센다. `login_attempts`에는 해시만 둔다. 지난 기록은 로그인 요청마다 100행까지만 지우고 나머지는 만료 정리가 지운다.
- 접속 대역은 IPv4 주소 하나, IPv6는 /64다(`src/worker/client.ts`). 모든 속도 제한이 같은 값을 쓴다. 가입은 `CREATE_RATE_LIMITER`(대역당 분당 10건)를 함께 쓴다. 아이디 중복 확인도 같은 제한기를 쓰되 키를 따로 두어(`check-id:`) 가입 횟수를 쓰지 않는다(429 `RATE_LIMITED`).
- **복구 코드**: 무작위 130비트(26자, 헷갈리는 글자 제외). 가입, 재설정, 재발급 때 응답으로 한 번만 내보내고 DB에는 SHA-256 해시(`recovery_code_hash`)와 이 코드로 감싼 데이터 키(`recovery_data_key`)만 둔다. 둘은 다른 접두어로 만들어 해시로 데이터 키를 풀 수 없다. 재설정하면 모든 세션이 끝나고 쓴 코드는 못 쓰게 되며 새 코드를 준다. 데이터 키는 그대로라 동기화한 데이터가 남는다.
- 계정 삭제와 복구 코드 재발급은 세션이 있어도 비밀번호를 다시 받는다(틀리면 403 `PASSWORD_WRONG`, 로그인과 같은 상한).

### 12.2 세션

- 쿠키 `__Host-dutchday_session`: 무작위 32바이트, `HttpOnly; Secure; SameSite=Lax; Path=/`, 90일. 로컬 HTTP(localhost)에서만 `Secure`와 `__Host-`를 뺀다. DB에는 SHA-256 해시만 둔다. 한 계정에 20개까지이며 넘으면 오래된 것부터 지운다.
- 쿠키 `dutchday_signed_in=1`은 화면이 로그인 상태인지 아는 표시이며 비밀이 없다.
- 상태를 바꾸는 요청은 모두 `X-Client-Version` 헤더가 필요하다. 다른 사이트는 이 헤더를 붙일 수 없으므로(CORS를 열지 않는다) 쿠키만 실린 위조 요청은 426이다.

### 12.3 동기화 데이터

- 방 이름, 방 키, 고른 이름, 계좌, 자주 쓰는 참여자와 그룹은 계정마다 무작위인 데이터 키로 AES-GCM 암호화한다. AAD에 용도와 `userId`를 넣어(`account:{userId}`, `people:{userId}`) 다른 계정이나 다른 칸에 옮겨 붙이면 풀리지 않는다. 데이터 키는 비밀번호, 세션 토큰, 복구 코드에서 만든 키로 각각 감싸 둔다. DB만으로는 풀 수 없다. 평문으로 남는 것은 아이디, 계정과 방 ID의 연결, 시각이다.
- 새 방 기본 설정과 내 Gemini API 키(`settings`)는 테이블을 더하지 않고 `user_people`의 암호문에 함께 넣는다. 예전 값에는 `settings`가 없으며 `null`로 읽는다. 두 API가 한 줄을 쓰므로 읽은 암호문이 그대로일 때만 바꿔 쓰고, 그사이 바뀌었으면 다시 읽어 적용한다. 그래서 옛 화면이 `PUT /people`을 보내도 설정이 남는다. 설정을 바꿔도 참여자의 버전(`saved_at`)은 그대로다.
- **종단간 암호화가 아니다.** 암호화와 복호화는 Worker가 하므로 요청을 처리하는 동안 서버는 평문을 읽는다. 지키는 것은 DB 유출이다. 화면에는 '서버 DB만으로는 볼 수 없다'고만 적는다.
- 읽지 못하는 값이 있어도 나머지는 돌려준다. 방은 `unreadable_room_ids`, 계좌와 참여자는 `unreadable: true`로 알리고, 그 방의 키를 가진 기기가 다시 보내 고친다. 세션의 데이터 키가 풀리지 않으면 401이다.
- 합치기: 방마다 나중에 연 기기의 이름과 고른 참여자를 쓰고, 키는 **지금 방에 맞는 것만** 저장한다. 그래서 재발급 전의 옛 키가 새 키를 덮지 못한다. 없는 방과 맞는 키가 없는 방은 저장하지 않으며 그 기기의 목록에는 남는다. 계정에 있던 방의 키가 모두 막혔으면 그 줄을 지운다. 응답의 `savedRoomIds`에 있는 방만 계정에 저장된 것으로 본다.
- 계좌와 참여자는 버전으로 충돌을 알아낸다. 409면 화면이 새 값을 받아 같은 변경을 한 번 더 적용한다.
- 방을 지우거나 방이 만료되어 정리되면 외래 키로 목록에서도 사라진다. 계정을 삭제하면 세션, 목록, 계좌, 참여자가 함께 지워지고 방은 남는다.
- 계정 테이블은 `commitWrite`를 거치지 않으며 `routes/account.ts`(계정·세션)와 `routes/account-data.ts`(동기화 데이터)만 쓴다. `audit_logs`에는 로그인 기록을 남기지 않는다.

### 12.4 화면

- `src/lib/account-sync.ts`가 바뀐 방의 표시를 localStorage에 남기고 보낸다. 실패하면 다음에 앱을 열거나 다시 볼 때(1분 간격), 연결이 돌아올 때, '동기화'를 누를 때 보내고, 모두 보낸 뒤에 계정의 목록을 받는다. 계정에 있던 방의 총무 키가 계정에서 사라졌으면 이 기기의 총무 키도 지운다. 합치지 않은 방(`held`)의 키는 그대로 두고, 계정이 본 적 없는 이 기기의 키는 지우지 않고 다시 보내 서버가 가리게 한다.
- 로그인·새 계정 폼은 이 기기에 데이터가 있을 때만 합칠지 묻고 기본값은 꺼짐이다. 켜지 않으면 이 기기의 방(`held`)은 계정에 보내지 않고, 계정 시트에서 나중에 합칠 수 있다. 시트의 안내에서 '합치지 않기'를 누르면 이 기기의 것을 지우거나 보내지 않고 `keepLocal`만 적어, 다시 로그인할 때까지 권하지 않는다.
- 로그인한 동안 계좌, 자주 쓰는 참여자, 내 Gemini API 키는 메모리에만 두고 localStorage에 쓰지 않는다(`src/lib/preset-store.ts`). 로그인하지 않았으면 계좌와 참여자는 localStorage에만 두고, API 키는 두지 않는다(`accountOnly`). 로그아웃하거나 다른 탭에서 로그아웃한 화면에 돌아오면 메모리의 값을 잊는다.
- 새 방 기본 설정은 연결 없이도 써야 하므로 로그인한 동안 `dutchday:account-defaults:v1`에 따로 적고, 바뀐 표시를 남겨 보낸다. 로그아웃하면 지우고 이 기기의 설정으로 돌아간다. 계정에 저장한 적이 없으면 이 기기의 설정을 그대로 쓰되, 합치기를 고르거나 설정을 바꾸기 전에는 보내지 않는다.
- 새 복구 코드(가입, 재설정, 재발급)는 저장한 코드의 마지막 묶음(6글자)을 적어야 확인된다. 대소문자, 빈칸, 줄표는 가리지 않는다(`checkRecoveryTail`). 확인은 화면에서만 하며 서버로 보내지 않는다. 코드를 받는 순간 그 계정의 아이디를 `dutchday:recovery-unconfirmed:v1`에 적고(`src/lib/recovery-check.ts`) 확인하면 지운다. 코드나 그 일부는 적지 않는다.
  - 확인 전의 닫기는 한 번 막고 '확인하지 않고 닫기'를 보여 준다. 그렇게 닫거나 새로고침으로 나갔으면 계정 시트 맨 위에 새 코드를 받으라고 알린다.
  - 표시는 아이디가 같을 때만 보이고 로그아웃, 계정 삭제, 다른 계정의 로그인에서 지운다. 로그인이 만료된 것만으로는 지우지 않는다. 이 기기에만 있으므로 다른 기기에서 새 코드를 확인해도 이 기기의 안내는 남는다.
- '로그아웃하고 이 기기 데이터 지우기'는 밀린 변경을 모두 보낸 뒤에 지운다. 연결이 없으면 '이 기기 데이터 지금 지우기'로 바로 지울 수 있고, 연결되면 서버의 세션을 끝낸다.

### 12.5 지운 방 보관함

최근 정산 방에서 지운 방을 30일 동안, 최대 30개까지 두었다가 되돌린다(`src/lib/removed-rooms.ts`). 넘치면 총무 키가 없는 방부터, 그 안에서는 오래전에 지운 것부터 버린다. 총무 키는 잃으면 되찾을 수 없기 때문이며, 이 기기와 서버가 같은 `keepRemoved`를 쓴다. 지우기 전에 넘쳐서 버려질 방이 있으면 확인 창이 개수를 알린다. 마이그레이션은 없고 `CLIENT_VERSION`도 바꾸지 않았다.

- **비로그인과 합치지 않은 방(`held`)**: 이 기기의 `dutchday:removed-rooms:v1`에만 둔다. 되돌려도 계정에 보내지 않으며, 합치기를 고르면 계정으로 옮긴다. 옮기는 방은 전에 적어 둔 빼기 표시(`dropped`)에서 뺀다.
- **로그인**: `user_people` 암호문의 `settings.removed_rooms`에 넣는다. 항목은 `rooms`와 같은 필드에 `removed_at`을 더한 것이고, 서버의 지금 시각을 넘는 `removed_at`은 지금으로 줄인다. 연결 없이도 되돌릴 수 있게 `dutchday:account-removed-rooms:v1`에 함께 적고, 로그아웃·세션 만료·계정 삭제 때 지운다. 세션이 끝날 때까지 계정에 보내지 못한 방만 이 기기의 보관함으로 옮긴다(키가 거기에만 있다). 계정을 삭제할 때는 그것도 지운다.
- `PUT /settings`의 `removed_rooms`는 `put`(최대 30개)과 `drop`(방 ID, 최대 100개)만 받아 합치므로 두 기기가 동시에 지워도 둘 다 남는다. 같은 방이면 늦게 지운 값을 쓰고, 빠진 키는 먼저 것에서 채운다. 화면은 넣기 → 방 목록 → 빼기 순서로 보내, 도중에 끊겨도 방 키가 계정의 목록과 보관함 가운데 한 곳에는 남게 한다.
- 기간이 지난 방은 이 기기에서는 읽거나 저장할 때, 계정에서는 `GET`이나 `PUT /settings` 때 암호문에서도 지운다. 암호문이라 만료 정리(Cron)는 볼 수 없다. 그래서 30일 넘게 한 번도 열지 않은 계정에는 다음에 열 때까지 암호문으로 남는다.
- 이 기기에서 올린 지출의 키(`authorKey`)는 이 기기의 보관함에만 두고 계정에 보내지 않는다.
- 목록에 다시 들어온 방은 보관함에서 숨긴다. 다만 목록에는 총무 키가 없고 보관함에 있으면 보여 주어 되찾게 한다. 최근 방이 30개로 가득 차면 다른 방을 밀어내지 않도록 되돌리지 않고 알린다.
- `방 즉시 삭제`한 방은 보관함에 넣지 않고, 들어 있던 것도 뺀다. 다른 계정의 보관함에 있던 방은 그대로 남고 되돌려도 열리지 않는다.
- 방을 지우면 이 기기의 알림도 끈다. 홈의 `되돌리기`는 알림을 다시 켜고, 보관함의 `복구`는 켜지 않는다.

## 13. 참여자 계좌 요청과 총무 승인 (마이그레이션 0008)

참여자가 자기 계좌를 총무에게 보내고, 총무가 원문을 보고 승인하면 방의 계좌가 된다. 요청은 승인·거절·취소되면 바로 지워지며 상태 컬럼을 두지 않는다. `CLIENT_VERSION`은 바꾸지 않았다. 옛 화면은 방 조회의 `account_requests`를 무시하고, 새 화면은 이 필드가 없으면 기능을 숨긴다.

### 13.1 저장

- `member_account_requests(request_id, room_id, member_id, bank_name, account_no, account_holder, kakaopay_link, author_key_hash, created_at)`. 계좌 세 값은 함께 있거나 함께 없고, 계좌와 카카오페이 링크 중 하나는 있어야 한다(CHECK). `NULL`인 쪽은 "그대로 두기"다. 지우기 요청은 받지 않는다.
- `UNIQUE (member_id, author_key_hash)`: 한 기기는 한 멤버에게 한 건만 기다리게 할 수 있다.
- 요청 행은 바뀌지 않는다. 수정 API가 없고, 고치려면 취소하고 새 `request_id`로 보낸다. 쓴 `request_id`는 `write_ops`의 `UNIQUE (room_id, entity_id, base_version)` 때문에 그 방에서는 지운 뒤에도 다시 쓸 수 없다. 그래서 총무가 본 요청의 내용이 같은 ID로 바뀌는 일이 없다.

### 13.2 조회

- `GET /:roomId`의 `account_requests`: `request_id, member_id, bank_name, account_no_masked, account_holder, has_kakaopay, is_mine, created_at`. 방장키에는 모두, 초대키에는 `X-Author-Key`가 맞는 요청만 담는다. 다른 참여자의 요청은 있다는 것도 알리지 않는다. 해시와 링크 원문은 담지 않는다.
- `GET /:roomId/account-requests`(방장키): `{ room_id, revision, requests: [{ request_id, member_id, member_version, bank_name, account_no, account_holder, kakaopay_link, created_at, current: { bank_name, account_no, account_holder, kakaopay_link } }] }`. 초대키로 부르면 403 `HOST_KEY_REQUIRED`다. `transfer-sheet`와 함께 계좌 원문을 돌려주는 두 API 중 하나다.

### 13.3 쓰기

모두 `commitWrite`를 거치고 응답의 `entity_id`는 `request_id`다. 계좌는 정산 결과를 바꾸지 않으므로 확정된 방에서도 된다. 기다리는 요청은 확정과 멤버 삭제를 막지 않는다.

| 동작 | 키 | `base_version` | `audit_logs.action` |
| --- | --- | --- | --- |
| 요청(`POST`) | 초대, `X-Author-Key` 필수(없으면 400 `AUTHOR_KEY_REQUIRED`) | 0 | `account_request.create` |
| 승인(`PATCH`) | 방장 | 1 | `account_request.approve` |
| 거절(`DELETE`) | 방장 | 1 | `account_request.reject` |
| 취소(`DELETE`) | 초대, 요청한 기기만(아니면 403 `ACCOUNT_REQUEST_NOT_MINE`) | 1 | `account_request.cancel` |

- 승인·거절·취소의 `base_version`은 늘 1이라 `X-Base-Version`을 받지 않는다. 동시에 들어오면 하나만 성공하고 나머지는 409 `ACCOUNT_REQUEST_CHANGED`다. 화면은 409를 받으면 방을 다시 읽는다.
- **요청**: 계좌와 링크는 멤버 수정과 같은 함수로 검사하고, 은행 이름은 목록에 없는 증권사·기관도 받되 앞뒤 공백·제어 문자 없는 1~20자여야 한다(화면의 목록은 `src/lib/banks.ts`의 `BANKS`). 상한은 `src/worker/limits.ts`의 `ACCOUNT_REQUEST_LIMITS`이며 guard가 커밋 시점에 센다.

| 상한 | 값 | 오류 |
| --- | --- | --- |
| 한 기기가 한 멤버에게 | 1건 | 409 `ACCOUNT_REQUEST_EXISTS` |
| 멤버당 대기 | 3건 | 409 `ACCOUNT_REQUEST_LIMIT` |
| 방당 대기 | 50건 | 409 `ACCOUNT_REQUEST_LIMIT` |
| 방당 24시간 생성 | 30건 | 429 `ACCOUNT_REQUEST_DAILY_LIMIT` |

- 24시간 상한은 `audit_logs`에서 초대키로 만든 `account_request.create`를 센다. 취소했다가 다시 보내도 줄지 않는다. 총무가 직접 넣은 계좌(`member.update`)는 세지 않는다.
- **승인**: 본문은 총무가 원문을 볼 때 받은 `member_version`뿐이다. guard가 요청이 남아 있는지, 같은 방인지, 멤버가 삭제되지 않았는지(404 `MEMBER_NOT_FOUND`), 총무가 아닌지(409 `ACCOUNT_REQUEST_HOST_MEMBER`), 버전이 그대로인지(409 `VERSION_CONFLICT`)를 확인한다. 계좌는 본문이 아니라 요청 행에서 `members`로 복사한다. `account_updated_at`과 `kakaopay_updated_at`은 값이 실제로 바뀐 쪽만 승인 시각이 되어 송금 화면의 변경 경고로 이어진다. 같은 batch에서 그 멤버의 남은 요청을 모두 지운다.
- **함께 지우기**: 멤버를 삭제하거나 총무를 넘기면 그 멤버(새 총무)의 요청을, 초대 링크를 재발급하면 방의 모든 요청을 같은 batch에서 지운다. 총무 링크만 재발급하면 남는다. 방 삭제와 만료 정리는 CASCADE와 `trimRoom`이 지운다.

### 13.4 한계

- 초대키는 방에 하나라 서버는 요청한 사람이 정말 그 멤버인지 알 수 없다(§9.1). 그래서 총무에게 원문을 지금 계좌와 나란히 보여 주고, 예금주가 바뀌거나 요청이 두 건 이상이면 경고하며, 본인에게 확인하라고 안내한다.
- 취소는 요청한 기기에서만 된다. 저장소를 지웠거나 다른 기기로 들어왔으면 총무가 거절해야 한다.

## 14. 총무의 승인 요청 알림 (Web Push, 마이그레이션 0009)

참여자가 총무의 확인이 필요한 것을 올리면 총무가 알림을 켠 기기로 Web Push를 보낸다. VAPID 시크릿 세 개(`DEPLOY_0C.md` §5.7)가 모두 있을 때만 켜진다. 하나라도 없거나 모양이 틀리면 방 조회에 `push`가 없고, 화면은 설정을 숨기며, 발송하지 않는다. `CLIENT_VERSION`은 바꾸지 않았다. 앱 안의 대기 건수 안내는 알림과 상관없이 그대로다.

### 14.1 저장

- `push_subscriptions(subscription_id, room_id, endpoint, p256dh, auth, created_at, updated_at)`. `UNIQUE (room_id, endpoint)`라 한 기기는 방마다 한 줄이다. 한 기기가 여러 방의 총무면 방마다 따로 켠다.
- `subscription_id`는 켤 때마다 서버가 새로 만든다. 같은 기기가 다시 켜면 줄은 그대로이고 ID와 키가 바뀐다. 그래서 옛 구독의 만료 정리가 방금 켠 구독을 지우지 못한다.
- 방 삭제와 만료 정리는 CASCADE와 `trimRoom`이, **총무 링크 재발급**은 같은 batch에서 방의 구독을 모두 지운다. 초대 링크만 재발급하면 남는다.

### 14.2 API

- `GET /:roomId`의 `push: { enabled: true, public_key }`. 방장키이고 서버가 알림을 보낼 수 있을 때만 있다. 구독의 주소와 키는 어떤 API도 돌려주지 않는다.
- 켜기와 끄기는 `commitWrite`를 거치며 확정된 방에서도 된다. `audit_logs`에는 `push_subscription.upsert`, `push_subscription.delete`와 무작위 ID만 남는다.
- 켜기: 시크릿이 없거나, 모양은 맞아도 쓸 수 없는 키면(곡선 위의 점이 아니거나 공개키와 개인키가 한 쌍이 아님) 503 `PUSH_DISABLED`. 키는 직접 서명해 확인하고 결과를 기억한다. 방당 5대(`MAX_PUSH_SUBSCRIPTIONS`)를 넘으면 409 `PUSH_SUBSCRIPTION_LIMIT`이다. 오래된 기기를 몰래 밀어내면 그 기기의 화면은 켜진 것으로 보이는데 알림이 오지 않으므로, 바꾸지 않고 거부한다. 못 쓰게 된 구독은 다음 발송 때 410으로 정리된다.
- 끄기: 이미 지워진 구독이어도 200이다. 시크릿을 지운 뒤에도 끌 수 있다.
- **주소 검사**(400 `PUSH_ENDPOINT_INVALID`): 서버가 그 주소로 VAPID 서명을 붙인 요청을 보내므로 브라우저가 쓰는 푸시 서비스만 받는다(SSRF와 임의 서버로의 발송 방지). 허용 호스트는 `fcm.googleapis.com`, `jmt17.google.com`, `*.push.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`이다. `https`와 기본 포트여야 하고, 계정 정보·포트·`#`이 있는 주소와 정규화하면 달라지는 주소를 거부한다. 목록이 생기기 전에 저장된 다른 주소로는 발송하지 않고 `ENDPOINT_NOT_ALLOWED`만 로그에 남긴다. 발송할 때는 리디렉션을 따라가지 않는다. `p256dh`는 P-256 곡선 위의 점인지, `auth`는 16바이트인지 확인한다.

### 14.3 발송 (`src/worker/push.ts`)

| 언제 | 제목 | 본문 |
| --- | --- | --- |
| 초대키로 만든 지출이 `pending`으로 저장됨 | 지출 승인 요청 | 방에서 지출을 확인하고 승인해 주세요. |
| 초대키로 계좌 요청을 만듦 | 계좌 등록 요청 | 방에서 계좌를 확인하고 승인해 주세요. |
| 초대키로 `pending` 송금을 기록함 | 송금 확인 요청 | 방에서 송금 기록을 확인해 주세요. |

- iOS 의 홈 화면 앱은 알림에 `from DutchDay` 를 따로 붙이므로 제목에는 앱 이름을 넣지 않는다. 내용을 읽지 못하면 Service Worker 는 '확인 요청' · '방에서 요청을 확인해 주세요.' 를 띄운다.
- 내용은 `{ title, body, url: '/#/room/<방 ID>', tag: '<종류>:<방 ID>' }`뿐이다. 이름, 금액, 계좌, 방 이름, 키를 넣지 않는다. 내용은 암호화되므로 푸시 서비스는 방 ID도 볼 수 없다.
- `commitWrite`가 처음 커밋에 성공한 뒤에만 `ctx.waitUntil`로 보낸다. 재시도(`replayed: true`)와 거부된 쓰기에는 보내지 않는다. 응답은 발송을 기다리지 않는다.
- 지출이 승인 대기인지는 커밋 시점의 방 설정이 정하므로, 구독을 읽는 쿼리에서 저장된 `approval_status`를 확인한다.
- 의존성 없이 Web Crypto만 쓴다. VAPID(RFC 8292)는 ES256 JWT이며 한 번 보내는 동안 같은 푸시 서비스에는 같은 서명을 쓴다. 본문은 RFC 8291(`aes128gcm`)로 구독마다 새 키 쌍과 솔트로 암호화한다. 테스트가 RFC의 예제와 같은 바이트가 나오는지 확인한다.
- 404·410이면 그 구독 행을 지운다. 이 정리는 방의 내용이 아니므로 `commitWrite`를 거치지 않고 `revision`도 올리지 않는다. 다른 실패는 다시 보내지 않고 로그에 `{"event":"push_error","code":"HTTP_403"}`처럼 코드만 남긴다.
- CPU: 로컬 workerd에서 서로 다른 푸시 서비스의 구독 5개를 보내는 데(서명 5번, 암호화 5번) 약 1ms였다(2026-12-26). 무료 플랜의 상한은 요청당 10ms이고 동시 연결은 6개다. 시크릿을 등록한 뒤 Dashboard에서 다시 확인한다.

### 14.4 화면과 Service Worker

- Service Worker는 `generateSW`를 그대로 쓰고 `workbox.importScripts`로 `public/push-sw.js`만 더했다. `/sw.js` 주소, `prompt` 갱신, `SKIP_WAITING`, `/api/*` `NetworkOnly`, CSP는 그대로다. `injectManifest`로 바꿀 필요가 없었다.
- 같은 방의 같은 종류는 `tag`로 겹쳐 알림 하나만 보인다. 누르면 그 방을 보고 있는 탭을 앞으로 가져오고, 없으면 방 주소를 새로 연다. 키는 그 기기에 저장된 것을 쓴다.
- 브라우저의 구독은 방과 상관없이 하나뿐이라, 켠 방은 `dutchday:push:v1`에 총무 키와 구독 주소로 만든 해시로 적는다. 구독이 있고 허용돼 있고 이 값이 맞을 때만 켜진 것으로 보인다. 총무 링크를 재발급했거나 브라우저가 구독을 바꿨으면 꺼진 것으로 보이고 다시 켜면 된다.
- 끄거나, 방을 삭제하거나, 홈의 목록에서 지우면 그 방의 구독을 지운다. 켠 방이 더 없으면 브라우저의 구독도 끝낸다. '이 기기 데이터 지우기'는 브라우저의 구독을 끝내고, 서버의 행은 다음 발송 때 410으로 정리된다.
- 푸시를 지원하지 않는 브라우저(iOS의 일반 Safari, 인앱 브라우저)에는 스위치 대신 홈 화면에 추가하라고 안내한다.
- 최근 방 카드의 벨(지우기 왼쪽)은 총무인 방에만 있고, 누르면 모달 없이 그 방의 알림을 켜고 끈다. 서버가 알림을 보낼 수 없거나 총무 키가 맞지 않는 방에는 그리지 않는다. 오프라인이라 확인하지 못하면 이 기기에 켜 둔 방만 그린다.
- 홈 머리글에는 알림 버튼이 없고 계정 버튼만 있다. 차단됐거나 지원하지 않는 브라우저에서는 벨과 일괄 버튼이 해결 방법을 여는 시트('이 기기 알림 설정')를 연다.
- '새 방 기본 설정'의 '이 기기에서 알림 받기'는 앞으로 만드는 방에만 쓴다. 허용과 지원 여부가 브라우저마다 다르므로 계정과 맞추지 않고 `dutchday:push-new-rooms:v1`에만 적는다. 켤 때 아직 허용하지 않았으면 누른 즉시 묻고, 허용할 때만 적는다. 차단됐거나 지원하지 않으면 켜지 않고 토글 아래에 해결 방법을 보인다. 적은 값이 있어도 브라우저가 지금 허용한 상태가 아니면 꺼진 것으로 보이고, 새 방의 알림도 켜지 않는다. 다시 허용하면 켜진 상태로 돌아온다. 꺼도 이미 켠 방은 그대로다. 이 화면은 로그인해야 열리므로, 로그인하지 않은 사용자는 전처럼 벨과 일괄 버튼, 방 설정에서 켠다. 로그인이 끝나면(로그아웃, 계정 삭제, 세션 만료, 다른 기기에서 모두 로그아웃, 이 기기 데이터 지우기) 이 값도 지운다. 남겨 두면 끌 화면이 없는 채로 새 방의 알림이 계속 켜지기 때문이다. 앱을 닫은 사이 로그인이 끝났으면 다음에 열 때 지운다. 다시 로그인해도 저절로 켜지지 않는다. 이미 켠 방의 알림은 로그아웃해도 그대로다.
- 이 토글이 켜져 있으면 홈의 '방 만들기'와 빠른 정산의 '공유 방으로 저장', 방 설정의 '새 방으로 복사'가 방을 만든 뒤 그 방의 알림을 켠다(`push.ringNewRoom`). 방 조회로 공개키를 받아 구독을 보내는 것은 벨과 같고 새 API는 없다. 화면은 기다리지 않고 바로 방으로 들어간다. 다른 방을 켜거나 끄는 중이면 끝난 뒤에 한다. 켜지 못하면 안내만 하고, 서버에 VAPID 시크릿이 없으면 조용히 넘어간다.
- 총무인 방의 알림을 한꺼번에 켜고 끄는 것은 '최근 정산 방' 제목 줄의 '전체 켜기'·'전체 끄기'만 한다. 아직 허용하지 않았으면 켜면서 묻는다. 방은 하나씩 차례로 보내며, 연결이 없거나 429면 멈춘다. 확인하지 못한 방이 있으면 켜지 않고 알린다.
- 브라우저의 구독을 방들이 함께 쓰므로 홈에서는 한 번에 하나의 작업만 한다. 그동안 모든 벨과 일괄 버튼을 잠근다.
- 방마다 쓸 수 있는지는 `GET /:roomId`를 **총무 키만** 보내 확인한다(초대 키가 섞이면 틀린 총무 키로도 열린다). `push`가 없으면 서버가 알림을 보낼 수 없는 것이고, 401·403·404·410인 방은 뺀다. 새 API는 없다. 결과는 메모리에만 60초 두고, 같은 방의 동시 조회는 요청 하나로 합치며, 한 번에 3개 방까지만 묻는다. 그 방의 알림을 켜거나 끄면 바로 무효화하고, 총무 키가 바뀌면 옛 결과를 버린다.

### 14.5 한계

- 알림이 온다는 보장은 없다. 기기의 절전, 방해 금지, 푸시 서비스의 사정으로 늦거나 오지 않을 수 있다. 하루가 지나면 버려진다.
- 브라우저가 스스로 구독을 바꾸면(`pushsubscriptionchange`) Service Worker에는 총무 키가 없어 다시 등록하지 못한다. 설정에서 다시 켜야 한다.
- 초대 링크를 가진 사람이 요청을 많이 올리면 알림도 그만큼 간다(접속 대역당 분당 120회 안). 총무는 알림을 끄거나 초대 링크를 재발급한다.
