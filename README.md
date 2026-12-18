# NavelStar

给写长篇网文的作者用的写作软件。正文、大纲、时间线、人物设定放在一起管；想让 AI 帮忙时，它能读整本书、帮你想、帮你起草和改。

**书里写什么由你定。** AI 想改哪里，都先变成一条「提议」摆在旁边，你点了「应用」才会写进书里；应用过的也能撤回。

它在你自己的电脑上运行，用浏览器打开。不用注册账号，书和设置都存在程序文件夹里，不会上传到别处。不配 AI 也能正常写书。

![写作页：左边是章节目录，中间是正文，右边协作栏里有一条 AI 的提议，等你决定用不用](docs/images/readme/writing.webp)

| | |
| --- | --- |
| ![书架](docs/images/readme/shelf.webp) | ![故事线](docs/images/readme/plan.webp) |
| 书架：所有作品放在这里 | 故事线：每条线上的节点，各对应哪几章、发生在哪一天 |
| ![时间轴](docs/images/readme/timeline.webp) | ![设定卡](docs/images/readme/world.webp) |
| 时间轴：故事里的某一天，发生了哪些事、出场了哪些人 | 设定卡：同一个人物，故事到第 32 天时是什么样子 |
| ![历史版本](docs/images/readme/history.webp) | ![深色主题](docs/images/readme/writing-dark.webp) |
| 历史：每一版都留着，改了哪几个字一眼看出来，也能还原 | 深色主题 |

---

## 能做什么

- **写正文**：分卷、分章，一章里可以再分节拍；全书搜索和替换（书里哪一页都能按 ⌘K 打开，Windows 上是 Ctrl+K）；章节拆分、合并；导入 TXT、Word，整本导出成 TXT。
- **故事计划**：故事线、大纲、时间轴、时序图，写到哪一章都能对着看。
- **世界观**：设定卡、人物关系、参考资料、笔记、写作守则。设定卡会跟着「当前故事时间」变：同一个人，第一卷和第三卷的样子可以不一样。
- **和 AI 一起写**：在协作栏里跟 AI 聊，它能读整本书、搜正文、看设定，然后提出改法。所有改动都先成提议，由你决定用不用。
  - 可以另选一个专门写正文的模型，它动笔前先出一张交接单给你看。
  - 后台会给每章做摘要、记下出场的名字和还没收的线头，AI 找东西更准。
  - 支持 OpenAI 兼容、Anthropic、Gemini 三种接口，用你自己的模型服务和密钥。
  - 外面的 AI 工具（比如 Claude Code）也可以通过 MCP 连进来读书、提建议。
- **不怕写丢**：随写随存；全书和每一项都有历史版本，可以对比、还原，也可以只拿回某一章；可以设一个备份文件夹，有改动时每小时自动备份一份。
- **用着顺手**：左右两组标签页、浮窗、浅色 / 深色主题、字体和排版可调。

## 怎么用

试用包挂在本仓库的 Releases 页上：Windows 一个、Mac 两个（Apple 芯片 / Intel）。解压以后双击 `NavelStar.bat`（Windows）或 `NavelStar.command`（Mac），浏览器会自己打开。

第一次打开时系统可能拦一下（程序没有花钱做签名，不是病毒），怎么放行、书存在哪、怎么换新版本，都写在包里的「使用说明.txt」：
[Windows 版](packaging/windows/使用说明.txt)、[Mac 版](packaging/macos/使用说明.txt)。

要用 AI，进「设置」填上模型服务的地址和密钥，再勾上要用的模型。

## 现在做到哪了

（2026-12-18）

- **最新的试用包是 `local-45`**（2026-11-30）。上面「能做什么」里列的，除了下面这几样，`local-45` 里都有了。
- **已经做好、还没出包的**（下一个试用包会带上）：
  - 自动备份：在设置的「作品文件夹」页填一个备份文件夹，书有改动时每小时备份一份；书架上每本书会写上次备份是什么时候，没设备份文件夹时书架上会提醒一句。
  - 全书搜索多搜四类：故事线、时间轴、写作守则、笔记；打开一本书以后，在哪一页都能按 ⌘K（Ctrl+K）打开搜索。
  - 书架上可以「打开示例书」，先拿《巡夜录》试一试。
  - 设置里多了「关于」，能看这一版改了什么；升级以后的提示里也能点「看看改了什么」。
  - 安全上收紧了一些：程序只打开作品文件夹里的书；从旧版本升级上来时，已经开着的页面要刷新一次才能继续保存。
  - 协作栏里 AI 回复的粗体字更显眼了。
- 每天做了什么，记在 [`docs/tasks/09-18-ai-tools-rework/implement.md`](docs/tasks/09-18-ai-tools-rework/implement.md)；每个试用包改了什么，写在 GitHub 上对应的 Release 里。

---

## 给开发者

### 跑起来

后端是 Python 3.11 + FastAPI，前端是 React + Vite。

```bash
# 在仓库根目录。先造一本示例书（《巡夜录》：有卷章正文、故事计划、时间轴、设定卡、参考资料）
python3 -m backend.seed /tmp/巡夜录.navelstar --sample

# 起后端，打开这本书
python3 -m backend /tmp/巡夜录.navelstar --port 8000
```

```bash
cd frontend && npm ci && npm run dev     # 打开 http://localhost:5173 ，它会把请求转给 8000
```

后端不带书名直接起（`python3 -m backend --port 8000`）会打开书架，书放在仓库根的 `data/`（不进库）。

另外两种书，调试时用得上：

```bash
python3 -m backend.seed /tmp/空.navelstar            # 空书：看空的时候页面会不会白屏
python3 -m backend.seed /tmp/压力.navelstar --stress  # 时间轴上 270 个节点：看时间轴卡不卡
```

### 跑测试

```bash
# 后端：在仓库根跑，别 cd 到 backend（有测试要从根目录调 python3 -m backend.seed）
# 全量用 -n auto 并行（pytest-xdist 在 backend/requirements.txt 里）；只跑一两个文件时不用加
ruff check backend && mypy backend && python3 -m pytest -n auto backend/tests

# 前端：接口类型核对 + 类型检查 + 单元测试 + 构建
cd frontend && npm run verify
```

`frontend/src/api/schema.ts` 是照后端的接口描述生成的，两边对不上时 `npm run verify` 第一步就会失败。
**后端改了接口，记得跑一次 `npm run api:generate`**，不然下一个人一开工就是红的。

浏览器测试（Playwright）在 `frontend/e2e/`，要起真后端，先告诉它用哪个 Python：

```bash
cd frontend && NAVELSTAR_PYTHON=$(which python3) npm run e2e   # NAVELSTAR_PYTHON 要指向装了后端依赖的那个 Python
```

### 出试用包

试用包是给不会装环境的人用的「解压就能用」版本：Windows（x64）、Mac（Apple 芯片 / Intel）各一个 zip，自带 Python，书和设置都在解压出来的文件夹里的 `data/`。

**在 GitHub 上出包**（三个平台各在自己的系统上冒烟测试过，才挂到这次的 Release 上）：

```bash
gh workflow run portable.yml --ref <分支>     # 手动触发；推 v* 标签也会自动跑
gh run watch                                   # 等它跑完
gh release list --limit 3                      # 找这次的标签：标题里带着提交 sha
gh release download <标签> -p 'NavelStar-*'    # 把三个 zip 下到当前目录
```

每出一次包，就多一个预发布（prerelease）的 Release 和一个标签：手动触发的叫 `portable-<运行序号>`，推 `v*` 标签触发的就用那个标签。Release 上还挂着三份冒烟日志 `smoke-logs-<平台>.zip` 和 Windows 上跑后端全部测试的 `pytest-windows.xml`。旧的 Release 不会自动删。

**在本机出包**（要装 `uv` 和 `npm`；三个平台的包在哪台机器上都能拼，依赖一律用目标平台现成的 wheel）：

```bash
python packaging/build.py --target windows-x64              # 或 macos-arm64 / macos-x64 / all
python packaging/smoke.py dist/NavelStar-<平台>-<版本>.zip   # 冒烟测试只能测本机这个平台的包
```

包在 `dist/`，中间文件在 `build/`（都不进库）。版本号是「提交日期-短 sha」。

**什么时候要 `--relock`**：改了 `backend/requirements-runtime.txt`（加包、换版本）以后，跑一次 `python packaging/build.py --relock`，把 `packaging/locks/` 下的三份锁文件一起提交。锁文件和依赖清单对不上时，拼包会停下来提示你。换自带的 Python 版本（`packaging/build.py` 开头的 `TARGETS`）也要重算。

### 代码在哪

```
backend/          Python 后端。打开一本书，GET /work 一次给出整本书
  app.py            把各部分接口装起来
  routes/           接口，按产品区域分：正文、计划、时间轴、世界观、提议、历史、协作、设置……
  storage.py        书的读写、升级旧格式、拼出整本书
  projection.py     算一张设定卡在「当前故事时间」是什么样子
  agent.py          和 AI 对话的那一轮轮来回
  collab.py         协作记录：对话、AI 看过什么、调过哪些工具
  history.py        历史版本：拍快照、还原、旧版本留多久
frontend/         React 19 + Vite + Tailwind 的网页
contracts/        前后端共用的测试用例（设定卡在不同故事时间的样子，Python 和 TypeScript 各跑一遍）
packaging/        出试用包：拼包、冒烟测试、启动脚本、使用说明
docs/             设计和调研文档
  spec/             写代码的规矩（动手前先读对应那层）
  tasks/            以前每一单的需求、设计、调研和工作记录（存档）
tools/control/    多个 AI 一起开发时，总控用的脚本
ORCHESTRATION.md  多个 AI 怎么分工、怎么传话
```

一本书（`.navelstar`）是一个文件夹，整个复制走就是完整的一本：

```
work.sqlite3      书的内容：正文、结构、计划、时间轴、设定、资料
collab.sqlite3    和 AI 的协作记录
history/          历史版本：一个索引，加上每一版一个快照
derived/          可以重新算出来的东西，丢了也能重建
```

协作记录单独放一个文件，是为了守住一条规矩：**把书还原到旧版本时，和 AI 的对话记录不跟着倒回去。** 分成两个文件，这件事就不靠谁记得去处理。

### 要看更多

这份 README 只讲大概和怎么上手。具体怎么设计的，各有一份文档，这里不重复——同一件事写在两个地方，迟早会写岔。

| 想知道 | 去读 |
| --- | --- |
| 第一版做到哪为止、验收清单（2026-09-13 全部完成） | `docs/tasks/archive/2026-09/08-14-first-version-scope/prd.md` |
| 故事计划、时间轴、「当前故事时间」怎么算 | `docs/tasks/archive/2026-09/08-15-story-structure-unification/design.md` |
| 写代码的规矩 | `docs/spec/backend/index.md`、`docs/spec/frontend/index.md` |
| 想问题的方法 | `docs/spec/guides/`（**先读 `can-this-check-fail.md`**） |
| 第一版以后每天做了什么 | `docs/tasks/09-18-ai-tools-rework/implement.md` |
| 各份任务文档现在的状态 | `docs/tasks/README.md` |
| 多个 AI 怎么一起开发 | `ORCHESTRATION.md` |

`can-this-check-fail.md` 值得单独提一句：这个项目好几次栽在同一个地方——**检查本身没写错，但它怎么都不会失败**。一条检查要是根本不可能报错，它通过了也说明不了什么。

### 两条一直守着的规矩

**一件事只写一份。** 不写第二份实现，不在别处复述别人定好的规则，同一个决定不写进两个文件；要提就给路径。两份说法写下那天都对，之后会慢慢各改各的，而且岔开以后两边看着都对。

**作者说了算。** AI 可以提改法，但每一条都要作者点头才生效。应用的时候要重新确认改的是哪里：原文已经变了、要改的地方不止一处、或者已经找不到了，都要明明白白告诉作者，**绝不能盖掉作者后来写的字**。
