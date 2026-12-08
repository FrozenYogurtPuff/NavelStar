import json, re, subprocess, sys
from pathlib import Path
# 12-08 进库：路径都在 ctl_env.py（Python 这一侧）/ env.zsh
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ctl_env import REPO_MAIN
R = str(REPO_MAIN)
rng = sys.argv[1]
settings = json.load(open(f"{R}/data/settings.json", encoding="utf-8"))
keys = set()
def walk(o, k=""):
    if isinstance(o, dict):
        for kk, v in o.items(): walk(v, kk)
    elif isinstance(o, list):
        for v in o: walk(v, k)
    elif isinstance(o, str) and re.search(r"key|token|secret", k, re.I) and len(o) >= 12:
        keys.add(o)
walk(settings)
log = subprocess.run(["/usr/bin/git", "-C", R, "log", "-p", rng], capture_output=True, text=True).stdout
commits = subprocess.run(["/usr/bin/git", "-C", R, "rev-list", "--count", rng], capture_output=True, text=True).stdout.strip()
hits = sum(log.count(k) for k in keys)
print(f"range {rng}: {commits} commits, {len(log)} bytes of patch; real keys checked: {len(keys)}; real-key hits: {hits}")
pats = {"sk-": r"sk-[A-Za-z0-9_-]{16,}", "ghp_": r"ghp_[A-Za-z0-9]{20,}", "AKIA": r"AKIA[0-9A-Z]{16}", "Bearer": r"Bearer\s+[A-Za-z0-9._-]{20,}"}
for name, p in pats.items():
    found = [m.group(0) for m in re.finditer(p, log)]
    added = [f for f in found if True]
    safe = [f for f in found if f.startswith("sk-test") or "example" in f or "fake" in f.lower() or "dummy" in f.lower()]
    print(f"  {name}: {len(found)} matches, {len(safe)} look like test values; others (masked): {[f[:6]+'…'+str(len(f)) for f in found if f not in safe][:8]}")
