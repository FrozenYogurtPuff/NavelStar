#!/usr/bin/env python3
"""CONTROL 巡检 v5（09-18 机器重启后重建）。只在要处理的事发生时往日志写一行：

- AGENT：fe / be 从 working 变成 idle / done / blocked，或者名字不见了；Pi 弹选择框（状态仍是 working，读屏找「Enter to select」）；
- PANE：pane 里新出现 403 / usage limit / quota exceeded / 429；
- COMMIT：collab-sidebar-d 有新提交；
- DEV：8000 /work、5174 / 的状态码变了；
- STALE：后端非测试文件的提交比 8000 进程启动得晚。

用法：nohup python3 patrol_v5.py <log> <state_dir> &（要孤儿化，ppid=1）。
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

# 12-08 进库：路径都在 ctl_env.py（Python 这一侧）/ env.zsh
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ctl_env import REPO_MAIN  # noqa: E402

REPO = str(REPO_MAIN)
BRANCH = "collab-sidebar-d"
LOG, STATE = sys.argv[1], sys.argv[2]
os.makedirs(STATE, exist_ok=True)
# 只认真正的报错原话（整句）。「Concurrency limit」这半句会出现在 be 的记忆插件标题里、我自己发的提示词里，
# 匹配半句就会把自己报上来。
ERR = re.compile(r"403 Request not allowed|Please run /login|API Error|usage limit has been reached|quota exceeded|Concurrency limit exceeded|Codex error:|Error: 429|Upstream HTTP/2 stream failed|stream disconnected|Connection error|service is busy|The service is busy|Overloaded|overloaded_error")


def emit(line: str) -> None:
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(time.strftime("%m-%d %H:%M:%S ") + line + "\n")


def get(key: str) -> str | None:
    try:
        return open(os.path.join(STATE, key), encoding="utf-8").read()
    except FileNotFoundError:
        return None


def put(key: str, value: str) -> None:
    open(os.path.join(STATE, key), "w", encoding="utf-8").write(value)


def run(args: list[str], timeout: int = 20) -> str:
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout).stdout
    except Exception:
        return ""


def http(url: str) -> str:
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            return str(r.status)
    except urllib.error.HTTPError as e:
        return str(e.code)
    except Exception:
        return "000"


def lstart_epoch(pid: str) -> int | None:
    out = run(["/bin/ps", "-o", "lstart=", "-p", pid]).strip()
    if not out:
        return None
    try:
        return int(time.mktime(time.strptime(out, "%a %d %b %H:%M:%S %Y")))
    except ValueError:
        try:
            return int(time.mktime(time.strptime(out, "%a %b %d %H:%M:%S %Y")))
        except ValueError:
            return None



def _queued_count(who: str) -> int:
    """那个 worker 的会话里，**排着还没开始**的单子有几条。

    Claude Code 把忙时收到的输入记成 `type: "queue-operation"`，忙完**不会自己开始**
    （2026-09-20 实测：fe 做完一件就停住，队列里五单原地不动）。所以数的是
    「最后一条真正的 `user` 之后，还剩几条 `queue-operation`」。

    只认 Claude Code 那一侧（fe）。be 是 Pi，会话格式不同，这里一律回 0——
    它那边的停顿仍然只报不推。
    """
    # 09-27 停用自动推：queue-operation 的 enqueue / dequeue / remove 对不上账（Claude Code 会把排着的话并进下一轮、不记 dequeue），
    # 数出来的「还排着」不可信，已经推过一次假的。停住一律只报，推不推由 CONTROL 看过会话再定。
    return 0
    # 09-27：从前取「项目目录里最新改动的那份 jsonl」——那往往是 CONTROL 自己的会话（作者在它干活时发来的话
    # 也记成 queue-operation），而且 enqueue / dequeue 两条都算一单，于是给 fe 推了一句假的「队列里还排着 1 单」。
    # 现在只读 fe 那一份（按 herdr 报的会话 id），数「排进去的减去取出来的」。
    try:
        out = subprocess.run(["herdr", "agent", "get", "nsr-fe"], capture_output=True, text=True, timeout=10).stdout
        session = json.loads(out)["result"]["agent"]["agent_session"]["value"]
    except Exception:
        return 0
    path = os.path.expanduser(
        f"~/.claude/projects/-Volumes-YumePower-Projects-NavelStarReload/{session}.jsonl")
    enq = deq = 0
    try:
        with open(path, errors="replace") as fh:
            for line in fh:
                if '"queue-operation"' not in line:
                    continue
                if '"enqueue"' in line:
                    enq += 1
                elif '"dequeue"' in line or '"remove"' in line:
                    deq += 1
    except OSError:
        return 0
    return max(0, enq - deq)

def check_agents() -> None:
    for who, pane in (("fe", "w5:pC"), ("be", "w5:pD")):
        # 09-24：be 曾挂名「be」而不是「nsr-be」，按名字查不到就一直记成 gone、交活也不报。两个名字都试，再退到按 pane 查。
        status = "gone"
        for target in (f"nsr-{who}", who, pane):
            raw = run(["herdr", "agent", "get", target])
            try:
                status = json.loads(raw)["result"]["agent"]["agent_status"]
                break
            except Exception:
                continue
        prev = get(f"st.{who}")
        # blocked / gone 立刻报；idle / done 要**连续待够 STILL_SECS 秒**才报一次——
        # worker 在一单之内会反复 working<->done 抖动（工具调用的间隙），每次都叫醒
        # CONTROL 是纯噪音（memory：巡检没变化就别叫醒 LLM）。
        STILL_SECS = 180
        now = int(time.time())
        if status in ("blocked", "gone"):
            if prev != status:
                emit(f"AGENT {who} {prev}->{status}")
            put(f"since.{who}", "")
            put(f"told.{who}", "")
        elif status in ("idle", "done", "unknown"):
            since = get(f"since.{who}") or ""
            if not since.isdigit():
                put(f"since.{who}", str(now))
            elif now - int(since) >= STILL_SECS and get(f"told.{who}") != since:
                queued = _queued_count(who)
                if queued > 0:
                    # 队列里还排着单子而它停住了：直接推一句，别等 CONTROL 手动推。
                    # 只在**确实有排队**时推——空闲但没活可干的时候推，只是白烧钱。
                    run(["herdr", "agent", "prompt", f"nsr-{who}",
                         f"队列里还排着 {queued} 单，你停住了没继续。按排队顺序接着做。"])
                    emit(f"AGENT {who} 停在 {status} 已 {(now - int(since)) // 60} 分钟；队列有 {queued} 单，已自动推一句")
                else:
                    emit(f"AGENT {who} 停在 {status} 已 {(now - int(since)) // 60} 分钟（队列是空的）")
                put(f"told.{who}", since)
        else:
            put(f"since.{who}", "")
            put(f"told.{who}", "")
        put(f"st.{who}", status)
        screen = run(["herdr", "pane", "read", pane, "--source", "recent-unwrapped", "--lines", "30"])
        if "Enter to select" in screen:
            if get(f"ask.{who}") != "1":
                emit(f"ASK {who} 弹了选择框（Enter to select）")
                put(f"ask.{who}", "1")
        else:
            put(f"ask.{who}", "0")
        # 屏上回显的是我自己发过去的字（派工正文、Snippet 预览）不算报错——否则「上一步撞了 Concurrency limit」这种
        # 提示词自己会把自己报上来。
        hits = [l.strip() for l in screen.splitlines()
                if ERR.search(l) and "Snippet:" not in l and "上一步撞了" not in l and "照原单" not in l
                # CONTROL 自己发进去的消息会原样显示在 pane 里（框线是 │），里面常引用报错原文——
                # 那是回声不是新报错。2026-09-18 误报过一次。
                and "│" not in l and "不是你的问题" not in l
                # 「Retrying … attempt N/10」是自愈中，每次重试都是一条新行，报了只会刷屏；
                # 真放弃时屏幕上留下的是不带 Retrying 的那一句。
                and "Retrying" not in l]
        key = hashlib.sha1("\n".join(hits[-3:]).encode()).hexdigest() if hits else ""
        if hits and get(f"err.{who}") not in (None, key):  # 第一轮只记下屏上已有的旧报错，不报
            emit(f"PANE {who} {hits[-1][:160]}")
        put(f"err.{who}", key)


def check_worker_branches() -> None:
    # 09-24：worker 在自己的 fe-* / be-* 分支上提交，巡检只盯 main 就一条都看不见。
    raw = run(["/usr/bin/git", "-C", REPO, "for-each-ref", "--format=%(refname:short) %(objectname:short)", "refs/heads/fe-*", "refs/heads/be-*"])
    for line in raw.strip().splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        name, sha = parts
        prev = get(f"br.{name}")
        if prev and prev != sha:
            # 11-05：只看这条分支自己的那一串（--first-parent），merge main 带进来的别人的提交不报。
            subjects = run(["/usr/bin/git", "-C", REPO, "log", "--first-parent", "--format=%h %s", f"{prev}..{sha}"]).strip().splitlines()
            for s in reversed(subjects[-5:]):
                emit(f"COMMIT [{name}] {s[:120]}")
        put(f"br.{name}", sha)


def check_commits() -> None:
    check_worker_branches()
    head = run(["/usr/bin/git", "-C", REPO, "rev-parse", BRANCH]).strip()
    if not head:
        return
    prev = get("head")
    if prev and prev != head:
        subjects = run(["/usr/bin/git", "-C", REPO, "log", "--format=%h %s", f"{prev}..{head}"]).strip().splitlines()
        for s in reversed(subjects):
            emit(f"COMMIT [{BRANCH}] {s[:120]}")
    put("head", head)


def check_dev() -> None:
    for port, url in (("8000", "http://127.0.0.1:8000/work"), ("5174", "http://127.0.0.1:5174/")):
        code = http(url)
        prev = get(f"dev.{port}")
        if prev is not None and prev != code:
            emit(f"DEV {port} {prev}->{code}")
        put(f"dev.{port}", code)
    try:
        pid = open(os.path.join(REPO, ".tmp/dev/backend.pid")).read().strip()
    except FileNotFoundError:
        return
    started = lstart_epoch(pid)
    if started is None:
        return
    last = run(["/usr/bin/git", "-C", REPO, "log", "-1", "--format=%ct %h", BRANCH, "--", "backend", ":!backend/tests"]).strip()
    if not last:
        return
    ct, sha = last.split(" ", 1)
    if int(ct) > started:
        key = f"{pid}:{sha}"
        if get("stale") != key:
            emit(f"STALE 8000 backend commit {sha} is newer than server pid {pid}")
            put("stale", key)


emit("PATROL v5 started")
while True:
    for step in (check_agents, check_commits, check_dev):
        try:
            step()
        except Exception as exc:  # 探针自己出错也要看得见，不许静默
            emit(f"PROBE-ERROR {step.__name__}: {exc!r}"[:200])
    time.sleep(20)
