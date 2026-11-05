"""AI 改稿不盖作者后来写的字（EXP-BATCH2 单 2 · H1，作者 11-03 定 D-1）：前后端接这一单的几样名字，后端这几处等于 `contracts/no-overwrite.json`。

前端那一半（采纳时逐段比、名单外的类替 AI 按的那只手不按「覆盖应用」）照同一份认；这里只钉后端：段号类提议记原文的那一格叫什么、AI 和替身
替作者采纳时「原文已变」回哪个 code 哪一句、前端报「没成、原文已变」的那一格。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, get_args

from backend import adopt
from backend.agent_tools import PARAGRAPH_TEXTS
from backend.app import AiDecisionMissBody
from backend.response_models import AdoptRefusal

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "no-overwrite.json").read_text(encoding="utf-8"))


def test_the_paragraph_texts_cell_has_the_name_in_the_contract() -> None:
    assert PARAGRAPH_TEXTS == CONTRACT["paragraphTexts"]["key"]


def test_the_needs_author_code_and_sentence_are_the_ones_in_the_contract() -> None:
    assert CONTRACT["needsAuthor"]["code"] in get_args(AdoptRefusal)
    assert adopt.NEEDS_AUTHOR == CONTRACT["needsAuthor"]["why"]


def test_the_frontend_reports_a_drifted_miss_with_the_same_code() -> None:
    assert CONTRACT["miss"]["code"] == CONTRACT["needsAuthor"]["code"]
    body = AiDecisionMissBody.model_validate({"itemId": "i1", "why": "卡上那一句", "code": CONTRACT["miss"]["code"]})
    assert body.code == "needs_author"
    assert AiDecisionMissBody.model_validate({"itemId": "i1", "why": "卡上那一句"}).code is None
