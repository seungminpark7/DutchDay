#!/usr/bin/env python3
"""wrangler.toml, D1 마이그레이션, 운영 조회 SQL 을 검사한다. 문제가 있으면 종료 코드 1.

사용법:
  python3 scripts/check_infra.py                     # 구조 검사
  python3 scripts/check_infra.py --base origin/main  # 기준 브랜치에 있던 마이그레이션의 수정·삭제도 차단
  python3 scripts/check_infra.py --deploy            # 플레이스홀더 D1 ID 도 차단 (실제 배포 직전)
"""

import argparse
import re
import sqlite3
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UUID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
PLACEHOLDER_PREFIX = "00000000-0000-4000-8000-"
# 운영 조회 SQL 에 나오면 안 되는 컬럼.
PRIVATE_COLUMNS = (
    "room_id member_id expense_id transfer_id snapshot_id op_id entity_id title name memo "
    "bank_name account_no account_holder account_updated_at round_label "
    "kakaopay_link kakaopay_updated_at "
    "invite_key_hash host_key_hash request_hash "
    "user_id username password_salt password_verifier data_key token_hash sealed subject "
    "recovery_code_hash recovery_data_key author_key_hash call_id client_key "
    "host_member_id from_member_id to_member_id payer_id balances_json plan_json"
).split()


def check_wrangler(config, deploy):
    errors = []
    envs = config.get("env", {})
    ids = {}
    for name in ("preview", "production"):
        databases = envs.get(name, {}).get("d1_databases", [])
        if [db.get("binding") for db in databases] != ["DB"]:
            errors.append(f"env.{name}: DB 바인딩이 정확히 1개 있어야 합니다.")
            continue
        ids[name] = databases[0].get("database_id", "")
    ids["local"] = config.get("d1_databases", [{}])[0].get("database_id", "")
    for name, value in ids.items():
        if not UUID.fullmatch(value):
            errors.append(f"{name}: database_id 형식이 잘못되었습니다.")
        elif deploy and name != "local" and value.startswith(PLACEHOLDER_PREFIX):
            errors.append(f"{name}: database_id 가 플레이스홀더입니다. docs/DEPLOY_0C.md 참고.")
    if len(set(ids.values())) != len(ids):
        errors.append("local/preview/production 의 database_id 는 서로 달라야 합니다.")

    if envs.get("preview", {}).get("triggers", {}).get("crons") != []:
        errors.append("env.preview: triggers.crons = [] 를 명시해야 합니다.")
    if len(envs.get("production", {}).get("triggers", {}).get("crons", [])) != 1:
        errors.append("env.production: 일일 정리 Cron 이 정확히 1개 있어야 합니다.")

    for name, scope in [("최상위", config), *envs.items()]:
        assets = scope.get("assets")
        if assets is None:
            continue
        if "not_found_handling" in assets:
            errors.append(f"{name}: assets.not_found_handling 은 기본값을 써야 합니다(SPA 폴백 OFF).")
        if assets.get("run_worker_first") != ["/api/*"]:
            errors.append(f"{name}: assets.run_worker_first 는 [\"/api/*\"] 여야 합니다.")
    return errors


def check_migrations(files):
    """번호 연속성을 확인하고, 빈 DB 에서 시작해 한 파일씩 직전 스키마 위에 적용한다."""
    errors = []
    for index, path in enumerate(files, 1):
        if not re.fullmatch(rf"{index:04d}_[a-z0-9_]+\.sql", path.name):
            errors.append(f"{path.name}: {index:04d}_ 로 시작하는 연속된 번호여야 합니다.")
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    for path in files:
        try:
            db.executescript(path.read_text(encoding="utf-8"))
        except sqlite3.Error as error:
            errors.append(f"{path.name}: 적용 실패 - {error}")
            break
        if db.execute("PRAGMA foreign_key_check").fetchall():
            errors.append(f"{path.name}: 외래 키 위반")
    return errors, db


def check_immutable(base):
    """기준 브랜치에 있던 마이그레이션은 고치거나 지울 수 없다."""
    diff = subprocess.run(
        ["git", "diff", "--name-status", "--no-renames", "--diff-filter=MDT", f"{base}...HEAD",
         "--", "migrations"],
        cwd=ROOT, check=True, capture_output=True, text=True,
    )
    return [f"이미 있는 마이그레이션을 바꿨습니다: {line}" for line in diff.stdout.splitlines()]


def check_stats(sql, db):
    errors = []
    code = re.sub(r"--[^\n]*", "", sql)
    for statement in filter(None, (part.strip() for part in code.split(";"))):
        if not re.match(r"SELECT\b", statement, re.I):
            errors.append("admin-stats.sql: SELECT 문만 쓸 수 있습니다.")
            continue
        try:
            db.execute(statement).fetchall()
        except sqlite3.Error as error:
            errors.append(f"admin-stats.sql: 실행 실패 - {error}")
    if re.search(r"(?<!COUNT\()\*(?!\s*\d)", code):
        errors.append("admin-stats.sql: SELECT * 는 쓸 수 없습니다.")
    for column in PRIVATE_COLUMNS:
        if re.search(rf"\b{column}\b", code, re.I):
            errors.append(f"admin-stats.sql: 금지 컬럼 {column}")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="마이그레이션 불변 검사의 기준 커밋")
    parser.add_argument("--deploy", action="store_true", help="플레이스홀더 D1 ID 차단")
    args = parser.parse_args()

    config = tomllib.loads((ROOT / "wrangler.toml").read_text(encoding="utf-8"))
    errors = check_wrangler(config, args.deploy)
    migration_errors, db = check_migrations(sorted((ROOT / "migrations").glob("*")))
    errors += migration_errors
    if not migration_errors:
        errors += check_stats((ROOT / "scripts/admin-stats.sql").read_text(encoding="utf-8"), db)
    if args.base:
        errors += check_immutable(args.base)

    for error in errors:
        print(f"::error::{error}")
    if errors:
        return 1
    print("infra check passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
