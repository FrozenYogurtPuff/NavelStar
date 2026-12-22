import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LIVE_RANK_UNKNOWN,
  liveAllHandled,
  liveCursor,
  liveCursorStatus,
  liveFaint,
  liveInit,
  liveNextPending,
  liveNote,
  liveIsLocked,
  liveKind,
  livePosition,
  liveReduce,
  liveShowing,
  liveSlotStatus,
  liveTrail,
  liveTypingLock,
  liveUnlocatableCount,
  liveUnseenCount,
  liveVersions,
  type LiveEffect,
  type LiveEvent,
  type LiveState,
} from "./liveMode";

/**
 * Live mode 的排队规则（L1）。
 *
 * 这一层只管「哪一条什么时候亮」，所以目标在这里是一块不透明的东西——测试里故意
 * 用一个和九个界面都不像的形状，免得哪天有人在这一层按 `page` 分支。
 */
type Spot = { where: string };

const t0 = 1_000_000;

/*
  ~~`DWELL = 5000`：故意写死，不写 `LIVE_MIN_DWELL_MS`~~——最短停留作者 2026-10-11 撤了（「没必要设置最低切换下一条的速度，只要下一条
  出来了就可以切换」），这一族的判据改成~~「到了就当场切过去」，见「生成时的轮播」那一组~~——作者 2026-10-15 连当场切过去也拿掉了
  （「live mode不自动跳转，只要用户不点击，永远停留在第一条。」），见「不自动跳」那一组。
*/

/** ~~`liveInit<Spot>(true)`~~：偏好那一格 10-15 拿掉了（作者：「live mode永远不可禁用」），一开始就是开着的。 */
function drive(
  events: LiveEvent<Spot>[],
  start: LiveState<Spot> = liveInit<Spot>(),
): { state: LiveState<Spot>; effects: LiveEffect<Spot>[] } {
  let state = start;
  const effects: LiveEffect<Spot>[] = [];
  for (const event of events) {
    const step = liveReduce(state, event);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

function revealed(effects: LiveEffect<Spot>[]): string[] {
  return effects.flatMap((effect) =>
    effect.kind === "reveal" ? [effect.itemId] : [],
  );
}

/* ~~`wakes()`：收下「到点叫我」那几次约的时刻~~——`wake` 跟着最短停留 2026-10-11 撤了。 */

/**
 * `rank` 缺省给 0，**全给 0 就是「一律追加到队尾」**：`insertByRank` 找的是第一条名次
 * **大于**它的，全相等时找不到，于是落回追加——和加名次之前一模一样。
 *
 * 这一族的用例问的是别的事（亮不亮、停多久、并版本），名次由下面「排队的次序」那一组
 * 专门问，那里逐条写明名次。
 */
function proposed(
  itemId: string,
  now: number,
  where = itemId,
  rank = 0,
): LiveEvent<Spot> {
  return { kind: "proposed", itemId, target: { where }, derivedFrom: null, rank, now };
}

/**
 * 这一条有了结论（作者在侧栏或胶囊上应用 / 放弃了它）。`target` 是它此刻怎么画：已应用、
 * 对得上的给一份淡的；别的给 `null`。
 */
function decided(
  itemId: string,
  now: number,
  outcome: "adopted" | "rejected" | "superseded" | "reverted" | null = "adopted",
  target: Spot | null = null,
): LiveEvent<Spot> {
  return { kind: "decided", itemId, outcome, target, now };
}

/** 「在此基础上继续修改」`from` 那一条改出来的新一版（L7）。 */
function derived(
  itemId: string,
  from: string,
  now: number,
  where = itemId,
): LiveEvent<Spot> {
  return { kind: "proposed", itemId, target: { where }, derivedFrom: from, rank: 0, now };
}

describe("live mode · 一条到了就亮", () => {
  it("第一条可定位的提议立刻亮", () => {
    /*
      ~~后面的排队：b 在 t0+1000 到，a 还没停够 5 秒，b 排着（「还有 1 处没看」）~~——作者 2026-10-11 撤了最短停留，~~b 到了当场切过去~~
      ——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」b 到了只排队，判据在下面「不自动跳」那一组。
    */
    const { state, effects } = drive([proposed("a", t0)]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveKind(state)).toBe("showing");
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("不同 itemId 按产生顺序排，不按谁先被看到", () => {
    const { state } = drive([
      proposed("b", t0),
      proposed("a", t0 + 10),
      proposed("c", t0 + 20),
    ]);

    expect(state.queue.map((item) => item.itemId)).toEqual(["b", "a", "c"]);
  });

  it("画着 diff 就锁住作品；没画就不锁", () => {
    const idle = liveInit<Spot>();
    expect(liveIsLocked(idle)).toBe(false);

    const { state } = drive([proposed("a", t0)]);
    expect(liveIsLocked(state)).toBe(true);
  });
});

/*
 * ~~「生成时的轮播（作者 2026-10-11）」那一组（3 条）~~：「两条相隔 100 毫秒流过来：第二条到了当场切过去，不等」「一条接一条流过来：每一条
 * 到了都当场切过去，停在最后到的那一条，前面走过的画浅影」「好几条一起等着……下一轮一放开，只跳一次、停在最新那一条」——作者 2026-10-15：
 * 「live mode不自动跳转，只要用户不点击，永远停留在第一条。」10-11 那句「只要下一条出来了就可以切换」跟着推翻，`advance` 换成 `lightFirst`
 * （光标没停在待处理的上才亮新到的第一条）。到了只排队由下面「不自动跳」那一组问；「前面走过的画浅影」挪到「前进 / 后退」那一组，改成作者
 * 自己一条一条翻过去。
 *
 * ~~「轮播中」那一组（5 条）~~——同一句推翻了 10-11 的「上面proposal轮播可以提示正在轮播中」：没有轮播，`liveCarousel` 拿掉了。
 *
 * ~~「生成完跳回第一条待处理的」那一组（6 条）~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」推翻了 10-11 的
 * 「全部都生成结束，生成完成后，自动跳转回第一条等待用户审批」：生成完光标不动，`roundEnd`（连同 `round`、`roundArrived`、`generating`）拿掉了。
 * 生成完那一次重算不跳，见「不自动跳」那一组最后一条。
 */

/**
 * 光标什么时候自己动（作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」口径 CONTROL 同日定）：
 *
 * 1. 光标还没停在一条待处理的上（刚进入、AI 一轮提议顺势进来、前面的都处理完了）：新到的第一条亮起来（`lightFirst`）；
 * 2. 作者自己的动作：‹ ›、拖动条、列表点一行（`stepped`），点卡、切版本（`picked`）——✓ ✕ 之后跳到下一条待处理的在会话那一层，不在这里；
 * 3. 别的一律不动：生成中再流进来多少条，只排队、计数变；生成完也不跳。
 */
describe("live mode · 不自动跳（作者 2026-10-15）", () => {
  it("光标空着时第一条到了就亮（1/1）：一开始、刚进入预览都一样", () => {
    for (const [where, start] of [
      ["一开始", liveInit<Spot>()],
      ["刚进入", drive([{ kind: "entered", items: [], now: t0 - 10 }]).state],
    ] as const) {
      const { state, effects } = drive([proposed("a", t0)], start);
      // 变异点：`lightFirst` 原样返回（不亮），这几句红——胶囊出来了，屏幕上什么都没画。
      expect(revealed(effects), where).toEqual(["a"]);
      expect(liveShowing(state)?.itemId, where).toBe("a");
      expect(livePosition(state), where).toEqual({ at: 1, total: 1 });
    }
  });

  it("第 2、3、4 条流过来：只排队，计数 1/2、1/3、1/4，光标一直在第 1 条，不发 reveal", () => {
    let state = drive([proposed("a", t0)]).state;
    ["b", "c", "d"].forEach((itemId, index) => {
      const step = liveReduce(state, proposed(itemId, t0 + 100 * (index + 1)));
      state = step.state;
      // 变异点：`advance` 放回来（到了就跳最新那一条），或者 `lightFirst` 不问光标停没停在待处理的上，这几句红。
      expect(step.effects, itemId).toEqual([]);
      expect(livePosition(state), itemId).toEqual({ at: 1, total: index + 2 });
      expect(liveShowing(state)?.itemId, itemId).toBe("a");
    });
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "b", "c", "d"]);
    // 排着的照样数得出来（`session.liveNav` 读它），没被顺手记成看过。
    expect(liveUnseenCount(state)).toBe(3);
  });

  it("作者点到第 3 条（点卡 `picked`、或者 ‹ › `stepped`）之后，再流进来的不把他拽走", () => {
    const three = [proposed("a", t0), proposed("b", t0 + 100), proposed("c", t0 + 200)];
    const ways: [string, LiveEvent<Spot>][] = [
      ["点卡", { kind: "picked", itemId: "c", target: { where: "c" }, rank: 0, now: t0 + 300 }],
      ["‹ ›", { kind: "stepped", delta: 2, now: t0 + 300 }],
    ];
    for (const [way, move] of ways) {
      const moved = drive([...three, move]);
      expect(revealed(moved.effects), way).toEqual(["a", "c"]);
      const { state, effects } = drive([proposed("d", t0 + 400), proposed("e", t0 + 500)], moved.state);
      // 变异点：`advance` 放回来，这里亮 "e"，光标被拽到第 5 处。
      expect(revealed(effects), way).toEqual([]);
      expect(liveShowing(state)?.itemId, way).toBe("c");
      expect(livePosition(state), way).toEqual({ at: 3, total: 5 });
    }
  });

  it("光标停在已处理的那一条上（已采纳 / 已拒绝 / 失败）：新到的一条亮起来——「前面的都处理完了」；停在待处理的上：不亮", () => {
    const handled: [string, LiveEvent<Spot>][] = [
      ["已采纳", decided("a", t0 + 50, "adopted", { where: "a 已应用" })],
      ["已拒绝", decided("a", t0 + 50, "rejected")],
      ["失败", { kind: "retarget", itemId: "a", target: null }],
    ];
    for (const [status, settle] of handled) {
      const { state, effects } = drive([proposed("a", t0), settle, proposed("b", t0 + 100)]);
      // 变异点：`lightFirst` 原样返回，或者只认「光标空着」（不问光标那一格还待不待处理），这几句红——光标停在一条再也不用审批的上面，
      // 新来的那一条没人带作者去看。
      expect(revealed(effects), status).toEqual(["a", "b"]);
      expect(livePosition(state), status).toEqual({ at: 2, total: 2 });
    }
    // 对照：a 还待处理，b 到了只排队。
    const pending = drive([proposed("a", t0), proposed("b", t0 + 100)]);
    expect(revealed(pending.effects)).toEqual(["a"]);
    expect(livePosition(pending.state)).toEqual({ at: 1, total: 2 });
  });

  it("前面排着没看过的、光标停的那一条又处理掉了：再到一条时，亮的是排得最前的那一条没看过的，不是最新到的", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("a", t0 + 200, "rejected"),
      proposed("c", t0 + 300),
    ]);
    // 变异点：`advance` 放回来（挑最新那一条），这里是 "c"。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
    expect(livePosition(state)).toEqual({ at: 2, total: 3 });
  });

  it("整批算进来的旧卡（`entered` / `restored`）不自己亮；它这一轮才真流到（`proposed` 同一个 itemId）、光标空着时亮", () => {
    const seed = (itemId: string, rank: number) => ({ itemId, target: { where: itemId }, derivedFrom: null, rank, outcome: null });
    const opened = drive([
      { kind: "entered", items: [seed("a", 0), seed("b", 1)], now: t0 },
      { kind: "restored", items: [seed("c", 2)], now: t0 },
    ]);
    // 变异点：整批进来的也标成流过来的（`seed` 给 `streamed: true`），这里成了「等着」，下面新到的 d 一来先亮的是 a。
    expect(opened.effects).toEqual([]);
    expect(livePosition(opened.state)).toEqual({ at: 0, total: 3 });
    expect(liveKind(opened.state)).toBe("ordinary");
    const fresh = drive([proposed("d", t0 + 100, "d", 3)], opened.state);
    expect(revealed(fresh.effects)).toEqual(["d"]);

    // AI 顺势带进来的那一下：`entered` 整批里已经有它，紧跟着的 `proposed` 才是它的到达。
    const { state, effects } = drive([proposed("a", t0 + 100, "a", 0)], opened.state);
    // 变异点：又来一次的那一支不把它标成流过来的（`streamed` 照旧 false），这里不亮。
    expect(revealed(effects)).toEqual(["a"]);
    expect(livePosition(state)).toEqual({ at: 1, total: 3 });
    // 这是它的到达，不是「这一处变了」：不记、不闪。
    expect(state.queue[0].changedAt).toBeNull();
    expect(effects.filter((effect) => effect.kind === "highlight")).toEqual([]);
    // 光标停在它（待处理）上了：b 这才真流到，也只排队。
    const next = drive([proposed("b", t0 + 200, "b", 1)], state);
    expect(revealed(next.effects)).toEqual([]);
    expect(liveShowing(next.state)?.itemId).toBe("a");
  });

  it("`stepped` 到头（已经在头 / 尾、或者一步跨出去）：原样返回同一个对象，不亮", () => {
    const head = drive([proposed("a", t0), proposed("b", t0 + 100), proposed("c", t0 + 200)]).state;
    const tail = drive([{ kind: "stepped", delta: 2, now: t0 + 300 }], head).state;
    expect(liveShowing(tail)?.itemId).toBe("c");
    for (const [state, delta] of [
      [head, -1],
      [tail, 1],
      [head, 5],
      [tail, -5],
    ] as const) {
      const step = liveReduce(state, { kind: "stepped", delta, now: t0 + 400 });
      // 变异点：到头了也回一份新对象（~~置 `manual`~~ 拿掉之后还留着 `{ ...state }`），或者夹到头尾再亮一次，这两句红。
      expect(step.state, `${delta}`).toBe(state);
      expect(step.effects, `${delta}`).toEqual([]);
    }
  });

  it("生成完那一次重算（会话那一层一轮结束送 `recount`）：光标空着、后面排着没看过的，也不跳过去", () => {
    // 作者走开了（`dismiss`），b 排着没看过；这一轮生成完，重算拿掉一条作废的 x。
    const before = drive([
      { kind: "entered", items: [], now: t0 },
      proposed("a", t0 + 10, "a", 0),
      proposed("x", t0 + 20, "x", 1),
      proposed("b", t0 + 30, "b", 2),
      { kind: "dismiss" },
    ]).state;
    expect(liveCursor(before)).toBeNull();
    const facts = [
      { itemId: "a", target: { where: "a" }, derivedFrom: null, rank: 0, outcome: null, round: "r1" },
      { itemId: "x", target: null, derivedFrom: null, rank: 1, outcome: "superseded" as const, round: "r1" },
      { itemId: "b", target: { where: "b" }, derivedFrom: null, rank: 2, outcome: null, round: "r1" },
    ];
    const { state, effects } = drive([{ kind: "recount", items: facts, latestRound: "r1", now: t0 + 100 }], before);
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "b"]);
    // 变异点：`recount` 收尾再问一次 `lightFirst`，这里亮 "b"。
    expect(revealed(effects)).toEqual([]);
    expect(liveCursor(state)).toBeNull();
    expect(livePosition(state)).toEqual({ at: 0, total: 2 });
  });
});

describe("live mode · 同一条提议又更新了", () => {
  it("合并到原来那一条上，不排第二次，并记下「这一处变了」", () => {
    const { state, effects } = drive([
      proposed("a", t0, "第一版"),
      proposed("a", t0 + 200, "长出来的第二版"),
    ]);

    // 变异点：删掉按 itemId 的去重，这里会变成两条、亮两次。
    expect(state.queue.map((item) => item.itemId)).toEqual(["a"]);
    expect(state.queue[0].target).toEqual({ where: "长出来的第二版" });
    expect(state.queue[0].changedAt).toBe(t0 + 200);
    expect(revealed(effects)).toEqual(["a"]);
    expect(effects).toContainEqual({ kind: "highlight", itemId: "a" });
  });

  it("前面走过的那一条又长了一截：不跳回去，光标还在作者翻到的那一条", () => {
    /*
      ~~「更新不重置已经停过的时间」：a 在 t0+2000 变过，b 照旧在 t0+5000 亮~~——最短停留 2026-10-11 撤了。这一条改问
      同一件事剩下的那一半：又来一次的那一条不算新到的，不把光标拽回去。~~b 到了当场就亮~~——10-15 起 b 到了只排队（作者：「live mode
      不自动跳转，只要用户不点击，永远停留在第一条。」），改成作者自己翻到 b。
    */
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 1000),
      { kind: "stepped", delta: 1, now: t0 + 1500 },
      proposed("a", t0 + 2000, "又长了一截"),
    ]);

    // 变异点：又来一次的那一条当成新到的、跳过去，这里多出 "a"。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
    expect(state.queue[0]).toMatchObject({ target: { where: "又长了一截" }, changedAt: t0 + 2000 });
  });

  it("不在看的那一条更新了，不闪当前这一处", () => {
    /*
      ~~排在后面的那一条（b）更新了~~：~~b 到了当场就亮（2026-10-11），它就是当前这一处。改成光标停在 b 上时前面的 a 更新~~——10-15 起
      b 到了只排队、光标照旧停在 a，回到原来那一句：排在后面的 b 更新了。
    */
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("b", t0 + 200, "b 的第二版"),
    ]);

    // 变异点：又来一次就闪（不问是不是正亮着的那一处），这里多出 b 的 highlight。
    expect(effects.filter((effect) => effect.kind === "highlight")).toEqual([]);
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(state.queue[1].changedAt).toBe(t0 + 200);
  });
});

/**
 * ~~作者 2026-09-23：「完成的卡片不自动从队列中去除，也就是说在当前次的队列中显示的卡片不变」~~——作者 2026-10-12 推翻：更早几轮处理
 * 过的、作废的从队列里拿掉。拿掉归重算（`recount`，见文件末「队列重算」那一组）；**`decided` 这一下照旧只在原位换结论和画法**，下面
 * 这几条问的就是这一下（同一轮里处理过的，重算之后也照旧留在原位）。
 *
 * ~~处理完就放行下一条，不再等满 5 秒~~、~~处理完最后一条就回普通模式~~——那是「处理掉的离队、
 * 光标跳走」那一版的规矩，下面四条原来钉的就是它。
 */
describe("live mode · 作者应用 / 放弃了这一条：`decided` 原位换结论（留不留归重算）", () => {
  it("应用之后停在原处（状态机这一层不跳，跳是会话那一层批阅之后的事）：总数不变；光标那一条的状态是已采纳（胶囊整枚变绿），那个词只留给读屏", () => {
    /*
      ~~b 到了当场就亮（2026-10-11），所以先退回 a 再应用它~~——10-15 起 b 到了只排队，光标本来就停在 a。~~变异点：`decided` 里照旧走
      `advance`（放行下一条），这里会多出 "b"~~——~~2026-10-11 起这一刀等价~~：10-15 起又咬得住（b 排着没看过），换成下面那一刀。
    */
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("a", t0 + 500),
    ]);

    // 变异点：`decided` 收尾也问一次 `lightFirst`（光标那一条一处理就不算待处理了），这里多出 "b"、光标落到第 2 处。
    expect(revealed(effects)).toEqual(["a"]);
    expect(liveCursor(state)?.itemId).toBe("a");
    expect(livePosition(state)).toEqual({ at: 1, total: 2 });
    // 作者 2026-09-27：「显示已同意的条目时badge不是添加一个新的「已应用的小气泡」，而是整个badge变绿」——配色看 `liveCursorStatus`，
    // 那个词（`liveNote`）只留给读屏。
    expect(liveCursorStatus(state)).toBe("adopted");
    expect(liveNote(state)).toBe("已采纳");
  });

  it("停在已拒绝的：状态是已拒绝、读屏说「已拒绝」；停在待处理的：状态待处理、什么都不说；没有光标：null", () => {
    const rejected = drive([proposed("a", t0), decided("a", t0 + 500, "rejected")]);
    expect(liveCursorStatus(rejected.state)).toBe("rejected");
    expect(liveNote(rejected.state)).toBe("已拒绝");
    const pending = drive([proposed("a", t0)]);
    expect(liveCursorStatus(pending.state)).toBe("pending");
    expect(liveNote(pending.state)).toBeNull();
    expect(liveCursorStatus(liveInit<Spot>())).toBeNull();
  });

  it("已应用、画得出来的那一份：原位画淡一档，照样锁住作品", () => {
    const { state } = drive([
      proposed("a", t0),
      decided("a", t0 + 500, "adopted", { where: "a 已应用" }),
    ]);

    expect(liveShowing(state)?.target).toEqual({ where: "a 已应用" });
    expect(liveFaint(state)).toBe(true);
    // 画的是预览，不是编辑器（CONTROL 2026-09-23 F）。
    expect(liveIsLocked(state)).toBe(true);
  });

  it("放弃的那一条：不画、不锁，胶囊上说「已拒绝」", () => {
    const { state } = drive([proposed("a", t0), decided("a", t0 + 500, "rejected")]);

    expect(liveShowing(state)).toBeNull();
    expect(liveIsLocked(state)).toBe(false);
    expect(liveNote(state)).toBe("已拒绝");
    expect(livePosition(state)).toEqual({ at: 1, total: 1 });
  });

  it("处理的是还没看的那一条：只改它的结论，当前这一处不动", () => {
    // b 流过来排着没亮（~~b 到了当场就亮（2026-10-11），要一条「还没看的」得是作者接管本轮之后流过来的~~——10-15 起到了就只排队）。
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("b", t0 + 500, "rejected"),
    ]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(livePosition(state)).toEqual({ at: 1, total: 2 });
    // b 已经有结论了，不算「还没亮过的待处理」。
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("撤销之后变回待处理：原位恢复成正常画法", () => {
    const { state } = drive([
      proposed("a", t0),
      decided("a", t0 + 500, "adopted", { where: "a 已应用" }),
      decided("a", t0 + 900, null, { where: "a" }),
    ]);

    expect(liveShowing(state)?.target).toEqual({ where: "a" });
    expect(liveFaint(state)).toBe(false);
    expect(liveNote(state)).toBeNull();
  });

  it("应用之后，下一条流过来照旧亮起来：光标停在已处理的那一条上，不算停在待处理的上（CONTROL 10-15 第 1 条「前面的都处理完了」）", () => {
    // ~~停够了照旧自动跳~~：最短停留 2026-10-11 撤了，~~下一条到了就跳~~（10-15 起只在光标没停在待处理的上时亮，见「不自动跳」那一组）。
    const { state, effects } = drive([
      proposed("a", t0),
      decided("a", t0 + 1000),
      proposed("b", t0 + 1100),
    ]);

    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
  });
});

describe("live mode · 作者自己点了前进 / 后退", () => {
  it("翻到第 2 条之后，新到的照样排队并数得出来，不把他拽走", () => {
    // ~~本轮不再自动跳~~：10-15 起本来就不自动跳（作者：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」），没有 `manual` 可置。
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "stepped", delta: 1, now: t0 + 200 },
      proposed("c", t0 + 300),
      proposed("d", t0 + 400),
    ]);

    // 变异点：`advance` 放回来（到了就跳最新那一条），这里多出 "c"、"d"（或者只多 "d"）。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
    expect(livePosition(state)).toEqual({ at: 2, total: 4 });
    expect(liveUnseenCount(state)).toBe(2);
  });

  it("前进 / 后退自己还是走同一条亮的路", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "stepped", delta: 1, now: t0 + 200 },
      { kind: "stepped", delta: -1, now: t0 + 300 },
    ]);

    expect(revealed(effects)).toEqual(["a", "b", "a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
    // 回头看一遍不会把 b 变回「没看过」。
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("一条一条往前翻：走过的画浅影；退回去，排在后面的那几处不算走过的（作者 2026-09-22）", () => {
    /*
      ~~「一条接一条流过来……停在最后到的那一条，前面走过的画浅影」~~（「生成时的轮播」那一组，10-15 拿掉了）：浅影这件事没变，只是走过去的
      换成了作者自己——b、c 到了只排队，作者按两下「下一处」。
    */
    const walked = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("c", t0 + 200),
      { kind: "stepped", delta: 1, now: t0 + 300 },
      { kind: "stepped", delta: 1, now: t0 + 400 },
    ]).state;
    expect(livePosition(walked)).toEqual({ at: 3, total: 3 });
    expect(liveTrail(walked).map((one) => one.itemId)).toEqual(["a", "b"]);

    // 作者 2026-09-22 12:43：「从 7/8 前进到 8/8，再退回到 7/8，8/8 的内容仍然存在」——退回第 2 处，T 就是 2。
    const back = drive([{ kind: "stepped", delta: -1, now: t0 + 500 }], walked).state;
    // 变异点：浅影不按「排在当前这一处前面」切，这里多出 "c"。
    expect(liveTrail(back).map((one) => one.itemId)).toEqual(["a"]);

    // 一步跨过去（第 1 处直接到第 3 处）：b 没亮过，不画它的浅影。
    const skipped = drive(
      [proposed("a", t0), proposed("b", t0 + 100), proposed("c", t0 + 200), { kind: "stepped", delta: 2, now: t0 + 300 }],
    ).state;
    // 变异点：浅影不看「亮过没有」，这里多出 "b"。
    expect(liveTrail(skipped).map((one) => one.itemId)).toEqual(["a"]);
  });

  it("已经在头 / 尾时按下去不乱跳（~~但一样算作者接管了本轮~~，10-15 起没有可接管的；同一个对象原样返回见「不自动跳」那一组）", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      { kind: "stepped", delta: -1, now: t0 + 100 },
    ]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
  });

  it("前进经过已经处理掉的那一条（还在队里的：最近一轮里的），不跳过它", () => {
    /*
      ~~前进跳过已经处理掉的那一条~~：作者 2026-09-23 之后处理过的留在原位，前进后退照样
      经过它（CONTROL 补充单一 C）——停在它身上，胶囊上说一句它的结论。2026-10-12 起还在队里的处理过的只剩最近一轮里的（更早的由
      `recount` 拿掉），经过的规矩不变。
    */
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("c", t0 + 200),
      decided("b", t0 + 300, "rejected"),
      // ~~三条到了光标就在 c 上（2026-10-11 起到了就跳）：先退回队首~~——10-15 起光标一直停在第 1 条 a，往前走一步。
      { kind: "stepped", delta: 1, now: t0 + 400 },
    ]);

    // 变异点：`stepped` 照旧跳过有结论的，这里落到 "c"。
    expect(liveCursor(state)?.itemId).toBe("b");
    expect(livePosition(state)).toEqual({ at: 2, total: 3 });
    expect(liveNote(state)).toBe("已拒绝");
  });

  /*
   * ~~「下一轮只放开自动跳，不清队列：没看过的那些还排在原处」「下一轮开始恢复自动跳」（2 条）~~——作者 2026-10-15：「live mode不自动跳转，
   * 只要用户不点击，永远停留在第一条。」没有「本轮归作者」可放开，`round` 事件和 `manual` 一起拿掉了。
   */
});

/*
 * ~~「作者自己换了页（`navigated`）」那一组（6 条）~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」live 本来就不
 * 拽人，换页只剩置一个没人读的 `manual`，`navigated` 连同会话里的 `authorTurn` 拿掉了。
 *
 * ~~「生成中对某一张提议卡动了手（作者 2026-10-14）」那一组（8 条）~~：点卡（`picked`）、再点熄掉（`dismiss` 带 `card`）、卡上别的那几颗
 * （`touched`）停轮播（作者 10-14：「点击具体卡片时，停止 live mode 轮播」，be 的 `270f75b`）——作者 2026-10-15：「live mode不自动跳转，只要
 * 用户不点击，永远停留在第一条。」没有轮播可停，`touched`、`cardTaken`、`dismiss` 的 `card` 一起拿掉了。点到第 3 条之后再流进来的不把他拽走，
 * 见「不自动跳」那一组。
 */

describe("live mode · 退出", () => {
  it("退出清空队列，diff 收掉、锁也解开；这一次预览关了（`active` 是 false）", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "exit", now: t0 + 200 },
    ]);

    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
    expect(liveIsLocked(state)).toBe(false);
    expect(liveUnseenCount(state)).toBe(0);
    // 原来在「退出只结束这一次预览，偏好不动」那一组（见下面那段删除线），偏好那一半 10-15 拿掉了，剩这一句。
    expect(state.active).toBe(false);
  });

  it("退出之后新到的提议不再自动亮，也不排队", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      { kind: "exit", now: t0 + 200 },
      proposed("b", t0 + 300),
    ]);

    // 变异点：把退出后的状态当成「开着」，这里会多出 "b"。
    expect(revealed(effects)).toEqual(["a"]);
    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
  });

  it("没退出的时候，同样这一条是会亮的", () => {
    /*
      ~~a、b 两条都亮（`["a", "b"]`）~~——10-15 起 a 待处理着时 b 本来就只排队（作者：「live mode不自动跳转，只要用户不点击，永远停留在
      第一条。」），那份对照和退出那一条分不开了。退出之后的状态和一开始只差 `active` 一格（队列空、光标空、没算过），对照就从一开始送 b。
    */
    const exited = drive([proposed("a", t0), { kind: "exit", now: t0 + 200 }]).state;
    expect({ ...exited, active: true }).toEqual(liveInit<Spot>());
    const { effects } = drive([proposed("b", t0 + 300)], liveInit<Spot>());

    expect(revealed(effects)).toEqual(["b"]);
  });

  it("重新打开是从头开始，不接着上一次那一队", () => {
    const { state } = drive([
      proposed("a", t0),
      { kind: "exit", now: t0 + 200 },
      { kind: "enable", now: t0 + 300 },
    ]);

    // ~~`state.enabled` 是 true~~：偏好那一格 10-15 拿掉了，问这一次预览重新开了。
    expect(state.active).toBe(true);
    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
  });
});

/*
 * ~~「退出只结束这一次预览，偏好不动（作者 2026-09-22）」那一组（2 条）~~：「退出之后 `enabled` 还是 true、`active` 是 false」「设置里关掉：偏好和
 * 这一次预览一起关」——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的默认启用项，不再支持禁用。」
 * `enabled`、`preference` 拿掉了，没有偏好可动；`active` 是 false 那一句并进上面「退出」那一组第一条。
 */

/** 作者点卡进入 live 时，这条对话全部待处理一次放进队列（`restored`）。 */
describe("live mode · 点卡进入：全部待处理进队", () => {
  function item(itemId: string, rank: number, derivedFrom: string | null = null) {
    return { itemId, target: { where: itemId }, derivedFrom, rank, outcome: null };
  }

  it("只插，不跳、不闪、不约醒来", () => {
    const { state, effects } = drive([
      { kind: "entered", items: [], now: t0 },
      { kind: "restored", items: [item("a", 0), item("b", 1), item("c", 2)], now: t0 },
    ]);
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "b", "c"]);
    expect(state.showing).toBe(-1);
    // 变异点：逐条走 `proposed`（会问一次「该亮谁了」），这里会冒出 reveal / wake。
    expect(effects).toEqual([]);
  });

  it("按名次排，不按报上来的先后；同一处的新一版并进上一版，不另占一格", () => {
    const { state } = drive([
      { kind: "entered", items: [], now: t0 },
      {
        kind: "restored",
        items: [item("c", 2), item("a2", 3, "a"), item("a", 0), item("b", 1)],
        now: t0,
      },
    ]);
    expect(state.queue.map((one) => one.versions)).toEqual([["a", "a2"], ["b"], ["c"]]);
  });

  it("重复进入不累积；已在队里的那一条原样不动", () => {
    const first = drive([
      { kind: "entered", items: [], now: t0 },
      { kind: "restored", items: [item("a", 0), item("b", 1)], now: t0 },
      { kind: "picked", itemId: "b", target: { where: "b" }, rank: 1, now: t0 + 10 },
    ]);
    const { state } = drive(
      [{ kind: "restored", items: [item("a", 0), item("b", 1), item("c", 2)], now: t0 + 20 }],
      first.state,
    );
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "b", "c"]);
    // 正看着的 b 还是正看着，没被当成「同一条又更新了」。
    expect(liveShowing(state)?.itemId).toBe("b");
    expect(state.queue[1].changedAt).toBeNull();
  });

  it("定位不住的记进 `unlocatable`，也占一个位置", () => {
    const { state } = drive([
      { kind: "entered", items: [], now: t0 },
      {
        kind: "restored",
        items: [item("a", 0), { itemId: "x", target: null, derivedFrom: null, rank: 1, outcome: null }],
        now: t0,
      },
    ]);
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "x"]);
    expect(liveUnlocatableCount(state)).toBe(1);
  });

  it("这一次预览没开（退出过、还没点卡）就不收", () => {
    const { state } = drive([
      { kind: "exit", now: t0 },
      { kind: "restored", items: [item("a", 0)], now: t0 },
    ]);
    expect(state.queue).toEqual([]);
  });

  it("点卡进入：选中的是第二条，不被拽去第一条", () => {
    const { state, effects } = drive([
      { kind: "entered", items: [], now: t0 },
      { kind: "restored", items: [item("a", 0), item("b", 1)], now: t0 },
      { kind: "picked", itemId: "b", target: { where: "b" }, rank: 1, now: t0 },
    ]);
    /*
      ~~点卡进入之后本轮不自动跳……变异点：`entered` 不置 `manual`，这里会多出 "a"~~——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，
      永远停留在第一条。」`manual` 拿掉了。整批进来的不自己亮由上面「只插，不跳、不闪」和「不自动跳」那一组「整批算进来的旧卡……」那一条钉；
      这一条留着钉点卡那一下只亮所点的那一条。变异点：`picked` 那一支亮成队首（`reveal(refreshed, 0, …)`），这里是 "a"。
    */
    expect(revealed(effects)).toEqual(["b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
  });
});

/**
 * 「这一处不看了」——和退出分开的那一件事（L3 起有三个入口：再点一次那张亮着的卡、
 * 作者自己换到别的章去、那一行从清单上没了）。
 */
describe("live mode · 这一处不看了", () => {
  it("收光标、解锁，但队列和这一次预览一格不动", () => {
    // b 排着没看过：a 待处理着时 b 到了只排队（~~得是作者接管本轮之后流过来的~~，10-15 起本来就这样）。
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "dismiss" },
    ]);

    // 变异点：`dismiss` 照 `exit` 那样走 `{ ...liveInit(), active: false }`，下面三条全红——
    // 作者只是从这一处走开了，live 没关，b 还没看过。（~~`enabled` 还是 true~~：那一格 10-15 拿掉了，问这一次预览还开着。）
    expect(state.active).toBe(true);
    expect(state.queue.map((item) => item.itemId)).toEqual(["a", "b"]);
    expect(liveUnseenCount(state)).toBe(1);
    // 没画 diff 了，作品跟着解锁：不然作者面前是一屏什么都没画、却改不了字的稿子。
    expect(liveShowing(state)).toBeNull();
    expect(liveIsLocked(state)).toBe(false);
    expect(liveKind(state)).toBe("waiting");
  });

  it("不顺势亮下一条", () => {
    const { effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "dismiss" },
    ]);

    /*
      ~~变异点：`dismiss` 收完光标再走一次 `advance`，这里会多出 "b"~~——作者刚说「别看了」，紧接着弹出另一处 diff 就是抢屏。规矩照旧，
      ~~**这一刀 2026-10-11 起等价、拦不住**：……排着的只有作者接管本轮之后流过来的那几条，而那时 `advance` 自己就不跳~~——10-15 起又咬得住：
      a 待处理着时 b 到了只排队，排着等 `dismiss` 去放的就是它。变异点：`dismiss` 收完光标再问一次 `lightFirst`（光标空着了），这里多出 "b"。
    */
    expect(revealed(effects)).toEqual(["a"]);
  });

  it("走开之后再点回来，那一条照旧亮得起来", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      { kind: "dismiss" },
      { kind: "picked", rank: 0, itemId: "a", target: { where: "a" }, now: t0 + 500 },
    ]);

    expect(revealed(effects)).toEqual(["a", "a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
  });
});

describe("live mode · 胶囊上那句「第几处」", () => {
  it("队列空着就没有这句话", () => {
    expect(livePosition(liveInit<Spot>())).toBeNull();
  });

  it("报的是第几条和一共几条", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("c", t0 + 200),
      // ~~停够 5 秒按「下一处」到 b~~、~~三条到了光标就在 c 上，改成从 c 退一处~~——10-15 起光标一直停在 a，按一下「下一处」到 b。
      { kind: "stepped", delta: 1, now: t0 + 300 },
    ]);

    expect(liveShowing(state)?.itemId).toBe("b");
    expect(livePosition(state)).toEqual({ at: 2, total: 3 });
  });

  it("处理掉的那一条：`decided` 这一下不改总数；同一轮里的，重算之后也照旧算在总数里", () => {
    const { state } = drive([
      { kind: "entered", items: [], now: t0 },
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("a", t0 + 200),
    ]);

    // 分母缩一格的话，「2/3」会在作者眼皮底下跳成「2/2」，看着像
    // 少提了一条。变异点：`total` 改成数没处理掉的那几条，这一句红。
    expect(livePosition(state)?.total).toBe(2);
    /*
      ~~处理掉的那一条照旧算在总数里~~（作者 2026-09-23）——2026-10-12 起只有**最近一轮**里处理过的照旧算（更早几轮的、作废的拿掉，
      见文件末「队列重算」那一组）。a、b 都是这一轮的：重算之后 a 照旧在。
    */
    const recounted = drive(
      [
        {
          kind: "recount",
          items: [
            { itemId: "a", target: null, derivedFrom: null, rank: 0, outcome: "adopted", round: "r1" },
            { itemId: "b", target: { where: "b" }, derivedFrom: null, rank: 0, outcome: null, round: "r1" },
          ],
          latestRound: "r1",
          now: t0 + 300,
        },
      ],
      state,
    ).state;
    expect(livePosition(recounted)?.total).toBe(2);
  });

  it("没有正在看的那一处时 `at` 是 0，不是上一处的号", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "dismiss" },
    ]);

    expect(livePosition(state)).toEqual({ at: 0, total: 2 });
  });
});

/**
 * 普通模式：这一次预览没开（~~设置里关着~~——作者 2026-10-15：「live mode永远不可禁用」，只剩退出过、还没点卡重新进来那一种）。
 */
describe("live mode · 普通模式", () => {
  const closed = () => drive([{ kind: "exit", now: t0 - 1 }]).state;

  /*
   * ~~「关着的时候什么都不亮」（`liveInit(false)` 起头，1 条）~~——作者 2026-10-15：「删除设置中的 live mode 开关……不再支持禁用。」没有「关着」
   * 这个起点了；退出之后新到的不亮、不排队，见「退出」那一组第二条。
   */

  it("作者在侧栏点一条，照旧亮出来，也照旧锁住", () => {
    const { state, effects } = drive(
      [{ kind: "picked", rank: 0, itemId: "a", target: { where: "正文" }, now: t0 }],
      closed(),
    );

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(liveIsLocked(state)).toBe(true);
    // 单条预览：点开一条不等于把自动那一队打开了（~~`enabled` 是 false~~，10-15 起问这一次预览还关着）。
    expect(state.active).toBe(false);
  });

  it("普通模式下再点一条，换成新的那一条，不攒成一队", () => {
    const { state } = drive(
      [
        { kind: "picked", rank: 0, itemId: "a", target: { where: "正文" }, now: t0 },
        { kind: "picked", rank: 0, itemId: "b", target: { where: "章树" }, now: t0 + 10 },
      ],
      closed(),
    );

    expect(state.queue.map((item) => item.itemId)).toEqual(["b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
  });

  it("live 里点侧栏的卡，亮的是队列里原来那一条", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      // ~~改点前面那一条 a（b 到了当场就亮，2026-10-11）~~——10-15 起 b 到了只排队、光标还在 a，回到原来那一下：点 b。
      { kind: "picked", rank: 0, itemId: "b", target: { where: "b" }, now: t0 + 200 },
    ]);

    // 变异点：`picked` 不认队里已经有的那一条（照不在队里的再插一格），这里是三格。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(state.queue.map((item) => item.itemId)).toEqual(["a", "b"]);
    expect(liveUnseenCount(state)).toBe(0);
  });
});

describe("live mode · 定位不住的那些", () => {
  it("占一个位置（总数照实），但不亮、不画假 diff，单独数出来", () => {
    /*
      ~~不进队列~~：作者 2026-09-23 要的总数是「队列里的卡片数」，定位不住的那一张也是一张
      待处理的卡。它占一个位置，~~走到那一处胶囊上说「在侧栏里看」~~，屏幕不动。

      作者 2026-09-24（P6）起**会话不再送**定位不住的进来（进入预览不排它、流过来也不追加，`session.tsx` 守着，`live-stream.test.tsx`
      那一条问）；这里问的是状态机本身：真有人送进来，它不亮、不画假 diff。胶囊上那一句是「失败」。
    */
    const { state, effects } = drive([
      { kind: "proposed", rank: 0, itemId: "a", target: null, derivedFrom: null, now: t0 },
    ]);

    // 变异点：让定位不住的也能自动亮，这里会亮出一条没有落点的 diff。
    expect(effects).toEqual([]);
    expect(state.queue.map((one) => [one.itemId, one.target])).toEqual([["a", null]]);
    expect(livePosition(state)).toEqual({ at: 0, total: 1 });
    expect(liveUnlocatableCount(state)).toBe(1);
    expect(liveUnseenCount(state)).toBe(0);
    expect(liveKind(state)).toBe("ordinary");
  });

  it("同一条重复报定位不住，只算一处", () => {
    const { state } = drive([
      { kind: "proposed", rank: 0, itemId: "a", target: null, derivedFrom: null, now: t0 },
      { kind: "proposed", rank: 0, itemId: "a", target: null, derivedFrom: null, now: t0 + 100 },
    ]);

    expect(liveUnlocatableCount(state)).toBe(1);
  });

  it("后来定得住了就照常排队亮起来，不再算在定位不住的那一格", () => {
    const { state, effects } = drive([
      { kind: "proposed", rank: 0, itemId: "a", target: null, derivedFrom: null, now: t0 },
      proposed("a", t0 + 100),
    ]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveUnlocatableCount(state)).toBe(0);
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("定位不住的那一条，作者点它也不亮：光标落上去，胶囊说「失败」（~~在侧栏里看~~，作者 2026-09-24）", () => {
    const { state, effects } = drive([
      { kind: "picked", rank: 0, itemId: "a", target: null, now: t0 },
    ]);

    expect(effects).toEqual([]);
    expect(liveUnlocatableCount(state)).toBe(1);
    expect(liveKind(state)).toBe("ordinary");
    expect(liveNote(state)).toBe("失败");
  });
});

/**
 * 批阅完之后跳去哪一格（作者 2026-09-27：「胶囊上审批当前条目后会自动跳转到下一个需要审批的条目」）：光标之后第一条待处理的，后面没有
 * 了绕回第一条待处理的，一条都没有是 `null`。
 */
describe("live mode · 下一条待审批的（`liveNextPending`）", () => {
  // 五条流过来，第 1 条亮着（光标在第 0 格）。
  const five = () => drive(["a", "b", "c", "d", "e"].map((id, index) => proposed(id, t0 + index * 10)));
  const at = (state: LiveState<Spot>, index: number) =>
    drive([{ kind: "stepped", delta: index - state.showing, now: t0 + 10_000 }], state).state;

  it("光标之后第一条待处理的；已采纳 / 已拒绝的跳过", () => {
    const { state } = drive([decided("b", t0 + 500), decided("c", t0 + 600, "rejected")], five().state);
    expect(liveNextPending(at(state, 1))).toBe(3);
    expect(liveNextPending(at(state, 0))).toBe(3);
  });

  it("后面没有待处理的了：绕回队首第一条待处理的；光标自己那一格不算", () => {
    const { state } = drive([decided("b", t0 + 500), decided("c", t0 + 600), decided("d", t0 + 700)], five().state);
    expect(liveNextPending(at(state, 4))).toBe(0);
    // 只剩光标自己那一格待处理：不算它，没有下一条。
    const alone = drive([decided("a", t0 + 800)], state).state;
    expect(liveNextPending(at(alone, 4))).toBeNull();
  });

  it("定位不住（失败）的那一格不算待处理", () => {
    const { state } = drive([{ kind: "retarget", itemId: "b", target: null }], five().state);
    expect(liveNextPending(at(state, 0))).toBe(2);
  });

  it("一条待处理的都没有：null", () => {
    const { state } = drive(["a", "b", "c", "d", "e"].map((id, index) => decided(id, t0 + 500 + index)), five().state);
    expect(liveNextPending(state)).toBeNull();
  });
});

/**
 * 这一次的队列里一条待处理的都不剩了——胶囊变绿（作者 2026-09-27：「live mode 全部完成后，胶囊颜色可以变绿色表示已经可以结束」）。
 * 口径同 live 面板「待处理 X」那个数：逐格问 `liveSlotStatus`。
 */
describe("live mode · 全部处理完", () => {
  it("还有一条待处理：不算完；最后一条有了结论（已应用 / 已拒绝）：算完", () => {
    const one = drive([proposed("a", t0), proposed("b", t0 + 100), decided("a", t0 + 500)]);
    expect(liveAllHandled(one.state)).toBe(false);

    const both = drive([decided("b", t0 + 900, "rejected")], one.state);
    expect(liveAllHandled(both.state)).toBe(true);
  });

  it("失败的那一条（预览中途变得定位不住、没法再应用）算处理完", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "retarget", itemId: "b", target: null },
      decided("a", t0 + 500),
    ]);
    // b 还在队里，算「失败」——不是被挪出了队列才显得处理完。
    expect(state.queue.map((slot) => [slot.itemId, liveSlotStatus(slot)])).toEqual([
      ["a", "adopted"],
      ["b", "failed"],
    ]);
    expect(liveAllHandled(state)).toBe(true);
  });

  it("撤销一条（结论清回待处理）：又不算完", () => {
    const done = drive([proposed("a", t0), decided("a", t0 + 500, "adopted", { where: "a 已应用" })]);
    expect(liveAllHandled(done.state)).toBe(true);
    const undone = drive([decided("a", t0 + 900, null, { where: "a" })], done.state);
    expect(liveAllHandled(undone.state)).toBe(false);
  });

  it("全处理完之后 AI 又提了一条、进了这次队列：又不算完", () => {
    const done = drive([proposed("a", t0), decided("a", t0 + 500, "rejected")]);
    expect(liveAllHandled(done.state)).toBe(true);
    const more = drive([proposed("b", t0 + 900)], done.state);
    expect(more.state.queue.map((slot) => slot.itemId)).toEqual(["a", "b"]);
    expect(liveAllHandled(more.state)).toBe(false);
  });

  // 重算拿空的（作者处理完、都拿掉了）算完，见文件末「队列重算」那一组（CONTROL 2026-10-12）。
  it("队列本来就空着不算完（没有东西可完成）", () => {
    expect(liveAllHandled(liveInit<Spot>())).toBe(false);
  });
});

/**
 * 「在此基础上继续修改」改出来的那一版（L7，作者 2026-09-17）。
 *
 * 规矩一句话：**同一处，两种改法**。所以它并进原来那一格，不在队尾另起一处——
 * 「第几处」数的是地方，不是改法。
 */
describe("live mode · 同一处的第 1 / 2 版", () => {
  it("新一版并进原来那一处，不另占一格；画的换成新那一版", () => {
    const { state } = drive([
      proposed("v1", t0),
      derived("v2", "v1", t0 + 1_000),
    ]);

    // 变异点：把并进去那一支去掉（当成队尾新来的一处），这里就是两处。
    expect(state.queue).toHaveLength(1);
    expect(livePosition(state)).toEqual({ at: 1, total: 1 });
    expect(state.queue[0].versions).toEqual(["v1", "v2"]);
    // 作者刚要的就是新这一版：主界面上画的是它。
    expect(liveShowing(state)?.itemId).toBe("v2");
  });

  it("胶囊上切回第 1 版，画的就换回第 1 版；处数不动", () => {
    const first = drive([proposed("v1", t0), derived("v2", "v1", t0 + 1_000)]).state;
    const { state } = drive(
      [{ kind: "picked", rank: 0, itemId: "v1", target: { where: "v1" }, now: t0 + 2_000 }],
      first,
    );

    // 变异点：`picked` 那一支不跟着换 `itemId`——胶囊上按了第 1 版，主界面画的还是第 2 版。
    expect(liveShowing(state)?.itemId).toBe("v1");
    expect(liveShowing(state)?.target).toEqual({ where: "v1" });
    expect(state.queue).toHaveLength(1);
    expect(livePosition(state)).toEqual({ at: 1, total: 1 });
    // ~~切版本不是「前进 / 后退」：没有接管本轮，自动跳照旧（`manual` 是 false）~~——10-15 起没有自动跳可接管，`manual` 拿掉了。
  });

  it("只有一版时胶囊上不摆那一格", () => {
    const { state } = drive([proposed("v1", t0)]);
    expect(liveVersions(state)).toBeNull();
  });

  it("两版时报「第 2 / 2 版」，切回去报「第 1 / 2 版」，花名册按产生顺序", () => {
    const two = drive([proposed("v1", t0), derived("v2", "v1", t0 + 1_000)]).state;
    expect(liveVersions(two)).toEqual({ at: 2, total: 2, ids: ["v1", "v2"] });

    const back = drive(
      [{ kind: "picked", rank: 0, itemId: "v1", target: { where: "v1" }, now: t0 + 2_000 }],
      two,
    ).state;
    expect(liveVersions(back)).toEqual({ at: 1, total: 2, ids: ["v1", "v2"] });
  });

  it("没有正在看的那一处时，不报版本", () => {
    // 作者处理掉了手上这一条：屏幕上没有 diff 可画，胶囊上也就没有「第几版」可言。
    const { state } = drive([
      proposed("v1", t0),
      derived("v2", "v1", t0 + 1_000),
      decided("v2", t0 + 2_000),
    ]);
    expect(liveShowing(state)).toBeNull();
    expect(liveVersions(state)).toBeNull();
  });

  it("作者在看别处时新一版到了：这一处重新算「没看过」，不把他拽回来；他手上那一条处理掉、再到一条时先亮的是它", () => {
    /*
      作者写完「这段再收一点」就翻去看下一处了，AI 这时候才答完。不清「看过」那一格
      的话，这一处早就算看过，~~`advance`~~ `lightFirst` 再也不会挑中它。~~新一版到了而主界面一动不动，他得自己想起来翻回去~~
      ——作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」他停在待处理的 b 上，新一版到了就是不拽他（`advance`
      那时候当场跳回 v2）；记成没看过，是等光标停到一条处理过的上、再有新到的时，先亮的是这一处。
    */
    const { state, effects } = drive([
      proposed("v1", t0),
      proposed("b", t0 + 10),
      // ~~b 到了当场跳到第二处~~（2026-10-11）——10-15 起 b 到了只排队，作者自己按「下一处」到 b：此刻不在 v1 那一处上。
      { kind: "stepped", delta: 1, now: t0 + 50 },
      derived("v2", "v1", t0 + 100),
    ]);

    // 变异点：`advance` 放回来，这里多出 "v2"、光标被拽回第 1 处。
    expect(revealed(effects)).toEqual(["v1", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
    // 变异点：并进来时不清「看过」那一格（`revealedAt` 照旧留着），这一句是 0、下面亮的是 "c"。
    expect(liveUnseenCount(state)).toBe(1);
    expect(state.queue[0]).toMatchObject({ itemId: "v2", revealedAt: null });

    const later = drive([decided("b", t0 + 200, "rejected"), proposed("c", t0 + 300)], state);
    expect(revealed(later.effects)).toEqual(["v2"]);
    expect(liveShowing(later.state)?.itemId).toBe("v2");
  });

  it("作者正看着这一处时新一版到了：当面换上去、原地闪一下，不记成「没看过」", () => {
    /*
      这一版就在他眼前换上去了（`liveShowing` 当场变成它），再记一笔「没看过」就是
      胡说——胶囊会一边画着这一版，一边说「还有 1 处没看」。
    */
    const { state, effects } = drive([proposed("v1", t0), derived("v2", "v1", t0 + 1_000)]);

    expect(effects).toContainEqual({ kind: "highlight", itemId: "v2" });
    expect(liveShowing(state)?.itemId).toBe("v2");
    expect(liveUnseenCount(state)).toBe(0);
    // 也没有偷偷再跳一次：他本来就在这儿。
    expect(revealed(effects)).toEqual(["v1"]);
  });

  it("采纳其中一版，整处都不再排队——另一版是同一处的另一种改法", () => {
    /*
      后端那一侧采纳一版会把同组另一版顶成 `superseded`（`change_set.py`）。这一层跟着
      走：这一处已经有结论了，再把另一版当成「还没看的一处」亮出来，是拿一条已经作废的
      提议去抢作者的屏幕。
    */
    const { state } = drive([
      proposed("v1", t0),
      derived("v2", "v1", t0 + 1_000),
      decided("v1", t0 + 2_000),
    ]);

    expect(state.queue[0].outcome).toBe("adopted");
    expect(liveShowing(state)).toBeNull();
    expect(liveUnseenCount(state)).toBe(0);
    expect(liveKind(state)).toBe("ordinary");
  });

  it("认不得的上一版：自己占一格，不并进谁", () => {
    /*
      作者开着一根旧脉络，或者提第 1 版那会儿 live 还关着——那一版根本不在这一队里。
      这时候新一版就是普通的一处：并进「找不到的那一处」是没有的事，硬认就会把它挂到
      队尾那一处头上去。
    */
    const { state } = drive([
      proposed("a", t0),
      derived("v2", "不在队里的那一条", t0 + 1_000),
    ]);

    expect(state.queue).toHaveLength(2);
    expect(state.queue.map((one) => one.versions)).toEqual([["a"], ["v2"]]);
  });

  it("没在画的那一版又被报了一遍，不改正画着的那一版的落点", () => {
    /*
      面板每次重读会把这一处的每一版都报一遍。作者刚切回第 1 版，第 2 版的落点这时候
      报上来，盖过去就是「卡上说的是第 1 版，画的位置是第 2 版的」。
    */
    const two = drive([proposed("v1", t0), derived("v2", "v1", t0 + 1_000)]).state;
    const back = drive(
      [{ kind: "picked", rank: 0, itemId: "v1", target: { where: "v1" }, now: t0 + 2_000 }],
      two,
    ).state;
    const { state } = drive(
      [
        {
          kind: "proposed",
          rank: 0,
          itemId: "v2",
          target: { where: "v2 挪过了" },
          derivedFrom: "v1",
          now: t0 + 3_000,
        },
      ],
      back,
    );

    expect(liveShowing(state)?.itemId).toBe("v1");
    expect(liveShowing(state)?.target).toEqual({ where: "v1" });
    expect(state.queue).toHaveLength(1);
  });
});

/**
 * 这一层是纯的：不碰 react、不碰 DOM、不碰 session / api，也不读钟。
 *
 * 判据不是「有一条关于纯函数的断言」，是「在 `liveMode.ts` 里 import 一次 react，
 * 或者写一次 `Date.now()`，这条必须红」。规矩跨九个界面，谁往这里接一个组件或一
 * 个定时器，它就又变回九份说法里的一份。
 */
describe("live mode · 排队规则这一层是纯的", () => {
  const source = readFileSync(join(__dirname, "liveMode.ts"), "utf8");

  /*
    ~~模块里一个 import 都没有~~——作者 2026-09-24（P6）要胶囊上那句话和卡首行的状态 badge 同一张词表（「失败」「已拒绝」……），那张表
    放在 `statusWords.ts`。**只许引它一个，而它自己一个 import 都没有**：纯是传下去的，往这里（或往那张表里）接一个组件照样红。
  */
  it("模块里只 import 那一张状态词表，而那张表自己一个 import 都没有", () => {
    // 扫空了下面那一句就恒真：先确认真的读到了那份源码。
    expect(source).toContain("export function liveReduce");

    // 同一张表里多取一个「历史修改」（`HISTORY_WORD`，锁着时那一句的开头，作者 10-29）：还是只 import 那一张表。
    expect(source.match(/^\s*import\s.*$/gm)).toEqual(['import { HISTORY_WORD, STATUS_WORD, type CardStatus } from "./statusWords";']);
    const words = readFileSync(join(__dirname, "statusWords.ts"), "utf8");
    expect(words).toContain("STATUS_WORD");
    expect(words.match(/^\s*import\s/gm)).toBeNull();
    expect(words).not.toMatch(/Date\.now|performance\.now|new Date\b|setTimeout|setInterval|requestAnimationFrame/);
  });

  it("不读钟、不起定时器", () => {
    expect(source).not.toMatch(/Date\.now|performance\.now|new Date\b/);
    expect(source).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });
});

/*
 * 同一处有两版（「在此基础上修改」出来的新一版并进原来那一处，`versions`），采纳一版、另一版跟着作废（后端 `_supersede`）：这一处算一处，
 * 结论是「已采纳」，画采纳的那一版。作废那一版报上来不顶掉它（作者 10-11：「接纳新出的修改，导致旧修改作废之后，好像livemode胶囊里的
 * 状态会错乱，索引数和滑动条里的分类都会错误」）。每张卡、兜底那一份各自重读，两版的结论谁先报到不一定，两种先后各问一遍。
 */
describe("live mode · 同一处两版，采纳一版、另一版作废", () => {
  const adoptedA2: Spot = { where: "a2 已应用" };
  const adoptedA: Spot = { where: "a 已应用" };
  /** 三处，中间那一处是 a、a2 两版（正画着 a2，新一版并进来时换上的那一版）。 */
  const twoVersions = (): LiveEvent<Spot>[] => [
    proposed("x", t0, "x", 0),
    proposed("a", t0 + 10, "a", 1),
    proposed("y", t0 + 20, "y", 2),
    derived("a2", "a", t0 + 30),
  ];
  const slotOf = (state: LiveState<Spot>) => state.queue[1];

  it("前提：三处、中间那一处 versions [a, a2]、正画着 a2、待处理", () => {
    const { state } = drive(twoVersions());
    expect(state.queue.map((one) => one.versions)).toEqual([["x"], ["a", "a2"], ["y"]]);
    expect(slotOf(state).itemId).toBe("a2");
    expect(liveSlotStatus(slotOf(state))).toBe("pending");
  });

  for (const order of ["先报采纳、后报作废", "先报作废、后报采纳"] as const) {
    it(`采纳 a2、a 作废（${order}）：这一处「已采纳」、画 a2，总数不变`, () => {
      const reports =
        order === "先报采纳、后报作废"
          ? [decided("a2", t0 + 40, "adopted", adoptedA2), decided("a", t0 + 41, "superseded")]
          : [decided("a", t0 + 40, "superseded"), decided("a2", t0 + 41, "adopted", adoptedA2)];
      const { state } = drive([...twoVersions(), ...reports]);
      expect(state.queue).toHaveLength(3);
      expect(slotOf(state)).toMatchObject({ itemId: "a2", outcome: "adopted", target: adoptedA2, versions: ["a", "a2"] });
      expect(state.queue.map(liveSlotStatus)).toEqual(["pending", "adopted", "pending"]);
    });

    it(`切回第 1 版、采纳 a、a2 作废（${order}）：这一处「已采纳」、画 a`, () => {
      const reports =
        order === "先报采纳、后报作废"
          ? [decided("a", t0 + 40, "adopted", adoptedA), decided("a2", t0 + 41, "superseded")]
          : [decided("a2", t0 + 40, "superseded"), decided("a", t0 + 41, "adopted", adoptedA)];
      const { state } = drive([
        ...twoVersions(),
        { kind: "picked", itemId: "a", target: { where: "a" }, rank: 1, now: t0 + 35 },
        ...reports,
      ]);
      expect(slotOf(state)).toMatchObject({ itemId: "a", outcome: "adopted", target: adoptedA });
      expect(state.queue.map(liveSlotStatus)).toEqual(["pending", "adopted", "pending"]);
    });

    it(`正画着第 1 版时在侧栏采纳 a2（${order}）：这一处「已采纳」、换成画 a2`, () => {
      const reports =
        order === "先报采纳、后报作废"
          ? [decided("a2", t0 + 40, "adopted", adoptedA2), decided("a", t0 + 41, "superseded")]
          : [decided("a", t0 + 40, "superseded"), decided("a2", t0 + 41, "adopted", adoptedA2)];
      const { state } = drive([
        ...twoVersions(),
        { kind: "picked", itemId: "a", target: { where: "a" }, rank: 1, now: t0 + 35 },
        ...reports,
      ]);
      expect(slotOf(state)).toMatchObject({ itemId: "a2", outcome: "adopted", target: adoptedA2 });
      expect(state.queue.map(liveSlotStatus)).toEqual(["pending", "adopted", "pending"]);
    });
  }

  it("撤回采纳的那一版（两版都回到待处理，只有正画着的那一版报到这一处）：这一处回到待处理、画 a2", () => {
    const { state } = drive([
      ...twoVersions(),
      decided("a2", t0 + 40, "adopted", adoptedA2),
      decided("a", t0 + 41, "superseded"),
      decided("a2", t0 + 50, null, { where: "a2" }),
    ]);
    expect(slotOf(state)).toMatchObject({ itemId: "a2", outcome: null, target: { where: "a2" } });
    expect(state.queue.map(liveSlotStatus)).toEqual(["pending", "pending", "pending"]);
  });

  it("没在画的那一版被拒绝：正画着的那一版还待处理，这一处不变", () => {
    const { state } = drive([...twoVersions(), decided("a", t0 + 40, "rejected")]);
    expect(slotOf(state)).toMatchObject({ itemId: "a2", outcome: null });
  });

  it("只有一版时照旧：采纳就是采纳、拒绝就是拒绝", () => {
    const adopted = drive([proposed("a", t0), decided("a", t0 + 10, "adopted", adoptedA)]).state;
    expect(adopted.queue[0]).toMatchObject({ itemId: "a", outcome: "adopted", target: adoptedA });
    const rejected = drive([proposed("a", t0), decided("a", t0 + 10, "rejected")]).state;
    expect(rejected.queue[0]).toMatchObject({ itemId: "a", outcome: "rejected", target: null });
  });

  it("重新进入预览（整批算进来）：a 已采纳、a2 已作废 → 这一处「已采纳」、画 a；反过来 → 画 a2", () => {
    const seed = (itemId: string, outcome: "adopted" | "superseded", derivedFrom: string | null) => ({
      itemId,
      target: outcome === "adopted" ? { where: `${itemId} 已应用` } : null,
      derivedFrom,
      rank: 1,
      outcome,
    });
    const first = drive([
      { kind: "entered", items: [], now: t0 },
      { kind: "restored", items: [seed("a", "adopted", null), seed("a2", "superseded", "a")], now: t0 },
    ]).state;
    expect(first.queue).toHaveLength(1);
    expect(first.queue[0]).toMatchObject({ itemId: "a", outcome: "adopted", versions: ["a", "a2"], target: { where: "a 已应用" } });
    const second = drive([
      { kind: "entered", items: [], now: t0 },
      { kind: "restored", items: [seed("a", "superseded", null), seed("a2", "adopted", "a")], now: t0 },
    ]).state;
    expect(second.queue[0]).toMatchObject({ itemId: "a2", outcome: "adopted", versions: ["a", "a2"], target: { where: "a2 已应用" } });
  });
});

/**
 * **队列随时重算**（作者 2026-10-12：「最近一轮已经确认接受/拒绝的仍然保留，此前所有轮次接受/拒绝的从队列（胶囊数字以及清单）中移除，
 * 所有已作废的移除。当点击撤销等，导致发生变化的时候，也要重新计算」）。口径 CONTROL 同日定：待处理的不管哪一轮都留；最近一轮里处理过的
 * 留；更早几轮里处理过的、作废的拿掉；撤销回到待处理的排回原位；光标停着的那一条拿掉了就落到后一条，后面没有落到前一条。
 *
 * 重算由外面带「每一条的结论、属于哪一轮」和「最近一轮是哪一轮」进来（`recount`），这一层不读钟、不去读清单。
 */
describe("live mode · 队列重算（作者 2026-10-12）", () => {
  const RANK: Record<string, number> = { a: 0, b: 1, c: 2, c2: 3, d: 4 };
  /** 外面带进来的一条：哪一轮、此刻什么结论。落点照「待处理画它自己、有结论的不画」给（这一组不问画法）。 */
  const fact = (
    itemId: string,
    round: string | null,
    outcome: "adopted" | "rejected" | "superseded" | "stale" | "reverted" | null = null,
    derivedFrom: string | null = null,
  ) => ({
    itemId,
    target: outcome === null ? { where: itemId } : null,
    derivedFrom,
    rank: RANK[itemId],
    outcome,
    round,
  });
  const recount = (
    items: ReturnType<typeof fact>[],
    latestRound: string | null,
    now: number,
  ): LiveEvent<Spot> => ({ kind: "recount", items, latestRound, now });
  const ids = (state: LiveState<Spot>) => state.queue.map((slot) => slot.itemId);
  const at = (itemId: string, now: number) => proposed(itemId, now, itemId, RANK[itemId]);
  /**
   * 预览开着（这条对话的队列算过了）。~~这一轮在生成（`round`）~~——10-15 起光标不跟着一轮的起止动，`round` / `roundEnd` 拿掉了，
   * 下面各处原来夹在两轮之间的那两下一起删了（它们只动光标，不动队列）。
   */
  const opened: LiveEvent<Spot>[] = [{ kind: "entered", items: [], now: t0 }];

  /**
   * 两轮：第 1 轮 a 采纳、b 待处理；第 2 轮 c 采纳、d 待处理。光标停在 d：~~照流过来的样子~~（10-15 起流过来的不拽光标）作者点了 d 那张卡。
   */
  const twoRounds = () =>
    drive([
      ...opened,
      at("a", t0 + 100),
      at("b", t0 + 200),
      decided("a", t0 + 300, "adopted", { where: "a 已应用" }),
      at("c", t0 + 600),
      at("d", t0 + 700),
      decided("c", t0 + 800, "adopted", { where: "c 已应用" }),
      { kind: "picked", itemId: "d", target: { where: "d" }, rank: RANK.d, now: t0 + 850 },
    ]);
  const twoRoundFacts = () => [fact("a", "r1", "adopted"), fact("b", "r1"), fact("c", "r2", "adopted"), fact("d", "r2")];

  /*
    开页后马上点第一张卡的 ↗：那一刻面板还没报上来，会话给不出名次（12-23，`live-capsule-first-entry.spec.ts` 的 a2 是同一件事的真浏览器版）。
    变异点：`recount` 不补名次（`fillRanks` 拿掉）→ 队列是 b、c、a，写「3/3」；补了名次不跟光标 → 光标落到别的那一条上。
  */
  it("点的那一条进队时还不知道名次、别的都报上来了：知道以后挪回它该在的位置，光标跟着它", () => {
    const early = drive([
      ...opened,
      { kind: "picked", itemId: "a", target: { where: "a" }, rank: LIVE_RANK_UNKNOWN, now: t0 + 10 },
      {
        kind: "restored",
        items: ["b", "c"].map((itemId) => ({ itemId, target: { where: itemId }, derivedFrom: null, rank: RANK[itemId], outcome: null })),
        now: t0 + 20,
      },
    ]).state;
    expect(ids(early)).toEqual(["b", "c", "a"]);

    const { state, effects } = drive([recount([fact("a", "r1"), fact("b", "r1"), fact("c", "r1")], "r1", t0 + 30)], early);
    expect(ids(state)).toEqual(["a", "b", "c"]);
    expect(liveCursor(state)?.itemId).toBe("a");
    expect(livePosition(state)?.at).toBe(1);
    // 只是挪回原位，不是又跳一次。
    expect(revealed(effects)).toEqual([]);
    // 名次一样的事实再来一遍：原样返回，不重画。
    expect(drive([recount([fact("a", "r1"), fact("b", "r1"), fact("c", "r1")], "r1", t0 + 40)], state).state).toBe(state);
  });

  it("光标停在别的那一条上时补名次：光标还在那一条上；重算带来的事实里没有它，就还排在队尾", () => {
    const early = drive([
      ...opened,
      { kind: "picked", itemId: "b", target: { where: "b" }, rank: LIVE_RANK_UNKNOWN, now: t0 + 10 },
      at("a", t0 + 20),
      at("c", t0 + 30),
      { kind: "picked", itemId: "c", target: { where: "c" }, rank: RANK.c, now: t0 + 40 },
    ]).state;
    expect(ids(early)).toEqual(["a", "c", "b"]);
    expect(ids(drive([recount([fact("a", "r1"), fact("c", "r1")], "r1", t0 + 50)], early).state)).toEqual(["a", "c", "b"]);
    const { state } = drive([recount([fact("a", "r1"), fact("b", "r1"), fact("c", "r1")], "r1", t0 + 60)], early);
    expect(ids(state)).toEqual(["a", "b", "c"]);
    expect(liveCursor(state)?.itemId).toBe("c");
  });

  it("两轮：第 1 轮 a（已采纳）、b（待处理），第 2 轮 c（已采纳）、d（待处理）→ 队列是 b、c、d（a 拿掉），M = 3；光标跟着 d、「第 3 处」", () => {
    const before = twoRounds().state;
    expect(ids(before)).toEqual(["a", "b", "c", "d"]);
    expect(liveCursor(before)?.itemId).toBe("d");

    const { state, effects } = drive([recount(twoRoundFacts(), "r2", t0 + 900)], before);
    // 刀「不拿更早几轮的」：a 还在，这一句红。
    expect(ids(state)).toEqual(["b", "c", "d"]);
    expect(livePosition(state)).toEqual({ at: 3, total: 3 });
    expect(liveCursor(state)?.itemId).toBe("d");
    // 光标那一条还在：不跳（~~不算作者翻过：`manual` 原样~~，那一格 10-15 拿掉了）。
    expect(revealed(effects)).toEqual([]);
    // 最近一轮处理过的 c 留着、照旧是「已采纳」。
    expect(state.queue.map((slot) => liveSlotStatus(slot))).toEqual(["pending", "adopted", "pending"]);
  });

  it("没变就原样返回（面板每重读一次就重算一次，不该每次都重画）", () => {
    const once = drive([recount(twoRoundFacts(), "r2", t0 + 900)], twoRounds().state).state;
    expect(drive([recount(twoRoundFacts(), "r2", t0 + 1000)], once).state).toBe(once);
  });

  it("第 2 轮里 c2 采纳、c 作废（同一处的另一条，各占一格）→ c 拿掉、只剩 c2，M 减一；第 3 轮开始 → c2（上一轮处理过）拿掉，b、d 留", () => {
    const base = drive([
      ...opened,
      at("b", t0 + 100),
      at("c", t0 + 400),
      at("c2", t0 + 500),
      at("d", t0 + 600),
    ]).state;
    expect(ids(base)).toEqual(["b", "c", "c2", "d"]);
    const decidedState = drive(
      [decided("c2", t0 + 700, "adopted", { where: "c2 已应用" }), decided("c", t0 + 710, "superseded")],
      base,
    ).state;
    // `decided` 这一下只换结论，不拿掉。
    expect(ids(decidedState)).toEqual(["b", "c", "c2", "d"]);

    const round2 = [fact("b", "r1"), fact("c", "r2", "superseded"), fact("c2", "r2", "adopted"), fact("d", "r2")];
    const second = drive([recount(round2, "r2", t0 + 800)], decidedState).state;
    // 刀「不拿作废的」：c 还在，这一句红。
    expect(ids(second)).toEqual(["b", "c2", "d"]);
    expect(livePosition(second)?.total).toBe(3);

    // 第 3 轮开始：「最近一轮」换成第 3 轮（这一轮还没提东西），c2 是上一轮处理过的。
    const third = drive([recount(round2, "r3", t0 + 900)], second).state;
    expect(ids(third)).toEqual(["b", "d"]);
    expect(third.queue.every((slot) => liveSlotStatus(slot) === "pending")).toBe(true);
  });

  it("几版合成一格时（c2 由 c 改出）：采纳 c2、c 作废 → 只从花名册里拿掉 c，这一格还在、画 c2，M 不变、不再摆「第 1 / 2 版」；撤销 c2 → c 回到花名册，还是一格", () => {
    const merged = drive([
      ...opened,
      at("b", t0 + 100),
      at("c", t0 + 200),
      derived("c2", "c", t0 + 300),
      decided("c2", t0 + 400, "adopted", { where: "c2 已应用" }),
      decided("c", t0 + 410, "superseded"),
    ]).state;
    expect(merged.queue.map((slot) => slot.versions)).toEqual([["b"], ["c", "c2"]]);
    const facts = [fact("b", "r1"), fact("c", "r1", "superseded"), fact("c2", "r1", "adopted", "c")];
    const kept = drive([recount(facts, "r1", t0 + 500)], merged).state;
    expect(kept.queue.map((slot) => [slot.itemId, slot.versions])).toEqual([
      ["b", ["b"]],
      ["c2", ["c2"]],
    ]);
    expect(liveVersions(kept)).toBeNull();

    // 撤销 c2：后端把 c2 放回待处理、c 也从作废放回待处理。那一下 `decided` 只报到画着的 c2；c 已经不在队里，靠重算并回同一格。
    const undone = drive(
      [
        decided("c2", t0 + 600, null, { where: "c2" }),
        recount([fact("b", "r1"), fact("c", "r1"), fact("c2", "r1", null, "c")], "r1", t0 + 600),
      ],
      kept,
    ).state;
    expect(undone.queue.map((slot) => [slot.itemId, slot.versions, liveSlotStatus(slot)])).toEqual([
      ["b", ["b"], "pending"],
      ["c2", ["c", "c2"], "pending"],
    ]);
  });

  it("撤回 a（更早一轮、已经拿掉）→ a 回到待处理、按名次排回原位；光标不动，不自动跳过去", () => {
    const pruned = drive([recount(twoRoundFacts(), "r2", t0 + 900)], twoRounds().state).state;
    expect(ids(pruned)).toEqual(["b", "c", "d"]);

    const facts = [fact("a", "r1"), fact("b", "r1"), fact("c", "r2", "adopted"), fact("d", "r2")];
    const { state, effects } = drive([recount(facts, "r2", t0 + 1000)], pruned);
    // 刀「撤回不放回」：a 不在，这一句红。
    expect(ids(state)).toEqual(["a", "b", "c", "d"]);
    expect(liveSlotStatus(state.queue[0])).toBe("pending");
    expect(liveCursor(state)?.itemId).toBe("d");
    expect(livePosition(state)).toEqual({ at: 4, total: 4 });
    expect(revealed(effects)).toEqual([]);
    // 放回来的不算这一轮流过来的：~~之后 `round` 放开自动跳也不会跳到它~~——10-15 起问的是：光标空着时再到一条，先亮的也不会是它
    // （`lightFirst` 只认流过来的）。
    expect(state.queue[0]).toMatchObject({ streamed: false, revealedAt: null });
  });

  it("光标停在被拿掉的那一条上 → 落到它后面那一条（跳过去画）；后面没有了 → 落到前一条；队列空了 → 没有光标、胶囊照「全部处理完」", () => {
    // 光标挪到 c（第 2 轮采纳的），第 3 轮开始：c 拿掉，落到它后面的 d。
    const onC = drive([recount(twoRoundFacts(), "r2", t0 + 900), { kind: "stepped", delta: -1, now: t0 + 950 }], twoRounds().state).state;
    expect(liveCursor(onC)?.itemId).toBe("c");
    const after = drive([recount(twoRoundFacts(), "r3", t0 + 1000)], onC);
    // 刀「光标不重落」：光标没了（或者还指着第 2 格、换成了别的那一条却没跳过去），这几句红。
    expect(ids(after.state)).toEqual(["b", "d"]);
    expect(liveCursor(after.state)?.itemId).toBe("d");
    expect(livePosition(after.state)).toEqual({ at: 2, total: 2 });
    expect(revealed(after.effects)).toEqual(["d"]);
    // ~~重算不算作者翻过：`manual` 原样~~——那一格 10-15 拿掉了。

    // 光标停在 d，d 也处理掉了（拒绝）：第 3 轮开始，c、d 都拿掉，后面没有了，落到前一条 b。
    const onD = drive([decided("d", t0 + 1100, "rejected")], drive([recount(twoRoundFacts(), "r2", t0 + 900)], twoRounds().state).state).state;
    expect(liveCursor(onD)?.itemId).toBe("d");
    const back = drive(
      [recount([fact("a", "r1", "adopted"), fact("b", "r1"), fact("c", "r2", "adopted"), fact("d", "r2", "rejected")], "r3", t0 + 1200)],
      onD,
    );
    expect(ids(back.state)).toEqual(["b"]);
    expect(liveCursor(back.state)?.itemId).toBe("b");
    expect(revealed(back.effects)).toEqual(["b"]);

    // b 也处理掉了、又换了一轮：一条不剩。没有光标，胶囊照「全部处理完」那一套（0 / 0、算完）。
    const empty = drive(
      [
        decided("b", t0 + 1300, "rejected"),
        recount([fact("a", "r1", "adopted"), fact("b", "r1", "rejected"), fact("c", "r2", "adopted"), fact("d", "r2", "rejected")], "r4", t0 + 1400),
      ],
      back.state,
    ).state;
    expect(empty.queue).toEqual([]);
    expect(liveCursor(empty)).toBeNull();
    expect(livePosition(empty)).toEqual({ at: 0, total: 0 });
    expect(liveAllHandled(empty)).toBe(true);
    // 进入预览时本来就空着的不是「处理完了」：照旧不画胶囊、不算完。
    const never = drive([{ kind: "entered", items: [], now: t0 }]).state;
    expect(livePosition(never)).toBeNull();
    expect(liveAllHandled(never)).toBe(false);
  });

  it("光标停在被拿掉的那一条上、拿掉之后一条待处理的都不剩：不挪光标——没有光标、不跳到最近一轮那几条上，胶囊照「全部处理完」（CONTROL 10-12 第 6 条改）", () => {
    // 第 1 轮 a、第 2 轮 c（已采纳）；光标停在 a（~~作者退回 a~~——10-15 起 c 到了只排队，光标一直在 a），在更早一轮的这最后一条待处理的上按 ✓。
    const onA = drive([
      ...opened,
      at("a", t0 + 100),
      at("c", t0 + 400),
      decided("c", t0 + 500, "adopted", { where: "c 已应用" }),
      decided("a", t0 + 700, "adopted", { where: "a 已应用" }),
    ]).state;
    expect(liveCursor(onA)?.itemId).toBe("a");

    const { state, effects } = drive([recount([fact("a", "r1", "adopted"), fact("c", "r2", "adopted")], "r2", t0 + 800)], onA);
    expect(ids(state)).toEqual(["c"]);
    // 刀「拿掉这一道」：光标落到 c 上、跳过去画 c——这三句红。
    expect(liveCursor(state)).toBeNull();
    expect(revealed(effects)).toEqual([]);
    expect(livePosition(state)).toEqual({ at: 0, total: 1 });
    expect(liveAllHandled(state)).toBe(true);
  });

  it("待处理的不管哪一轮都留，预览中途变得定位不住（失败）的也算待处理；不知道哪一轮、不知道最近一轮是哪一轮：不按轮拿掉", () => {
    const failing = drive([{ kind: "retarget", itemId: "b", target: null }], twoRounds().state).state;
    expect(liveSlotStatus(failing.queue[1])).toBe("failed");
    const pruned = drive([recount([fact("a", "r1", "adopted"), { ...fact("b", "r1"), target: null }, fact("c", "r2", "adopted"), fact("d", "r2")], "r9", t0 + 900)], failing).state;
    expect(ids(pruned)).toEqual(["b", "d"]);

    const unknownLatest = drive([recount(twoRoundFacts(), null, t0 + 900)], twoRounds().state).state;
    expect(ids(unknownLatest)).toEqual(["a", "b", "c", "d"]);
    const unknownRound = drive([recount([fact("a", null, "adopted"), fact("b", "r1"), fact("c", "r2", "adopted"), fact("d", "r2")], "r2", t0 + 900)], twoRounds().state).state;
    expect(ids(unknownRound)).toEqual(["a", "b", "c", "d"]);
  });

  it("队列还没算过（首次打开、退出之后）：重算什么都不做", () => {
    const closed = liveInit<Spot>();
    expect(drive([recount([fact("a", "r1")], "r1", t0)], closed).state).toBe(closed);
    const exited = drive([{ kind: "exit", now: t0 + 1 }], twoRounds().state).state;
    expect(drive([recount(twoRoundFacts(), "r2", t0 + 2)], exited).state.queue).toEqual([]);
  });
});

/*
  已处理的卡 ↗（作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」「之前不是说，已经放弃的卡片也应该能显示当时的diff么」；
  单子 order-fe-card-jump-diff）：画它当时的改动，压在光标上面（`historic`），不进队列。
*/
describe("live mode · 已处理的卡 ↗：查看历史修改（`historic`）", () => {
  const recalled = (itemId: string, now: number, outcome: "adopted" | "rejected" = "rejected"): LiveEvent<Spot> => ({
    kind: "recalled",
    itemId,
    target: { where: `then:${itemId}` },
    outcome,
    now,
  });
  /**
   * 这一次的队列开着（`entered`，同会话点卡进来那一下）：重算只在开着时才算（`recount` 头一句），没开着的话「重算拿不掉它」那一条恒绿
   * （刀 K8「重算把它收掉」在这一层没红过，c693b10 那一轮量出来的）。
   */
  const queued = () =>
    drive([{ kind: "entered", items: [], now: t0 - 1 }, proposed("a", t0, "a", 0), proposed("b", t0 + 10, "b", 1), { kind: "dismiss" }]).state;

  it("开着 live、画它（跳过去），队列和光标一格不动；画着就锁", () => {
    const before = drive([{ kind: "exit", now: t0 - 1 }], queued()).state;
    expect(before.active).toBe(false);
    const { state, effects } = drive([recalled("old", t0 + 20)], before);
    expect(state.active).toBe(true);
    expect(revealed(effects)).toEqual(["old"]);
    expect(liveShowing(state)?.target).toEqual({ where: "then:old" });
    expect(liveShowing(state)?.outcome).toBe("rejected");
    expect(state.queue).toEqual(before.queue);
    expect(state.showing).toBe(before.showing);
    expect(liveIsLocked(state)).toBe(true);
    expect(livePosition(state)).toEqual(livePosition(before));
  });

  it("已采纳的画淡一档（同队里那一份）", () => {
    expect(liveFaint(drive([recalled("old", t0, "adopted")], queued()).state)).toBe(true);
    expect(liveFaint(drive([recalled("old", t0, "rejected")], queued()).state)).toBe(false);
  });

  it("重算把它当更早一轮的处理过的也拿不掉——它不在队里；AI 新提的只排队、不抢屏", () => {
    const shown = drive([recalled("old", t0 + 20)], queued()).state;
    expect(shown.open).toBe(true);
    const facts = [
      { itemId: "a", target: { where: "a" }, derivedFrom: null, rank: 0, outcome: null, round: "r2" },
      { itemId: "b", target: { where: "b" }, derivedFrom: null, rank: 1, outcome: null, round: "r2" },
      { itemId: "old", target: null, derivedFrom: null, rank: 9, outcome: "rejected" as const, round: "r1" },
    ];
    const { state, effects } = drive([{ kind: "recount", items: facts, latestRound: "r2", now: t0 + 30 }, proposed("c", t0 + 40, "c", 2)], shown);
    expect(liveShowing(state)?.itemId).toBe("old");
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "b", "c"]);
    expect(revealed(effects)).toEqual([]);
  });

  it("熄掉、退出、光标一动（‹ ›、点一张待处理的卡）就收掉；它的结论变了也收掉", () => {
    const shown = () => drive([recalled("old", t0 + 20)], queued()).state;
    expect(drive([{ kind: "dismiss" }], shown()).state.historic).toBeNull();
    expect(drive([{ kind: "exit", now: t0 + 30 }], shown()).state.historic).toBeNull();
    const stepped = drive([{ kind: "stepped", delta: 1, now: t0 + 30 }], shown());
    expect(stepped.state.historic).toBeNull();
    expect(liveShowing(stepped.state)?.itemId).toBe("a");
    const picked = drive([{ kind: "picked", itemId: "b", target: { where: "b" }, rank: 1, now: t0 + 30 }], shown());
    expect(picked.state.historic).toBeNull();
    expect(liveShowing(picked.state)?.itemId).toBe("b");
    expect(drive([decided("old", t0 + 30, null)], shown()).state.historic).toBeNull();
    // 结论没变（面板重报一遍同一个结论）：照旧画着。
    expect(drive([decided("old", t0 + 30, "rejected")], shown()).state.historic?.itemId).toBe("old");
  });
});

describe("live mode · 正文先不能打字的那一条（`liveTypingLock`，作者 11-01）", () => {
  /**
   * 「打字会让它作废」那一格在这一层是不透明的（`liveTarget.ts` 的 `typingVoids` 说了算）：这里拿 `where` 认——`拆` 开头的会作废、动到
   * `c3`，别的不会。问的是另外三格：光标停在它上面、画得出来、还待处理，而且不是 ↗ 进来看的已处理的卡。
   */
  const voids = (spot: Spot): readonly string[] | undefined => (spot.where.startsWith("拆") ? ["c3"] : undefined);
  const lockOf = (state: LiveState<Spot>) => liveTypingLock(state, voids);

  it("光标停在一条待处理的、打字会作废的上面：锁它动到的那几章", () => {
    const { state } = drive([proposed("a", t0, "拆章")]);

    expect(lockOf(state)).toEqual({ target: { where: "拆章" }, chapterIds: ["c3"] });
  });

  it("打字不会作废的那几类不锁（作品别处照样锁着）", () => {
    const { state } = drive([proposed("a", t0, "改章名")]);

    expect(liveIsLocked(state)).toBe(true);
    expect(lockOf(state)).toBeNull();
    // 交出空表同不锁。
    expect(liveTypingLock(state, () => [])).toBeNull();
  });

  it("已采纳、画淡一档的那一份不锁：没有东西要保护了（画着、作品照样锁着，只差「还待处理」这一格）", () => {
    const { state } = drive([proposed("a", t0, "拆章"), decided("a", t0 + 500, "adopted", { where: "拆章 · 已应用" })]);

    expect(liveShowing(state)?.target).toEqual({ where: "拆章 · 已应用" });
    expect(liveIsLocked(state)).toBe(true);
    expect(lockOf(state)).toBeNull();
  });

  it("已拒绝、预览中途定位不住的（画不出来）不锁", () => {
    expect(lockOf(drive([proposed("a", t0, "拆章"), decided("a", t0 + 500, "rejected")]).state)).toBeNull();
    expect(lockOf(drive([proposed("a", t0, "拆章"), { kind: "retarget", itemId: "a", target: null }]).state)).toBeNull();
  });

  it("↗ 进来看已处理的卡（`historic`）不锁：那时正文本来就只读，说的是另一句", () => {
    const { state } = drive([
      proposed("a", t0, "改章名"),
      { kind: "recalled", itemId: "old", target: { where: "拆章 · 当时" }, outcome: "adopted", now: t0 + 20 },
    ]);

    expect(liveShowing(state)?.itemId).toBe("old");
    expect(lockOf(state)).toBeNull();
  });

  it("翻到别的提议、退出、熄掉：跟着光标走，不另记一份", () => {
    const shown = drive([proposed("a", t0, "拆章"), proposed("b", t0 + 100, "改章名")]).state;
    expect(lockOf(shown)).not.toBeNull();

    expect(lockOf(drive([{ kind: "stepped", delta: 1, now: t0 + 200 }], shown).state)).toBeNull();
    expect(lockOf(drive([{ kind: "stepped", delta: 1, now: t0 + 200 }, { kind: "stepped", delta: -1, now: t0 + 300 }], shown).state)).not.toBeNull();
    expect(lockOf(drive([{ kind: "exit", now: t0 + 200 }], shown).state)).toBeNull();
    expect(lockOf(drive([{ kind: "dismiss" }], shown).state)).toBeNull();
  });
});
