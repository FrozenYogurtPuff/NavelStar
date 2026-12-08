#!/bin/zsh
# 拿全机门槛锁再跑一条命令（CONTROL 10-12 / 10-13：单跑几份测试也一律先拿机器锁）。用法：locked.sh <名字> <工作目录> <命令…>
# 例：locked.sh fe-story-split /Volumes/.../.worktree/fe-story-split/frontend npx playwright test e2e/story-split.spec.ts
set -u
WHO=${1:?名字}; DIR=${2:?工作目录}; shift 2
source ${${(%):-%x}:A:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh
source $CTL_DIR/gate-lock.zsh
source $CTL_DIR/test-tmp.zsh  # 11-16 测试临时文件放 YumePower（EXP-BATCH39）
gate_lock "targeted $WHO"
gate_unlock_on_exit
cd $DIR || exit 2
"$@"
