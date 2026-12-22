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

## 5. 운영 조회

```
npx wrangler d1 execute DB --env production --remote --file scripts/admin-stats.sql
```

- 집계 숫자만 나온다. `oldest_waiting_hours`가 48을 넘거나 `last_error_code`가 있으면 Cron 이상으로 본다.
- 계좌번호는 DB에 평문으로 저장된다. 개인정보 안내에 "운영자도 볼 수 없음"이라고 쓰지 않는다.
- 삭제한 방도 D1 Time Travel 보관 기간(무료 플랜 7일) 안에는 복구할 수 있다. 개인정보 안내에 함께 적는다.
