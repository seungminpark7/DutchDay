# D1 생성·연결·배포 절차 (Phase 0-C)

지금 `wrangler.toml`의 `database_id`는 형식만 맞는 플레이스홀더다. 실제 D1은 만들지 않았고 배포도 하지 않았다.

| 환경 | Worker | D1 | database_id | Cron |
| --- | --- | --- | --- | --- |
| 최상위(로컬 전용) | `dutchday-local` | `dutchday-local` | `…000000000000` (바꾸지 않음) | 없음 |
| `preview` | `dutchday-preview` | `dutchday-preview` | `…000000000001` → 교체 | 없음 |
| `production` | `dutchday` | `dutchday-production` | `…000000000002` → 교체 | 매일 19:10 UTC |

`python3 scripts/check_infra.py --deploy`는 플레이스홀더가 남아 있으면 실패한다. 배포 직전에 반드시 실행한다.

## 1. 로컬 확인

```
npm ci
npx wrangler d1 migrations apply DB --local
npm run build
npx wrangler dev
npm run deploy:dry-run
```

## 2. D1 만들기 (최초 1회, 사용자 승인 후)

```
npx wrangler login
npx wrangler d1 create dutchday-preview
npx wrangler d1 create dutchday-production
```

명령이 출력한 `database_id`를 `wrangler.toml`의 `[[env.preview.d1_databases]]`와 `[[env.production.d1_databases]]`에 각각 넣는다. 두 값은 달라야 하며 같으면 CI가 실패한다. `database_id`는 시크릿이 아니므로 커밋해도 된다.

`ratelimits`의 `namespace_id`(8101, 8102, 8201, 8202)는 계정 안에서 겹치지 않는 임의의 정수다. 계정에서 이미 쓰는 번호라면 바꾼다.

## 3. Preview 배포와 확인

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
- 같은 요청을 분당 한도보다 많이 보내면 429
- Dashboard에서 Preview Worker에 Cron이 없음

## 4. Production 배포

```
npm ci && npm run build
npx wrangler d1 migrations apply DB --env production --remote
npx wrangler deploy --env production
```

- 순서는 항상 마이그레이션 → Worker다.
- 0002는 지출 테이블을 새로 만들어 옮긴다. 이미 데이터가 있는 DB에 적용하기 직전에 `npx wrangler d1 export DB --env production --remote --output <저장소 밖 경로>`로 백업한다. 백업에는 계좌번호가 평문으로 들어 있으므로 저장소에 넣지 않고 확인이 끝나면 지운다.
- Phase 2 Worker를 올리면 옛 화면은 426을 받고 스스로 새로고침한다.
- `--env` 없이 배포하지 않는다. 최상위 설정은 로컬 전용이다.
- 정적 자산 폴더는 빌드 결과인 `dist/`다. Phase 0-A 시험 페이지(`public/spike.html`)는 저장소에만 두고 빌드에서 뺀다. 실기기 시험은 `Deploy Spike (manual)` 워크플로로 한다.
- 화면을 고치며 볼 때는 `npx wrangler dev`를 띄운 채 `npm run dev`를 쓴다(`/api`는 8787로 넘긴다).
- GitHub Actions로 배포하려면 저장소 Secrets에 `CLOUDFLARE_API_TOKEN`(Workers 편집 + D1 편집 권한)과 `CLOUDFLARE_ACCOUNT_ID`를 넣고 `ci-deploy.yml`의 `deploy` job 주석을 푼다.

## 5. 영수증 OCR 키 (선택)

`GEMINI_API_KEY`가 없어도 배포와 모든 기능이 동작한다. 영수증 촬영 버튼만 보이지 않고 `receipt-ocr` API는 503 `OCR_DISABLED`를 돌려준다.

1. Google AI Studio(https://aistudio.google.com)에서 API 키를 만든다. 결제를 연결하지 않으면 무료 티어다.
2. 환경마다 Worker 시크릿으로 등록한다. 값은 명령이 물어볼 때 붙여넣는다. `wrangler.toml`, 코드, 문서에 넣지 않는다.

```
npx wrangler secret put GEMINI_API_KEY --env preview
npx wrangler secret put GEMINI_API_KEY --env production
```

- 로컬에서 시험할 때는 저장소 루트의 `.dev.vars`(Git 제외)에 `GEMINI_API_KEY=...` 한 줄을 적는다.
- 끄려면 `npx wrangler secret delete GEMINI_API_KEY --env production`.
- 모델은 기본 `gemini-2.5-flash`다. 바꾸려면 `GEMINI_MODEL` 변수를 환경의 `[env.*.vars]`에 적는다. Google은 2026-12-01부터 `gemini-2.5-flash` 요청을 `gemini-3.5-flash-lite`로 넘긴다고 공지했다. 배포 전에 [모델 목록](https://ai.google.dev/gemini-api/docs/models)을 확인한다.

**개인정보**: 서버는 사진을 저장하지 않지만 사진은 Google로 전송된다. [Gemini API 추가 약관](https://ai.google.dev/gemini-api/terms)에 따르면 무료 티어의 입력과 결과는 제품 개선에 쓰이고 사람이 검토할 수 있으며, 민감한 정보나 개인정보를 보내지 말라고 안내한다. 영수증에는 카드번호 일부·이름·전화번호가 있을 수 있다. 실사용자에게 열기 전에 개인정보 안내에 적거나 결제를 연결한 유료 티어를 쓴다.

배포 뒤 확인할 것:

- 방 조회 응답의 `ocr_enabled`가 `true`이고 지출 추가 화면에 "영수증 촬영"이 보인다.
- 실제 영수증을 찍어 금액이 채워지고, 촬영한 사진이 휴대폰 갤러리에 남지 않는지 iOS·Android에서 확인한다.
- 실패하면 `npx wrangler tail --env production`의 `ocr_error` 코드를 본다. `HTTP_400`·`HTTP_403`은 키 또는 지원 지역 문제(Worker가 Gemini 미지원 지역의 데이터센터에서 실행될 수 있다), `HTTP_404`는 모델 이름, `HTTP_429`는 Google의 한도다.
- Worker 로그의 CPU 시간 초과(`Error 1102`)가 없는지 본다. 무료 플랜의 상한은 요청당 10ms다.

## 6. 운영 조회

```
npx wrangler d1 execute DB --env production --remote --file scripts/admin-stats.sql
```

- 집계 숫자만 나온다. `oldest_waiting_hours`가 48을 넘거나 `last_error_code`가 있으면 Cron 이상으로 본다.
- 계좌번호는 DB에 평문으로 저장된다. 개인정보 안내에 "운영자도 볼 수 없음"이라고 쓰지 않는다.
- 삭제한 방도 D1 Time Travel 보관 기간(무료 플랜 7일) 안에는 복구할 수 있다. 개인정보 안내에 함께 적는다.
