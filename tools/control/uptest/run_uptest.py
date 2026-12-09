"""真包跨版本升级演练：local-34（2a3546f）的 macos-arm64 包解到隔离文件夹，建一本书、存一份假模型配置，关掉；
把 local-35（63632bb）的包放进 update/，照作者的做法用 NavelStar.command 再起一次，看它自己换到新版本。
HOME 指到隔离文件夹，不碰 ./data、不碰用户目录。"""
from __future__ import annotations

import http.cookiejar
import json
import urllib.error
import os
import signal
import sqlite3
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

S = Path(sys.argv[1])
OLD = Path(sys.argv[2])
NEW = Path(sys.argv[3])
RUN = S / "run"
HOME = RUN / "NavelStar"
DATA = HOME / "data"
LOGS = S / "logs"
REC = S / "browser-opened.txt"
BOOK = "升级演练之书"


def handoff_cols(book: str) -> str:
    """协作记录库要等协作栏用过才建表（新建的书 collab.sqlite3 是 0 字节）：没建表时如实说探不到，别答「没有」（10-30）。"""
    rows = [r[1] for r in sqlite3.connect(f"file:{DATA / book / 'collab.sqlite3'}?immutable=1", uri=True)
            .execute("PRAGMA table_info(handoff)")]
    return "（协作记录库还没建表，探不到）" if not rows else str("unrecorded_prose" in rows)


def say(msg: str) -> None:
    print(msg, flush=True)


_JAR = http.cookiejar.CookieJar()
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(_JAR))
_BROWSER_PAGE_HEADERS = {"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}


def http(method: str, url: str, body=None, timeout: float = 30.0, extra_headers: dict[str, str] | None = None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": "application/json"} if body is not None else {}
    # 写接口还要带这个头（page_key.py 的 WRITE_HEADER，单子 WRITEHEADER）：照网页那样，写请求一律带上。
    if method.upper() in ("POST", "PUT", "PATCH", "DELETE"):
        headers["X-NavelStar-Write"] = "1"
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with _OPENER.open(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def env() -> dict:
    rec = S / "rec.sh"
    rec.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$1\" >> '{REC}'\n")
    rec.chmod(0o755)
    (S / "home").mkdir(exist_ok=True)
    (S / "tmp").mkdir(exist_ok=True)
    return {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(S / "home"), "TMPDIR": str(S / "tmp"),
            "BROWSER": str(rec), "LANG": "zh_CN.UTF-8"}


def launch(name: str) -> subprocess.Popen:
    log = (LOGS / name).open("wb")
    p = subprocess.Popen(["/bin/bash", str(HOME / "NavelStar.command")], cwd=RUN, env=env(),
                         stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
    log.close()
    return p


def wait_running(p: subprocess.Popen, timeout: float, want_version: str | None = None) -> dict:
    deadline = time.monotonic() + timeout
    running = DATA / ".running.json"
    while time.monotonic() < deadline:
        if running.is_file():
            try:
                rec = json.loads(running.read_text())
            except ValueError:
                rec = None
            if rec and isinstance(rec.get("port"), int):
                cur = (HOME / "versions" / "current").read_text().strip()
                if want_version is None or cur == want_version:
                    st, _ = http("GET", rec["url"].rstrip("/") + "/api/work", timeout=5)
                    if st in (200, 404, 409):
                        return rec
        if p.poll() is not None:
            raise SystemExit(f"启动脚本没起来就退了（{p.returncode}）")
        time.sleep(0.5)
    raise SystemExit(f"{timeout:g} 秒内没等到起来")


def stop(p: subprocess.Popen, rec: dict) -> None:
    os.kill(rec["pid"], signal.SIGTERM)
    code = p.wait(timeout=60)
    say(f"  停：启动脚本退出码 {code}，.running.json 还在={(DATA / '.running.json').exists()}")


LOGS.mkdir(parents=True, exist_ok=True)
subprocess.run(["/usr/bin/ditto", "-x", "-k", str(OLD), str(RUN)], check=True)
old_ver = (HOME / "versions" / "current").read_text().strip()
say(f"1 解压旧包：current={old_ver}，update/ 在={(HOME / 'update').is_dir()}")

p = launch("run1-old.log")
rec = wait_running(p, 180)
url = rec["url"].rstrip("/") + "/"
# local-44 起网页写接口要页面钥匙（page_key.py）：先照 smoke.py 模拟浏览器打开页面拿到 HttpOnly cookie。
st_root, _ = http("GET", url, extra_headers=_BROWSER_PAGE_HEADERS)
st, body = http("POST", url + "api/packages", {"name": BOOK})
assert st == 200, f"建书失败（GET / -> {st_root}, POST /api/packages -> {st} {body[:200]!r}）"
name = json.loads(body)["name"]
http("POST", url + "api/packages/select", {"name": name})
st, body = http("GET", url + "api/work")
say(f"2 旧版本起来了 pid={rec['pid']}；建书 {name} → GET /api/work {st} 书名《{json.loads(body).get('title')}》")
st, _ = http("PUT", url + "api/settings/provider", {"baseUrl": "https://example.invalid/v1", "apiKey": "sk-uptest-fake-0000",
                                                  "enabledModels": ["uptest-model"], "profileId": "uptest", "name": "演练"})
say(f"  存假模型配置 → {st}")
stop(p, rec)

say(f"  旧版本下 handoff 表的列有 unrecorded_prose={handoff_cols(name)}")

subprocess.run(["/bin/cp", str(NEW), str(HOME / "update" / NEW.name)], check=True)
say(f"3 新包放进 update/：{NEW.name}")
t0 = time.monotonic()
p = launch("run2-upgrade.log")
new_ver = NEW.stem.split("-", 3)[-1]  # NavelStar-macos-arm64-<版本>
rec = wait_running(p, 900, want_version=new_ver)
say(f"4 {time.monotonic() - t0:.0f} 秒后新版本起来了 pid={rec['pid']}，current={(HOME / 'versions' / 'current').read_text().strip()}")
url = rec["url"].rstrip("/") + "/"
time.sleep(2)
st, body = http("GET", url + "api/update/status")
say(f"  GET /api/update/status → {st} {body.decode()[:400]}")
st, body = http("GET", url + "api/work")
say(f"  GET /api/work → {st} 书名《{json.loads(body).get('title') if st == 200 else body[:200]}》")
# 10-30：~~GET api/settings~~ 没这个接口（回 404，「演练」=False 是探错了地方）；读设置是 GET /settings/model。
st, body = http("GET", url + "api/settings/model")
txt = body.decode()
say(f"  GET /api/settings/model → {st}，有那份假配置「演练」={'演练' in txt}")
say(f"  新版本下 handoff 表的列有 unrecorded_prose={handoff_cols(name)}")
say(f"  versions/：{sorted(x.name for x in (HOME / 'versions').iterdir())}")
say(f"  update/：{sorted(x.name for x in (HOME / 'update').iterdir())}")
backups = HOME / "backups"
say(f"  backups/：{sorted(x.name for x in backups.iterdir()) if backups.is_dir() else '没有'}")
res = DATA / "update-result.json"
say(f"  data/update-result.json：{res.read_text()[:400] if res.is_file() else '没有'}")
log = DATA / "logs" / "update.log"
say("  update.log 末尾：\n" + ("\n".join(log.read_text().splitlines()[-12:]) if log.is_file() else "没有"))
stop(p, rec)
# 10-30（local-37 起端口跟着运行文件夹走，data/port.txt）：升级完关掉再开一次，地址要和升级后第一次一样；data/ 只给本人进。
# 老版本（local-36 及以前）每次换端口，所以只比升级之后的两次。
first_url = url
p = launch("run3-again.log")
rec = wait_running(p, 120, want_version=new_ver)
again_url = rec["url"].rstrip("/") + "/"
port_file = DATA / "port.txt"
say(f"5 再开一次：{again_url}（升级后第一次 {first_url}）地址一样={again_url == first_url}")
say(f"  data/port.txt：{port_file.read_text().strip() if port_file.is_file() else '没有'}；data/ 权限 {oct(DATA.stat().st_mode & 0o777)}")
stop(p, rec)
say("6 浏览器被叫开的地址：" + (REC.read_text().replace("\n", " ") if REC.is_file() else "没有"))
say(f"  用户目录下多了：{sorted(str(x.relative_to(S / 'home')) for x in (S / 'home').rglob('*'))[:10]}")
say("UPTEST_DONE")
