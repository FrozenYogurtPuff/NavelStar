#!/bin/zsh
# 工人门槛（10-10 起 fe / be 一律用这一份）：在自己的工作树里按顺序跑 ruff → mypy → pytest → verify → e2e，
# 全机一把锁（见 gate-lock.zsh），别的门槛在跑就排队。不许自己把几样并行跑。
# 用法：worker-gate.sh <工作树绝对路径> <输出目录绝对路径> <fe|be>
# 末尾必打 GATE=PASS / GATE=FAIL；各样原始输出在 <输出目录>/g-*.txt。
set -u
T=${1:?工作树绝对路径}; OUT=${2:?输出目录}; WHO=${3:-worker}
source ${${(%):-%x}:A:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh
PY=$CTL_PY_BIN
# 12-08 进库验收时查出：verify 里生成 OpenAPI（认 PYTHON）和 e2e 起后端（认 NAVELSTAR_PYTHON）缺省都用 PATH 里的 python3；
# 调用方的 PATH 头一个 python3 没装 fastapi，门槛就假红（worker 的会话 PATH 碰巧对，旧脚本没露出来）。调用方没设就指到上面那一个。
export PYTHON=${PYTHON:-$PY/python3} NAVELSTAR_PYTHON=${NAVELSTAR_PYTHON:-$PY/python3}
mkdir -p $OUT
source $CTL_DIR/gate-lock.zsh
source $CTL_DIR/test-tmp.zsh  # 11-16 测试临时文件放 YumePower（EXP-BATCH39）
gate_lock "$WHO $T"
gate_unlock_on_exit
FAIL=0
cd $T || exit 2
echo "=== 门槛 @ $(/usr/bin/git -C $T rev-parse --short HEAD)  $T  $(date '+%H:%M:%S') ==="
D=$(/usr/bin/git -C $T status --short | /usr/bin/grep -v node_modules | /usr/bin/grep -v '^?? .tmp/' | head -3)
[ -n "$D" ] && { echo "!! 不干净：$D"; FAIL=1; }
[ -L $T/frontend/node_modules ] && { echo "!! frontend/node_modules 是软链，要 cp -Rc 克隆"; FAIL=1; }
$PY/python3 -m ruff check backend > $OUT/g-ruff.txt 2>&1; R=$?; echo "ruff exit=$R"; [ $R -ne 0 ] && { FAIL=1; tail -3 $OUT/g-ruff.txt; }
$PY/python3 -m mypy backend > $OUT/g-mypy.txt 2>&1; R=$?; echo "mypy exit=$R"; [ $R -ne 0 ] && FAIL=1; tail -1 $OUT/g-mypy.txt
# 11-04：系统盘只剩几个 G，pytest 默认把每轮约 1.7G 的 tmp_path 留在 /var/folders、还留最近三轮，盘写满过一次。
# 挪到 YumePower；下一轮开跑时 pytest 自己清空这个目录。不动 TMPDIR（test_data_migration 断言导出包落在 tempfile.gettempdir()）。
BT=$CTL_GATE_TMP/pytest; mkdir -p ${BT:h}
$PY/python3 -m pytest -q -n auto --basetemp=$BT backend/tests > $OUT/g-pytest.txt 2>&1; R=$?; echo "pytest exit=$R"; [ $R -ne 0 ] && FAIL=1; tail -2 $OUT/g-pytest.txt
cd $T/frontend && npm run verify > $OUT/g-verify.txt 2>&1; R=$?; echo "verify exit=$R"; [ $R -ne 0 ] && FAIL=1
/usr/bin/grep -E 'Test Files|Tests |FAIL ' $OUT/g-verify.txt | head -8
# 11-18 CONTROL：e2e 同时跑 6 个（作者 11-16 批「提速两条都照做」；试跑 @b83a478：4 个 52 分 37 秒、6 个 35 分 27 秒，都 855 过 0 红，
# 记录 worker-out/control/e2e-workers-trial/summary.txt）。假红多了就设回 4：NAVELSTAR_E2E_WORKERS=4 worker-gate.sh …
# 12-22 改跑打包好的页面以后重量：4 个 29 分、6 个 22 分、8 个 21.6 分（worker-out/gatefast/report.md「计时」），仍用 6。
export NAVELSTAR_E2E_WORKERS=${NAVELSTAR_E2E_WORKERS:-6}; echo "e2e workers=$NAVELSTAR_E2E_WORKERS"
# 12-23 CONTROL（GATEFAST 合入 f8e2a7e）：e2e 跑的是开跑前从当前源码打包好的页面。环境里带着 NAVELSTAR_E2E_DEV=1 会悄悄换回开发版，先去掉；
# 跑完再认 g-e2e.txt 里那一行「[页面] 从当前源码打包好了」，没有就判 FAIL（GATEFAST 之前的树没有 e2e/lib/web.ts，不查）。
unset NAVELSTAR_E2E_DEV
cd $T/frontend && npm run e2e > $OUT/g-e2e.txt 2>&1; R=$?; echo "e2e exit=$R"; [ $R -ne 0 ] && FAIL=1
[ -f $T/frontend/e2e/lib/web.ts ] && ! /usr/bin/grep -q '^\[页面\] 从当前源码打包好了' $OUT/g-e2e.txt && { echo "!! e2e 跑的不是打包好的页面"; FAIL=1; }
/usr/bin/grep -E '[0-9]+ (passed|failed|flaky)|✘' $OUT/g-e2e.txt | tail -8
[ $FAIL -eq 0 ] && echo "=== 门槛跑完 $(date '+%H:%M:%S') GATE=PASS ===" || echo "=== 门槛跑完 $(date '+%H:%M:%S') GATE=FAIL ==="
