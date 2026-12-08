# 实施计划：Beat 范围与正文焦点交互

1. [x] 把 session Beat range 改为 nullable，并提供原子批量 `setBeatRanges`。
2. [x] 在 `PlainTextManuscript.tsx` 定义批量 range draft/commit 与受影响范围回滚合同。
3. [x] 重写 start/end 边界计算，使 active 与 previous/next 联动并允许相邻 Beat 变为 null。
4. [x] 在活动范围右上角增加圈 `×`，接通移除范围与退出 Beat 模式。
5. [x] 实现无范围 Beat 的初始标定状态机：单击一段、拖拽扩张、松手提交、取消回滚。
6. [x] 在 `WriteSurface` 增加仅正文突出显示的 dim 引导层。
7. [x] 接通普通模式的段落点击切换和左右页边退出。
8. [x] 增加协作卡外部 pointer dismiss，保留 focus/marker。
9. [x] 过滤换段符 highlight rect。
10. [x] 删除 Beat `done` 类型、fixture 和界面残留。
11. [x] 浏览器验证相邻 Beat 被清空并重新标定、共享边界往返、段落切换、页边退出、协作 marker、原生选区。
12. [x] 运行 `npm run typecheck` 与 `npm run build`。
