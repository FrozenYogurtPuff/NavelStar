import type { OrganizerStatus } from "../api/organizer";

/**
 * `GET /organizer/status` 的一份答复。**形状照 be 1a 报告第二节那份真回包抄**（`backend/organizer.py` 的 `organizer_status()`）：十八个键，
 * 一个不多一个不少。第 2b 步（be，10-26）后端加了 `threads`（账记到第几章）、`map`（地图做了几段）两格，这里跟着加：形状照那一单的真回包，值是照这本还没索引过的小书推的（章 id、章名同 `indexViewer.test.tsx` 那几章）。
 *
 * 单独成文件，理由同 `indexStatus.fixture.ts`：设置「模型」那一页一挂上去，最下面「索引层」那一节就读一次进度，每一个渲染 `ModelPanel` 的测试
 * 都得有这条路由——各抄一份，后端改一个格子，没改到的那几份会继续绿。
 *
 * 缺省这一份是**还没指定索引模型**的一本四章小书（第四章是空章）：和各测试桩里设置那一份的 `organizerModel: null` 对得上，屏幕上多出的那一句
 * 「还没指定索引模型，索引不会开始。」是一本新书真会看到的样子。
 */
export function organizerStatus(over: Partial<OrganizerStatus> = {}): OrganizerStatus {
  return {
    modelConfigured: false,
    modelStatus: { usable: false, reason: "还没指定索引模型" },
    paused: false,
    running: false,
    blocked: null,
    retryInSeconds: null,
    reason: "还没指定索引模型",
    chapters: 4,
    done: 0,
    stale: 0,
    pending: 3,
    failed: 0,
    empty: 1,
    progress: "已索引 0 / 3 章",
    current: null,
    pendingChars: 125,
    lastError: null,
    // 还没索引过：账停在第一章（它的索引还没做好）；三章有正文、没分卷，不到十章是一段，还没做。
    threads: {
      through: null,
      stoppedAt: { chapterNumber: 1, chapterId: "01JCH1", title: "入司", reason: "index_not_ready" },
      open: 0,
      resolved: 0,
      progress: "账还没开始记",
      lastError: null,
    },
    map: { done: 0, stale: 0, pending: 1, total: 1, progress: "地图做了 0 / 1 段" },
    ...over,
  };
}
