"""结构族 11 条回归剧本。key 只从环境变量取，绝不落进仓库。

为什么不改 regression10.py：那 10 条「一字未改」跑了五跑，趋势表的全部意义
就建立在这上面。本文件与它并列，专打那 11 个从没被真模型调用过的工具。
"""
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

# 题目一律用作者的话，不出现工具名。expect 是判卷用的，不进提示词。
SCRIPT = [
    (11, "t2", "在「名册被点」后面加一个时刻，叫「墨迹未干」，说明是沈砚发现那个墨点还没干的那一夜。",
     "propose_time_point_add", "新增时刻"),
    (12, "t3", "「南市火后」这个时刻排错了，它应该在「青绫抵司」前面。挪一下。",
     "propose_time_point_move", "移动时刻"),
    (13, "t5", "「结案前夜」这个名字太平了，改叫「结案前一夜的雨」，描述补一句说明那晚在下雨。",
     "propose_time_point_rename", "改时刻名"),
    (14, "t1", "「三年前」这个时刻我不要了，删掉。",
     "propose_time_point_remove", "删时刻"),
    (15, "t5", "沈砚这张卡，过了「结案前夜」就不该再在场了。把这个范围设一下。",
     "propose_card_existence", "卡片存在区间"),
    (16, "t3", "主线里「青绫私信」底下再挂一条，叫「谁递的信」，正文写清这条是要查递信的人是谁。",
     "propose_plan_node_add", "新增计划节点"),
    (17, "t4", "「青绫私信」这个计划节点整条都不要了，底下挂着的「南市放火」也一起删。",
     "propose_plan_node_remove", "删计划节点及子树"),
    (18, "t4", "「当众揭穿」在同一层里的位置不对，它应该紧跟在「沈砚入巡夜司」后面。挪一下，别换故事线也别换父节点。",
     "propose_plan_node_move", "同层移动计划节点"),
    (19, "t3", "沈砚和北衙之间该有一条关系：他手上这桩案子的旧档就是北衙抄的。加一条。",
     "propose_relation_add", "新增关系卡"),
    (20, "t2", "沈砚「怀疑」程录事这条关系，现在这个时候还不成立，把这条关系删掉。",
     "propose_relation_remove", "删关系卡"),
    (21, "t5", "我要开始写第六章「对质」了。按此刻算，第六章能参考到的上下文清单里都有哪些条目？",
     "read_context_list", "重算上下文清单"),
]

client = TestClient(create_app(pkg))
out = []
for no, now, question, expect, probing in SCRIPT:
    thread = f"s{no}"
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
                              "result_head": json.dumps(json.loads(result_json), ensure_ascii=False)[:300]})
    except Exception as exc:
        calls = [{"name": f"<读 collab 失败: {exc}>"}]

    text = ""
    for line in body.splitlines():
        if '"type":"TEXT_MESSAGE_CONTENT"' in line or '"delta"' in line:
            try:
                text += json.loads(line[line.index("{"):]).get("delta", "")
            except Exception:
                pass
    hit = expect in [c["name"] for c in calls]
    out.append({"no": no, "now": now, "probing": probing, "question": question,
                "expect": expect, "hit": hit, "status": status, "elapsed_s": elapsed,
                "n_calls": len(calls), "calls": calls, "answer": text[:900],
                "body_head": body[:300] if status != 200 else ""})
    print(f"[{no}] {probing} status={status} {elapsed}s calls={len(calls)} "
          f"命中={'是' if hit else '否'} {[c['name'] for c in calls]}", flush=True)

Path(sys.argv[2]).write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
hits = sum(1 for x in out if x["hit"])
print(f"WROTE {sys.argv[2]}  命中 {hits}/{len(out)}  总调用 {sum(x['n_calls'] for x in out)}")
