#!/bin/zsh
# CONTROL 门槛：按 sha 在 <仓库>/.worktree/control-gate 里跑后端三件套 + 前端 verify + e2e。
# 末尾必打 GATE=PASS / GATE=FAIL。用法：gate.sh <sha>
# 09-28：scratchpad 里的原件被 macOS 定期清理 /private/tmp 删掉了，这一份放在仓库 .worktree/（被 gitignore、不会被清）。
set -u
REPO=/Volumes/YumePower/Projects/NavelStarReload
S=/private/tmp/claude-501/-Volumes-YumePower-Projects-NavelStarReload/522e7809-2598-4d2c-a7b5-81c9e358253e/scratchpad
mkdir -p $S
# 10-10 起：全机一把门槛锁，和工人的 worker-gate.sh 共用（见 gate-lock.zsh）
source $REPO/.worktree/control-tools/gate-lock.zsh
source /Volumes/YumePower/Projects/NavelStarReload/.worktree/control-tools/test-tmp.zsh  # 11-16 测试临时文件放 YumePower（EXP-BATCH39）
gate_lock "CONTROL $1"
gate_unlock_on_exit
PY=/Users/froyo/.local/share/mise/installs/python/3.11.15/bin
W=$REPO/.worktree/control-gate
SHA=$1
FAIL=0
if [ -d $W ]; then /usr/bin/git -C $W checkout -q --detach $SHA; else /usr/bin/git -C $REPO worktree add -q --detach $W $SHA; fi
# node_modules 用 APFS 写时复制克隆，不用软链（09-29 be 查出：软链解析到树外，vite dev 的 fs.allow 拒掉自带字体，
# 页面不报错、悄悄掉回系统字体——bundled-fonts 那几条 e2e 会假红，量字体 / 截图会量成假的）。锁文件变了就重克隆。
NM=$W/frontend/node_modules; LOCKH=$(/sbin/md5 -q $REPO/frontend/package-lock.json)
if [ -L $NM ] || [ ! -d $NM ] || [ "$(cat $NM/.clone-lock-md5 2>/dev/null)" != "$LOCKH" ]; then
  rm -rf $NM && cp -Rc $REPO/frontend/node_modules $NM && echo $LOCKH > $NM/.clone-lock-md5
fi
# 上一轮 e2e 留下的运行时目录不是源码，先清掉再判干净（2026-09-23：它曾让三项全绿的一轮判成 FAIL）
rm -rf $W/.tmp
echo "=== 门槛 @ $(/usr/bin/git -C $W rev-parse --short HEAD) ==="
D=$(/usr/bin/git -C $W status --short | /usr/bin/grep -v node_modules | head -3); [ -n "$D" ] && { echo "!! 不干净：$D"; FAIL=1; }
cd $W
$PY/python3 -m ruff check backend >/dev/null 2>&1; R=$?; echo "ruff exit=$R"; [ $R -ne 0 ] && FAIL=1
$PY/python3 -m mypy backend > $S/g-mypy.txt 2>&1; R=$?; echo "mypy exit=$R"; [ $R -ne 0 ] && { FAIL=1; tail -3 $S/g-mypy.txt; }
$PY/python3 -m pytest -q -n auto backend/tests > $S/g-pytest.txt 2>&1; R=$?; echo "pytest exit=$R"; [ $R -ne 0 ] && FAIL=1; tail -2 $S/g-pytest.txt
cd $W/frontend && npm run verify > $S/g-verify.txt 2>&1; R=$?; echo "verify exit=$R"; [ $R -ne 0 ] && FAIL=1
/usr/bin/grep -E 'Test Files|Tests |matches the backend|FAIL ' $S/g-verify.txt | head -8
# 11-18 CONTROL：e2e 同时跑 6 个（同 worker-gate.sh 那一条，试跑记录 worker-out/control/e2e-workers-trial/summary.txt）
export NAVELSTAR_E2E_WORKERS=${NAVELSTAR_E2E_WORKERS:-6}; echo "e2e workers=$NAVELSTAR_E2E_WORKERS"
cd $W/frontend && npm run e2e > $S/g-e2e.txt 2>&1; R=$?; echo "e2e exit=$R"; [ $R -ne 0 ] && FAIL=1
/usr/bin/grep -E '[0-9]+ (passed|failed)|✘' $S/g-e2e.txt | tail -8
[ $FAIL -eq 0 ] && echo "=== 门槛跑完 GATE=PASS ===" || echo "=== 门槛跑完 GATE=FAIL ==="
