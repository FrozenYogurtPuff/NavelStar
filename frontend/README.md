# NavelStar Web 前端

这里是 NavelStar 第一版网页前端的起始实现。它由已确认的 A · 工作台交互方案演进而来，不再作为一次性比较原型处理。

作品现在来自磁盘上的项目包：启动时拉一次 `GET /work`。所有变更仍是纯内存的——刷新回到磁盘上的那一版，写入接口是下一波的事。

先起后端，再起前端：

```bash
# 仓库根。没有包就先造一个：
python3 -c "from backend.storage import seed_package; seed_package('/tmp/巡夜录.navelstar')"
python3 -m backend /tmp/巡夜录.navelstar --port 8000
```

```bash
cd frontend
npm install
npm run dev
```

打开 http://127.0.0.1:5173/ 。dev server 把 `/api` 代理到 `127.0.0.1:8000`；换端口用 `VITE_API_TARGET`，换整个后端地址用 `VITE_API_BASE`。后端没起来时页面会说明怎么起，不白屏。

检查：

```bash
npm run verify     # api:check + typecheck + test:run + build
```

单独跑：`npm run typecheck` / `npm run test:run` / `npm run build`。开发时 `npm run test` 进入 watch。

## 契约的两层

- `src/api/schema.ts` —— **由后端的 OpenAPI 生成**，进版本库，不手改。`npm run api:generate` 重新生成，`npm run api:check` 在它与后端不一致时失败（`npm run verify` 的第一步）。
- `src/types.ts` —— 手写的领域模型，保留解释设计判断的注释。
- `src/api/contract.ts` —— 两者的类型层断言，零运行时开销。目前后端把 `GET /work` 声明成 `dict[str, Any]`，生成的 DTO 因此没有结构；那份文件把这个缺口写在明处，并且在后端补上响应模型的当天就会编译失败，提醒把真正的断言换上去。

## 当前前端边界

- 一级入口：创作、故事计划、世界观。
- 创作页：卷章结构树、节拍、普通纯文本正文编辑器、页边上下文摘要。
- 点击侧栏节拍会进入范围调整：正文显示各节拍分区，当前节拍上下方显示横向起点/终点 handler；handler 只做纵向拖动并按整段吸附，拖过共享边界时整段会在相邻节拍间转移。
- Beat 范围可以由圈 `×` 移除。点击无范围 Beat 后，界面突出文稿区域；单击一段或按住纵向拖动即可重新标定连续段落范围。
- 最后一个未明确调整结束范围的 Beat 自动跟随章节文末；新增 Beat 会接管章节尾部，之后追加的正文归入新的最后 Beat。
- 侧栏可直接新增 Beat、改名并确认；点击颜色点可从预设色或自定义取色器换色，侧栏、正文标签、高亮和 handler 同步更新。
- 侧栏色点与正文分区颜色保持一致；Beat 是叙事结构，不使用完成勾选。
- 正文支持任意范围选择和光标焦点。
- 选区或光标焦点都通过 `✦` 进入同一套协作卡。
- 候选在采纳前不改动工作稿；选区候选替换选区，光标候选从当前位置插入。
- 有效时点默认按作品规则计算，点击时点后可临时覆盖，并可重置回默认值。
- 卷、章、节拍、时间轴、故事计划、资料全部来自项目包。
- 设定/关系卡以及修订历史、上下文清单、候选、分析、协作脉络这几处仍由 `fixture.ts` 的种子供给：前者的表属于 `08-15`，后者对应的界面还是假的。两处都在 `session.tsx` 里各自一个具名函数里，切片 5 摘掉。
- `?fixture=stress` 是开发旁路：直接用几百个时刻的压力数据，完全不经过后端。

## 接下来的正式化顺序

1. ~~抽出页面与领域数据的边界，替换 `fixture.ts`。~~ 运行路径上只剩上面那两处种子。
2. ~~接入 Python 后端的作品、章节和项目包读取。~~ 只读部分已完成。
3. 把正文编辑、选区/光标锚点和自动保存接到真实 revision 合同。
4. 接入上下文清单、协作脉络、候选安全采纳和冲突提示。
5. 为创作、故事计划、世界观补齐真实数据状态与页面测试。

详细演进记录见 [`docs/frontend-roadmap.md`](../docs/frontend-roadmap.md)。
