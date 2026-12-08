#!/bin/zsh
# 拿全机门槛锁跑一份刀脚本：zsh run-knife.zsh <名字> <python 脚本>
set -u
source ${${(%):-%x}:A:h:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh（在上一层）
source $CTL_DIR/gate-lock.zsh
gate_lock "control $1"
gate_unlock_on_exit
python3 "$2"
