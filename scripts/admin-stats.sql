-- 운영 현황 집계 (읽기 전용). 앱 안에는 관리자 화면이나 API 가 없다.
--
--   npx wrangler d1 execute DB --env production --remote --file scripts/admin-stats.sql
--
-- 집계 숫자만 낸다. 방 ID·이름·메모·계좌·키 컬럼은 쓰지 않으며 scripts/check_infra.py 가 검사한다.
-- 만료되어 정리된 방은 이미 없으므로 모든 값은 "지금 보관 중" 기준이다.

-- 1. 방
SELECT
  COUNT(*) AS rooms_total,
  COALESCE(SUM(expires_at > unixepoch() * 1000 AND is_locked = 0), 0) AS rooms_active,
  COALESCE(SUM(expires_at > unixepoch() * 1000 AND is_locked = 1), 0) AS rooms_locked,
  COALESCE(SUM(expires_at BETWEEN unixepoch() * 1000 + 1 AND (unixepoch() + 604800) * 1000), 0) AS rooms_expiring_7d,
  COALESCE(SUM(expires_at <= unixepoch() * 1000), 0) AS rooms_expired_waiting,
  COALESCE(SUM(created_at > (unixepoch() - 86400) * 1000), 0) AS rooms_created_24h,
  COALESCE(SUM(updated_at > (unixepoch() - 86400) * 1000), 0) AS rooms_touched_24h
FROM rooms;

-- 2. 분담 행 (방당 상한 5,000)
SELECT
  COALESCE(SUM(share_row_count), 0) AS share_rows_total,
  COALESCE(MAX(share_row_count), 0) AS share_rows_max,
  COALESCE(ROUND(AVG(share_row_count), 1), 0) AS share_rows_avg,
  COALESCE(SUM(share_row_count >= 4000), 0) AS rooms_near_share_limit
FROM rooms;

-- 3. 테이블별 행 수
SELECT
  (SELECT COUNT(*) FROM members) AS members,
  (SELECT COUNT(*) FROM expenses) AS expenses,
  (SELECT COUNT(*) FROM transfers) AS transfers,
  (SELECT COUNT(*) FROM settlement_snapshots) AS snapshots,
  (SELECT COUNT(*) FROM write_ops) AS write_ops,
  (SELECT COUNT(*) FROM ocr_calls) AS ocr_calls,
  (SELECT COUNT(*) FROM audit_logs) AS audit_logs,
  (SELECT COUNT(*) FROM users) AS accounts,
  (SELECT COUNT(*) FROM user_sessions) AS account_sessions,
  (SELECT COUNT(*) FROM user_rooms) AS account_rooms;

-- 4. 만료 정리 상태. oldest_waiting_hours 가 48 을 넘으면 Cron 이상으로 본다.
SELECT
  datetime(last_started_at / 1000, 'unixepoch') AS last_started_utc,
  datetime(last_success_at / 1000, 'unixepoch') AS last_success_utc,
  last_deleted_rooms,
  last_deleted_rows,
  last_rows_written,
  last_error_code,
  (SELECT ROUND((unixepoch() - MIN(expires_at) / 1000) / 3600.0, 1)
   FROM rooms WHERE expires_at <= unixepoch() * 1000) AS oldest_waiting_hours
FROM system_meta;
