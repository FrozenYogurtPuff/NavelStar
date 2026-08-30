from __future__ import annotations

import re
from pathlib import Path

import pytest

from backend.storage import sample_seed, seed_package

REPO_ROOT = Path(__file__).resolve().parents[2]
TYPES_TS = REPO_ROOT / "frontend" / "src" / "types.ts"


@pytest.fixture
def seeded(tmp_path: Path) -> Path:
    """A package holding the checked-in 《巡夜录》 sample."""
    package = tmp_path / "巡夜录.navelstar"
    seed_package(package)
    return package


@pytest.fixture
def seed() -> dict:
    return sample_seed()


def work_keys_from_types_ts() -> set[str]:
    """The field names of `Work` in `frontend/src/types.ts`.

    Parsed rather than copied so the contract test fails when the front end
    changes the aggregate's shape without the backend following.
    """
    if not TYPES_TS.is_file():
        pytest.skip("frontend/src/types.ts is not present in this checkout")
    block = re.search(r"export type Work = \{(.*?)\n\};", TYPES_TS.read_text(encoding="utf-8"), re.DOTALL)
    assert block is not None, "could not find `export type Work` in types.ts"
    return set(re.findall(r"^\s*(\w+)\??:", block.group(1), re.MULTILINE))


def paragraph_ranges(text: str) -> list[tuple[int, int]]:
    """Mirror of `manuscriptParagraphRanges` (`frontend/src/manuscript.ts:39`).

    换行即分段——单个 `\n` 也算分隔。跟前端那条 `separator` 一起改的。
    """
    if not text:
        return []
    ranges: list[tuple[int, int]] = []
    start = 0
    for match in re.finditer(r"\n(?:[\t ]*\n)*", text):
        if match.start() > start:
            ranges.append((start, match.start()))
        start = match.end()
    if start < len(text):
        ranges.append((start, len(text)))
    return ranges
