# NavelStar

帮网文作者在自己的正文里写长篇，并在需要时与 AI 一起思考、起草和修订。
**作者始终决定作品里写什么、采用什么、设定以何为准。**

第一版是本机单用户的网页应用：后端跑在本机，一部作品存成一个可整体复制的 `.navelstar` 项目包。
没有账号，没有多设备同步。未配置模型时，写作、历史、导入导出照常可用。

---

## 跑起来

先起后端（它要一个项目包），再起前端。

```bash
# 仓库根。造一个样例包（《巡夜录》，含卷章正文、计划树、时间轴、设定卡、资料）
python3 -m backend.seed /tmp/巡夜录.navelstar --sample

# 起服务
python3 -m backend /tmp/巡夜录.navelstar --port 8000
```

```bash
cd frontend && npm ci && npm run dev
```

另外两种包，调试时用得上：

```bash
python3 -m backend.seed /tmp/空.navelstar            # 空包：验空态不白屏
python3 -m backend.seed /tmp/压力.navelstar --stress  # 270 个时间节点：验时间轴性能
```

## 验证

```bash
# 后端（从仓库根跑，不要 cd backend——test_materials.py 会 spawn python3 -m backend.seed）
# 门槛用 -n auto 并行跑（pytest-xdist，装在 backend/requirements.txt 里）；只跑一两个文件时不用加
ruff check backend && mypy backend && python3 -m pytest -n auto backend/tests

# 前端
cd frontend && npm run verify   # = api:check && typecheck && test:run && build
```

`api:check` 会在 `frontend/src/api/schema.ts` 与后端的 OpenAPI 不一致时失败。
**后端改了路由就要 `npm run api:generate`**，否则下一个人一开工就撞红墙。

## 出试用包

给没有部署经验的人用的「解压即用」版：Windows（x64）、Mac（Apple 芯片 / Intel）各一个 zip，
解压后双击 `NavelStar.bat` / `NavelStar.command`，书和设置都在解压出来的文件夹里的 `data/`。

**一键出包（GitHub 的云电脑拼，三个平台各自冒烟过才挂到这次的 Release 上）**：

```bash
gh workflow run portable.yml --ref <分支>     # 手动触发；推 v* 标签也会自动跑
gh run watch                                   # 等它跑完
gh release list --limit 3                      # 找这次的标签：标题里带着提交 sha
gh release download <标签> -p 'NavelStar-*'    # 三个 zip 下到当前目录
```

每次出包是一个预发布（prerelease）的 Release，会在仓库里多一个标签：手动触发是 `portable-<运行序号>`，
推 `v*` 标签就用那个标签。同一个 Release 上还挂着三份冒烟日志 `smoke-logs-<目标>.zip`
和 Windows 上后端全套测试的 `pytest-windows.xml`。旧 Release 不会自动删。

**本机拼**（要 `uv` 和 `npm`；三个目标在哪台机器上都能拼，依赖一律装目标平台现成的 wheel）：

```bash
python packaging/build.py --target windows-x64              # 或 macos-arm64 / macos-x64 / all
python packaging/smoke.py dist/NavelStar-<目标>-<版本>.zip   # 只能冒烟本机这个平台的包
```

产物在 `dist/`，中间文件在 `build/`（都不进库）。版本号是「提交日期 - 短 sha」。

**什么时候要 `--relock`**：改了 `backend/requirements-runtime.txt`（加包、换版本）之后，跑一次
`python packaging/build.py --relock`，把 `packaging/locks/` 下三份锁文件一起提交。锁文件和清单对不上时，
拼包会直接停下并提示这一句。换自带 Python 的版本（`packaging/build.py` 头上的 `TARGETS`）也要重算。

---

## 仓库长什么样

```
backend/          Python 3.11 + FastAPI。打开 .navelstar 包，GET /work 出整份作品
  storage.py        包的读写、迁移、聚合装配
  projection.py     时态投影：一张卡在「此刻」是什么样子
  agent.py          对话 loop（pydantic-ai + AG-UI）
  collab.py         协作记录：讨论脉络 / 上下文清单 / 工具调用
  history.py        全局历史版本：VACUUM INTO 快照、还原、保留策略
frontend/         React 19 + Vite + Tailwind。手写领域模型 + 生成的传输层
contracts/        两侧共用的黄金用例（投影语义，Python 与 TS 各跑一遍）
docs/             跨特性的设计与调研文档
  spec/             分层的编码规矩（写代码前读）
  tasks/            历次任务的需求、设计、调研与工作记录（存档）
ORCHESTRATION.md  多智能体编排约定：三层职责、通信协议、坑表
```

一个 `.navelstar` 包里：

```
work.sqlite3      权威内容：正文 / 结构 / 计划 / 时间轴 / 设定 / 资料
collab.sqlite3    协作记录（不进历史版本快照）
history/          历史版本：index.sqlite3 + 每一版一个快照文件
derived/          派生数据，可从权威状态重建
```

**协作记录与历史索引另立文件，是为了表达一条规则**：还原作品内容时它们不回退。
用文件边界表达，就没有「记得合并协作表」这种可以忘掉的步骤。

---

## 权威文档在哪

这份 README 只讲怎么上手。**产品与设计的说法只有一份，都在 `docs/` 下**，
这里不复述——复述就是第二份说法，迟早分叉。

| 想知道 | 去读 |
| --- | --- |
| 第一版做到哪为止、验收条（2026-09-13 全部勾完） | `docs/tasks/archive/2026-09/08-14-first-version-scope/prd.md` |
| 计划树 / 时间轴 / 当前故事时间 / 时态投影的合同 | `docs/tasks/archive/2026-09/08-15-story-structure-unification/design.md` |
| 写代码前的分层规矩 | `docs/spec/backend/index.md`、`docs/spec/frontend/index.md` |
| 通用的思考方法 | `docs/spec/guides/`（**先读 `can-this-check-fail.md`**） |
| 第一版之后逐日做了什么 | `docs/tasks/09-18-ai-tools-rework/implement.md` |
| 各份任务文档现在是什么状态 | `docs/tasks/README.md` |
| 多智能体怎么协作 | `ORCHESTRATION.md` |

`docs/spec/guides/can-this-check-fail.md` 值得单独点名：
这个项目被同一个形状反复咬过——**检查是对的，但它答不出另一种答案**。
绿色只有在红色可达时才是信息。

---

## 现在做到哪了

第一版范围的 33 条验收 2026-09-13 全部勾完（上表第一行）。之后加的东西不在那份范围里，逐日记在
`docs/tasks/09-18-ai-tools-rework/implement.md`；每次试用包的更新说明写在对应的 GitHub Release 上。

到 2026-11-30（试用包 `local-45`）为止的大件：

- **写作**：卷 / 章 / 节拍 / 正文，全书搜索与替换，章节拆分合并，TXT / Word 导入，整书导出 TXT。
- **故事计划与世界观**：故事线、大纲、时间轴、时序图；设定卡与关系卡按当前故事时间投影；参考资料、笔记。
- **协作**：AI 的改动一律先成提议，作者应用后才落到书上，可撤回。可另选正文模型（先出交接单）和索引模型
  （每章摘要、名字、未收的线）；支持 OpenAI 兼容、Anthropic、Gemini 三种协议；外面的 AI 工具可经 MCP 接入。
- **历史**：全书与单项的历史版本、比较、还原，单章拿回。
- **工作台与分发**：左右两组标签页、浮窗、主题；解压即用包，带签名的本地升级。

---

## 两条贯穿全项目的原则

**一件事只有一份说法。** 不要第二份实现、不要复述别人的契约、不要把同一个决定写进两个文件。
要引用就给路径。两份说法在写下那天都对，之后慢慢分叉，而且分叉时两边看起来都对。

**作者是决定者。** AI 可以提议改动，但每一条都要作者点头才生效；
采纳时重新确认目标，原文已变、目标不止一处或已经找不到时必须明确告诉作者，
**不得覆盖作者后来写下的字**。
