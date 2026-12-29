# D1 생성·연결·배포 절차 (Phase 0-C)

2026-12-26 기준 상태:

- **Preview**: D1 `dutchday-preview`를 만들고 `0001_init.sql`부터 `0010_write_ops_room_scope.sql`까지 적용한다(`Deploy Preview`가 빠진 것을 적용한 뒤 Worker를 올린다). Worker는 https://dutchday-preview.aroli77.workers.dev 에 배포돼 있다. OCR 시크릿 두 개를 등록하기 전에는 영수증 인식이, VAPID 시크릿 세 개를 등록하기 전에는 승인 요청 알림이 꺼져 있다(§5).
- **Production**: D1 `dutchday-production`을 만들어 연결했다. `main`에 병합되면 `ci-deploy.yml`의 `deploy` job이 빠진 마이그레이션을 적용한 뒤 Worker를 https://dutchday.aroli77.workers.dev 에 배포한다(§4). OCR 시크릿과 VAPID 시크릿(§5.7)은 따로 등록한다.

| 환경 | Worker | D1 | database_id | Cron |
| --- | --- | --- | --- | --- |
| 최상위(로컬 전용) | `dutchday-local` | `dutchday-local` | `…000000000000` (바꾸지 않음) | 없음 |
| `preview` | `dutchday-preview` | `dutchday-preview` | `950aa836-…` (실제 값) | 없음 |
| `production` | `dutchday` | `dutchday-production` | `ec3aef00-…` (실제 값) | 매일 19:10 UTC |

`python3 scripts/check_infra.py --deploy`는 어느 환경이든 플레이스홀더가 남아 있으면 실패한다. `deploy` job, `Deploy Preview (manual)`, `Deploy Admin (manual)`이 배포 직전에 실행한다.

## 0. 기본 배포 순서 (모든 기능·수정 PR)

1. 작업 브랜치에서 로컬 검증을 통과한 뒤 PR을 만들고, PR의 CI와 `E2E (manual)`을 통과시킨다. E2E가 실패하면 실패한 테스트의 trace와 스크린샷이 그 실행의 artifact(`e2e-failures-…`)로 7일 동안 남는다.
2. **모든 기능·수정 PR은 `main` 병합 전에 반드시 작업 브랜치로 Preview(https://dutchday-preview.aroli77.workers.dev)에 먼저 배포해 검증한다.** `Deploy Preview (manual)`을 작업 브랜치에서 실행한다(§3).
3. **사용자의 Preview 확인 및 명시적 승인 전에는 `main` 병합(Production 자동 배포)을 실행하지 않는다.** 병합은 곧 Production 배포다(§4).

## 1. 로컬 확인

```
npm ci
npx wrangler d1 migrations apply DB --local
npm run build
npx wrangler dev
npm run deploy:dry-run
```

## 2. D1 만들기 (최초 1회, 사용자 승인 후)

Preview와 Production 모두 만들었다. 새로 만들 때는 다음과 같다.

```
npx wrangler login
npx wrangler d1 create <DB 이름>
```

명령이 출력한 `database_id`를 `wrangler.toml`의 해당 환경 `d1_databases`에 넣는다. 환경끼리 달라야 하며 같으면 CI가 실패한다. `database_id`는 시크릿이 아니므로 커밋해도 된다.

`ratelimits`의 `namespace_id`(8101~8103, 8201~8203)는 계정 안에서 겹치지 않는 임의의 정수다. 계정에서 이미 쓰는 번호라면 바꾼다.

## 3. Preview 배포와 확인

GitHub Actions의 `Deploy Preview (manual)`(`deploy-preview.yml`)을 **작업 브랜치**에서 실행한다(Run workflow → Use workflow from에서 브랜치 선택). Preview는 하나뿐이라 마지막에 배포한 브랜치의 화면이 보인다. 마이그레이션 적용 → Worker 배포 순서이며 새 마이그레이션이 없으면 그냥 지나간다. 직접 할 때는 다음과 같다.

```
python3 scripts/check_infra.py --deploy
npm ci && npm run build
npx wrangler d1 migrations apply DB --env preview --remote
npx wrangler deploy --env preview
```

확인할 것:

- `/api/admin/stats`와 `/없는-경로`가 JSON 404
- `X-Client-Version` 헤더 없이 `/api/rooms/...`를 부르면 426
- 방 생성 → 조회 → 잠금 → 해제 → 삭제
- 확정 → 송금 신고 → 받음 확인 → 새로고침 뒤 전체 잔액이 0원
- 같은 요청을 분당 한도보다 많이 보내면 429
- 방 설정에서 승인을 켜고 초대키로 지출 추가 → `approval_status`가 `pending`, 총 지출 그대로, 확정은 409 `PENDING_EXPENSES_EXIST` → 방장키로 승인하면 반영
- `POST /api/ocr/verify`: 키가 없으면 503 `OCR_DISABLED`, 틀린 코드는 200 `{ ok: false }`, 분당 5회를 넘으면 429
- 승인을 켠 방에서 초대키로 승인된 지출이나 남의 지출을 `DELETE`·`PATCH`하면 403 `EXPENSE_NOT_EDITABLE`
- `/`와 `/sw.js`의 응답에 `Content-Security-Policy`, `X-Frame-Options: DENY`가 있고 화면이 정상으로 뜸(`public/_headers`)
- 새 계정 → 다른 세션에서 로그인 → 방 목록·계좌·참여자 조회 → 복구 코드로 비밀번호 재설정 → 옛 세션 401 → 계정 삭제. 로그인 요청의 CPU 시간이 10ms 안인지 Dashboard에서 본다(§3.1)
- Dashboard에서 Preview Worker에 Cron이 없음
- 분할 결제한 지출을 추가 → 방 조회의 `payers`와 전체 잔액 확인 → 한 명 결제로 고치면 `payers`가 사라짐
- 초대키로 계좌 요청 → 방 조회에 끝 4자리만, 다른 기기의 조회에는 없음 → 초대키로 `GET /account-requests`는 403 → 방장키로 승인하면 `members[].bank`가 바뀌고 요청이 사라짐
- VAPID 시크릿이 없으면 방장키의 방 조회에 `push`가 없고 `POST /push-subscriptions`는 503 `PUSH_DISABLED`. 등록한 뒤의 확인은 §5.7
- 휴대폰 브라우저: 메인 화면 맨 아래 '홈 화면에 앱처럼 추가하기'가 보이고, 추가한 앱으로 열면 사라짐. 강제 다크모드에서 로고 글자가 읽힘

### 3.1 마이그레이션 0003~0010과 로그인

- 0003은 컬럼만 더한다. 기존 방은 승인 꺼짐, 기존 지출은 `approved`다. 0004는 새 테이블만 만든다. 0005는 `users`에 복구 코드 컬럼, `expenses`에 `author_key_hash`를 더하고 `user_people`을 만든다. 0006(`ocr_calls`), 0007(`expense_payers`), 0008(`member_account_requests`), 0009(`push_subscriptions`)는 새 테이블만 만든다. 0010은 `write_ops`를 새로 만들어 옮긴다(고유 제약을 방 안으로 좁힘). 모두 옛 Worker와 함께 있어도 문제가 없다. 0007 뒤에 Worker를 0006 이전으로 되돌리면 분할 결제한 지출이 대표 결제자가 전액 낸 것으로 계산되므로 되돌리지 않는다. 0008 뒤에 Worker를 되돌리면 기다리던 계좌 요청이 보이지 않을 뿐이고, 그동안 재발급한 방의 요청은 남아 있으므로 다시 올린 뒤 총무가 거절한다. 0009 뒤에 되돌리면 알림이 가지 않을 뿐이지만, 그동안 총무 링크를 재발급한 방의 구독은 지워지지 않으므로 다시 올린 뒤 그 방의 구독을 지운다. 0010 뒤에 되돌려도 쓰기는 되고 다른 방의 ID 선점도 계속 막히지만, 같은 방 안의 종류 구분은 사라진다.
- 0010은 `write_ops`의 모든 행을 다시 쓰고 `audit_logs`를 한 번 읽는다. 적용하기 전에 `SELECT COUNT(*) FROM write_ops`를 보고, 행 수의 약 4배(색인 포함)가 D1의 하루 쓰기 한도(무료 플랜 10만 행)에 들어가는지 확인한다. 옮기는 동안 들어온 쓰기는 잠시 기다린다.
- 확인: `npx wrangler d1 migrations list DB --env preview --remote`에 남은 것이 없어야 한다.
- 로그인에는 시크릿이나 `wrangler.toml` 설정이 필요 없다. 비밀번호 해싱은 `src/worker/vault.ts`의 `PASSWORD_ITERATIONS`(15,000회)이며 무료 플랜의 CPU 10ms에 여유를 둔 값이다. 계정마다 횟수를 저장하므로 25,000회로 만든 기존 계정은 그대로 로그인된다.
- CPU 실측(2026-12-23). PBKDF2 한 번: 개발 컨테이너의 Node에서 15,000회 2.6ms, 25,000회 4.1ms, 600,000회 93ms. Preview Worker 전체 요청(25,000회일 때, 시간별 361건): P50 2.2~4.9ms, P90 3.9~9.0ms, P99 7.8~11.7ms. 로그인이 섞인 시간의 P99가 10ms를 넘어 15,000회로 낮췄다. 배포 뒤 Dashboard의 CPU Time에서 다시 확인한다.
- 비밀번호를 잊으면 복구 코드로만 다시 정할 수 있다. 0005 이전에 만든 계정은 복구 코드가 없으며, 로그인하면 계정 시트가 만들라고 알린다. 운영자는 비밀번호, 복구 코드, 동기화한 방 키를 되돌려 줄 수 없다.

### 3.2 알고 있는 한계

- **H-3 비밀번호 해시(무료 플랜)**: 15,000회는 DB가 유출됐을 때 약한 비밀번호를 지키기에 부족하다. 흔한 비밀번호 차단, 아이디와 같은 비밀번호 차단, 시도 상한으로 온라인 공격만 막는다. 유료 플랜(CPU 30초)으로 바꾸면 `PASSWORD_ITERATIONS`를 100,000회로 올린다. OWASP 권고는 600,000회지만 Workers 런타임에는 횟수 상한이 있어 넘으면 `Pbkdf2 failed: iteration counts above …` 오류로 가입과 로그인이 실패한다. 운영 환경의 상한은 100,000회로 알려져 있으나 직접 확인하지 않았고, 로컬 `wrangler dev`는 600,000회도 통과하므로 로컬 결과를 믿지 말고 Preview에서 가입과 로그인을 먼저 확인한다. 새로 가입하거나 비밀번호를 재설정한 계정부터 적용되고 기존 계정도 계속 로그인된다.
- **M-5 초대키 참여자의 신원**: 참여자는 초대키 하나를 함께 쓰므로 서버는 누가 누구인지 모른다. 이름 고르기, 내 줄만 송금하기, 내 개인 메시지만 만들기, 내 계좌만 요청하기는 잘못 누르지 않게 하는 화면의 규칙이다. 초대 링크를 가진 사람은 API로 다른 사람의 이름을 써서 송금 신고, 계좌 요청이나 (승인을 켜지 않은 방의) 지출 수정을 할 수 있다. 믿을 수 없는 사람이 섞인 방에서는 '참여자 지출 총무 승인'을 켜고, 송금은 총무가 받음을 확인한 것만 반영한다. 계좌는 총무가 원문을 보고 승인해야 바뀐다. 링크가 새면 재발급한다. 참여자마다 신원을 두는 것은 `docs/ROADMAP.md`의 2단계에서 다룬다.

## 4. Production 배포

Preview 확인과 사용자의 명시적 승인(§0)이 끝난 PR만 병합한다. `main`에 병합(push)되면 `CI & Deploy (Cloudflare Worker)`의 `verify`가 통과한 뒤 `deploy` job이 자동으로 배포한다. 직접 할 때는 다음과 같다.

```
python3 scripts/check_infra.py --deploy
npm ci && npm run build
npx wrangler d1 migrations apply DB --env production --remote
npx wrangler deploy --env production
```

- 순서는 항상 마이그레이션 → Worker다.
- 새 DB에는 0001부터 0010까지 한 번에 적용된다. 0002는 지출 테이블을, 0010은 쓰기 기록(`write_ops`)을 새로 만들어 옮긴다. 이미 데이터가 있는 DB에 적용하기 직전에 `npx wrangler d1 export DB --env production --remote --output <저장소 밖 경로>`로 백업한다. 백업에는 계좌번호가 평문으로 들어 있으므로 저장소에 넣지 않고 확인이 끝나면 지운다.
- `MIN_CLIENT_VERSION`을 올린 Worker를 배포하면 옛 화면은 426을 받고 스스로 새로고침한다. 지금 값은 6이다(복수 결제자).
- `--env` 없이 배포하지 않는다. 최상위 설정은 로컬 전용이다.
- 보안 헤더는 `public/_headers`가 `dist/`로 복사돼 붙는다. 외부 주소의 스크립트·글꼴·이미지를 쓰게 되면 CSP도 함께 고친다.
- 정적 자산 폴더는 빌드 결과인 `dist/`다.
- 화면을 고치며 볼 때는 `npx wrangler dev`를 띄운 채 `npm run dev`를 쓴다(`/api`는 8787로 넘긴다).
- 자동 배포는 저장소 Secrets의 `CLOUDFLARE_API_TOKEN`(Workers 편집 + D1 편집 권한)과 `CLOUDFLARE_ACCOUNT_ID`를 쓴다.

## 5. 영수증 OCR과 말로 적기 설정 (선택)

| 이름 | 종류 | 없을 때 |
| --- | --- | --- |
| `GEMINI_API_KEY` | 시크릿 | 영수증 인식과 말로 적기가 꺼진다. 내 API 키를 등록한 사람만 쓴다(§5.6) |
| `OCR_ACCESS_CODE` | 시크릿 | 방에 들어온 누구나, 빠른 정산에서는 방 없이 누구나 둘 다 쓴다 |
| `GEMINI_MODELS` | 변수 | `GEMINI_MODEL`, 그것도 없으면 코드의 기본 체인 |
| `GEMINI_LIVE_MODEL` | 변수 | 말로 적기의 모델. `gemini-4-live` |

### 5.1 API 키

`GEMINI_API_KEY`가 없어도 배포와 모든 기능이 동작한다. 영수증 촬영과 '말로 적기' 버튼만 보이지 않고 `receipt-ocr`, `/api/ocr/scan`, `/api/voice/token` API는 503 `OCR_DISABLED`를 돌려준다.

1. Google AI Studio(https://aistudio.google.com)에서 API 키를 만든다. 결제를 연결하지 않으면 무료 티어다.
2. 환경마다 Worker 시크릿으로 등록한다. 값은 명령이 물어볼 때 붙여넣는다. `wrangler.toml`, 코드, 문서에 넣지 않는다.

```
npx wrangler secret put GEMINI_API_KEY --env preview
npx wrangler secret put GEMINI_API_KEY --env production
```

- 로컬에서 시험할 때는 저장소 루트의 `.dev.vars`(Git 제외)에 `GEMINI_API_KEY=...` 한 줄을 적는다.
- 끄려면 `npx wrangler secret delete GEMINI_API_KEY --env production`.

### 5.2 사용 코드 (`OCR_ACCESS_CODE`)

값이 있으면 코드를 아는 사람만 인식을 쓸 수 있다. 화면은 첫 촬영 전에 한 번 묻고, `POST /api/ocr/verify`로 확인된 코드만 그 기기에 저장한다.

```
npx wrangler secret put OCR_ACCESS_CODE --env preview
npx wrangler secret put OCR_ACCESS_CODE --env production
```

- Preview에서 시험하려면 `GEMINI_API_KEY`와 `OCR_ACCESS_CODE`를 모두 `--env preview`로 등록한다. 시크릿은 배포와 별개라 다시 배포하지 않아도 바로 쓰이고, 다음 배포 때 지워지지 않는다. Production과 다른 키와 코드를 쓴다.
- **짐작하기 어려운 12자 이상**으로 정한다. `/api/ocr/verify`는 접속 대역(IPv6는 /64)당 분당 5회까지지만 대역을 바꿔 가며 맞혀 볼 수 있다. 이 제한은 Cloudflare 데이터센터마다 따로 센다.
- 앞뒤 공백은 무시하고 대소문자는 구분한다.
- 코드를 바꾸면 옛 코드를 저장한 기기는 다음 인식에서 `OCR_CODE_INVALID`를 받고 다시 묻는다. 모두에게 열려면 `npx wrangler secret delete OCR_ACCESS_CODE --env <환경>`.

확인하는 방법(방 링크의 ID와 초대키를 넣는다):

```
BASE=https://dutchday-preview.aroli77.workers.dev/api/rooms/<방 ID>
curl -s "$BASE" -H 'X-Client-Version: 6' -H 'X-Invite-Key: <초대키>' | grep -o '"ocr_[a-z_]*":[a-z]*'
curl -s -X POST "$BASE/receipt-ocr" -H 'X-Client-Version: 6' -H 'X-Invite-Key: <초대키>' \
  -H 'X-OCR-Passcode: wrong' -H 'Content-Type: image/jpeg' --data-binary @receipt.jpg
```

- 첫 명령은 `"ocr_enabled":true`와 `"ocr_requires_code":true`, 둘째는 403 `OCR_CODE_INVALID`다. 맞는 코드를 넣으면 `draft`가 온다. 한글이나 `%`가 든 코드는 퍼센트 인코딩해서 보낸다.
- 화면: "영수증 촬영"이나 "사진 선택" → 틀린 코드 → 시트가 열린 채 오류 → 맞는 코드 → 사진 고르기 → 인식 → 새로고침 뒤에는 묻지 않음.

### 5.3 모델과 폴백 (`GEMINI_MODELS`)

- 기본 체인은 `gemini-3.5-flash-lite` → `gemini-3.8-flash` → `gemini-3.6-flash`다. 2026-12-23에 [모델 목록](https://aistudio.google.com/docs/models)과 [지원 종료 일정](https://aistudio.google.com/docs/deprecations)에서 확인했다. 예전 기본값 `gemini-2.5-flash`는 지원이 끝나 2026-12-01부터 `gemini-3.5-flash-lite`로 넘어간다. 배포 전에 다시 확인한다.
- 400·401은 바로 멈춘다. 403·404와 하루·무료 등급 한도 429는 바로 다음 모델로 간다. 503·5xx·일시적 429·연결 실패는 1.2초 뒤 한 번만 다시 부르고 다음 모델로 간다.
- 한 모델에 12초, 모두 25초까지 쓴다. 한 모델이 12초를 다 쓰도록 답이 없으면 다시 부르지 않고 다음 모델로 간다. 그래서 체인은 2~3개가 알맞다.
- `GEMINI_MODELS`가 `GEMINI_MODEL`보다 먼저다. 환경의 vars에 적고 다시 배포한다. 대시보드에서 넣은 변수는 다음 `wrangler deploy` 때 지워진다.

```
[env.preview.vars]
GEMINI_MODELS = "모델1,모델2"
```

- 폴백 확인: Preview에 `GEMINI_MODELS = "no-such-model,<유효한 모델>"`을 배포하고 인식하면 성공하면서 `npx wrangler tail --env preview`에 `HTTP_404`가 한 줄 남는다.

### 5.4 개인정보와 배포 뒤 확인

**개인정보**: 서버는 사진을 저장하지 않지만 사진은 Google로 전송된다. [Gemini API 추가 약관](https://ai.google.dev/gemini-api/terms)에 따르면 무료 티어의 입력과 결과는 제품 개선에 쓰이고 사람이 검토할 수 있으며, 민감한 정보나 개인정보를 보내지 말라고 안내한다. 영수증에는 카드번호 일부·이름·전화번호가 있을 수 있다. 실사용자에게 열기 전에 개인정보 안내에 적거나 결제를 연결한 유료 티어를 쓴다.

배포 뒤 확인할 것:

- 방 조회 응답의 `ocr_enabled`가 `true`이고 지출 추가 화면에 "영수증 촬영"이 보인다.
- 갤러리에서 영수증 여러 장(최대 5장)을 골라 한 번에 확인하고 등록한다.
- 영수증 2~3장을 나란히 찍은 사진 한 장이 영수증마다 나뉘고, 금액이 합쳐지지 않는지 원본 사진과 견줘 확인한다.
- 카드·은행 앱의 결제내역 캡처 한 장이 행마다 나뉘고, 합계·잔액·취소 행이 빠지는지 확인한다. 통장 거래내역은 `-` 출금만 양수로 들어오고 `+` 입금은 빠져야 한다. 시각이 보이는 목록은 오래된 결제가 위로 와야 한다.
- 실제 영수증을 찍어 금액이 채워지고, 촬영한 사진이 휴대폰 갤러리에 남지 않는지 iOS·Android에서 확인한다.
- 실패하면 `npx wrangler tail --env production`의 `ocr_error` 코드를 본다. 한 번의 인식에서 시도한 모델마다 한 줄씩 남는다. `HTTP_400`·`HTTP_403`은 키 또는 지원 지역 문제(Worker가 Gemini 미지원 지역의 데이터센터에서 실행될 수 있다), `HTTP_404`는 모델 이름, `HTTP_429`는 Google의 한도다.
- Worker 로그의 CPU 시간 초과(`Error 1102`)가 없는지 본다. 무료 플랜의 상한은 요청당 10ms다.

### 5.5 말로 적기 (`GEMINI_LIVE_MODEL`)

새 시크릿과 마이그레이션이 없다. `GEMINI_API_KEY`가 있으면 켜지고 `OCR_ACCESS_CODE`를 함께 쓴다. 영수증 인식에서 저장한 코드는 다시 묻지 않는다. 설계는 `BACKEND_0C.md` §10.4.

- 기본 모델은 `gemini-4-live`(GA)다. 2026-12-24 공식 문서의 무료 등급 한도는 분당 65,000토큰이고 분당·하루 요청 수(RPM·RPD)는 정해져 있지 않다("Not set"). 실제 한도는 AI Studio에서 프로젝트별로 본다. Google은 새 기능에 `gemini-live-1`을 권한다. `GEMINI_LIVE_MODEL`로 바꾸며, 대신 쓰는 모델은 Live API의 `BidiGenerateContent`와 함수 호출을 지원해야 한다.
- 개인정보: 서버와 화면은 음성을 저장하지 않지만 Google로 전송된다. §5.4의 무료 등급 약관(제품 개선에 쓰이고 사람이 검토할 수 있음)이 음성에도 적용된다. 화면의 "저장되지 않아요"는 DutchDay가 저장하지 않는다는 뜻이므로 실사용자에게 열기 전에 유료 등급을 쓰거나 안내를 보탠다.

토큰 발급 확인. 둘째는 맞는 코드일 때 `token`, `model`, `expiresAt`이 온다. 토큰은 남에게 보이지 않는다.

```
BASE=https://dutchday-preview.aroli77.workers.dev
curl -s "$BASE/api/ocr/status" -H 'X-Client-Version: 6'
curl -s -X POST "$BASE/api/voice/token" -H 'X-Client-Version: 6' -H 'Content-Type: application/json' \
  -H 'X-OCR-Passcode: <사용 코드>' -d '{"members":["지영","민수"]}'
```

배포 뒤 실기기(iOS Safari, Android Chrome)에서 확인할 것:

- 마이크 허용 → "1차 삼겹살 8만 4천 원, 내가 냈고 민수 빼고 균등" → 금액·내용·차수·결제자·빠진 사람이 채워지고 소리가 나지 않는다.
- "1차 고기 12만 원 철수, 2차 카페 2만 4천 원 영희" → '지출 여러 건 확인' 시트에 2건이 나온다. 한 건만 말하면 시트 없이 폼에 채워진다.
- 끝내기나 취소를 누르면 휴대폰의 마이크 표시가 꺼진다.
- 실패하면 `npx wrangler tail`의 `ocr_error` 코드를 본다. `VOICE_HTTP_400`은 묶은 설정이나 모델 이름, `VOICE_HTTP_403`은 키 문제다. 토큰은 받았는데 화면이 "연결하지 못했어요"라면 브라우저 개발자 도구에서 WebSocket의 닫힘 코드를 본다.

### 5.6 내 Gemini API 키

시크릿, 마이그레이션, `wrangler.toml` 설정이 필요 없다. **로그인 전용이다.** 로그인한 사용자가 '영수증 · 음성 입력 설정'에 자기 키를 등록하면 `GEMINI_API_KEY`와 `OCR_ACCESS_CODE`가 없어도 영수증 인식과 말로 적기를 쓴다. 키가 없는 사람의 흐름은 §5.1~5.5 그대로다. 설계는 `BACKEND_0C.md` §10.5.

- 운영자의 키, 사용 코드, 호출 상한을 쓰지 않는다. 모델 설정(`GEMINI_MODELS`, `GEMINI_LIVE_MODEL`)은 함께 쓴다.
- 남용은 `API_RATE_LIMITER`(접속 대역당 분당 120회)만 막는다.
- 사용 코드 시트는 서버에 `GEMINI_API_KEY`와 `OCR_ACCESS_CODE`가 모두 있을 때만 뜬다. 그 밖의 서버에서 키를 처음 등록하려면 로그인해 '내 설정'에서 연다. 사용 코드 시트에서 로그인하지 않은 사람이 버튼을 누르면 로그인 시트가 먼저 뜬다.
- 비로그인 화면은 키를 저장하거나 보내지 않는다. 서버는 헤더가 있으면 로그인 여부를 보지 않고 그 키로 부른다(부른 사람 자신의 키와 한도다).
- 확인: 틀린 키로 부르면 403 `GEMINI_KEY_INVALID`가 온다.

```
curl -s -X POST https://dutchday-preview.aroli77.workers.dev/api/voice/token -H 'X-Client-Version: 6' \
  -H 'Content-Type: application/json' -H 'X-Gemini-Api-Key: <틀린 키>' -d '{"members":["지영"]}'
```

### 5.7 승인 요청 알림 (VAPID 시크릿)

총무에게 Web Push로 알린다. 설계는 `BACKEND_0C.md` §14. 세 값이 모두 있어야 켜지고, 하나라도 없으면 설정 화면의 '승인 요청 알림'이 보이지 않을 뿐 나머지는 그대로 동작한다.

| 이름 | 값 |
| --- | --- |
| `VAPID_PUBLIC_KEY` | P-256 공개키 65바이트의 base64url(87자, `BA`~`BP`로 시작). 총무의 화면에 보내므로 비밀은 아니다 |
| `VAPID_PRIVATE_KEY` | 개인키 32바이트의 base64url(43자). 비밀 |
| `VAPID_SUBJECT` | 푸시 서비스가 문제를 알릴 연락처. **공개 도메인의 `https://` 주소를 쓴다**(예: Production은 `https://dutchday.aroli77.workers.dev`, Preview는 `https://dutchday-preview.aroli77.workers.dev`) |

`VAPID_SUBJECT`는 알림을 보낼 때마다 서명한 토큰에 담겨 푸시 서비스(Google, Mozilla, Apple, Microsoft)로 간다. 암호화되지 않으므로 받는 쪽이 읽을 수 있다. 그래서 개인 이메일(`mailto:`)은 넣지 않는다. 형식은 `mailto:`도 받지만, 꼭 써야 하면 이 용도로만 쓰는 공용 주소로 한다. 이미 개인 이메일로 등록했으면 `npx wrangler secret put VAPID_SUBJECT --env <환경>`으로 바꾼다. 이 값만 바꾸면 켜 둔 기기는 그대로다.

1. 키 한 쌍을 만든다. 설치할 것이 없고 화면에만 나온다. 환경마다 따로 만들고 저장소에 넣지 않는다.

```
node -e '
const { privateKey } = require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" });
const { x, y, d } = privateKey.export({ format: "jwk" });
const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
console.log("VAPID_PUBLIC_KEY :", point.toString("base64url"));
console.log("VAPID_PRIVATE_KEY:", d);
'
```

2. Worker 시크릿으로 등록한다. 값은 명령이 물어볼 때 붙여넣는다. 공개키와 개인키는 같은 쌍이어야 한다. 다시 배포하지 않아도 바로 쓰인다.

```
npx wrangler secret put VAPID_PUBLIC_KEY --env preview
npx wrangler secret put VAPID_PRIVATE_KEY --env preview
npx wrangler secret put VAPID_SUBJECT --env preview
```

Production은 Worker를 배포한 뒤(§4) 새로 만든 키로 `--env production`에 등록한다. Dashboard에서는 Workers & Pages → 해당 Worker → **Settings** → **Variables and Secrets** → **Add** → 종류 **Secret**. Text로 하면 다음 배포 때 지워진다.

- 확인: 방장키로 방을 조회하면 `push`가 있고 초대키로 조회하면 없다. `curl -s https://dutchday-preview.aroli77.workers.dev/api/rooms/<방 ID> -H 'X-Client-Version: 6' -H 'X-Host-Key: <방장키>' | grep -o '"push":{[^}]*}'`
- 실기기: 총무 폰의 방 설정에서 '이 기기로 알림 받기'를 켜고 앱을 닫는다 → 다른 폰에서 초대 링크로 승인 대기 지출, 계좌 요청, 송금 기록을 하나씩 올린다 → 이름과 금액이 없는 알림이 오고, 누르면 그 방이 열린다. iPhone은 iOS 16.4 이상에서 홈 화면에 추가한 앱으로만 된다.
- 알림이 오지 않으면 `npx wrangler tail --env preview`의 `push_error` 코드를 본다. `HTTP_401`·`HTTP_403`은 공개키와 개인키가 한 쌍이 아니거나 구독한 뒤 키를 바꾼 것, `HTTP_400`은 대개 `VAPID_SUBJECT`의 모양이다. `ENDPOINT_NOT_ALLOWED`는 허용 목록에 없는 옛 구독을 건너뛴 것이다. 404와 410은 오류가 아니라 끝난 구독이며 자동으로 지워진다.
- 알림을 켤 때 503 `PUSH_DISABLED`가 나오고 로그에 `DataError`가 있으면 **VAPID 키를 읽을 수 없는 것**이다. 글자 수는 맞지만 (1) 공개키와 개인키가 서로 다른 쌍이거나(환경을 섞어 붙여 넣음), (2) 복사하다 글자가 바뀌어 P-256 곡선 위의 점이 아닌 경우다. 1번 명령으로 새 쌍을 만들어 두 값을 함께 다시 등록한다. 길이나 첫 글자(`BA`~`BP`)부터 틀리면 로그 없이 `push`가 사라지고 설정이 보이지 않는다.
- 키를 바꾸면 켜 둔 모든 기기가 꺼진 것으로 보이고 총무가 다시 켜야 한다. 유출된 것이 아니면 바꾸지 않는다.
- 끄려면 `npx wrangler secret delete VAPID_PRIVATE_KEY --env <환경>`. 저장된 구독은 남아 있다가 방과 함께 지워진다.
- 로컬에서 시험할 때는 `.dev.vars`(Git 제외)에 세 줄을 적는다.

## 6. 운영 조회

```
npx wrangler d1 execute DB --env production --remote --file scripts/admin-stats.sql
```

- 같은 집계와 계정·방 목록을 관리자 화면에서도 본다(§7). 이 SQL은 집계 숫자만 낸다. `oldest_waiting_hours`가 48을 넘거나 `last_error_code`가 있으면 Cron 이상으로 본다.
- 계좌번호는 DB에 평문으로 저장된다. 개인정보 안내에 "운영자도 볼 수 없음"이라고 쓰지 않는다.
- 삭제한 방도 D1 Time Travel 보관 기간(무료 플랜 7일) 안에는 복구할 수 있다. 개인정보 안내에 함께 적는다.

## 7. 관리자 화면 (`dutchday-admin`)

`admin/`은 메인 앱과 분리된 읽기 전용 Worker다. Production D1을 `SELECT`로만 읽고, Cron과 Preview 환경이 없다. 주소는 https://dutchday-admin.aroli77.workers.dev 다. 아래 설정을 마치기 전에는 모든 요청이 403이다.

### 7.1 배포

1. `main`에 병합한 뒤 GitHub Actions에서 `Deploy Admin (manual)`을 `main`으로 실행한다. 다른 브랜치로 실행하면 job을 건너뛴다. 메인 앱 배포와 별개이며 `main`에 병합해도 자동으로 배포되지 않는다.
2. 배포 직후 주소를 열어 403 "접근 권한이 없습니다."가 나오는지 본다(시크릿이 아직 없으므로 정상이다).

마이그레이션은 메인 앱의 배포만 적용한다. 관리자 화면이 새 컬럼을 읽게 되면 메인 앱을 먼저 배포한다.

### 7.2 Cloudflare Access 켜기

대시보드의 메뉴 이름은 바뀔 수 있다. 2026-12-24에 Cloudflare 문서의 검색 결과로 확인했고 화면에서 직접 확인하지는 않았다.

1. Cloudflare 대시보드 → **Workers & Pages** → `dutchday-admin` → **Access** 탭 → **Protect this Worker behind Access**. 탭이 없으면 **Domains** 탭(예전 화면은 Settings → Domains & Routes)의 `workers.dev` 줄에서 **Enable Cloudflare Access**를 누른다.
2. 보호 범위는 Preview만이 아니라 **모든 트래픽**으로 한다.
3. 정책은 Allow, Include → **Emails**에 관리자 이메일만 넣는다. 도메인 전체나 Everyone을 허용하지 않는다.
4. 시크릿 창에서 주소를 열어 Access 로그인 화면이 먼저 뜨는지 확인한다.

### 7.3 시크릿 등록

`dutchday-admin` → **Settings** → **Variables and Secrets** → **Add** → 종류 **Secret**으로 넣고 **Deploy**를 누른다. 종류를 Text로 하면 다음 배포 때 지워진다. 값은 코드와 문서에 적지 않는다.

| 이름 | 필수 | 값 |
| --- | --- | --- |
| `ADMIN_ALLOWED_EMAIL` | 필수 | 허용할 이메일. 여러 개는 쉼표로 구분한다. 대소문자는 가리지 않는다. 비어 있으면 모두 403 |
| `CF_ACCESS_AUD` | 권장 | Access 애플리케이션의 AUD 태그. 있으면 다른 애플리케이션의 로그인을 거부한다 |
| `CF_ACCESS_TEAM_DOMAIN` | 선택 | `<팀 이름>.cloudflareaccess.com`. `CF_ACCESS_AUD`와 함께 있으면 `Cf-Access-Jwt-Assertion`의 서명도 확인한다 |

- Worker는 Access가 인증한 요청에만 생기는 `ctx.access`에서 이메일을 읽는다. 없으면 위의 두 값으로 JWT를 검증한다. `Cf-Access-Authenticated-User-Email` 헤더는 누구나 보낼 수 있어 읽지 않는다.
- Access에 로그인했는데도 403이면 `ADMIN_ALLOWED_EMAIL`의 오타, `CF_ACCESS_AUD`가 지금 애플리케이션의 값인지, `CF_ACCESS_TEAM_DOMAIN`과 `CF_ACCESS_AUD`를 둘 다 넣었는지 차례로 본다.
- Access를 끄면 허용 이메일이 등록돼 있어도 403이다.

### 7.4 확인과 주의

- 확인: 허용 이메일로 로그인하면 세 탭이 보이고, 정책에 임시로 넣은 다른 이메일은 403이다. `curl -s -o /dev/null -w '%{http_code}' https://dutchday-admin.aroli77.workers.dev -H 'Cf-Access-Authenticated-User-Email: <허용 이메일>'`이 200이면 안 된다.
- 방 제목, 참여자 닉네임, 로그인 아이디가 보인다. 화면을 캡처해 나누지 않고, 개인정보 안내에 운영자가 볼 수 있음을 적는다. 계좌, 카카오페이 링크, 키와 해시, 계정에 암호화해 둔 값은 조회하지 않는다.
- 검색과 집계는 표 전체를 읽는다. 데이터가 많아지면 D1의 하루 읽기 행 한도(무료 플랜 500만 행)를 Dashboard에서 본다.
- 로컬: `npx wrangler dev -c admin/wrangler.toml`은 Access가 없어 403만 나온다. 동작은 `admin/src/__tests__/`로 확인한다.
- Phase 0-A의 `dutchday-spike` Worker가 남아 있으면 Workers & Pages → `dutchday-spike` → Settings → Delete로 지운다.
