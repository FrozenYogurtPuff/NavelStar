# 总控工具的路径都在这一份里（12-08 进库时收拢）。tools/control 下的 zsh 脚本一律先 source 它：
#   source ${${(%):-%x}:A:h}/env.zsh || exit 2
# 仓库里的路径从这个文件的位置推，在哪棵工作树、游离树里跑都一样；本机路径给默认值，可用环境变量覆盖。
# Python 那一侧照同一个口径的是 ctl_env.py：这里的默认值改了，那边一起改。
# 这里只设 shell 变量、不 export，免得带进测试进程的环境。

# 这个文件所在的目录。sourced 文件不能用 $0（那是调用方的名字），用 %x。
CTL_DIR=${${(%):-%x}:A:h}

# 主检出的根目录：--git-common-dir 在任何一棵工作树里都指向主检出的 .git，去掉末尾的 /.git 就是主检出。
REPO_MAIN=$(/usr/bin/git -C $CTL_DIR rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || REPO_MAIN=
REPO_MAIN=${REPO_MAIN%/.git}
if [[ -z $REPO_MAIN || ! -d $REPO_MAIN/.git ]]; then
  print -u2 "env.zsh：从 $CTL_DIR 推不出主检出（git rev-parse --git-common-dir 没给出 <主检出>/.git）"
  return 1
fi

# 运行时目录：gate.lock、gate.queue、worker-out/、orders/、dispatch/、patrol/ 都在这里，不进库。
# 沿用进库前放脚本的那个目录，所以新旧两份脚本拿的是同一把门槛锁。
CTL_RUN=${NAVELSTAR_CTL_RUN:-$REPO_MAIN/.worktree/control-tools}

# 本机路径（不是仓库路径，改不成相对的）：
# 门槛、核书、起 8000 用的 Python（mise 装的 3.11；系统 /usr/bin/python3 是 3.9）
CTL_PY_BIN=${NAVELSTAR_CTL_PY_BIN:-/Users/froyo/.local/share/mise/installs/python/3.11.15/bin}
# 测试的临时文件（TMPDIR），见 test-tmp.zsh
CTL_TEST_TMP=${NAVELSTAR_CTL_TEST_TMP:-/Volumes/YumePower/.nt}
# 我们自己的一份 Playwright 浏览器，见 test-tmp.zsh
CTL_PW_BROWSERS=${NAVELSTAR_CTL_PW_BROWSERS:-/Volumes/YumePower/.npw}
# 工人门槛 pytest 的 --basetemp 放在它底下，见 worker-gate.sh
CTL_GATE_TMP=${NAVELSTAR_CTL_GATE_TMP:-/Volumes/YumePower/.navelstar-gate-tmp}
# 本机出包放这里，见 local-release.zsh
CTL_RELEASES=${NAVELSTAR_CTL_RELEASES:-/Volumes/YumePower/Projects/NavelStar-releases}
# 合带迁移的提交前，真书整本备份到这里，见 backup-books-stop-8000.zsh
CTL_BACKUPS=${NAVELSTAR_CTL_BACKUPS:-/Volumes/YumePower/Projects/NavelStar-backups}
