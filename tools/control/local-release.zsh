#!/bin/zsh
# 本机出包（作者 10-15：GitHub Actions 每月 2000 分钟用完了，「没有常用的 windows 电脑，以后就本机上打就可以」）。
# packaging/build.py 本来就能在一台机器上拼三个平台（依赖一律按目标平台装现成 wheel）；10-15 在这台 Mac 上拼的 Windows 包
# 和 GitHub 拼的 portable-26 逐文件比：只差换行（GitHub 的 Windows 机器 checkout 成 CRLF）、VERSION、没进包的小工具的 RECORD。
#
#   zsh local-release.zsh changes <sha>                 列出上一个包到 <sha> 之间的提交（去掉 docs(tasks) 记录），说出这一次的出包目录；照着写 <目录>/CHANGELOG.md
#   zsh local-release.zsh build [<sha>]                 读 <目录>/CHANGELOG.md（没写、留着「待填」不拼）→ 拼三个包（说明在签名之前进包）→ macos-arm64 本机冒烟
#                                                       → verify-release.py；包放 NavelStar-releases/<日期>/（OUT=<目录> 可以换地方）
#                                                       冒烟和核包的结果、包的 sha256 记在 <目录>/_ci-logs/build-check.txt；有一样没过就停（BUILD_FAILED）
#   zsh local-release.zsh check <目录> <sha>            只看能不能发（冒烟、核包过了，包没再动过），不发；publish 自己也先走这一步
#   zsh local-release.zsh publish <目录> <sha> [<标签>]   核包里的说明和 <目录>/CHANGELOG.md 相同 → 秘密扫描 → 推 main（只快进）→ 建预发布 Release、
#                                                       挂包和冒烟日志；说明 = CHANGELOG.md + 提交范围 + 打包情况
#
# 作者 10-20：「以后每次发包，要在github的描述里写changelog」。<目录>/CHANGELOG.md 没写（或还留着「待填」）build 不拼、publish 不发。
# 用屏幕上的词写给作者看（这一版作者能看到什么变了），不抄提交说明；逐条提交在说明末尾给对比链接。
#
# 12-09 起先写说明、再拼包（EXP-BATCH46 第 2 条，作者 12-08 批：包里带这一版的更新说明，程序里设置的「关于」、升级提示的「看看改了什么」看得到）：
# ~~build → changes → 写 CHANGELOG.md → publish~~。10-27 起包里的文件清单要签名，说明必须在签名之前进包（build.py --changelog，写成
# versions/<版本>/CHANGELOG.md、进签过名的清单），拼完再往 zip 里塞，升级时核签名就不认这个包。所以现在是：
#   changes <sha> → 写 <目录>/CHANGELOG.md → build <sha> → publish <目录> <sha>
# 拼完又改了说明，publish 会拦下（GitHub 上和程序里看到的就成了两样话）：改完重新 build。
#
# 本机跑不了的：Windows 冒烟和 Windows 全量 pytest（没有 Windows 机器）、macos-x64 冒烟（这台没装 Rosetta）。publish 的说明里照实写。
# 标签用 local-<序号>，不用 portable-<序号>：portable.yml 的 release job 碰到同名 Release 会「接着往上挂」并 --clobber，
# 万一以后又在 GitHub 上触发一次，run 序号撞上就把本机的包盖掉。
set -euo pipefail
source ${${(%):-%x}:A:h}/env.zsh || exit 2  # 12-08 进库：路径都在 env.zsh
R=$REPO_MAIN
T=$CTL_DIR
REL=$CTL_RELEASES
REPO=FrozenYogurtPuff/NavelStar
G=/usr/bin/git
# 这一次的出包目录。同一天第二次出包放 <日期>-2、-3……，不和前一次的包混在一起：已经有这个 sha 的包、或者还没有包的那一个就是它。
# changes 和 build 用同一个算法：changes 说出来的那个目录，就是 build 去读 CHANGELOG.md、放包的那个（隔了零点就不是同一天了：用 OUT 指明）。
# ~~`while [ -d $D ] && ls $D/NavelStar-*.zip …`~~：现在 changes 先建好目录、里面只有 CHANGELOG.md，`ls` 摸不到包时 zsh 会打一行 no matches found；
# 改用 (N)（摸不到就是空的）数一数。
release_dir() {
  local sha=$1 D base n=1
  local -a all mine
  D=${OUT:-$REL/$(date +%F)}; base=$D
  while true; do
    all=($D/NavelStar-*.zip(N)); mine=($D/NavelStar-*-$sha.zip(N))
    (( ${#all} == 0 || ${#mine} > 0 )) && break
    n=$((n+1)); D=$base-$n
  done
  print -r -- ${D:A}
}
# 序号最大的那个包（portable-N 和 local-N 共用一套序号）。
last_release() {
  gh release list --repo $REPO --limit 100 --json tagName -q '.[].tagName' | sed -nE 's/^(portable|local)-([0-9]+)$/\2 &/p' | sort -n | tail -1 | cut -d' ' -f2
}

# 这个目录里的包是不是 build 出来、冒烟和核包都过了的那几个：看 build 记下的结果，再比 sha256（拼完又动过就不认）。
CHECK_FILE=_ci-logs/build-check.txt
check_build() {
  local dir=$1 want=$2 f=$1/$CHECK_FILE
  [ -s $f ] || { echo "$f 没有：不知道冒烟和核包过没过，重新 build"; return 1; }
  grep -qx "sha=$want" $f || { echo "$f 记的不是 $want：重新 build"; return 1; }
  grep -qx 'smoke_macos_arm64_exit=0' $f || { echo "macos-arm64 冒烟没过，不发"; return 1; }
  grep -qx 'verify_exit=0' $f || { echo "核包没过（verify-release.py），不发"; return 1; }
  # 目录里这个提交的包要和记下的一样多、逐个对得上。
  local -a zips; zips=($dir/NavelStar-*-$want.zip(N))
  local listed=$(grep -cE '^[0-9a-f]{64}  NavelStar-' $f)
  (( ${#zips} > 0 && ${#zips} == listed )) || { echo "目录里 ${#zips} 个包，记下的是 $listed 个：重新 build"; return 1; }
  (cd $dir && grep -E '^[0-9a-f]{64}  NavelStar-' $CHECK_FILE | shasum -a 256 -c --status) || { echo "包和 build 时的不一样（拼完又动过）：重新 build"; return 1; }
}

cmd=${1:-}
shift || true
case $cmd in
build)
  sha=$($G -C $R rev-parse --short "${1:-main}")
  D=$(release_dir $sha)
  # 更新说明先写好（12-09 起，见头上）：没写、还留着「待填」就不拼。在拿锁、开树之前说；build.py 自己还会再核一遍（空的、不是 UTF-8 的也不拼）。
  NOTES=$D/CHANGELOG.md
  [ -s $NOTES ] || { echo "$NOTES 还没写：先 changes $sha 看提交，用作者看得懂的话写这一版改了什么，再 build（说明要在签名之前进包）"; exit 1; }
  if grep -q '待填' $NOTES; then echo "$NOTES 还留着「待填」"; exit 1; fi
  W=$R/.worktree/control-pack
  if [ -e $W ]; then echo "$W 已经在了：先确认没人在用、再删掉重来"; exit 1; fi
  # 拼包有一段 npm build，冒烟起一个服务：和门槛错开，免得把别人的门槛压出假红。
  source $T/gate-lock.zsh
  # gate_lock 里有 `holder=$(cat …)`、`ls | sort | head` 这种在 errexit / pipefail 下会误退的写法：拿锁那一段先关掉。
  set +e +o pipefail
  gate_lock "control local-release build $sha"
  set -e -o pipefail
  trap "rm -rf \$GATE_LOCK_DIR; $G -C $R worktree remove --force $W 2>/dev/null || true" EXIT
  trap "rm -rf \$GATE_LOCK_DIR; $G -C $R worktree remove --force $W 2>/dev/null || true; exit 130" INT TERM HUP
  $G -C $R worktree add -q --detach $W $sha
  cp -Rc $R/frontend/node_modules $W/frontend/node_modules
  # 10-27 起包里的文件清单要签名（docs/调研-本地更新包自动升级-20261027.md 第九节）：正式私钥只在作者这台 Mac 上，build.py 会核它对得上
  # packaging/update-signing.pub，对不上就不拼。冒烟（下面 smoke.py）**不给**私钥：它会拿给它的钥匙签几个故意做坏的新版本，只跑不带升级的那几步。
  KEY=$HOME/.navelstar-release/update-signing.key
  [ -r $KEY ] || { echo "找不到正式私钥 $KEY：拼不了正式包"; exit 1; }
  (cd $W && python3 packaging/build.py --target all --sign-key $KEY --changelog $NOTES)
  mkdir -p $D/_ci-logs
  cp $W/dist/NavelStar-*-$sha.zip $D/
  arm=$(ls $D/NavelStar-macos-arm64-*-$sha.zip)
  rm -rf $D/_ci-logs/smoke-logs-macos-arm64
  smoke=0
  (cd $W && python3 packaging/smoke.py $arm --logs-out $D/_ci-logs/smoke-logs-macos-arm64) || smoke=$?
  (cd $D/_ci-logs && [ -d smoke-logs-macos-arm64 ] && /usr/bin/ditto -c -k --keepParent smoke-logs-macos-arm64 smoke-logs-macos-arm64.zip) || true
  verify=0
  python3 $T/verify-release.py $D $sha || verify=$?
  # 冒烟和核包的结果、三个包的 sha256 记下来，publish 照它决定发不发（check_build）。12-22 以前结果只打在屏幕上，publish 的说明固定写「冒烟过了」。
  {
    echo "sha=$sha"
    echo "smoke_macos_arm64_exit=$smoke"
    echo "verify_exit=$verify"
    (cd $D && shasum -a 256 NavelStar-*-$sha.zip)
  } > $D/$CHECK_FILE
  if (( smoke != 0 || verify != 0 )); then
    echo "BUILD_FAILED dir=$D sha=$sha smoke_macos_arm64_exit=$smoke verify_exit=$verify"
    exit 1
  fi
  echo "BUILD_DONE dir=$D sha=$sha smoke_macos_arm64_exit=0 verify_exit=0"
  ;;
check)
  D=${1:?目录}; sha=$($G -C $R rev-parse --short "${2:?sha}")
  check_build $D $sha
  echo "CHECK_OK dir=$D sha=$sha"
  ;;
changes)
  sha=$($G -C $R rev-parse --short "${1:-main}"); full=$($G -C $R rev-parse $sha)
  prev=$(last_release)
  prevsha=$($G -C $R ls-remote --tags origin "refs/tags/$prev" | cut -f1)
  echo "上一个包 $prev（${prevsha:0:7}）→ $sha"
  $G -C $R log --no-merges --format='%h %<(110,trunc)%s' $prevsha..$full | grep -v -E '^[0-9a-f]+ docs\(tasks\)' || echo "（没有记录以外的提交）"
  D=$(release_dir $sha)
  mkdir -p $D
  echo "照着上面写 $D/CHANGELOG.md（用屏幕上的词写给作者看这一版改了什么），写好再 build $sha：说明在签名之前进包"
  ;;
publish)
  D=${1:?目录}; sha=$($G -C $R rev-parse --short "${2:?sha}"); full=$($G -C $R rev-parse $sha)
  prev=$(last_release)
  prevsha=$($G -C $R ls-remote --tags origin "refs/tags/$prev" | cut -f1)
  [ -n "$prevsha" ] || { echo "远端找不到上一个包的标签 $prev"; exit 1; }
  if [ -n "${3:-}" ]; then tag=$3
  else tag="local-$(( ${prev#*-} + 1 ))"
  fi
  if gh release view $tag --repo $REPO >/dev/null 2>&1; then echo "Release $tag 已经在了，不覆盖"; exit 1; fi
  ls $D/NavelStar-*-$sha.zip >/dev/null
  check_build $D $sha
  # changelog 要先写好再发（作者 10-20）：在推 main、建 Release 之前就挡下来。
  [ -s $D/CHANGELOG.md ] || { echo "$D/CHANGELOG.md 还没写：先 changes $sha 看提交，用作者看得懂的话写这一版改了什么"; exit 1; }
  if grep -q '待填' $D/CHANGELOG.md; then echo "$D/CHANGELOG.md 还留着「待填」"; exit 1; fi
  # 包里那份（build 时在签名之前放进去的）要和这里这份逐字节相同：拼完又改了说明，GitHub 上和程序里看到的就成了两样话。改了就重新 build。
  for z in $D/NavelStar-*-$sha.zip; do
    inside=$(unzip -Z1 $z | grep -E '^NavelStar/versions/[^/]+/CHANGELOG\.md$' || true)
    [ -n "$inside" ] || { echo "$z 里没有 CHANGELOG.md（12-09 以前的 build 拼的？）：重新 build"; exit 1; }
    unzip -p $z $inside | cmp -s - $D/CHANGELOG.md || { echo "$z 里的 CHANGELOG.md 和 $D/CHANGELOG.md 不一样（拼完又改过说明？）：重新 build"; exit 1; }
  done
  $G -C $R fetch -q origin
  scan=$(python3 $T/secret-scan.py origin/main..$full 2>&1); echo "$scan" | grep -E 'range|real-key' || true
  # 不用 `echo | grep -q`：grep 读到就退，echo 吃 SIGPIPE，pipefail 下会误判成没过。
  [[ $scan == *'real-key hits: 0'* ]] || { echo "秘密扫描没过，不推"; exit 1; }
  # 设置只认文件名正好是 settings.json 的（data/settings.json 那一类，带 key）；10-26 原来的 `settings\.json` 把接口合同
  # contracts/model-settings.json、model-settings-golden.json 也认成了设置（里面只有回包形状和占位符，秘密扫描 0 命中）。
  # 12-18：`.claude/settings.json`、`.pi/settings.json` 是 AI 工具自己的配置（钩子、技能目录），一直在库里、不带密钥；12-08 停用 Trellis
  # 删钩子碰了它们，被这一条拦下（local-46）。只放这两个确切路径，别的 settings.json 照拦。
  if $G -C $R diff --name-only origin/main..$full | grep -v -x -E '\.claude/settings\.json|\.pi/settings\.json' | grep -i -E '(^|/)data/|(^|/)settings\.json$|\.sqlite3|\.db$|(^|/)\.env'; then echo "要推的提交碰了作品数据 / 设置，不推"; exit 1; fi
  # 只快进；推不上（远端有本地没有的提交）就停下，不强推。
  $G -C $R push origin $full:main
  smoked=""; [ -f $D/_ci-logs/smoke-logs-macos-arm64.zip ] && smoked=$D/_ci-logs/smoke-logs-macos-arm64.zip
  {
    cat $D/CHANGELOG.md
    printf '\n---\n\n'
    echo "相比上一个包 ${prev}（${prevsha:0:7}）。逐条提交：https://github.com/$REPO/compare/${prev}...${full}"
    echo
    echo "提交 ${full}（main），在作者的 Mac 上用 packaging/build.py --target all 拼的三个包。macos-arm64 本机冒烟过了；Windows 的冒烟和全量 pytest、macos-x64 的冒烟本机跑不了，这一次没跑。"
  } > $D/_release-notes.md
  gh release create $tag --repo $REPO --target $full --prerelease \
    --title "NavelStar 试用包 ${tag}（${sha}，本机打包）" \
    --notes-file $D/_release-notes.md \
    $D/NavelStar-*-$sha.zip ${smoked:+$smoked}
  gh release view $tag --repo $REPO --json name,assets -q '.name, (.assets[] | "  \(.name) \(.size)")'
  # 说明真的挂上了（不是空的、不是只有打包那一句）：拿回来比一下开头。
  body=$(gh release view $tag --repo $REPO --json body -q .body)
  [[ $body == "$(head -1 $D/CHANGELOG.md)"* ]] || { echo "Release $tag 的说明开头不是 CHANGELOG.md，去 GitHub 上看一眼"; exit 1; }
  echo "PUBLISH_DONE tag=$tag"
  ;;
*)
  sed -n 2,17p $0; exit 2 ;;
esac
