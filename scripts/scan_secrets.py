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
    # 32바이트의 base64url(43자). 잘리거나 패딩이 붙은 값도 잡는다.
    "vapid-private-key": r"VAPID_PRIVATE_KEY[\"'`]?\s*[=:]\s*[\"'`]?[A-Za-z0-9_-]{32,}",
    # 사람이 정하는 값이라 모양이 없다. 따옴표로 감싼 글, .env 한 줄, 숫자나 '-' 가 섞인 맨 값을 찾는다.
    # 변수 이름, ${{ secrets.X }}, <코드>, test 로 시작하는 시험용 값은 통과한다.
    "ocr-access-code": (
        r"OCR_ACCESS_CODE[\"'`]?\s*(?:"
        r"[=:]\s*([\"'`])\s*(?!test)[^\"'`$<]{6,}\1"
        r"|=\s*(?!test)[^\s\"'`$<=>(]{6,}"
        r"|:\s*(?!test)(?=[^\s,})]*[\d-])[^\s\"'`$<,(){}]{6,})"
    ),
}

# 하이픈 구분 계좌(전화번호 포함), 여러 토막으로 나눈 17~20자리, 계좌 관련 단어 뒤의 연속 숫자.
# 앱이 받는 계좌는 20자리까지다(src/worker/validate.ts 의 asBankAccount).
ACCOUNT_PATTERNS = {
    "account-hyphenated": r"(?<![\w-])(\d{2,6}-\d{2,6}-\d{4,8}(?:-\d{1,3})?)(?![\w-])",
    "account-long-hyphenated": (
        r"(?<![\w-])(?=(?:\d-?){17,20}(?![\w-]))(\d{2,8}(?:-\d{2,8}){2,6})(?![\w-])"
    ),
    "account-digits": r"(?i)(?:계좌|account|acct)[^\n\d]{0,20}(?<!\d)(\d{10,20})(?!\d)",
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
