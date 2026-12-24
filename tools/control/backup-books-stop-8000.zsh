#!/bin/zsh
# 带 schema 迁移的合并之前：停 8000 → 四本真书整本备份到仓库外 → 比对 + 校验。不合并、不起服务（合并、起服务各自单独一步）。
# 校验不过：照原命令把 8000 起回去，exit 1。作者 09-15 同意「先备份再升级」（memory backup-book-before-migrating-restart）。
#   zsh backup-books-stop-8000.zsh <原因>      例：before-locks-schema13
set -u
source ${${(%):-%x}:A:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh
R=$REPO_MAIN
B=$CTL_BACKUPS
PY=$CTL_PY_BIN/python3
WHY=${1:?原因}
TS=$(date +%Y%m%d-%H%M%S)
start_8000() {
  cd $R && nohup $PY -m uvicorn backend.app:app --host 127.0.0.1 --port 8000 --reload --reload-dir backend --log-level info >> $R/.tmp/backend-8000-dev.log 2>&1 &
}
PID=$(/usr/sbin/lsof -nP -iTCP:8000 -sTCP:LISTEN -t 2>/dev/null | head -1)
# 只认 python 进程（12-24）：~~命令行里有这串字就算~~——把「重起 8000」和这个脚本写在同一条命令里，会先撞上那条 zsh 自己、把它停掉。
MAIN=$(/bin/ps -Ao pid,command | grep "[u]vicorn backend.app:app --host 127.0.0.1 --port 8000" | awk '$2 ~ /python/ {print $1}' | head -1)
echo "8000 监听 pid=$PID  uvicorn 主进程=$MAIN"
[ -n "$MAIN" ] && kill -TERM $MAIN
for i in $(seq 1 40); do /usr/sbin/lsof -nP -iTCP:8000 -sTCP:LISTEN -t >/dev/null 2>&1 || break; /bin/sleep 0.25; done
if /usr/sbin/lsof -nP -iTCP:8000 -sTCP:LISTEN -t >/dev/null 2>&1; then echo "8000 停不下来，中止（没动书）"; exit 1; fi
echo "8000 已停"
FAIL=0
for book in $R/data/*.navelstar; do
  name=$(basename "$book" .navelstar)
  dst="$B/${name}-${TS}-${WHY}.navelstar"
  cp -Rp "$book" "$dst" || { echo "拷贝失败：$name"; FAIL=1; continue; }
  if ! diff -rq "$book" "$dst" >/dev/null; then echo "比对不一致：$name"; FAIL=1; continue; fi
  res=$($PY - "$dst" <<'EOF'
import sqlite3, sys, pathlib
bad = []
for db in sorted(pathlib.Path(sys.argv[1]).rglob("*.sqlite3")):
    con = sqlite3.connect(str(db))  # 开的是备份那一份（WAL 的库 mode=ro 打不开），真书一个字不碰
    try:
        r = con.execute("PRAGMA integrity_check").fetchone()[0]
        v = con.execute("PRAGMA user_version").fetchone()[0]
    finally:
        con.close()
    if r != "ok": bad.append(f"{db.name}:{r}")
print("ok" if not bad else "BAD " + ";".join(bad))
EOF
)
  echo "$name → $(basename "$dst")  $(du -sh "$dst" | cut -f1)  integrity=$res"
  [ "$res" = "ok" ] || FAIL=1
done
if [ $FAIL -ne 0 ]; then echo "备份没过：照原命令起回 8000，不合并"; start_8000; exit 1; fi
echo "BACKUP_OK ts=$TS"
