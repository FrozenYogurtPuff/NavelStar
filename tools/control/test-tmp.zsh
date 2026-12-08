# 测试的临时文件放 YumePower，不放系统盘（作者 11-16「对，测试文件都移动到YumePower」，exp EXP-BATCH39）。
# 系统盘曾只剩 1.2 GB：pytest-of-froyo 每轮全量约 2.3 GB、留最近 3 轮；node-compile-cache、playwright 临时资料夹也都在 /var/folders。
# pytest 的 tmp_path、Node 的 os.tmpdir()、Playwright 临时浏览器资料夹、Python tempfile 都认 TMPDIR。
# 路径要短：mac 上 Unix socket 路径不能超过 104 字节，挪深了 multiprocessing 之类会报「AF_UNIX path too long」。
# 用法：跑测试前 source 这个文件（gate.sh / worker-gate.sh / gate-deps.sh / locked.sh 都已经 source；单跑也照这样）。
# 12-08 进库：两个路径的默认值在 env.zsh（CTL_TEST_TMP、CTL_PW_BROWSERS）；调用方没先 source env.zsh 的，这里补上。
[[ -n ${CTL_RUN:-} ]] || source ${${(%):-%x}:A:h}/env.zsh || return 1
export NAVELSTAR_TEST_TMP=$CTL_TEST_TMP
mkdir -p $NAVELSTAR_TEST_TMP
export TMPDIR=$NAVELSTAR_TEST_TMP/ TMP=$NAVELSTAR_TEST_TMP TEMP=$NAVELSTAR_TEST_TMP
# 11-23 CONTROL：Playwright 浏览器用我们自己这一份（/Volumes/YumePower/.npw，chromium-1234 / headless_shell-1234 / ffmpeg-1011，同 frontend 的 @playwright/test 1.62.1）。
# 共用的 ~/Library/Caches/ms-playwright 会被本机别的项目装新版时清掉旧版（11-23 18:42 Kirekire 的 1.65.1 把 1234 删了，e2e 全红在 0ms 起不了浏览器）。
# 升 @playwright/test 时在这里同步：PLAYWRIGHT_BROWSERS_PATH=/Volumes/YumePower/.npw npx playwright install chromium。
export PLAYWRIGHT_BROWSERS_PATH=$CTL_PW_BROWSERS
