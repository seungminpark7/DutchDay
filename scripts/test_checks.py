#!/usr/bin/env python3
"""scan_secrets.py 와 check_infra.py 의 탐지 규칙 시험. 실제 파일의 오탐은 두 스크립트 자체가 확인한다.

이 파일도 scan_secrets.py 의 검사 대상이라, 걸려야 하는 값은 토막을 이어 붙여 만든다.

사용법: python3 scripts/test_checks.py
"""

import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import check_infra  # noqa: E402
import scan_secrets  # noqa: E402

VAPID = "VAPID_PRIVATE" + "_KEY"
OCR = "OCR_ACCESS" + "_CODE"
KEY = "aB3-_" * 8 + "xyz"


def kinds(text):
    return {kind for _, kind in scan_secrets.scan_text(text)}


def admin_errors(source):
    """설정 오류는 빼고 소스 검사 결과만 돌려준다."""
    errors = check_infra.check_admin({}, None, {"x.ts": source})
    return [error for error in errors if error.startswith("x.ts")]


class ScanSecrets(unittest.TestCase):
    def test_vapid_private_key(self):
        for line in (
            f"{VAPID}={KEY}",
            f"{VAPID}={KEY}=",
            f"export {VAPID}='{KEY}'",
            f'{VAPID} = "{KEY}"',
            f'"{VAPID}": "{KEY}",',
            f"--var {VAPID}:{KEY}",
        ):
            self.assertIn("vapid-private-key", kinds(line), line)
        for line in (
            f"{VAPID}: jwk.d as string,",
            f"env.{VAPID}?.trim() ?? ''",
            f"npx wrangler secret put {VAPID} --env preview",
            f"readonly {VAPID}?: string;",
            f"--var {VAPID}:",
        ):
            self.assertEqual(kinds(line), set(), line)

    def test_ocr_access_code(self):
        for line in (
            f"{OCR}=jeju-trip-2026",
            f"{OCR}=제주도여행코드",
            f'{OCR} = "jeju trip"',
            f"{OCR}: 'jejutrip',",
            f'"{OCR}": "jejutrip"',
            f"{OCR}: jeju-2026",
            f"--var {OCR}:jeju2026",
        ):
            self.assertIn("ocr-access-code", kinds(line), line)
        for line in (
            f"{{ ...env, {OCR}: CODE }}",
            f"{OCR}: PASSCODE,",
            f"{OCR}: ` ${{CODE}}\\n` }}",
            f"{OCR}: '' }}",
            f"{OCR}: 'test-code' }}",
            f"{OCR}=test-code",
            f"{OCR}: ${{{{ secrets.{OCR} }}}}",
            f"{OCR}=<정한 코드>",
            f"({{ {OCR} }}: Env): string => ({OCR} ?? '').trim();",
            f"readonly {OCR}?: string;",
        ):
            self.assertEqual(kinds(line), set(), line)

    def test_accounts(self):
        for count in (10, 16, 17, 18, 19, 20):
            self.assertIn("account-digits", kinds("계좌 " + "1" * count), count)
            self.assertEqual(kinds("계좌 " + "0" * count), set(), count)
        self.assertEqual(kinds("계좌 " + "1" * 21), set())
        self.assertEqual(kinds("합계 " + "1" * 18), set())
        four = "1" * 4
        for parts in ([four] * 5, [four] * 4 + ["11"], ["111", "111111", "11", "111111"]):
            self.assertIn("account-long-hyphenated", kinds("-".join(parts)), parts)
        for text in (
            "-".join(["0000"] * 5),
            "00000000-0000-4000-8000-" + "0" * 12,
            "2026-12-26",
            "-".join([four] * 6),
        ):
            self.assertEqual(kinds(text), set(), text)


class AdminSources(unittest.TestCase):
    def assertRejected(self, reason, *sources):
        for source in sources:
            errors = admin_errors(source)
            self.assertTrue(any(reason in error for error in errors), (source, errors))

    def test_select_star(self):
        self.assertRejected(
            "SELECT *",
            "SELECT * FROM rooms",
            "select\n  * from rooms",
            "SELECT DISTINCT * FROM rooms",
            "SELECT r.* FROM rooms r",
            'SELECT "r".* FROM rooms r',
            "SELECT r.title, m.* FROM rooms r JOIN members m",
            "SELECT 1, * FROM rooms",
            "SELECT/**/* FROM rooms",
            "SELECT -- 모두\n * FROM rooms",
        )

    def test_writes(self):
        self.assertRejected(
            "SELECT 문만",
            "UPDATE rooms SET title = 1",
            'UPDATE "rooms" SET title = 1',
            'UPDATE \\"rooms\\" SET title = 1',
            "UPDATE [rooms] SET title = 1",
            "UPDATE \\`rooms\\` SET title = 1",
            "UPDATE main.rooms SET title = 1",
            'UPDATE main."rooms" AS r SET title = 1',
            "UPDATE OR IGNORE rooms SET title = 1",
            "UPDATE ${table} SET title = 1",
            "UPDATE/**/rooms/**/SET title = 1",
            'DELETE FROM "rooms"',
            "DELETE\nFROM rooms",
            'INSERT INTO "rooms" VALUES (1)',
            "INSERT OR REPLACE INTO rooms VALUES (1)",
            "REPLACE INTO rooms VALUES (1)",
            "CREATE UNIQUE INDEX i ON rooms (title)",
            "DROP TABLE rooms",
            "PRAGMA table_info(rooms)",
            "pragma foreign_keys = OFF",
        )

    def test_private_columns(self):
        for column in ("auth", "p.auth", '"auth"', "balances_json", "plan_json", "e.memo"):
            self.assertRejected("금지 컬럼", f"SELECT {column} FROM t")

    def test_allowed(self):
        for source in (
            "import { authenticate } from './auth';",
            "import { authenticate } from '../auth';",
            "SELECT COUNT(*) AS total, SUM(a * b) FROM rooms",
            "const HOUR = 24 * HOUR_MS; /** 설명 */",
            "SELECT updated_at, last_started_at FROM system_meta",
            "new Set(rows.map((row) => row.updated_at))",
        ):
            self.assertEqual(admin_errors(source), [], source)


if __name__ == "__main__":
    unittest.main()
