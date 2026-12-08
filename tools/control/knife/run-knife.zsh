#!/bin/zsh
# 拿全机门槛锁跑一份刀脚本：zsh run-knife.zsh <名字> <python 脚本>
set -u
source /Volumes/YumePower/Projects/NavelStarReload/.worktree/control-tools/gate-lock.zsh
gate_lock "control $1"
gate_unlock_on_exit
python3 "$2"
