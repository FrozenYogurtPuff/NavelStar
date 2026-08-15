# 实施计划：工作台交互与层级导航重构

## 1. Beat 范围与正文焦点

- [ ] 启动并完成 `08-14-beat-range-focus-interactions`。
- [ ] 将 handler draft/commit 改为支持 nullable range 的原子多 Beat 更新。
- [ ] 增加圈 `×` 移除范围，以及空范围 Beat 的 dim 初始标定模式。
- [ ] 完成段落点击切换、页边退出、协作框外部关闭和空白染色清理。
- [ ] 删除 Beat 完成标记模型与残留界面。
- [ ] 运行该子任务的类型、构建和浏览器回归。

## 2. 嵌套时间节点

- [ ] 启动并完成 `08-14-nested-time-nodes`。
- [ ] 引入时间 folder/leaf 与独立 sequence。
- [ ] 实现嵌套时间轴与叶节点选择限制。
- [ ] 重写本轮有效节点列表，并统一“初始节点”文案。
- [ ] 检查章节默认时间、计划时间和世界观快照选择器。

## 3. 故事计划与侧栏

- [ ] 启动并完成 `08-14-plan-folder-tree-sidebar`。
- [ ] 引入计划 folder/leaf fixture 与折叠树。
- [ ] 限制详情、挂章和时间绑定只作用于 leaf。
- [ ] 把全书搜索移动到作品结构标题上方。

## 4. 集成检查

- [ ] `cd frontend && npm run typecheck`
- [ ] `cd frontend && npm run build`
- [ ] 浏览器检查创作、故事计划节点树、故事时间轴、世界观时间选择。
- [ ] 更新 `.trellis/tasks/08-14-first-version-scope/prd.md`、`docs/frontend-roadmap.md`、`frontend/README.md`、`frontend/NOTES.md`。
- [ ] 独立 reviewer 检查 folder/leaf 泄漏、时间顺序和正文选择回归。
