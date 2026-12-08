"""总控工具的路径，Python 这一侧（和 env.zsh 同一个口径；那边的默认值改了，这里一起改）。

仓库里的路径从这个文件的位置推：在哪棵工作树、游离树里跑，REPO_MAIN 都是主检出。
本机路径给默认值，可用和 env.zsh 同名的环境变量覆盖。
用法（脚本和这个文件在同一层；子目录里的往上数）：
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from ctl_env import REPO_MAIN, CTL_RUN, CTL_PY_BIN
"""
import os
import subprocess
from pathlib import Path

CTL_DIR = Path(__file__).resolve().parent


def _repo_main() -> Path:
    # --git-common-dir 在任何一棵工作树里都指向主检出的 .git，去掉末尾的 /.git 就是主检出。
    out = subprocess.run(
        ["/usr/bin/git", "-C", str(CTL_DIR), "rev-parse", "--path-format=absolute", "--git-common-dir"],
        capture_output=True, text=True,
    ).stdout.strip()
    git_dir = Path(out) if out else None
    if git_dir is None or git_dir.name != ".git" or not git_dir.is_dir():
        raise SystemExit(f"ctl_env：从 {CTL_DIR} 推不出主检出（git rev-parse --git-common-dir 给的是 {out!r}）")
    return git_dir.parent


REPO_MAIN = _repo_main()
# 运行时目录：gate.lock、gate.queue、worker-out/ 等，不进库（见 env.zsh）。
CTL_RUN = Path(os.environ.get("NAVELSTAR_CTL_RUN") or REPO_MAIN / ".worktree" / "control-tools")
# 门槛、变异用的 Python（mise 装的 3.11）。
CTL_PY_BIN = Path(os.environ.get("NAVELSTAR_CTL_PY_BIN") or "/Users/froyo/.local/share/mise/installs/python/3.11.15/bin")
