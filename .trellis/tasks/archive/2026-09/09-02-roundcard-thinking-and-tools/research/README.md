# 真模型回归 · 剧本与两次留档

`08-25-agent-conversation-tools/implement.md:52` 和 `08-25-the-agent-proposes/implement.md:71`
都要求「10 条固定提问跑一遍真实模型并留档」。**那 10 条提问此前从未被写下来过**，
所以这里同时留下**剧本本身**和**每一次跑的结果**——只留结果，下一次就没法比。

| 文件 | 是什么 |
| --- | --- |
| `regression10.py` | 那 10 条提问 + 跑批脚本。**它就是剧本的家**，三次跑用的是同一份，一字未改 |
| `regression-10-baseline.md` | 第一次跑，`4a0da00`（2026-09-04）。工具面 7 个，**重做之前**的形态 |
| `regression-10-postwaveA.md` | 第二次跑，`3b7d8c6`（2026-09-05）。工具面 8 个，波 A 之后；与上面逐条对照 |
| `regression-10-postwaveAprime.md` | 第三次跑，`b784b6d`（2026-09-05）。波 A′ 之后；**第 4 题在这一跑是答错的**，原因是 `read_plan_node` 没有 `children` |

## 怎么再跑一次

```bash
NAVELSTAR_CONFIG_HOME=<一个临时目录> DS_KEY=<provider key> \
  python3 <此目录>/regression10.py <一个不存在的包路径> <输出.json>
```

**两个环境变量都不许省，也不许改成别的取法：**

- `DS_KEY` —— key **只从环境变量取**。脚本里没有 key，也不许有：
  写进任何仓库文件都等于把作者的真实 key 提交上去。
- `NAVELSTAR_CONFIG_HOME` —— 不设它，`backend/settings.py` 的 `user_settings_path()`
  会落到 `~/.config/navelstar/settings.json`，那是**作者真实的 provider 配置**，
  脚本会当场把它覆盖掉。

脚本自己 `create_package` 出一个全新的样本作品包（`backend/seed/sample_work.json`
的《巡夜录》），每条提问一个独立 thread，工具序列从包里的 `collab.sqlite3`
`tool_call` 表读出来——**不是从模型的自述里读的**，模型说它调了什么不算数。

## 这两份留档要怎么用

它们是「工具面好不好用」这件事**唯一的硬证据**。第 7 题（提议改描述）
在基线是 16 次调用 0 个提议、在第二跑是 24 次调用 1 个提议，
两跑模型的原话都抄在文里——那一条是整轮重做的全部理由。

再改工具面之后要再跑一次，并把新的一份加进这张表；
**不要覆盖旧的**，能比才是留档的意义。

第三跑起有一件事要先看再数数：**第 4 题的对错**。
它在第三跑变成了答错，而调用数只从 3 涨到 7——
只盯调用数会把「答错」读成「稍微费了点劲」。
