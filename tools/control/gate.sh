#!/bin/zsh
# CONTROL 门槛：按 sha 在 <仓库>/.worktree/control-gate 里跑后端三件套 + 前端 verify + e2e。
# 末尾必打 GATE=PASS / GATE=FAIL。用法：gate.sh <sha>
# 09-28：scratchpad 里的原件被 macOS 定期清理 /private/tmp 删掉了，这一份放在仓库 .worktree/（被 gitignore、不会被清）。12-08 起进库，在 tools/control/。
set -u
source ${${(%):-%x}:A:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh
REPO=$REPO_MAIN
# 12-08：g-*.txt 原来写在 CONTROL 的 scratchpad，那里会被系统清掉，改放运行时目录（gate-deps.sh 同一处）
S=$CTL_RUN/worker-out/control/gate
mkdir -p $S
# 10-10 起：全机一把门槛锁，和工人的 worker-gate.sh 共用（见 gate-lock.zsh）
source $CTL_DIR/gate-lock.zsh
source $CTL_DIR/test-tmp.zsh  # 11-16 测试临时文件放 YumePower（EXP-BATCH39）
gate_lock "CONTROL $1"
gate_unlock_on_exit
PY=$CTL_PY_BIN
# 12-08 进库验收时查出：verify 里生成 OpenAPI（认 PYTHON）和 e2e 起后端（认 NAVELSTAR_PYTHON）缺省都用 PATH 里的 python3；
# 调用方的 PATH 头一个 python3 没装 fastapi，门槛就假红（worker 的会话 PATH 碰巧对，旧脚本没露出来）。调用方没设就指到上面那一个。
export PYTHON=${PYTHON:-$PY/python3} NAVELSTAR_PYTHON=${NAVELSTAR_PYTHON:-$PY/python3}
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
# 12-23 CONTROL（GATEFAST 合入 f8e2a7e）：e2e 跑的是开跑前从当前源码打包好的页面。环境里带着 NAVELSTAR_E2E_DEV=1 会悄悄换回开发版，先去掉；
# 跑完再认 g-e2e.txt 里那一行「[页面] 从当前源码打包好了」，没有就判 FAIL（GATEFAST 之前的树没有 e2e/lib/web.ts，不查）。
unset NAVELSTAR_E2E_DEV
cd $W/frontend && npm run e2e > $S/g-e2e.txt 2>&1; R=$?; echo "e2e exit=$R"; [ $R -ne 0 ] && FAIL=1
[ -f $W/frontend/e2e/lib/web.ts ] && ! /usr/bin/grep -q '^\[页面\] 从当前源码打包好了' $S/g-e2e.txt && { echo "!! e2e 跑的不是打包好的页面"; FAIL=1; }
/usr/bin/grep -E '[0-9]+ (passed|failed)|✘' $S/g-e2e.txt | tail -8
[ $FAIL -eq 0 ] && echo "=== 门槛跑完 GATE=PASS ===" || echo "=== 门槛跑完 GATE=FAIL ==="
