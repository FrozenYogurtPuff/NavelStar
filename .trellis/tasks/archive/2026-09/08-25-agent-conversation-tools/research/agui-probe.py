import asyncio, json, tempfile, pathlib
from unittest.mock import patch
from pydantic_ai.models.test import TestModel
from starlette.requests import Request
from backend.storage import create_package, sample_seed
from backend import agent as A

base = pathlib.Path(tempfile.mkdtemp()); pkg = base/"x.navelstar"
create_package(pkg, sample_seed())
body = json.dumps({"threadId":"t1","runId":"r1","state":{},
  "messages":[{"id":"m1","role":"user","content":"沈砚是谁？"}],
  "tools":[],"context":[],"forwardedProps":{}}).encode()

def make_receive():
    n = {"i": 0}
    async def receive():
        n["i"] += 1
        if n["i"] == 1:
            return {"type":"http.request","body":body,"more_body":False}
        await asyncio.sleep(3600)   # 不要伪造断开，否则流会被当成客户端走了
        return {"type":"http.disconnect"}
    return receive

scope = {"type":"http","method":"POST","path":"/agent/chat",
         "headers":[(b"content-type",b"application/json")],"query_string":b"","app":None}

async def main():
    req = Request(scope, make_receive())
    with patch.object(A, "configured_model", lambda: TestModel()):
        resp = await A.dispatch(req, str(pkg), thread_id="t1", now_time_id=None, focus={"chapterId":"c1"})
    print("响应:", type(resp).__name__, "status:", getattr(resp,"status_code","?"))
    chunks=[]
    async def send(msg):
        if msg["type"]=="http.response.body" and msg.get("body"): chunks.append(msg["body"])
    await asyncio.wait_for(resp(scope, make_receive(), send), timeout=40)
    raw=b"".join(chunks).decode(errors="replace")
    kinds=[]
    for line in raw.splitlines():
        if line.startswith("data:"):
            try: kinds.append(json.loads(line[5:]).get("type"))
            except Exception: pass
    print("事件总数:", len(kinds))
    print("事件种类:", sorted(set(kinds)))
    print("协作库建了吗:", (pkg/"collab.sqlite3").exists())

try:
    asyncio.run(asyncio.wait_for(main(), timeout=80))
except asyncio.TimeoutError:
    print("超时 —— 这条路跑不通")
