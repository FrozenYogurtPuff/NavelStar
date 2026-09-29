#!/bin/bash
# NavelStar（Mac）：双击会在「终端」里打开；关掉那个终端窗口，NavelStar 就退出。
# 书、设置（含 AI 密钥）、日志都在这个文件夹里的 data 文件夹。
RUN_DIR="$(cd "$(dirname "$0")" && pwd)"

# 作者第一次放行这个 .command 之后，去掉整个文件夹的隔离标记，里面自带的 Python 才不会再被系统拦一次。
# 失败不要紧（比如已经去过了），照常往下走。
xattr -dr com.apple.quarantine "$RUN_DIR" 2>/dev/null || true

PYTHON="$RUN_DIR/runtime/python/bin/python3"
if [ ! -x "$PYTHON" ]; then
  echo "找不到 ${PYTHON}。请先把整个压缩包解压出来，再双击这个文件。"
  read -r -p "按回车键关闭这个窗口……" _
  exit 1
fi

# 自带的 Python 不认 Windows 那种 ._pth，app 用 PYTHONPATH 放进去；不读用户目录里另装的包。
export PYTHONPATH="$RUN_DIR/app"
export PYTHONNOUSERSITE=1
exec "$PYTHON" -m backend.launcher --home "$RUN_DIR"
