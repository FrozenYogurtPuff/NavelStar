# 实施计划：嵌套时间节点

1. [ ] 把 `TimePoint` 改为 folder/leaf discriminated union，并扩充 fixture。
2. [ ] 在 `model.ts` 增加 leaf、children、path、sequence helper，删除硬编码时间 id 顺序。
3. [ ] 让 session 有效节点覆盖只接受 leaf id 或初始节点。
4. [ ] 在故事计划 timeline pane 实现递归时间树与 leaf 详情。
5. [ ] 重写 `EffectiveTimePicker` 为初始节点 + chronological leaf 列表，并保持当前项高亮。
6. [ ] 更新计划详情与世界观时间 selector，只输出 leaf。
7. [ ] 全局替换用户可见“基线”为“初始节点”。
8. [ ] 验证 folder 不可选、折叠、时间顺序、默认/覆盖高亮和快照回退。
9. [ ] 运行 `npm run typecheck` 与 `npm run build`。
