# 总控（CONTROL）工具

CONTROL 和 fe / be 两个 worker 跑门槛、拿测试锁、打变异、出包、备份真书、巡检用的脚本。
12-08 以前只放在主检出的 `.worktree/control-tools/` 里（被 .gitignore 忽略，没有历史），12-08 起进库放在这里。

## 路径从哪来

- zsh 脚本一律先 `source env.zsh`，Python 脚本一律 `from ctl_env import …`。路径只在这两份里写，两份的默认值要一致。
- `REPO_MAIN`：主检出的根目录。用 `git rev-parse --git-common-dir` 推出来，所以不管脚本是从主检出、别的工作树还是游离树里跑的，指的都是主检出。`.worktree/control-gate`、`.worktree/control-mut` 这些也都建在主检出底下。
- `CTL_RUN`：运行时目录，默认 `<主检出>/.worktree/control-tools`（就是进库前放脚本的地方）。锁、排队号、输出、派单都在这里，不进库。
- 本机路径（Python、临时目录、出包和备份放哪）不是仓库路径，在 env.zsh 里给了默认值，可以用环境变量改：

| 环境变量 | 默认值 | 用处 |
| --- | --- | --- |
| `NAVELSTAR_CTL_RUN` | `<主检出>/.worktree/control-tools` | 运行时目录 |
| `NAVELSTAR_CTL_PY_BIN` | `/Users/froyo/.local/share/mise/installs/python/3.11.15/bin` | 门槛、核书、起 8000 用的 Python 3.11 |
| `NAVELSTAR_CTL_TEST_TMP` | `/Volumes/YumePower/.nt` | 测试的 TMPDIR（test-tmp.zsh） |
| `NAVELSTAR_CTL_PW_BROWSERS` | `/Volumes/YumePower/.npw` | Playwright 浏览器（test-tmp.zsh） |
| `NAVELSTAR_CTL_GATE_TMP` | `/Volumes/YumePower/.navelstar-gate-tmp` | 工人门槛 pytest 的 `--basetemp` |
| `NAVELSTAR_CTL_RELEASES` | `/Volumes/YumePower/Projects/NavelStar-releases` | 本机出包放哪 |
| `NAVELSTAR_CTL_BACKUPS` | `/Volumes/YumePower/Projects/NavelStar-backups` | 真书备份放哪 |

原来就有的几个开关照旧：`GATE_LOCK_PATH` / `GATE_QUEUE_PATH`（换一把锁，自测用）、`NAVELSTAR_E2E_WORKERS`（门槛里 e2e 同时跑几个，默认 6）、`VERIFY_REPO`（verify-release.py 拿哪棵树当对照）。

## 工具

worker 用主检出里的这一份，写绝对路径：`/Volumes/YumePower/Projects/NavelStarReload/tools/control/<名字>`。

| 工具 | 干什么 | 谁用 | 怎么调 |
| --- | --- | --- | --- |
| `worker-gate.sh` | 在自己的工作树里按顺序跑 ruff → mypy → pytest → verify → e2e，先拿全机锁。末尾一行带 `GATE=PASS` 或 `GATE=FAIL` | fe、be | `worker-gate.sh <工作树绝对路径> <输出目录绝对路径> <fe\|be>`；输出目录用 `$CTL_RUN/worker-out/<单名>/<第几轮>`，原始输出是里面的 `g-*.txt` |
| `gate.sh` | CONTROL 的门槛：把 `.worktree/control-gate` 切到给的 sha，跑同样五样。末尾同样是 `GATE=PASS` / `GATE=FAIL` | CONTROL | `gate.sh <sha>`；`g-*.txt` 写在 `$CTL_RUN/worker-out/control/gate/` |
| `gate-deps.sh` | 升依赖时的门槛：Python 用 `.worktree/be-deps` 的 venv，node_modules 从它克隆 | CONTROL | `gate-deps.sh <sha>`；要先有 `.worktree/be-deps`，输出和 gate.sh 同一个目录 |
| `locked.sh` | 拿全机锁、进到给的目录、跑一条命令（单跑几份测试也要拿锁） | fe、be、CONTROL | `locked.sh <名字> <工作目录> <命令…>`；命令里的脚本写绝对路径，它会先 cd |
| `gate-lock.zsh` | 全机一把测试锁，按到达先后排队 | 被上面几个 source | `source gate-lock.zsh`，再 `gate_lock <名字>`，紧跟一句 `gate_unlock_on_exit` |
| `test-tmp.zsh` | 把 TMPDIR 和 Playwright 浏览器指到 YumePower，不占系统盘 | 门槛和 locked.sh 自己会 source；自己单跑测试前也 source | `source test-tmp.zsh` |
| `mut_fe.py` / `mut_be.py` | 在 `.worktree/control-mut` 按 sha 打变异，只跑指定的 vitest / pytest 文件，跑完逐字节还原 | CONTROL | `python3 mut_fe.py <spec.json>`；要占机器就用 `locked.sh` 包一层 |
| `knife/run-knife.zsh` | 拿锁跑一份刀脚本（刀脚本本身是一次性的，不进库） | CONTROL | `zsh knife/run-knife.zsh <名字> <python 脚本>` |
| `local-release.zsh` | 本机出包：列提交、拼三个包并冒烟、发预发布 Release | CONTROL | 12-09 起先写说明再拼包：`zsh local-release.zsh changes <sha>` → 写 `<目录>/CHANGELOG.md` → `build [<sha>]`（说明在签名之前进包）→ `publish <目录> <sha> [<标签>]`；冒烟或核包没过，build 停下、publish 不发（单看用 `check <目录> <sha>`）；详见文件开头 |
| `verify-release.py` | 核一份出包（签名、VERSION、技能、有没有夹带 data、包里的 CHANGELOG.md 和目录里那份相同） | local-release.zsh build 自己调 | `python3 verify-release.py <发布目录> <sha7>`；有一处不对以 1 退出 |
| `secret-scan.py` | 查要推的提交里有没有真密钥 | local-release.zsh publish 自己调 | `python3 secret-scan.py <提交范围>`，看 `real-key hits: 0` |
| `quiet-8000.zsh` | 等 8000 连续 120 秒没有写请求，最多等 20 分钟 | CONTROL（重启 8000 前） | `zsh quiet-8000.zsh`；打 `QUIET_OK` 或 `QUIET_TIMEOUT` |
| `backup-books-stop-8000.zsh` | 合带迁移的提交前：停 8000，把真书整本备份到仓库外，比对、校验 | CONTROL | `zsh backup-books-stop-8000.zsh <原因>`；过了打 `BACKUP_OK` |
| `books_quick_check.py` | 只读核每本书的库（quick_check） | CONTROL（合并、重启后） | `python3 books_quick_check.py <主检出>`（给仓库根，不是 data/）；打 `ALL_OK` 或 `BAD=n` |
| `history_index_count.py` | 只读数每本书历史索引的份数和表结构 | CONTROL | `python3 history_index_count.py <主检出>` |
| `patrol_v5.py` | 巡检：worker 状态、报错、新提交、8000 / 5174 状态码，有事才写一行日志 | CONTROL | `nohup <Python 3.11> patrol_v5.py $CTL_RUN/patrol/patrol-v5.log $CTL_RUN/patrol/state &`；要用 3.11，系统的 3.9 跑不起来 |
| `uptest/run_uptest.py` | 真包跨版本升级演练，全程在隔离目录里 | CONTROL（出包前后） | `python3 uptest/run_uptest.py <隔离目录> <旧包 zip> <新包 zip>` |
| `browser-audit/` | 浏览器支持核查（caniuse ≥ 95%）和真 Firefox 里的探针 | CONTROL | 见 `browser-audit/README.md` |
| `preamble-fe.md` / `preamble-be.md` | 给 fe / be 的常设规矩 | CONTROL 在 worker 清空上下文后发给它们 | 原样发；会重犯的错当场写进去 |
| `env.zsh` / `ctl_env.py` | 所有路径 | 上面的脚本 | 见上一节 |

## 什么不进库

- 运行时目录 `$CTL_RUN` 里的东西：`gate.lock`（锁）、`gate.queue`（排队号）、`worker-out/`（门槛输出和报告）、`orders/`、`dispatch/`（派单）、`patrol/`（巡检日志和状态）、`evidence/`、`exp-batch*-evidence/`、`control-todo.md`。
- 一次性的脚本：某一单用的刀（`knife/mut-*.py` 等）、复现和测量脚本、彩排脚本。
- 跑出来的结果：`browser-audit/*.txt`、探针截图、`npm install` 装的依赖。
