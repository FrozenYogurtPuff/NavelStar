#!/bin/zsh
# 等 8000 日志里连续 120 秒没有写请求（POST/PUT/PATCH/DELETE）；有一条就从头数。最多等 20 分钟。
# 11-05：原来放在 CONTROL 的 scratchpad，重启后被清掉，正本挪到 control-tools。12-08 起进库，在 tools/control/。
source ${${(%):-%x}:A:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh
L=$REPO_MAIN/.tmp/backend-8000-dev.log
start=$(date +%s); quiet_from=$start
n0=$(wc -l < $L)
while true; do
  now=$(date +%s)
  n=$(wc -l < $L)
  if [ $n -gt $n0 ]; then
    # 排除 MCP 空闲通知（POST /mcp HTTP/1.1" 202 Accepted），避免已连 MCP 客户端心跳无限重置静默计时；真实工具调用返回 200 OK 仍照常重数。
    w=$(tail -n $((n - n0)) $L | grep -E '"(POST|PUT|PATCH|DELETE) ' | grep -v '"POST /mcp HTTP/1.1" 202 Accepted' | tail -1 | cut -c1-120)
    [ -n "$w" ] && { quiet_from=$now; echo "$(date '+%H:%M:%S') 有写请求，重数：$w"; }
    n0=$n
  fi
  [ $((now - quiet_from)) -ge 120 ] && { echo "QUIET_OK $(date '+%H:%M:%S')"; exit 0; }
  [ $((now - start)) -ge 1200 ] && { echo "QUIET_TIMEOUT $(date '+%H:%M:%S')"; exit 1; }
  sleep 2
done
