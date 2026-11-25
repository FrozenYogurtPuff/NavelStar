"""单 COPYSET（`orders/order-copy-settings-measure.md`，作者 11-25「都做」）后端那几句：让作者去设置里改的话一律「前往设置」，
~~「去设置里选」「去「设置 · 模型」看一眼…」「先在「设置」里的…」~~（不像常见软件的说法；对话停用时那颗按钮同时改叫「前往设置」）。

1. 这本书指定的模型本机没有（`settings._qualified`）：「……请前往设置重新选择」。这一句现在只在 `_view_model` 里被接住、不上屏
   （读设置时认不出的模型原样留着）；字照样钉住，免得哪天接上屏又是口语。
2. 作品文件夹找不到（`works_root_missing_detail`，新建 / 导入那几条 409 的 `detail`）：「请前往「设置 · 作品文件夹」……」。
3. 索引、记账、做地图、正文模型那几句服务商出错的话：「请前往「设置 · 模型」检查索引模型 / 正文模型。」
"""
from __future__ import annotations

from pathlib import Path

import pytest

from backend import organizer, settings, writer
from backend.run_errors import PROVIDER_AUTH, PROVIDER_NOT_FOUND


def test_book_model_missing_sentence_says_go_to_settings() -> None:
    with pytest.raises(settings.ModelUnavailableError) as raised:
        settings._qualified("本机没有的模型", [])
    assert str(raised.value) == "这本书指定的模型本机没有，请前往设置重新选择"


def test_works_root_missing_sentence_says_go_to_settings() -> None:
    root = Path("/不在的/书")
    said = settings.works_root_missing_detail(root, "settings", "新建")
    assert said == f"作品文件夹 {root} 找不到了。请前往「设置 · 作品文件夹」换一个已有的文件夹，或者改回用 data，再新建。"


TABLES: list[tuple[str, dict[str, str], str]] = [
    ("organizer", organizer.ERROR_SENTENCES, "索引模型"),
    ("ledger", organizer.LEDGER_ERROR_SENTENCES, "索引模型"),
    ("map", organizer.MAP_ERROR_SENTENCES, "索引模型"),
    ("writer", writer.ERROR_SENTENCES, "正文模型"),
]


@pytest.mark.parametrize(("table", "sentences", "model"), TABLES, ids=[one[0] for one in TABLES])
def test_provider_errors_say_go_to_settings(table: str, sentences: dict[str, str], model: str) -> None:
    for code in (PROVIDER_AUTH, PROVIDER_NOT_FOUND):
        assert sentences[code].endswith(f"请前往「设置 · 模型」检查{model}。"), (table, code, sentences[code])
    for code, said in sentences.items():
        assert "去「设置" not in said and "去设置" not in said and "看一眼" not in said, (table, code, said)
