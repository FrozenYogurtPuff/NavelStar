# NavelStar

NavelStar 是一个写长篇小说的软件，主要给写网文的作者用。

一本书的正文、大纲、故事线、时间线、人物设定，都放在同一个地方，写到哪儿都能随手翻。想找 AI 帮忙的时候，它能把整本书读一遍，陪你理思路、起草、改稿。

**AI 不会自己动你的书。** 它想改哪里，会先把改法摆出来给你看，你点「应用」才算数；用了觉得不好，还能撤回。

软件装在你自己的电脑上，用浏览器打开。不用注册账号，书和设置都存在软件的文件夹里，不会传到别的地方。不接 AI 也照样能写。

![写作页：左边是目录，中间是第二章的正文，右边是和 AI 的对话，AI 提了一处改法，等你决定用不用](docs/images/readme/writing.webp)

| | |
| --- | --- |
| ![书架](docs/images/readme/shelf.webp) | ![故事线](docs/images/readme/plan.webp) |
| 书架：你所有的书都在这里 | 故事线：每条线分成一个个节点，写着对应哪几章、发生在故事里的哪一天 |
| ![时间轴](docs/images/readme/timeline.webp) | ![设定卡](docs/images/readme/world.webp) |
| 时间轴：点开故事里的某一天，看那天发生了什么、谁出场了 | 设定卡：同一个人物，到了故事第 32 天是什么样子 |
| ![历史](docs/images/readme/history.webp) | ![深色主题](docs/images/readme/writing-dark.webp) |
| 历史：以前的每一版都留着，改了哪几个字标得清清楚楚，想回去随时能回去 | 也有深色主题 |

---

## 能做什么

**写正文**
- 分卷、分章写，每章还能再切成几段「节拍」，一眼看清这一章的起伏。
- 全书搜索、替换。打开一本书以后，在哪一页都能按 ⌘K（Windows 上是 Ctrl+K）开始搜。
- 章节能拆开、能合并；能导入 TXT 和 Word，也能导出成 TXT 或 Word，整本、选几卷、选几章都行。
- 每一章可以标成草稿、定稿或已发布；章名旁边能看到今天写了多少字。

**理清故事**
- 故事线、大纲、时间轴、时序图，写到哪一章都能对照着看。
- 人物、地点、物件都能做成设定卡，还能记人物关系、参考资料、笔记，以及给自己（也给 AI）定的写作守则。
- 设定卡会跟着故事的时间变：同一个人，第一卷和第三卷可以是两个样子。

**和 AI 一起写**
- 在右边的「协作」里跟 AI 聊。它能读整本书、搜正文、翻设定，然后提出改法，用不用你说了算。
- 可以另外挑一个擅长写正文的模型来动笔。它动笔前会先列一张单子给你过目。
- 一章写完了，可以让 AI 收尾：它把这一章该补的章纲、设定卡、时间点列出来，你一条条确认。
- 软件会在后台给每一章写个摘要，记下出场的名字和还没收的线头，AI 找东西更快、更准。
- 用你自己的模型服务和密钥。支持 OpenAI 兼容、Anthropic、Gemini 三种接法。花了多少 token，在「设置 → 用量」里能查。
- Claude Code 这类 AI 工具也能连进来读书、提建议（在「设置 → 在 AI 工具里连接」里打开）。

**不怕写丢**
- 边写边自动保存。
- 整本书和每一样东西都有历史版本，能对比、能还原，也能只把某一章拿回来。
- 可以指定一个备份文件夹（比如网盘同步的文件夹），书有改动时自动备份；在书架上「从备份恢复」，就能把某一天的那一份恢复成一本新书。

**用着顺手**
- 左右两边都能开标签页，也能开浮窗。
- 十几种配色可选，有浅色也有深色；字体、排版、图标栏放在哪一边都能调。

## 怎么用

到本仓库的 Releases 页面下载试用包：Windows 一个，Mac 两个（Apple 芯片的选 arm64，Intel 的选 x64）。

解压以后，Windows 双击 `NavelStar.bat`，Mac 双击 `NavelStar.command`，浏览器就会自己打开。

第一次打开时，系统可能会拦一下。这是因为软件没有花钱买签名，不是病毒。怎么放行、书存在哪、以后怎么换新版本，包里的「使用说明.txt」都写了：[Windows 版](packaging/windows/使用说明.txt)、[Mac 版](packaging/macos/使用说明.txt)。

想用 AI 的话，打开「设置」，填上模型服务的地址和密钥，再勾上要用的模型就行。

## 现在做到哪了

最新的试用包是 **`local-49`**（2026-12-31 发布），上面「能做什么」里写的都已经在里面了。

这一版专门解决「卡」，没有新功能：AI 提议攒得多的时候，打字、打开对话、应用提议都快了很多；全书搜索和章内查找也更快。

前一版 `local-48` 新加的：
- 从备份恢复：把某一天的备份恢复成一本新书，不动原来的书。
- 让 AI 收尾一章。
- 章节状态和今日字数。
- 导出成 Word，也可以只导出几卷、几章。
- 设置里能查用量、看快捷键。

从 `local-48` 起书的格式升级过：书在 `local-48` 或更新的版本里打开过以后，`local-47` 和更早的版本就打不开它了。

每一版的详细改动，写在 GitHub 上对应的 Release 里。

---

## 给开发者

### 在本机跑起来

后端用 Python 3.11 和 FastAPI，前端用 React 和 Vite。

```bash
# 在仓库根目录。先造一本示例书《巡夜录》（里面有正文、故事计划、时间轴、设定卡、参考资料）
python3 -m backend.seed /tmp/巡夜录.navelstar --sample

# 启动后端，打开这本书
python3 -m backend /tmp/巡夜录.navelstar --port 8000
```

```bash
# 再开一个终端，启动前端，然后在浏览器打开 http://localhost:5173
cd frontend && npm ci && npm run dev
```

后端不指定书（`python3 -m backend --port 8000`）的话，打开的是书架，书放在仓库根目录的 `data/` 里（这个文件夹不进仓库）。

调试时还有两种书可以造：

```bash
python3 -m backend.seed /tmp/空.navelstar            # 一本空书：看什么都没有时页面正不正常
python3 -m backend.seed /tmp/压力.navelstar --stress  # 时间轴上有 270 个节点：看会不会卡
```

### 跑测试

```bash
# 后端。要在仓库根目录跑，别先 cd 进 backend
ruff check backend && mypy backend && python3 -m pytest -n auto backend/tests

# 前端：核对接口、检查类型、跑单元测试、打包一遍
cd frontend && npm run verify

# 浏览器测试。NAVELSTAR_PYTHON 要指向装好了后端依赖的那个 Python。开跑前会从当前源码打包一次页面；
# 查问题时加 NAVELSTAR_E2E_DEV=1 改用开发服务器（frontend/e2e/README.md）
cd frontend && NAVELSTAR_PYTHON=$(which python3) npm run e2e
```

前端的 `frontend/src/api/schema.ts` 是照着后端的接口自动生成的。**改了后端接口，记得跑一次 `npm run api:generate`**，不然 `npm run verify` 第一步就过不去。

### 出试用包

试用包是「解压就能用」的版本，自带 Python，不用另外装环境。Windows（x64）、Mac（Apple 芯片 / Intel）各一个 zip。

现在都在本机出包，一条命令走完整个流程（总控用的脚本，详见 `tools/control/local-release.zsh` 开头的说明）：

```bash
zsh tools/control/local-release.zsh changes <提交>   # 看上一个包之后改了什么，照着写这一版的更新说明
zsh tools/control/local-release.zsh build <提交>     # 拼三个包，在本机冒烟测试，核对签名
zsh tools/control/local-release.zsh publish <目录> <提交>   # 推送 main，建 Release，把包传上去
```

只想拼包、不发布的话：

```bash
python packaging/build.py --target windows-x64 --test-signing   # 或 macos-arm64 / macos-x64 / all；测试签名，只供自己试
python packaging/smoke.py dist/NavelStar-<平台>-<版本>.zip       # 冒烟测试只能测本机这个平台的包
```

拼好的包在 `dist/`，中间文件在 `build/`，都不进仓库。版本号是「提交日期-提交号前几位」。

改了 `backend/requirements-runtime.txt`（加了包或换了版本）以后，要跑一次 `python packaging/build.py --relock`，再把 `packaging/locks/` 里的三份锁文件一起提交。忘了也没关系，拼包时会停下来提醒你。

GitHub 上也能出包（`gh workflow run portable.yml`），不过 Actions 的额度不够用，现在基本不走这条路。

### 代码放在哪

```
backend/          后端（Python）
  app.py            把各部分接口组装起来
  routes/           接口，按功能分：正文、计划、时间轴、世界观、提议、历史、协作、设置……
  storage.py        书的读写，旧格式的书自动升级
  projection.py     算出一张设定卡在故事某个时间点是什么样子
  agent.py          和 AI 的对话
  collab.py         协作记录：聊了什么、AI 看过什么、做过什么
  history.py        历史版本：存档、还原、旧版本留多久
frontend/         前端网页（React + Vite + Tailwind）
contracts/        前后端共用的测试用例，两边各跑一遍，保证算出来的结果一样
packaging/        出试用包用的：拼包、冒烟测试、启动脚本、使用说明
docs/             设计和调研文档
  spec/             写代码的规矩，动手前先读对应的那一份
  tasks/            以前每项工作的需求、设计和记录（存档）
  archive/          过时的文档，只留作记录
tools/control/    几个 AI 一起开发时，总控用的脚本和给 fe / be 的常设规矩
```

一本书（`.navelstar`）其实是一个文件夹，整个复制走就是完整的一本：

```
work.sqlite3      书的内容：正文、结构、计划、时间轴、设定、资料
collab.sqlite3    和 AI 的协作记录
history/          历史版本
derived/          能重新算出来的东西，丢了也能重建
```

协作记录特意和书的内容分开放，这样把书还原到旧版本时，你和 AI 聊过的东西不会跟着消失。

### 想了解更多

这份 README 只讲个大概。每件事具体怎么设计的，都有专门的文档，这里不重复写，免得两边说法对不上。

| 想知道 | 去看 |
| --- | --- |
| 第一版要做到什么程度（2026-09-13 已全部完成） | `docs/tasks/archive/2026-09/08-14-first-version-scope/prd.md` |
| 故事计划、时间轴、设定卡随时间变化是怎么算的 | `docs/tasks/archive/2026-09/08-15-story-structure-unification/design.md` |
| 写代码的规矩 | `docs/spec/backend/index.md`、`docs/spec/frontend/index.md` |
| 想问题的方法 | `docs/spec/guides/`（**先看 `can-this-check-fail.md`**） |
| 第一版之后每天做了什么 | `docs/tasks/09-18-ai-tools-rework/implement.md` |
| 各份任务文档现在是什么状态 | `docs/tasks/README.md` |
| 几个 AI 怎么一起开发 | `tools/control/README.md` |

`can-this-check-fail.md` 讲的是这个项目吃过好几次的亏：**一项检查写得没错，但它根本不可能失败**。这样的检查，就算通过了，也什么都证明不了。

### 一直守着的两条规矩

**同一件事只写一份。** 不写两份做同一件事的代码，不在别处重抄一遍已经定好的规则，同一个决定不写进两个文件，要提到就给出文件位置。两份说法刚写下时都对，之后会各改各的，岔开了两边看起来还都像是对的。

**作者说了算。** AI 可以提改法，但每一条都要作者点头才算数。真正动手改之前，要再确认一遍改的是哪里：原文已经变了、要改的地方不止一处、或者已经找不到了，都要明明白白告诉作者。**绝不能盖掉作者后来写的字。**
