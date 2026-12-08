# 全机一把门槛锁（10-10 起）：fe 查出门槛并发（fe 自己三样同时跑 + be 的门槛凑进来）把 10 核机器压到 1 分钟负载 86–204、
# 交换区 11/12GB，测试进程被饿住 40–77 秒，造成 live-apply-loading / beat-label-remeasure 假红。CONTROL 定：
# 门槛五样按顺序跑，同一时刻全机只跑一份门槛（CONTROL 的 gate.sh 和工人的 worker-gate.sh 共用这把锁），其余排队。
# 用法：source 这个文件，再 gate_lock <名字>。锁是一个目录，持有者 pid 死了就当陈旧锁拿掉。
#
# 10-15 起按到达先后发锁（CONTROL）：原来是谁在放锁后先 mkdir 谁拿到，fe 一份 tsc 排了 24 分钟一直被后来的抢先。
# 现在每个等的人先在 gate.queue 里放一张号（文件名 = 到达时刻-pid），只有号排第一的才去 mkdir；号的主人死了，别人顺手清掉。
# 锁本身照旧是 gate.lock 那个目录：没拿号的老写法（改之前就在等的那几份）照样互斥，只是不排队。
#
# 12-08 进库：锁和号放在运行时目录 $CTL_RUN（env.zsh，默认 <主检出>/.worktree/control-tools），和进库前的老脚本是同一把锁。
# 调用方没先 source env.zsh 的，这里补上。
[[ -n ${CTL_RUN:-} ]] || source ${${(%):-%x}:A:h}/env.zsh || return 1
gate_lock() {
  local L=${GATE_LOCK_PATH:-$CTL_RUN/gate.lock}
  local Q=${GATE_QUEUE_PATH:-$CTL_RUN/gate.queue}
  local waited=0 holder first t tpid
  mkdir -p $Q
  local ticket="$(date +%s)-$$"
  echo "$1" > $Q/$ticket
  while true; do
    for t in $(ls $Q 2>/dev/null); do
      tpid=${t##*-}
      kill -0 $tpid 2>/dev/null || rm -f $Q/$t
    done
    first=$(ls $Q 2>/dev/null | sort -t- -k1,1n -k2,2n | head -1)
    if [ "$first" = "$ticket" ] && mkdir $L 2>/dev/null; then break; fi
    holder=$(cat $L/pid 2>/dev/null)
    if [ -n "$holder" ] && ! kill -0 $holder 2>/dev/null; then rm -rf $L; continue; fi
    if [ $waited -eq 0 ]; then
      echo "排队 $(date '+%H:%M:%S')：门槛锁在 $(cat $L/who 2>/dev/null)（pid $holder）手里，前面还有 $(( $(ls $Q | sort -t- -k1,1n -k2,2n | grep -n "^$ticket\$" | cut -d: -f1) - 1 )) 个号，等轮到"
    fi
    waited=1; sleep 5
  done
  rm -f $Q/$ticket
  echo $$ > $L/pid; echo "$1 $(date '+%m-%d %H:%M:%S')" > $L/who
  [ $waited -eq 1 ] && echo "拿到锁 $(date '+%H:%M:%S')"
  GATE_LOCK_DIR=$L
}
# 放锁的陷阱必须挂在脚本顶层：zsh 里在函数里挂的 EXIT 陷阱，函数一返回就触发（10-10 自测时锁当场被放掉）。
# 调用方在 gate_lock 之后紧跟一句 gate_unlock_on_exit（它是 alias，展开在顶层）。
alias gate_unlock_on_exit='trap "rm -rf \$GATE_LOCK_DIR" EXIT; trap "rm -rf \$GATE_LOCK_DIR; exit 130" INT TERM HUP'
