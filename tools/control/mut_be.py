#!/usr/bin/env python3
"""CONTROL 后端变异：<仓库>/.worktree/control-mut 按 sha 打一刀 → 只跑指定 pytest 文件 → 逐字节还原。
判红只认 FAILED / ERROR 的测试名；锚点不唯一即不算数。用法：mut_be.py <spec.json>
spec = {"sha": "...", "files": ["backend/tests/x.py", ...], "mutations": [{"name", "file", "old", "new"}, ...]}
10-02：scratchpad 被系统清掉过，正本放在 .worktree/control-tools/（被 gitignore、不会被清）。12-08 起进库，在 tools/control/。"""
import json, subprocess, sys
from pathlib import Path
# 12-08 进库：路径都在 ctl_env.py（Python 这一侧）/ env.zsh
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ctl_env import CTL_PY_BIN, REPO_MAIN
REPO = REPO_MAIN
W = REPO / ".worktree" / "control-mut"
PY = str(CTL_PY_BIN / "python3")
spec = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
def sh(cmd, cwd=None): return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=1800)
if not W.exists(): sh(["/usr/bin/git", "-C", str(REPO), "worktree", "add", "-q", "--detach", str(W), spec["sha"]])
sh(["/usr/bin/git", "-C", str(W), "checkout", "-q", "--detach", spec["sha"]])
print("=== 后端变异 @", sh(["/usr/bin/git", "-C", str(W), "rev-parse", "--short", "HEAD"]).stdout.strip(), "===")
def run():
    r = sh([PY, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--no-header", *spec["files"]], cwd=W)
    failed = [l.split(" - ")[0] for l in r.stdout.splitlines() if l.startswith(("FAILED", "ERROR"))]
    tail = (r.stdout.strip().splitlines() or ["(无输出)"])[-1]
    return tail, failed
tail, failed = run()
print(f"  基线 {tail}；红 {failed or '无'}")
if failed: sys.exit("!! 基线就红，不跑变异")
for m in spec["mutations"]:
    p = W / m["file"]; orig = p.read_text(encoding="utf-8"); n = orig.count(m["old"])
    if n != 1: print(f"  {m['name']}：!! 锚点出现 {n} 次，不算数"); continue
    p.write_text(orig.replace(m["old"], m["new"]), encoding="utf-8")
    tail, failed = run()
    p.write_text(orig, encoding="utf-8")
    ok = p.read_text(encoding="utf-8") == orig
    print(f"  {m['name']}：{tail}；红 {len(failed)} 条 {'咬住' if failed else '!! 没咬住'}；还原{'逐字节一致' if ok else '!! 不一致'}")
    for f in failed[:5]: print("      ·", f)
d = [l for l in sh(["/usr/bin/git", "-C", str(W), "status", "--short"]).stdout.splitlines() if "node_modules" not in l]
print(f"=== 收尾 dirty={len(d)} ===")
