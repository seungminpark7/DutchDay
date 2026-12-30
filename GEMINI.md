<!-- 자동 생성 파일: 직접 수정하지 마세요. 원본은 AGENTS.md 이며 `python3 scripts/sync_ai_docs.py` 로 갱신합니다. -->

# DutchDay AI 작업 지침 (AGENTS.md — SSOT)

> 이 파일이 AI 지침서의 **단일 진실 원천(SSOT)** 입니다. `CLAUDE.md`, `GEMINI.md`는 `python3 scripts/sync_ai_docs.py`로 이 파일에서 자동 생성되며 직접 수정하지 않습니다. CI는 `--check`로 불일치를 차단합니다.

## 1. 구조

- `src/core/calc/`: 정산 계산 엔진. 브라우저·DOM·Worker·D1 의존성이 없는 순수 TypeScript이며 외부 런타임 의존성은 0입니다.
- `src/app/`: React 프론트엔드(Vite + Tailwind + PWA). 진입점은 `index.html` → `src/app/main.tsx`.
- `src/lib/`: 화면이 쓰는 API 클라이언트·키·링크·로컬 저장소·빠른 정산 로직. React 와 DOM 에 의존하지 않습니다.
- `src/data/manual.ts`: 사용자 매뉴얼(`/#/manual`)의 내용. 그림과 PPTX 원본은 `public/manual/`에 두며, PWA가 미리 내려받지 않습니다. 매뉴얼을 고칠 때는 셋을 함께 맞춥니다. 이 파일은 지연 로딩하는 `ManualPage.tsx`에서만 값으로 import 합니다. 진입 버튼은 홈에서 연 계정 시트에만 둡니다.
- `docs/RULES.md`: 정산 규칙 명세. 구현과 1:1로 대응합니다.
- `src/worker/`: 단일 Worker의 API(`/api/*`)와 만료 정리 Cron. 설계는 `docs/BACKEND_0C.md`.
- `migrations/`: D1 스키마. 이미 병합된 파일은 수정하지 않고 새 번호로 추가합니다.
- `docs/DEPLOY_0C.md`: D1 생성·연결·배포 절차와 알고 있는 한계.
- `docs/ROADMAP.md`: 아직 구현하지 않은 것.
- `docs/SPIKE_0A.md`: Phase 0-A 실기기 시험 기록(시험 페이지는 정리함).
- `admin/`: 메인 앱과 분리된 읽기 전용 관리자 Worker(`dutchday-admin`). 자체 `wrangler.toml`을 쓰고 Preview 환경이 없으며 `Deploy Admin (manual)`로만 배포합니다. 절차는 `docs/DEPLOY_0C.md` §7.

## 2. 코드 규칙

- 정산 엔진은 순수 함수로만 작성합니다. DOM, 네트워크, 시각(`Date`), 난수(`Math.random`)와 폴더 밖 import를 쓰지 않습니다(ESLint가 차단).
- 금액은 원 단위 정수로만 다룹니다. 곱셈·나눗셈에서 2^53을 넘을 수 있으면 BigInt를 씁니다.
- 잘못된 입력은 보정하지 않고 `CalcError` 코드로 거부합니다.
- 규칙 변경 순서: `docs/RULES.md` 수정 → 골든 테스트 갱신 → 구현 수정.
- fast-check 5의 `fc.assert`는 비동기입니다. 반드시 `await`를 붙입니다. 빠뜨리면 속성이 깨져도 해당 테스트는 통과로 표시됩니다(ESLint `no-floating-promises`가 차단).
- DB 쓰기는 `src/worker/write.ts`의 `commitWrite`만 거칩니다(방 생성·삭제 제외). `write_ops` guard 없이 테이블을 바꾸지 않습니다. `write_ops.entity_id`에는 종류(`room:`, `expense:` 등)를 붙입니다.
- 위 규칙의 예외는 방 내용을 바꾸지 않는 세 가지뿐입니다.
  - 영수증 인식과 말로 적기의 호출 횟수(분당·일일 상한): `write.ts`의 `reserveOcrCall`이 방의 `receipt-ocr`은 `write_ops`에, 방 없는 `/api/ocr/scan`과 `/api/voice/token`은 `ocr_calls`에 한 행을 적습니다. 사용자가 자기 Gemini API 키를 보낸 요청은 적지 않습니다(지난 `ocr_calls`의 정리는 `purge.ts`).
  - 로그인 계정 테이블(`users`, `user_sessions`, `user_rooms`, `user_saved_accounts`, `user_people`, `login_attempts`): `src/worker/routes/account.ts`와 `account-data.ts`만 씁니다(끝난 세션과 지난 시도 기록의 정리는 `purge.ts`).
  - 만료된 푸시 구독의 정리: 푸시 서비스가 404·410으로 답한 행만 `src/worker/push.ts`가 지웁니다. 구독을 켜고 끄는 것은 `commitWrite`를 거칩니다.
- 방에 딸린 테이블(`room_id` 컬럼)을 더하면 `purge.ts`의 `row_count`와 `trimRoom`에 함께 넣습니다.
- 푸시 알림은 `commitWrite`가 처음 커밋에 성공했을 때만(재시도 제외) `ctx.waitUntil`로 보냅니다. DB batch 안에서 외부를 부르지 않고, 발송 실패가 API 응답을 바꾸지 않게 합니다.
- 로그인은 선택 사항입니다. 로그인하지 않은 사용자의 기능을 줄이거나 계정 API를 부르게 만들지 않습니다.
- 옛 화면과 섞이면 안 되는 API 변경은 `src/lib/api.ts`의 `CLIENT_VERSION`과 `src/worker/limits.ts`의 `MIN_CLIENT_VERSION`을 함께 올립니다.
- 정산 엔진에는 `confirmed` 이체와 `approved` 지출만 넘깁니다. 확정(잠금)된 방은 재계산하지 않고 스냅샷을 씁니다.

## 3. 보안

- 시크릿과 실계좌번호를 코드·문서·테스트에 넣지 않습니다. 테스트용 계좌번호는 숫자를 모두 0으로 씁니다.
- `python3 scripts/scan_secrets.py`는 Git이 추적하는 파일만 검사합니다. 새 파일은 스테이징한 뒤 검사합니다.
- 계좌번호와 서버 응답은 localStorage 에 저장하지 않습니다. 저장은 `src/lib/storage.ts` 를 거칩니다. PWA 는 `prompt` 방식이며 `/api/*` 를 캐시하지 않습니다. Service Worker 는 `generateSW`로 만들고, 푸시 처리만 `public/push-sw.js`를 `importScripts`로 더합니다. 그 파일에서 요청을 가로채거나 캐시하지 않습니다.
  - 예외는 로그인하지 않은 사용자가 직접 저장한 계좌와 자주 쓰는 참여자(`src/lib/preset-store.ts`의 전용 키), 로그인한 계정의 최근 방 목록과 지운 방 보관함, 새 방 기본 설정(‘같은 금액 묶어 보기’ 선택 포함)뿐입니다. 계정의 지운 방 보관함은 로그아웃하면 기기에서 지웁니다. 로그인한 동안 계좌와 참여자는 메모리와 계정에만 두고 localStorage 에 쓰지 않습니다.
  - `dutchday:handover:v1`(`src/lib/handover.ts`)도 예외입니다. 총무를 넘길 때 새 총무 키를 전달할 때까지 이 기기의 localStorage 에만 두며(최근 방 목록·계정에는 넣지 않음), '전달했어요'를 누르거나 서버가 그 키를 쓰지 않는다고 확인하면 지웁니다.
- 방 키는 헤더로만 받고 DB에는 SHA-256 해시만 저장합니다. 방의 전체 계좌번호와 카카오페이 링크는 `transfer-sheet` API만 반환합니다.
  - 예외는 총무 전용 계좌 요청 조회 `GET /api/rooms/:id/account-requests`입니다. 방장키로 부를 때만 승인 대기 요청의 원문과 그 참여자의 지금 계좌 원문을 반환합니다. 방 조회의 `account_requests`는 총무와 요청한 기기에만 끝 4자리로 보냅니다.
  - 예외는 로그인한 사용자가 자기 계정에 동기화한 방 키(지운 방 보관함 포함), 내 계좌, 자주 쓰는 참여자, 새 방 기본 설정, 내 Gemini API 키뿐입니다. `src/worker/vault.ts`로 암호화한 값만 DB에 넣고 본인 세션의 `GET /api/account`만 반환합니다.
- 비밀번호는 `vault.ts`의 PBKDF2로만 확인합니다. 세션은 HttpOnly 쿠키이며 DB에는 토큰의 해시만 둡니다. 이메일·전화번호·실명은 받지 않습니다. 복구 코드는 응답으로 한 번만 내보내고 해시와 감싼 데이터 키만 둡니다. 계정 삭제와 복구 코드 재발급은 비밀번호를 다시 확인합니다.
- 참여자의 계좌는 총무가 승인할 때만 바뀝니다. 승인은 요청 본문이 아니라 저장된 요청 행에서 복사하며, 요청은 고칠 수 없습니다. 처리한 요청(승인·거절·취소)과 삭제한 참여자, 새로 총무가 된 참여자, 초대 링크를 재발급한 방의 요청은 같은 batch에서 바로 지웁니다. 총무의 계좌로는 승인하지 않습니다.
- 승인 방의 참여자는 자기 기기에서 올린 대기 지출만 고치고 지웁니다(`X-Author-Key`, DB에는 해시만). 화면과 서버가 같은 규칙을 씁니다.
- 이 기기의 데이터를 계정에 합치는 것은 사용자가 고른 때에만 합니다(기본값 꺼짐).
- 화면의 확인은 `src/app/components/Confirm.tsx`로 받습니다. `window.confirm`·`alert`·`prompt`를 쓰지 않습니다(ESLint가 차단).
- 정적 자산의 보안 헤더는 `public/_headers`에 둡니다. `script-src`에 인라인이나 외부 주소를 허용하지 않습니다.
- 사용자 화면·오류 안내·매뉴얼의 표기는 'Google API'로 통일합니다. 'Gemini'는 주석과 기술 식별자(`GEMINI_API_KEY`, `X-Gemini-Api-Key`)에만 남깁니다.
- `GEMINI_API_KEY`는 브라우저로 보내지 않습니다. 말로 적기는 `/api/voice/token`의 일회용 토큰만 쓰고, 모델·지시문·함수는 토큰에 묶습니다. 음성은 저장하지 않으며 끝나면 마이크를 바로 끕니다.
- 내 Gemini API 키는 로그인 전용입니다. 계정에만 저장하고 화면에서는 메모리에만 두며(localStorage 에 쓰지 않음), 로그아웃하면 바로 잊습니다. 비로그인 사용자의 사용 코드 방식은 그대로 둡니다.
- 사용자가 등록한 Gemini API 키는 인식 요청의 `X-Gemini-Api-Key` 헤더로만 받아 그 요청에만 씁니다. 위 계정 동기화의 암호문 말고는 DB에 저장하지 않으며, 로그와 오류 응답에 남기지 않습니다. 계정 암호화는 서버가 하므로 화면에 '서버에서도 볼 수 없다'고 쓰지 않습니다.
- 카카오페이 링크는 `src/lib/kakaopay.ts`의 검사를 거친 `https://qr.kakaopay.com/` 주소만 저장하고 엽니다.
- 가져온 표의 글자는 `src/lib/import-rows.ts`의 `neutralizeFormula`를 거칩니다. 파일은 서버로 보내지 않습니다.
- 푸시 알림의 제목·본문·주소에는 `src/worker/push.ts`의 정해진 문구와 방 ID만 넣습니다. 이름, 금액, 계좌, 방 이름, 방 키를 넣지 않습니다. 구독의 주소와 키는 총무 링크로만 넣고 지우며 API 응답·로그·`audit_logs`에 내보내지 않습니다. 총무 링크를 재발급하면 같은 batch에서 방의 구독을 모두 지웁니다.
- `VAPID_PRIVATE_KEY`는 브라우저로 보내지 않습니다. VAPID 시크릿 셋 중 하나라도 없으면 알림만 꺼지고 나머지 기능은 그대로여야 합니다.
- 구독 주소는 `src/worker/validate.ts`의 허용 목록(`asPushEndpoint`)에 있는 브라우저 푸시 서비스만 저장하고, 발송할 때 리디렉션을 따라가지 않습니다(SSRF 방지).
- `audit_logs`에는 정해진 코드와 무작위 ID만 남기고 이름·금액·계좌·메모를 남기지 않습니다.
- 메인 앱(`src/`, 루트 `wrangler.toml`)에 관리자 화면, `/api/admin/*`, 관리자용 시크릿을 만들지 않습니다. 운영 조회는 `admin/` Worker와 `scripts/admin-stats.sql`로만 합니다. 메인 앱과 `admin/`은 서로의 코드를 import 하지 않습니다(테스트 도구 제외).
- `admin/`은 GET·HEAD와 `SELECT`만 씁니다. 계좌, 카카오페이 링크, 암호문, 키·해시 컬럼을 조회하지 않습니다(`check_infra.py`가 차단). Cloudflare Access 뒤에서도 `ctx.access`나 서명을 확인한 JWT의 이메일이 `ADMIN_ALLOWED_EMAIL`에 있어야 하며, 설정이 없으면 403입니다. `Cf-Access-Authenticated-User-Email` 헤더는 믿지 않습니다. 출력은 `admin/src/html.ts`의 `html` 태그로만 만듭니다.
- 로그와 `system_meta`에는 오류 코드만 남깁니다. 방 ID·입력값·오류 원문을 남기지 않습니다.

## 4. 작업 원칙

- 단계(Phase) 경계를 넘지 않습니다. 지시받은 Phase 산출물까지만 작업하고 승인을 기다립니다.
- `main`에 직접 push하지 않습니다. 커밋·push·PR 생성은 사용자가 승인할 때만 합니다.
- 기본 배포 순서(예외 없음). 절차는 `docs/DEPLOY_0C.md` §3입니다.
  1. 모든 기능·수정 PR은 `main` 병합 전에 반드시 작업 브랜치로 Preview(https://dutchday-preview.aroli77.workers.dev)에 먼저 배포해 검증합니다.
  2. 사용자의 Preview 확인과 명시적 승인 전에는 `main` 병합(Production 자동 배포)을 실행하지 않습니다.
- 사용자 매뉴얼 동기화 제안 규칙:
  - 앱 내 웹 매뉴얼(`/#/manual`, `src/data/manual.ts`, `public/manual/*.webp`)과 원본 PPTX(`public/manual/DutchDay_사용자_매뉴얼_v3.pptx`, Google Drive `0.Personal/Etc` 보관본)를 함께 운영합니다. 기능 추가·수정, UI·버튼명 변경, 보관·보안 정책 변경, 또는 추후 광고 삽입·유료화 등 기존 매뉴얼 문구("광고 없이 0원" 등)와 어긋날 수 있는 변경이 논의되거나 구현될 때는, 작업 완료 보고 또는 착수 안내 시점에 매뉴얼 페이지와 원본 PPTX의 수정·동기화가 필요한지 사용자에게 먼저 제안합니다.
  - 실제 매뉴얼 파일과 Google Drive 원본은 사용자의 승인 후에 수정합니다.
- Google Drive 동기화는 압축 없이 `rclone copy`로 디렉터리 구조를 유지합니다.
- 다음 검증을 모두 통과한 뒤에만 완료로 보고합니다.
  - `npm run typecheck`
  - `npm run test`
  - `npm run lint`
  - `npm run format:check`
  - `python3 scripts/sync_ai_docs.py --check`
  - `python3 scripts/scan_secrets.py`
  - `python3 scripts/check_infra.py`
  - `npm run build`
  - `npm run deploy:dry-run`

## 5. 보고 형식 (필수)

- 최종 결과 보고는 한 번에 복사할 수 있도록 **코드블록 1개** 안에 모두 넣고, 코드블록 밖에는 아무 말도 쓰지 않습니다.
- 코드블록 안은 일반 텍스트로 씁니다. 표·굵게 대신 `■` 제목, `-` 목록, 들여쓰기를 쓰고 다른 코드블록을 중첩하지 않습니다.
- 언어는 한국어를 기본으로 합니다.

```
[작업명 — 상태]

■ 브랜치/커밋
■ 생성·수정 파일
■ 요약
■ 검증 결과
■ 확인 필요 사항
■ 다음 단계
```
