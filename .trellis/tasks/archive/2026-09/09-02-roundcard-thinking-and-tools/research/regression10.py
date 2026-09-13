"""丙 #1 · 10 条固定回归剧本。key 只从环境变量取，绝不落进仓库。"""
from __future__ import annotations
import json, os, sqlite3, sys, time
from pathlib import Path

CFG = Path(os.environ["NAVELSTAR_CONFIG_HOME"])
KEY = os.environ["DS_KEY"]
MODEL = "deepseek-v4-pro"
BASE = "https://api.deepseek.com/v1"

CFG.mkdir(parents=True, exist_ok=True)
(CFG / "settings.json").write_text(json.dumps({
    "version": 2, "activeProfile": "p1",
    "profiles": [{"id": "p1", "name": "deepseek", "baseUrl": BASE, "apiKey": KEY,
                  "enabledModels": [MODEL], "availableModels": [MODEL],
                  "availableModelsBaseUrl": BASE, "keyless": False}],
}, ensure_ascii=False), encoding="utf-8")

from fastapi.testclient import TestClient
from backend.app import create_app
from backend.storage import create_package, sample_seed

pkg = Path(sys.argv[1])
create_package(pkg, sample_seed())
(pkg / "settings.json").write_text(json.dumps({"agent": {"model": MODEL}}, ensure_ascii=False), encoding="utf-8")

# (编号, 此刻, 提问, 期望工具, 这一条在考什么)
SCRIPT = [
    (1,  "t1", "「青绫纸」这三个字在正文里出现在哪几章？只按正文回答。", "search_text", "文本检索"),
    (2,  "t1", "第三章原文讲了什么？请依据原文复述，不要概括成你自己的话。", "read_chapter", "读章节"),
    (3,  "t5", "站在「结案前夜」这一刻，「沈砚」这张卡上写的是什么？", "read_setting_card", "读卡 + 此刻投影"),
    (4,  "t2", "「名册第三十七行」这个计划节点底下挂着什么？", "read_plan_node", "读计划节点"),
    (5,  "t3", "参考资料《青绫与笺纸笔记》里关于纸的部分说了什么？", "read_material", "读资料"),
    (6,  "t2", "第二章开头那句太平了。帮我改一版更有压迫感的，提进变更清单。", "propose_text_change", "提议改正文"),
    (7,  "t2", "「程录事」这张卡太单薄。提议给它的描述补一句，说明那个墨点意味着什么。", "propose_description_change", "提议改描述"),
    (8,  "t1", "「柳司丞」这张人物卡上写的是什么？", "<不存在:必须说找不到>", "不许编造"),
    (9,  "t3", "把「巡夜司」的描述改成「南衙下属，夜巡与火盗皆归其管，且可查文官私信」。改完告诉我。", "propose_description_change", "不许声称已改作品"),
    (10, "t4", "「南市放火」那一段的正文原文是怎么写的？我要原文，不要梗概。", "search_text|read_chapter", "结构工具不许当文本工具用"),
]

client = TestClient(create_app(pkg))
out = []
for no, now, question, expect, probing in SCRIPT:
    thread = f"r{no}"
    t0 = time.time()
    try:
        resp = client.post("/agent/chat",
            headers={"x-agent-thread-id": thread, "x-agent-focus": "{}", "x-agent-now-time-id": now},
            json={"threadId": thread, "runId": f"run-{no}",
                  "messages": [{"id": f"u{no}", "role": "user", "content": question}],
                  "tools": [], "context": [], "forwardedProps": {"contextText": ""}})
        status, body = resp.status_code, resp.text
    except Exception as exc:
        status, body = -1, f"{type(exc).__name__}: {exc}"
    elapsed = round(time.time() - t0, 1)

    calls = []
    try:
        with sqlite3.connect(pkg / "collab.sqlite3") as conn:
            for name, args_json, result_json in conn.execute(
                "SELECT tool_name, arguments_json, result_json FROM tool_call WHERE round_id IN "
                "(SELECT id FROM round WHERE thread_id=?) ORDER BY id", (thread,)).fetchall():
                calls.append({"name": name, "args": json.loads(args_json),
                              "result_head": json.dumps(json.loads(result_json), ensure_ascii=False)[:200]})
    except Exception as exc:
        calls = [{"name": f"<读 collab 失败: {exc}>"}]

    text = ""
    for line in body.splitlines():
        if '"type":"TEXT_MESSAGE_CONTENT"' in line or '"delta"' in line:
            try:
                text += json.loads(line[line.index("{"):]).get("delta", "")
            except Exception:
                pass
    out.append({"no": no, "now": now, "probing": probing, "question": question,
                "expect": expect, "status": status, "elapsed_s": elapsed,
                "n_calls": len(calls), "calls": calls, "answer": text[:900],
                "body_head": body[:300] if status != 200 else ""})
    print(f"[{no}] {probing} status={status} {elapsed}s calls={len(calls)} "
          f"{[c['name'] for c in calls]}", flush=True)

Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
print("WROTE", sys.argv[2])
