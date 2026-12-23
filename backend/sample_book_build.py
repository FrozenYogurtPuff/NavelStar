"""生成 `backend/seed/sample_book.json`：书架上「打开示例书」那一本《巡夜录》（CHAPTERSTATE 第 3 节）。开发时跑一次，产物进库：

    python3 -m backend.sample_book_build            # 重写 seed/sample_book.json

~~`--check` 只比不写~~：这一趟里的轮次 id、提议 id、工具调用 id 是产品每跑一次现发的，两次生成逐字必不相同，比不出东西。底稿和产物对不对得上
由 `tests/test_sample_book.py` 核（正文、章纲、节拍、状态逐章比底稿，两条提议能应用、能撤回）。

**协作对话是产品自己写出来的**，这里不拼协作库的行：拿底稿（`sample_book_source`）造一本书，用一个照稿子说话的脚本模型走一轮真的
`/agent/chat`（同 `e2e_fixture.create_tool_rounds_fixture`：提议走产品的 `propose_*` 工具），再照卡上「应用」那一路（`POST /change-items/adopt`）
应用该应用的那一条。然后把书（应用之后的样子）和协作库里的行原样导出来。打开示例书时（`sample_book.create_sample_book`）照这一份建书、把行插回
协作库、时间挪到「现在」——不需要配模型，提议照样点得开、应用得了、撤回得了。

导出时换掉的只有三样：时间（全换成相对「记下来那一刻」的偏移，见 `sample_book.TIME`）、脚本模型的名字（换成 `sample_book.MODEL_LABEL`）、
这一趟随手起的 id（运行 id、批号）照原样留着——它们只在这一本书里用。
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import tempfile
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any

from . import sample_book_source as src
from .sample_book import COLLAB_SKIPPED_TABLES, SAMPLE_BOOK_PATH, encode_collab_value

# 种子里每一类的形状照老示例书（`seed/sample_work.json`、`storage._insert_seed`）。


def _utf16_len(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def base_seed() -> dict[str, Any]:
    """底稿拼成种子（应用那一条之前的书）。节拍的「第几段到第几段」换成正文里的偏移（UTF-16，同前端）。"""
    chapters: list[dict[str, Any]] = []
    positions: dict[str | None, int] = {}
    for chapter in src.CHAPTERS:
        paragraphs: list[str] = chapter["paragraphs"]
        text = "\n".join(paragraphs)
        starts: list[int] = []
        at = 0
        for paragraph in paragraphs:
            starts.append(at)
            at += _utf16_len(paragraph) + 1
        beats = [
            {
                "id": beat["id"], "position": index, "title": beat["title"],
                "range": {"start": starts[beat["from"]], "end": starts[beat["to"]] + _utf16_len(paragraphs[beat["to"]])},
                "color": beat["color"], "tailFollowing": bool(beat.get("tailFollowing", False)),
            }
            for index, beat in enumerate(chapter["beats"])
        ]
        volume = chapter["volumeId"]
        position = positions.get(volume, 0)
        positions[volume] = position + 1
        chapters.append({
            "id": chapter["id"], "volumeId": volume, "position": position, "title": chapter["title"], "text": text,
            "outline": chapter["outline"], "timePointId": chapter["timePointId"], "status": chapter.get("status", "draft"),
            "beats": beats,
        })

    def numbered(rows: list[dict[str, Any]], *group: str) -> list[dict[str, Any]]:
        counters: dict[tuple[Any, ...], int] = {}
        out = []
        for row in rows:
            key = tuple(row.get(name) for name in group)
            out.append({**row, "position": counters.get(key, 0)})
            counters[key] = counters.get(key, 0) + 1
        return out

    nodes = [
        {**node, "textRefs": [{**ref, "position": index} for index, ref in enumerate(node["textRefs"])]}
        for node in numbered(src.NODES, "lineId", "parentId")
    ]
    return {
        "title": src.TITLE,
        "volumes": numbered(src.VOLUMES),
        "chapters": chapters,
        "timeNodes": numbered(src.TIME_NODES, "parentId"),
        "lines": numbered(src.LINES),
        "nodes": nodes,
        "materials": numbered(src.MATERIALS),
        "concepts": src.CONCEPTS,
        "relations": src.RELATIONS,
    }


def _scripted_model() -> Any:
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    cursor = 0

    async def reply(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        # 一轮收完，后端拿同一个模型起对话标题（`thread_title`）：照它要的格式答一个。
        if "【现在的标题】" in str(messages):
            yield json.dumps({"keep": False, "title": src.THREAD_TITLE}, ensure_ascii=False)
            return
        if cursor < len(src.PROPOSALS):
            call = src.PROPOSALS[cursor]
            cursor += 1
            yield {0: DeltaToolCall(name=str(call["tool"]), json_args=json.dumps(call["args"], ensure_ascii=False))}
        else:
            yield src.AI_REPLIES

    def answer(messages: Any, _info: Any) -> Any:
        """不走流式的那一种只有起标题那一下（`thread_title._ask` 用 `Agent.run`）。"""
        from pydantic_ai.messages import ModelResponse, TextPart

        return ModelResponse(parts=[TextPart(json.dumps({"keep": False, "title": src.THREAD_TITLE}, ensure_ascii=False))])

    return FunctionModel(function=answer, stream_function=reply)


def _run_conversation(package: Path) -> None:
    """走一轮真的 `/agent/chat`（脚本模型），再照卡上「应用」那一路应用该应用的那几条。"""
    import os

    from . import agent as agent_module
    from .e2e_fixture import _agent_app, fixture_client
    from .page_key import DEV_ENV

    model = _scripted_model()
    previous = agent_module.configured_model
    previous_key = os.environ.get(DEV_ENV)
    agent_module.configured_model = lambda choice=None: model
    # 扮网页那一路（同 e2e 夹具）：这一趟自己起的应用认一把只在这里用的开发钥匙。
    os.environ[DEV_ENV] = "sample-book-build"
    os.environ.setdefault("PYDANTIC_AI_NO_BANNER", "1")
    try:
        with fixture_client(_agent_app(str(package))) as client:
            response = client.post(
                "/agent/chat",
                headers={
                    "x-agent-thread-id": src.THREAD_ID,
                    "x-agent-focus": json.dumps({"kind": "chapter", "id": "c6"}, separators=(",", ":")),
                    "x-agent-now-time-id": "t5",
                },
                json={
                    "threadId": src.THREAD_ID, "runId": "sample-round-1",
                    "messages": [{"id": "sample-author-1", "role": "user", "content": src.AUTHOR_SAYS}],
                    "tools": [], "context": [], "forwardedProps": {},
                },
            )
            if response.status_code != 200:
                raise RuntimeError(f"sample round failed: {response.status_code} {response.text[:300]}")
            items = client.get("/change-items", params={"threadId": src.THREAD_ID}).json()
            if len(items) != len(src.PROPOSALS):
                raise RuntimeError(f"sample round made {len(items)} proposals, expected {len(src.PROPOSALS)}")
            # 等这一轮起完标题再往下（同前端那一下 `GET …/runs/{runId}/title`）。
            client.get(f"/agent/threads/{src.THREAD_ID}/runs/sample-round-1/title")
            # 提议按清单上的先后记：第 n 条对应 PROPOSALS[n]。
            ordered = sorted(items, key=lambda item: int(item["position"]))
            for item, spec in zip(ordered, src.PROPOSALS, strict=True):
                if not spec["applied"]:
                    continue
                adopted = client.post("/change-items/adopt", json={"itemIds": [item["id"]]})
                results = adopted.json().get("results", []) if adopted.status_code == 200 else []
                if adopted.status_code != 200 or not results or results[0].get("outcome") != "adopted":
                    raise RuntimeError(f"sample adoption failed: {adopted.status_code} {adopted.text[:300]}")
    finally:
        agent_module.configured_model = previous
        if previous_key is None:
            os.environ.pop(DEV_ENV, None)
        else:
            os.environ[DEV_ENV] = previous_key


def _collab_rows(package: Path) -> dict[str, list[dict[str, Any]]]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        conn.row_factory = sqlite3.Row
        tables = [str(row[0]) for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
        out: dict[str, list[dict[str, Any]]] = {}
        for table in tables:
            if table in COLLAB_SKIPPED_TABLES or table.startswith("sqlite_"):
                continue
            rows = [dict(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY rowid")]
            if rows:
                out[table] = rows
        return out


def build() -> dict[str, Any]:
    """造一本、跑那一轮、应用那一条，导出成 `sample_book.json` 的内容。"""
    from .storage import create_package, open_package

    with tempfile.TemporaryDirectory(prefix="navelstar-sample-") as folder:
        package = Path(folder) / f"{src.TITLE}.navelstar"
        create_package(package, base_seed())
        _run_conversation(package)
        seed = base_seed()
        with open_package(package) as conn:
            revision = int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])
            stored = {str(row["id"]): row for row in conn.execute("SELECT id, text, version FROM chapter")}
            beats = {str(row["id"]): row for row in conn.execute("SELECT id, range_start, range_end FROM beat")}
        versions: dict[str, int] = {}
        for chapter in seed["chapters"]:
            row = stored[chapter["id"]]
            chapter["text"] = str(row["text"])
            if int(row["version"]):
                versions[chapter["id"]] = int(row["version"])
            for beat in chapter["beats"]:
                one = beats[beat["id"]]
                beat["range"] = None if one["range_start"] is None else {"start": int(one["range_start"]), "end": int(one["range_end"])}
        collab = _collab_rows(package)
    stamps = sorted(stamp for rows in collab.values() for row in rows for stamp in _stamps(row))
    recorded = stamps[-1] if stamps else None
    return {
        "note": "生成自 backend/sample_book_source.py（python3 -m backend.sample_book_build）；别手改。",
        "work": seed,
        "revision": revision,
        "chapterVersions": versions,
        "collab": {
            table: [{key: encode_collab_value(value, recorded) for key, value in row.items()} for row in rows]
            for table, rows in collab.items()
        },
    }


def _stamps(row: dict[str, Any]) -> list[str]:
    from .sample_book import TIMESTAMP

    found: list[str] = []
    for value in row.values():
        if isinstance(value, str):
            found.extend(match.group(0) for match in TIMESTAMP.finditer(value))
    return found


def _rendered(data: dict[str, Any]) -> str:
    return json.dumps(data, ensure_ascii=False, indent=1, sort_keys=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    argparse.ArgumentParser(description=__doc__).parse_args(argv)
    SAMPLE_BOOK_PATH.write_text(_rendered(build()), encoding="utf-8")
    print(f"wrote {SAMPLE_BOOK_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
