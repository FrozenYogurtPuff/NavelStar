"""长 TXT 拆章要快（单子 order-be-txt 四，EXP-BATCH3 单 8 · T11）。

~~编号检查找前后邻居时每一步现数一遍前面有几个卷~~：卷首卷尾那一章往前往后扫过别的卷，扫的每一步都从头数，O(卷 × 章²)，
4000 章 / 40 卷拆一遍 46.7 秒；预览里每点一次「提为章 / 降为正文」再拆一遍，导入又拆一遍。现在卷号一次算好、邻居二分找。
结果和改之前逐字一样：另外对拍过（报告 `worker-out/txt/report-be-txt.md`），这里只钉时间和形状。
"""
from __future__ import annotations

import time

from backend.txt_import import split_manuscript

DIGITS = "零一二三四五六七八九"


def _cn(n: int) -> str:
    parts: list[str] = []
    zero = False
    for value, unit in [(1000, "千"), (100, "百"), (10, "十"), (1, "")]:
        digit = n // value % 10
        if digit:
            if zero:
                parts.append("零")
                zero = False
            parts.append(DIGITS[digit] + unit)
        elif parts:
            zero = True
    text = "".join(parts)
    return text[1:] if text.startswith("一十") else text


def _four_thousand_chapters() -> str:
    lines: list[str] = []
    for i in range(1, 4001):
        if i % 100 == 1:
            lines.append(f"第{_cn(i // 100 + 1)}卷 卷名{i // 100 + 1}")
        lines.append(f"第{_cn(i)}章 标题{i}")
        lines.append("林七抬头看了一眼天色，长街尽头的灯笼一盏一盏地灭了下去。")
    return "\n".join(lines)


def test_splitting_four_thousand_chapters_in_forty_volumes_takes_under_two_seconds() -> None:
    text = _four_thousand_chapters()
    start = time.perf_counter()
    result = split_manuscript(text)
    seconds = time.perf_counter() - start
    assert len(result["volumes"]) == 40 and len(result["chapters"]) == 4000 and result["rejected"] == []
    assert [chapter["title"] for chapter in result["chapters"][99:101]] == ["标题100", "标题101"]
    assert result["chapters"][100]["volumeIndex"] == 1
    # 变异点：照旧每一步现数前面有几个卷，这一份要四十多秒。
    assert seconds < 2.0, f"拆 4000 章用了 {seconds:.2f} 秒"
