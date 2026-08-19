# 执行计划：章节与时间轴选取模态框

四个阶段，每阶段末尾是可提交的回滚点。

## 阶段 1 · 行数据（纯函数）

- [ ] `pickers.ts`：`PickerRow` 类型。
- [ ] `chapterPickerRows(work)` —— 卷 / 章 / 节拍，与 `buildNarrativeOrder` 同序；卷不可选；无卷的章追加末尾。
- [ ] `timePickerRows(work)` —— 消费 `timeOrder(work).flat`；文件夹不可选；时间点带 `timePointUsage` 计数。

**门槛**：单测覆盖层级顺序、可选性、无卷章节、空文件夹、hint 内容。界面无变化。

## 阶段 2 · `TreePicker` 组件

- [ ] 遮罩 + 面板，`Esc` 与点遮罩关闭。
- [ ] 搜索框；命中项祖先保留；搜索期间忽略折叠。
- [ ] 折叠状态本地 `Set`；扁平数组 + `depth` 缩进渲染。
- [ ] 不可选行不渲染为按钮，只作分组标题。
- [ ] `leading` / `footer` 插槽。
- [ ] 打开时高亮当前值并 `scrollIntoView`。
- [ ] 无结果空态。

**门槛**：组件测试覆盖搜索保留祖先、空查询不误判、无结果空态、折叠、不可选项无按钮、两种关闭方式。

## 阶段 3 · 调起机制

- [ ] `PickerRequest` 类型与 context provider，挂在 `VariantA` 层。
- [ ] `usePicker()` 供三个 surface 调用。

## 阶段 4 · 五个接入点

- [ ] 新增一处对应正文：四个 `<select>` → 起点 / 终点两个按钮；选完起点后终点默认同值。
- [ ] 节点的对应时间。
- [ ] 每处对应正文的对应时间。
- [ ] 创作页徽章的本轮覆盖 —— **只换选取列表那一段**，冲突选定与「去计划页」原样保留。
- [ ] 世界观页的查看时间点。
- [ ] 「＋ 在 X 之后新建时间点」移入 picker 的 footer。
- [ ] grep 确认五处不再有原生 `<select>`。
- [ ] `npm run typecheck` / `test:run` / `build`；浏览器回归含 `?fixture=stress`。

## 不要做

- 键盘树导航（上下移动高亮、左右折叠）——已明确移出第一版
- 模态框内新建 / 改名 / 删除章节或文件夹
- 多选、拖拽
