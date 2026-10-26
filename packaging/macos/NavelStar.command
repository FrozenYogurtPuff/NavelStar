#!/bin/bash
# NavelStar（Mac）：双击会在「终端」里打开；关掉那个终端窗口，NavelStar 就退出。
# 书、设置（含 AI 密钥）、日志都在这个文件夹里的 data 文件夹。
#
# 程序在 versions/<版本>/ 里，versions/current 写着现在用哪一个。启动器以 75 退出 = 刚换了版本（或者刚退回旧版本），
# 重新读 current 再起一次。
# 整段写在 main 里、最后一行调完马上 exit：bash 是边读边执行的，升级时这个文件会被换成新版本的，
# 正在跑的这一次照旧跑完已经读进来的这一份。
#
# 升级以后新版本第一次真启动（versions/trying 在）：先记一笔 trying.started 再起新版本；新版本答话了会把 trying 清掉。
# 新版本没清掉 trying 就退了（起不来），或者一开始就看到 trying.started 已经在（上次试到一半被关掉、断电）：
# 用旧版本（trying 第一行）带 --rollback 起一次，由旧版本把 current 改回去、把 data 放回去，再以 75 退出重来。
main() {
  RUN_DIR="$(cd "$(dirname "$0")" && pwd)"
  VERSIONS="$RUN_DIR/versions"

  # 作者第一次放行这个 .command 之后，去掉整个文件夹的隔离标记，里面自带的 Python 才不会再被系统拦一次。
  # 失败不要紧（比如已经去过了），照常往下走。
  xattr -dr com.apple.quarantine "$RUN_DIR" 2>/dev/null || true

  # 自带的 Python 不认 Windows 那种 ._pth，app 用 PYTHONPATH 放进去；不读用户目录里另装的包。
  export PYTHONNOUSERSITE=1

  local round version from code
  for round in 1 2 3 4 5 6 7 8 9 10; do
    if ! version="$(pick_version)"; then
      echo "找不到可以用的版本（${VERSIONS} 里没有）。请先把整个压缩包解压出来，再双击这个文件。"
      read -r -p "按回车键关闭这个窗口……" _
      return 1
    fi
    if [ -f "$VERSIONS/trying" ]; then
      from="$(head -n 1 "$VERSIONS/trying" | tr -d '\r')"
      if [ -f "$VERSIONS/trying.started" ]; then
        run_version "$from" --rollback
        code=$?
      else
        : > "$VERSIONS/trying.started"
        run_version "$version"
        code=$?
        if [ "$code" != 75 ] && [ -f "$VERSIONS/trying" ]; then
          run_version "$from" --rollback
          code=$?
        fi
      fi
    else
      run_version "$version"
      code=$?
    fi
    if [ "$code" != 75 ]; then
      return "$code"
    fi
  done
  echo "NavelStar 连着换了太多次版本，先停下。日志在 ${RUN_DIR}/data/logs。"
  read -r -p "按回车键关闭这个窗口……" _
  return 1
}

# 现在用哪个版本：versions/current 那一行；没有或者那个版本不在了，就用 versions/ 里最新的那个（名字开头是日期，按名字倒排）。
pick_version() {
  local candidate
  if [ -f "$VERSIONS/current" ]; then
    candidate="$(head -n 1 "$VERSIONS/current" | tr -d '\r')"
    if [ -n "$candidate" ] && [ -x "$VERSIONS/$candidate/runtime/python/bin/python3" ]; then
      echo "$candidate"
      return 0
    fi
  fi
  for candidate in $(ls -1 "$VERSIONS" 2>/dev/null | sort -r); do
    if [ -x "$VERSIONS/$candidate/runtime/python/bin/python3" ] && [ -f "$VERSIONS/$candidate/MANIFEST.json" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

run_version() {
  local chosen="$1"
  shift
  if [ ! -x "$VERSIONS/$chosen/runtime/python/bin/python3" ]; then
    echo "找不到 ${VERSIONS}/${chosen}/runtime/python/bin/python3。"
    return 1
  fi
  PYTHONPATH="$VERSIONS/$chosen/app" "$VERSIONS/$chosen/runtime/python/bin/python3" -m backend.launcher --home "$RUN_DIR" "$@"
}

main "$@"; exit $?
