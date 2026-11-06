"""AI 改稿不盖作者后来写的字（EXP-BATCH2 单 2 · H1，作者 11-03 定 D-1）：前后端接这一单的几样名字，后端这几处等于 `contracts/no-overwrite.json`。

前端那一半（采纳时逐段比、名单外的类替 AI 按的那只手不按「覆盖应用」）照同一份认；这里只钉后端：段号类提议记原文的那一格叫什么、AI 和替身
替作者采纳时「原文已变」回哪个 code 哪一句、前端报「没成、原文已变」的那一格。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from backend import adopt
from backend.agent_tools import PARAGRAPH_TEXTS
from backend.app import AiDecisionMissBody, AutoStepBody, create_app
from backend.response_models import AdoptRefusal

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "no-overwrite.json").read_text(encoding="utf-8"))
AUTO_NEEDS_AUTHOR: dict[str, Any] = CONTRACT["autoStep"]["needsAuthor"]
AUTO_BODY = {"goal": "写完第三章", "runId": "run-1", "step": 1}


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


def test_the_auto_step_route_in_the_contract_is_the_one_the_app_serves() -> None:
    method, path = AUTO_NEEDS_AUTHOR["route"].split(" ", 1)
    served = {(one_method, getattr(route, "path", None)) for route in create_app().routes for one_method in getattr(route, "methods", None) or ()}
    assert (method, path) in served


def test_the_auto_step_body_takes_the_needs_author_cell_named_and_shaped_as_in_the_contract() -> None:
    """拿合同那几格真造请求体交给后端那个模型（H1 跟进单）：格子叫什么、每一条有哪几格、最多几条、why 最长多少都照合同；不带、给 null 是老请求。"""
    key, row = AUTO_NEEDS_AUTHOR["key"], {name: f"{name}-1" for name in AUTO_NEEDS_AUTHOR["item"]}
    body = AutoStepBody.model_validate({**AUTO_BODY, key: [row]})
    assert [one.model_dump() for one in getattr(body, key)] == [row]
    assert getattr(AutoStepBody.model_validate(AUTO_BODY), key) is None
    assert getattr(AutoStepBody.model_validate({**AUTO_BODY, key: None}), key) is None
    assert getattr(AutoStepBody.model_validate({**AUTO_BODY, key: []}), key) == []
    AutoStepBody.model_validate({**AUTO_BODY, key: [row] * AUTO_NEEDS_AUTHOR["maxItems"]})
    with pytest.raises(ValidationError):
        AutoStepBody.model_validate({**AUTO_BODY, key: [row] * (AUTO_NEEDS_AUTHOR["maxItems"] + 1)})
    AutoStepBody.model_validate({**AUTO_BODY, key: [{**row, "why": "字" * AUTO_NEEDS_AUTHOR["maxWhy"]}]})
    with pytest.raises(ValidationError):
        AutoStepBody.model_validate({**AUTO_BODY, key: [{**row, "why": "字" * (AUTO_NEEDS_AUTHOR["maxWhy"] + 1)}]})
    # 每一条只认合同那几格：多一格、少一格、空串都不认（请求体是 StrictRequest，多带一格整个请求 422）。
    with pytest.raises(ValidationError):
        AutoStepBody.model_validate({**AUTO_BODY, key: [{**row, "extra": "x"}]})
    for name in AUTO_NEEDS_AUTHOR["item"]:
        with pytest.raises(ValidationError):
            AutoStepBody.model_validate({**AUTO_BODY, key: [{other: value for other, value in row.items() if other != name}]})
        with pytest.raises(ValidationError):
            AutoStepBody.model_validate({**AUTO_BODY, key: [{**row, name: ""}]})
