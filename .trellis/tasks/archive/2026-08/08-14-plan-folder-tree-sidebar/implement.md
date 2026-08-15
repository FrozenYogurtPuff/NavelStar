# 实施计划：故事计划文件夹树与结构侧栏

1. [ ] 把 `PlanNode` 改为 folder/leaf discriminated union，并迁移 fixture。
2. [ ] 更新 `planNodesForChapter`、children/count helper，只处理 leaf 业务字段。
3. [ ] 重写 `NodeTree`：folder 折叠、leaf 选择、稳定 position 排序。
4. [ ] 收窄 `PlanWorkbench` 详情、时间选择、章节挂靠与去写按钮到 leaf。
5. [ ] 调整新建入口文案，明确文件夹与内容节点。
6. [ ] 把全书搜索移动到 `StructureTree` 标题上方并删除底部入口。
7. [ ] 验证 folder 不可选、leaf 可选、线筛选、详情和搜索弹层。
8. [ ] 运行 `npm run typecheck` 与 `npm run build`。
