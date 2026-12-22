#!/usr/bin/env python3
"""AGENTS.md(SSOT)로부터 CLAUDE.md, GEMINI.md를 생성한다.

사용법:
  python3 scripts/sync_ai_docs.py           # 파일 생성/갱신
  python3 scripts/sync_ai_docs.py --check   # 불일치 시 종료 코드 1 (CI용), 파일은 수정하지 않음
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SSOT = ROOT / "AGENTS.md"
TARGETS = ("CLAUDE.md", "GEMINI.md")

BANNER = (
    "<!-- 자동 생성 파일: 직접 수정하지 마세요. "
    "원본은 AGENTS.md 이며 `python3 scripts/sync_ai_docs.py` 로 갱신합니다. -->\n\n"
)


def render(ssot_text: str) -> str:
    return BANNER + ssot_text


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="동기화 불일치 시 실패")
    args = parser.parse_args()

    if not SSOT.is_file():
        print(f"ERROR: {SSOT.name} 가 없습니다.", file=sys.stderr)
        return 2

    expected = render(SSOT.read_text(encoding="utf-8"))
    stale: list[str] = []
    for name in TARGETS:
        path = ROOT / name
        current = path.read_text(encoding="utf-8") if path.is_file() else None
        if current == expected:
            continue
        if args.check:
            stale.append(name)
        else:
            path.write_text(expected, encoding="utf-8", newline="\n")
            print(f"updated {name}")

    if stale:
        print(
            "ERROR: AGENTS.md 와 동기화되지 않음: " + ", ".join(stale)
            + "\n  → python3 scripts/sync_ai_docs.py 실행 후 커밋하세요.",
            file=sys.stderr,
        )
        return 1
    if args.check:
        print("OK: CLAUDE.md, GEMINI.md 가 AGENTS.md 와 동기화되어 있습니다.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
