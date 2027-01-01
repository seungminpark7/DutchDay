#!/usr/bin/env python3
"""사용자 매뉴얼의 휴대폰 그림을 웹과 PPTX에 똑같이 넣는다.

원본은 테두리가 없는 390x844 화면을 2배로 찍은 public/manual/*.webp 이다(무손실).
웹은 이 그림을 ManualPage 의 CSS 휴대폰 프레임으로 감싸고, PPTX 에는 같은 비율의 테두리를
이 스크립트가 합성해 넣는다. PPTX 의 번호 상자와 선은 scripts/manual_targets.json 의 자리로 옮긴다.

  1. 화면을 다시 찍을 때만:
     npx playwright test -c e2e/manual/playwright.config.ts --trace off
     python3 scripts/manual_images.py --import-captures home recent-rooms
     이름을 적은 화면만 가져온다. 적지 않으면 달라진 화면을 모두 가져온다. 글꼴이 다른 컴퓨터에서 찍으면
     바뀌지 않은 화면도 조금씩 달라지므로, 그때는 실제로 바뀐 화면의 이름을 적는다.
  2. PPTX 만 다시 맞출 때:
     python3 scripts/manual_images.py

Pillow 와 python-pptx 가 필요하다. CI 에서는 실행하지 않는다.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
from functools import cache
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw
from pptx import Presentation
from pptx.util import Emu

ROOT = Path(__file__).resolve().parent.parent
CAPTURES = ROOT / ".wrangler" / "manual"
MANUAL = ROOT / "public" / "manual"
TARGETS = ROOT / "scripts" / "manual_targets.json"
DECK = MANUAL / "DutchDay_사용자_매뉴얼_v3.pptx"

# 화면 크기와 테두리는 CSS px 이다. ManualPage 의 프레임(너비 256, 테두리 8, 모서리 24)과 같은 비율이다.
SCREEN = (390, 844)
SCALE = 2
BEZEL = 13
RADIUS = 39
BODY = (SCREEN[0] + BEZEL * 2, SCREEN[1] + BEZEL * 2)
INK = (15, 23, 42)

# 번호 상자가 대상보다 위아래, 좌우로 얼마나 큰지, 화면 가장자리에서 얼마나 떨어지는지(CSS px).
# 옆에 다른 대상이 가까이 있으면 좌우도 위아래만큼만 키운다.
PAD_Y = 3
PAD_X = 6
EDGE = 8

# PPTX 의 그림 이름 → 화면. 그림 이름은 슬라이드 순서를 바꿔도 그대로다.
PICTURES = {
    "Phone screenshot 4": "home",
    "Phone screenshot 6": "account",
    "Phone screenshot 7": "room-defaults",
    "Phone screenshot 8": "removed-rooms",
    "Phone screenshot 9": "quick-start",
    "Phone screenshot 11": "quick-expense",
    "Phone screenshot 12": "quick-share",
    "Phone screenshot 14": "create-room",
    "Phone screenshot 15": "add-expense",
    "Phone screenshot 17": "settlement",
    "Phone screenshot 18": "transfer",
    "Phone screenshot 20": "prepaid",
    "Phone screenshot 22": "share-result",
    "Phone screenshot 23": "room-settings",
    "Phone screenshot sign-up": "sign-up",
    "Phone screenshot invite": "invite",
    "Phone screenshot receive": "receive",
    "Phone screenshot room-links": "room-links",
    "Phone screenshot recent-rooms": "recent-rooms",
    "Phone screenshot notifications": "notifications",
    "Phone screenshot merge-local": "merge-local",
    "Phone screenshot quick-save": "quick-save",
    "Phone screenshot host-link": "host-link",
    "Phone screenshot input-order": "input-order",
    "Phone screenshot foreign": "foreign",
    "Phone screenshot handover": "handover",
}


def import_captures(only: list[str]) -> None:
    """찍은 PNG 를 무손실 webp 로, 번호 자리를 저장소의 JSON 으로 옮긴다."""
    targets = json.loads((CAPTURES / "targets.json").read_text("utf-8"))
    if sorted(targets) != sorted(PICTURES.values()):
        sys.exit("찍은 화면이 매뉴얼에 쓰는 화면과 다릅니다.")
    if unknown := set(only) - set(targets):
        sys.exit(f"없는 화면: {sorted(unknown)}")
    if only:
        kept_boxes = json.loads(TARGETS.read_text("utf-8"))
        targets = {name: boxes if name in only else kept_boxes[name] for name, boxes in targets.items()}
    for name in only or targets:
        with Image.open(CAPTURES / f"{name}.png") as png:
            image = png.convert("RGB")
        check_size(name, image)
        kept = MANUAL / f"{name}.webp"
        if kept.exists():
            with Image.open(kept) as before:
                if ImageChops.difference(before.convert("RGB"), image).getbbox() is None:
                    continue  # 그대로인 화면은 파일도 건드리지 않는다.
        image.save(MANUAL / f"{name}.webp", lossless=True, quality=100, method=6)
    lines = [
        f"  {json.dumps(name)}: [\n"
        + ",\n".join(f"    {json.dumps(box)}" for box in boxes)
        + "\n  ]"
        for name, boxes in targets.items()
    ]
    TARGETS.write_text("{\n" + ",\n".join(lines) + "\n}\n", "utf-8")


def check_size(name: str, image: Image.Image) -> None:
    expected = tuple(side * SCALE for side in SCREEN)
    if image.size != expected:
        sys.exit(f"{name}: 크기가 {image.size} 입니다. {expected} 이어야 합니다.")


@cache
def rounded(size: tuple[int, int], radius: int) -> Image.Image:
    """모서리가 매끄러운 둥근 사각형 마스크."""
    fine = 4
    mask = Image.new("L", (size[0] * fine, size[1] * fine), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, mask.width - 1, mask.height - 1), radius * fine, fill=255
    )
    return mask.resize(size, Image.Resampling.LANCZOS)


def phone(name: str) -> bytes:
    """모든 화면에 같은 좌표의 테두리와 둥근 모서리를 씌운 PNG."""
    with Image.open(MANUAL / f"{name}.webp") as webp:
        screen = webp.convert("RGB")
    check_size(name, screen)
    size = (BODY[0] * SCALE, BODY[1] * SCALE)
    body = Image.new("RGB", size, INK)
    inner = rounded(screen.size, (RADIUS - BEZEL) * SCALE)
    body.paste(screen, (BEZEL * SCALE, BEZEL * SCALE), inner)
    body.putalpha(rounded(size, RADIUS * SCALE))
    # 보이지 않는 모서리의 색을 테두리와 맞춘다. 줄여 그릴 때 가장자리에 다른 색이 배지 않는다.
    alpha = body.getchannel("A")
    clear = ImageChops.invert(alpha.point(lambda value: 255 if value else 0))
    body.paste((*INK, 0), mask=clear)
    out = io.BytesIO()
    body.save(out, "PNG", optimize=True)
    return out.getvalue()


def highlight_box(target: list[int], others: list[list[int]]) -> tuple[int, int, int, int]:
    """번호 상자의 왼쪽, 위, 오른쪽, 아래(화면 안의 CSS px)."""
    x, y, width, height = target
    beside = any(
        top < y + height
        and y < top + tall
        and max(x - left - wide, left - x - width) < PAD_X * 2
        for left, top, wide, tall in others
    )
    pad = PAD_Y if beside else PAD_X
    return (
        max(EDGE, x - pad),
        max(EDGE, y - PAD_Y),
        min(SCREEN[0] - EDGE, x + width + pad),
        min(SCREEN[1] - EDGE, y + height + PAD_Y),
    )


def place_marks(slide_number: int, shapes: dict, picture, boxes: list[list[int]]) -> None:
    unit = picture.height / BODY[1]
    numbers = {int(name.split()[1]) for name in shapes if re.fullmatch(r"Highlight \d+", name)}
    if numbers != set(range(1, len(boxes) + 1)):
        sys.exit(f"슬라이드 {slide_number}: 번호 {sorted(numbers)}와 자리 {len(boxes)}개가 다릅니다.")
    sides: dict[bool, list[tuple[int, int]]] = {True: [], False: []}
    for number, target in enumerate(boxes, 1):
        left, top, right, bottom = (
            round(offset + (BEZEL + value) * unit)
            for offset, value in zip(
                (picture.left, picture.top, picture.left, picture.top),
                highlight_box(target, [box for box in boxes if box is not target]),
                strict=True,
            )
        )
        mark, leader, badge = (
            shapes[f"{kind} {number}"] for kind in ("Highlight", "Leader", "Phone badge")
        )
        middle = (top + bottom) // 2
        mark.left, mark.top = Emu(left), Emu(top)
        mark.width, mark.height = Emu(right - left), Emu(bottom - top)
        if badge.top + badge.height <= picture.top:
            # 좌우 어느 쪽에서 이어도 다른 글자를 지나는 자리는 번호를 휴대폰 위에 둔다.
            center = (left + right) // 2
            badge.left = Emu(center - badge.width // 2)
            leader.left, leader.top = Emu(center), Emu(badge.top + badge.height)
            leader.width, leader.height = Emu(0), Emu(top - badge.top - badge.height)
            continue
        badge.top = Emu(middle - badge.height // 2)
        on_left = badge.left < picture.left
        start = badge.left + badge.width if on_left else right
        end = left if on_left else badge.left
        leader.left, leader.top = Emu(start), Emu(middle)
        leader.width, leader.height = Emu(end - start), Emu(0)
        sides[on_left].append((badge.top, badge.top + badge.height))
    for badges in sides.values():
        badges.sort()
        if any(below[0] < above[1] for above, below in zip(badges, badges[1:])):
            sys.exit(f"슬라이드 {slide_number}: 번호가 서로 겹칩니다.")


def update_deck(path: Path) -> None:
    targets = json.loads(TARGETS.read_text("utf-8"))
    deck = Presentation(str(path))
    used = set()
    for slide_number, slide in enumerate(deck.slides, 1):
        pictures = [shape for shape in slide.shapes if shape.name in PICTURES]
        for picture in pictures:
            name = PICTURES[picture.name]
            used.add(name)
            blip = picture._element.blipFill.find(
                "{http://schemas.openxmlformats.org/drawingml/2006/main}blip"
            )
            key = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
            old = blip.get(key)
            _, new = slide.part.get_or_add_image_part(io.BytesIO(phone(name)))
            blip.set(key, new)
            if new != old:
                slide.part.drop_rel(old)
            picture.width = Emu(round(picture.height * BODY[0] / BODY[1]))
            for outline in slide.shapes:
                if outline.name == "Phone outline" and outline.left == picture.left:
                    outline.width = picture.width
                    outline.adjustments[0] = RADIUS / BODY[0]
        if len(pictures) == 1:
            shapes = {shape.name: shape for shape in slide.shapes}
            place_marks(slide_number, shapes, pictures[0], targets[PICTURES[pictures[0].name]])
    if used != set(PICTURES.values()):
        sys.exit(f"PPTX 에 없는 화면: {sorted(set(PICTURES.values()) - used)}")
    deck.save(str(path))


def main() -> None:
    parser = argparse.ArgumentParser(description="매뉴얼 그림을 웹과 PPTX 에 맞춘다.")
    parser.add_argument(
        "--import-captures", nargs="*", metavar="화면", help="새로 찍은 화면부터 가져온다"
    )
    only = parser.parse_args().import_captures
    if only is not None:
        import_captures(only)
    update_deck(DECK)


if __name__ == "__main__":
    main()
