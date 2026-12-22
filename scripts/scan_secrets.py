#!/usr/bin/env python3
"""Git 추적 파일에서 시크릿·실계좌 패턴을 찾는다. 탐지 시 종료 코드 1.

일치한 값은 로그에 남기지 않고 파일·줄·종류만 출력한다.
테스트용 계좌번호는 숫자를 모두 0으로 쓰면 통과한다.
"""

import re
import subprocess
import sys
from pathlib import Path

SECRET_PATTERNS = {
    "aws-key": r"AKIA[0-9A-Z]{16}",
    "github-token": r"gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,}",
    "slack-token": r"xox[baprs]-[A-Za-z0-9-]{10,}",
    "google-key": r"AIza[0-9A-Za-z_-]{35}",
    "sk-key": r"sk-[A-Za-z0-9_-]{32,}",
    "private-key": r"-----BEGIN [A-Z ]*PRIVATE KEY-----|\"private_key\"\s*:",
    "credential-assignment": (
        r"(?i)(client_secret|refresh_token|access_token|api[_-]?(key|token)|secret[_-]?key)"
        r"[\"']?\s*[=:]\s*[\"']?[A-Za-z0-9/_+=.-]{16,}"
    ),
}

# 하이픈 구분 계좌(전화번호 포함)와, 계좌 관련 단어 뒤의 연속 숫자.
ACCOUNT_PATTERNS = {
    "account-hyphenated": r"(?<![\w-])(\d{2,6}-\d{2,6}-\d{4,8}(?:-\d{1,3})?)(?![\w-])",
    "account-digits": r"(?i)(?:계좌|account|acct)[^\n\d]{0,20}(?<!\d)(\d{10,16})(?!\d)",
}

FORBIDDEN_NAMES = re.compile(r"(^|/)(\.dev\.vars|\.env|rclone\.conf)(\..*)?$")


def scan_text(text):
    """(줄 번호, 종류) 목록을 돌려준다."""
    hits = []
    for number, line in enumerate(text.splitlines(), 1):
        for kind, pattern in SECRET_PATTERNS.items():
            if re.search(pattern, line):
                hits.append((number, kind))
        for kind, pattern in ACCOUNT_PATTERNS.items():
            for match in re.finditer(pattern, line):
                if set(match.group(1)) - {"0", "-"}:
                    hits.append((number, kind))
    return hits


def main():
    listed = subprocess.run(["git", "ls-files", "-z"], check=True, capture_output=True)
    found = False
    for name in filter(None, listed.stdout.decode().split("\0")):
        if FORBIDDEN_NAMES.search(name):
            print(f"::error file={name}::커밋하면 안 되는 파일입니다.")
            found = True
            continue
        path = Path(name)
        if path.is_symlink() or not path.is_file():
            continue
        data = path.read_bytes()
        if b"\0" in data:
            continue
        for number, kind in scan_text(data.decode("utf-8", errors="replace")):
            print(f"::error file={name},line={number}::{kind} 패턴 탐지")
            found = True
    if found:
        return 1
    print("secret/account scan passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
