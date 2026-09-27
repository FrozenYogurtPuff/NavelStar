import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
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

/**
 * 故意写死 5000，不写 `LIVE_MIN_DWELL_MS`。
 *
 * 判据要是从被测的那个常数算出来的，把它改成 4999 时这些时刻会跟着一起挪，测试
 * 照样绿——那就等于没守。这里的 5000 是作者那句「可能约5秒」，改常数就该红。
 */
const DWELL = 5000;

function drive(
  events: LiveEvent<Spot>[],
  start: LiveState<Spot> = liveInit<Spot>(true),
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

function wakes(effects: LiveEffect<Spot>[]): number[] {
  return effects.flatMap((effect) =>
    effect.kind === "wake" ? [effect.atMs] : [],
  );
}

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
  it("第一条可定位的提议立刻亮，后面的排队", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 1000),
    ]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveKind(state)).toBe("showing");
    expect(liveShowing(state)?.itemId).toBe("a");
    // b 排着，胶囊上就是「还有 1 处没看」。
    expect(liveUnseenCount(state)).toBe(1);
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
    const idle = liveInit<Spot>(true);
    expect(liveIsLocked(idle)).toBe(false);

    const { state } = drive([proposed("a", t0)]);
    expect(liveIsLocked(state)).toBe(true);
  });
});

describe("live mode · 每处至少停约 5 秒", () => {
  it("没到 5 秒不跳，只是约好那一刻再来", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 1000),
      { kind: "tick", now: t0 + DWELL - 1 },
    ]);

    // 变异点：LIVE_MIN_DWELL_MS 改成 0，b 在 t0+1000 到达时就亮了；改成 4999，
    // 它会在这一拍亮。两种都让下面这句红。
    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(wakes(effects)).toContain(t0 + DWELL);
  });

  it("到了 5 秒跳下一条", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 1000),
      { kind: "tick", now: t0 + DWELL },
    ]);

    // 变异点：LIVE_MIN_DWELL_MS 改成 5001，这一刻就跳不过去。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("停留从「这一处亮起来」算，不从它到达算", () => {
    // a 亮在 t0，b 是 t0+4000 才到的：b 该在 t0+5000 亮，不是 t0+9000。
    const { effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 4000),
      { kind: "tick", now: t0 + DWELL },
    ]);

    expect(revealed(effects)).toEqual(["a", "b"]);
  });

  it("安静下来也不会把队列忘在半路：亮一条就先约好下一次醒来", () => {
    const { effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 1000),
      proposed("c", t0 + 2000),
      { kind: "tick", now: t0 + DWELL },
    ]);

    // 跳到 b 的那一刻 c 已经排在后面了，这一次 wake 是 b 亮起来时自己排的：
    // 不然接下来一个事件都没有，c 就停在队列里再也不亮。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(wakes(effects)).toContain(t0 + DWELL * 2);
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

  it("更新不重置已经停过的时间", () => {
    const { effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 1000),
      proposed("a", t0 + 2000, "又长了一截"),
      { kind: "tick", now: t0 + DWELL },
    ]);

    // a 在 t0+2000 变过，但 b 照旧在 t0+5000 亮：作者已经看了 5 秒了。
    expect(revealed(effects)).toEqual(["a", "b"]);
  });

  it("排在后面的那一条更新了，不闪当前这一处", () => {
    const { effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("b", t0 + 200, "b 的第二版"),
    ]);

    expect(effects.filter((effect) => effect.kind === "highlight")).toEqual([]);
  });
});

/**
 * 作者 2026-09-23：「完成的卡片不自动从队列中去除，也就是说在当前次的队列中显示的卡片不变」。
 *
 * ~~处理完就放行下一条，不再等满 5 秒~~、~~处理完最后一条就回普通模式~~——那是「处理掉的离队、
 * 光标跳走」那一版的规矩，下面四条原来钉的就是它。
 */
describe("live mode · 作者应用 / 放弃了这一条：留在原位", () => {
  it("应用之后停在原处（状态机这一层不跳，跳是会话那一层批阅之后的事）：总数不变；光标那一条的状态是已采纳（胶囊整枚变绿），那个词只留给读屏", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("a", t0 + 500),
    ]);

    // 变异点：`decided` 里照旧走 `advance`（放行下一条），这里会多出 "b"。
    expect(revealed(effects)).toEqual(["a"]);
    expect(liveCursor(state)?.itemId).toBe("a");
    expect(livePosition(state)).toEqual({ at: 1, total: 2 });
    // 作者 2026-09-27：「显示已同意的条目时badge不是添加一个新的「已应用的小气泡」，而是整个badge变绿」——配色看 `liveCursorStatus`，
    // 那个词（`liveNote`）只留给读屏。
    expect(liveCursorStatus(state)).toBe("adopted");
    expect(liveNote(state)).toBe("已应用");
  });

  it("停在已拒绝的：状态是已拒绝、读屏说「已拒绝」；停在待处理的：状态待处理、什么都不说；没有光标：null", () => {
    const rejected = drive([proposed("a", t0), decided("a", t0 + 500, "rejected")]);
    expect(liveCursorStatus(rejected.state)).toBe("rejected");
    expect(liveNote(rejected.state)).toBe("已拒绝");
    const pending = drive([proposed("a", t0)]);
    expect(liveCursorStatus(pending.state)).toBe("pending");
    expect(liveNote(pending.state)).toBeNull();
    expect(liveCursorStatus(liveInit<Spot>(true))).toBeNull();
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
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("b", t0 + 500, "rejected"),
    ]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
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

  it("应用之后，停够了照旧自动跳到下一条流过来的（自动跳的规矩不变）", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("a", t0 + 1000),
      { kind: "tick", now: t0 + DWELL },
    ]);

    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
  });
});

describe("live mode · 作者自己点了前进 / 后退", () => {
  it("本轮不再自动跳，新到的照样排队并数得出来", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "stepped", delta: 1, now: t0 + 200 },
      proposed("c", t0 + 300),
      proposed("d", t0 + 400),
      // 停留早就过了：还自动跳的话，这一拍就会把 c 亮出来。
      { kind: "tick", now: t0 + 20_000 },
    ]);

    // 变异点：advance 里去掉 state.manual 这一闸，这里会多出 "c"。
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(state.manual).toBe(true);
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

  it("已经在头 / 尾时按下去不乱跳，但一样算作者接管了本轮", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      { kind: "stepped", delta: -1, now: t0 + 100 },
    ]);

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(state.manual).toBe(true);
  });

  it("前进经过已经处理掉的那一条，不跳过它", () => {
    /*
      ~~前进跳过已经处理掉的那一条~~：作者 2026-09-23 之后处理过的留在原位，前进后退照样
      经过它（CONTROL 补充单一 C）——停在它身上，胶囊上说一句它的结论。
    */
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("c", t0 + 200),
      decided("b", t0 + 300, "rejected"),
      { kind: "stepped", delta: 1, now: t0 + 400 },
    ]);

    // 变异点：`stepped` 照旧跳过有结论的，这里落到 "c"。
    expect(liveCursor(state)?.itemId).toBe("b");
    expect(livePosition(state)).toEqual({ at: 2, total: 3 });
    expect(liveNote(state)).toBe("已拒绝");
  });

  it("下一轮只放开自动跳，不清队列：没看过的那些还排在原处", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      // 作者按了一下后退（已经在队首，没地方去），本轮就归他了。
      { kind: "stepped", delta: -1, now: t0 + 100 },
      proposed("b", t0 + 200),
      proposed("c", t0 + 300),
      { kind: "round", now: t0 + 400 },
      { kind: "tick", now: t0 + 10_000 },
      { kind: "tick", now: t0 + 20_000 },
    ]);

    // 变异点：`round` 那一支换成 liveInit(state.enabled)（等于清空），b、c 就再也
    // 不会亮——而侧栏里它们还待处理着，等于从作者眼前悄悄拿走了两条提议。
    expect(state.queue.map((item) => item.itemId)).toEqual(["a", "b", "c"]);
    expect(revealed(effects)).toEqual(["a", "b", "c"]);
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("下一轮开始恢复自动跳", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      { kind: "stepped", delta: 1, now: t0 + 100 },
      { kind: "round", now: t0 + 1000 },
      proposed("b", t0 + 20_000),
    ]);

    expect(state.manual).toBe(false);
    expect(revealed(effects)).toEqual(["a", "b"]);
    expect(liveUnseenCount(state)).toBe(0);
  });
});

describe("live mode · 退出", () => {
  it("退出清空队列，diff 收掉、锁也解开", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "exit", now: t0 + 200 },
    ]);

    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
    expect(liveIsLocked(state)).toBe(false);
    expect(liveUnseenCount(state)).toBe(0);
  });

  it("退出之后新到的提议不再自动亮，也不排队", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      { kind: "exit", now: t0 + 200 },
      proposed("b", t0 + 300),
      { kind: "tick", now: t0 + 20_000 },
    ]);

    // 变异点：把退出后的状态当成「开着」，这里会多出 "b"。
    expect(revealed(effects)).toEqual(["a"]);
    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
  });

  it("没退出的时候，同样这一条是会亮的", () => {
    const { effects } = drive([proposed("a", t0), proposed("b", t0 + 20_000)]);

    expect(revealed(effects)).toEqual(["a", "b"]);
  });

  it("重新打开是从头开始，不接着上一次那一队", () => {
    const { state } = drive([
      proposed("a", t0),
      { kind: "exit", now: t0 + 200 },
      { kind: "enable", now: t0 + 300 },
    ]);

    expect(state.enabled).toBe(true);
    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
  });
});

describe("live mode · 退出只结束这一次预览，偏好不动（作者 2026-09-22）", () => {
  it("退出之后 `enabled` 还是 true、`active` 是 false", () => {
    const { state } = drive([proposed("a", t0), { kind: "exit", now: t0 + 200 }]);

    // 变异点：`exit` 照旧回 `liveInit(false)`，这里当场红——那就是「退出 = 取消勾选」。
    expect(state.enabled).toBe(true);
    expect(state.active).toBe(false);
  });

  it("设置里关掉：偏好和这一次预览一起关", () => {
    const { state } = drive([
      proposed("a", t0),
      { kind: "preference", enabled: false, now: t0 + 200 },
    ]);
    expect(state.enabled).toBe(false);
    expect(state.active).toBe(false);
    expect(state.queue).toEqual([]);
  });
});

/** 作者点卡进入 live 时，这条对话全部待处理一次放进队列（`restored`）。 */
describe("live mode · 点卡进入：全部待处理进队", () => {
  function item(itemId: string, rank: number, derivedFrom: string | null = null) {
    return { itemId, target: { where: itemId }, derivedFrom, rank, outcome: null };
  }

  it("只插，不跳、不闪、不约醒来", () => {
    const { state, effects } = drive([
      { kind: "entered", items: [], manual: true, now: t0 },
      { kind: "restored", items: [item("a", 0), item("b", 1), item("c", 2)], now: t0 },
    ]);
    expect(state.queue.map((one) => one.itemId)).toEqual(["a", "b", "c"]);
    expect(state.showing).toBe(-1);
    // 变异点：逐条走 `proposed`（会问一次「该亮谁了」），这里会冒出 reveal / wake。
    expect(effects).toEqual([]);
  });

  it("按名次排，不按报上来的先后；同一处的新一版并进上一版，不另占一格", () => {
    const { state } = drive([
      { kind: "entered", items: [], manual: true, now: t0 },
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
      { kind: "entered", items: [], manual: true, now: t0 },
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
      { kind: "entered", items: [], manual: true, now: t0 },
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

  it("点卡进入之后本轮不自动跳：选中的是第二条，五秒后也不被拽去第一条", () => {
    const { state, effects } = drive([
      { kind: "entered", items: [], manual: true, now: t0 },
      { kind: "restored", items: [item("a", 0), item("b", 1)], now: t0 },
      { kind: "picked", itemId: "b", target: { where: "b" }, rank: 1, now: t0 },
      { kind: "tick", now: t0 + 20_000 },
    ]);
    // 变异点：`entered` 不置 `manual`，这里会多出 "a"。
    expect(revealed(effects)).toEqual(["b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
  });
});

/**
 * 「这一处不看了」——和退出分开的那一件事（L3 起有三个入口：再点一次那张亮着的卡、
 * 作者自己换到别的章去、那一行从清单上没了）。
 */
describe("live mode · 这一处不看了", () => {
  it("收光标、解锁，但队列和开关一格不动", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "dismiss" },
    ]);

    // 变异点：`dismiss` 照 `exit` 那样走 `liveInit(false)`，下面三条全红——
    // 作者只是从这一处走开了，live 没关，b 还没看过。
    expect(state.enabled).toBe(true);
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

    // 变异点：`dismiss` 收完光标再走一次 `advance`，这里会多出 "b"——作者刚说
    // 「别看了」，紧接着弹出另一处 diff 就是抢屏。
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
    expect(livePosition(liveInit<Spot>(true))).toBeNull();
  });

  it("报的是第几条和一共几条", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      proposed("c", t0 + 200),
      { kind: "stepped", delta: 1, now: t0 + DWELL },
    ]);

    expect(liveShowing(state)?.itemId).toBe("b");
    expect(livePosition(state)).toEqual({ at: 2, total: 3 });
  });

  it("处理掉的那一条照旧算在总数里", () => {
    const { state } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      decided("a", t0 + 200),
    ]);

    // 分母缩一格的话，「2/3」会在作者眼皮底下跳成「2/2」，看着像
    // 少提了一条。变异点：`total` 改成数没处理掉的那几条，这一句红。
    expect(livePosition(state)?.total).toBe(2);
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

describe("live mode · 普通模式", () => {
  it("关着的时候什么都不亮", () => {
    const { state, effects } = drive(
      [
        proposed("a", t0),
        proposed("b", t0 + 100),
        { kind: "tick", now: t0 + 20_000 },
      ],
      liveInit<Spot>(false),
    );

    expect(effects).toEqual([]);
    expect(state.queue).toEqual([]);
    expect(liveKind(state)).toBe("ordinary");
    expect(liveIsLocked(state)).toBe(false);
  });

  it("作者在侧栏点一条，照旧亮出来，也照旧锁住", () => {
    const { state, effects } = drive(
      [{ kind: "picked", rank: 0, itemId: "a", target: { where: "正文" }, now: t0 }],
      liveInit<Spot>(false),
    );

    expect(revealed(effects)).toEqual(["a"]);
    expect(liveShowing(state)?.itemId).toBe("a");
    expect(liveIsLocked(state)).toBe(true);
    // 单条预览：点开一条不等于把自动那一队打开了。
    expect(state.enabled).toBe(false);
  });

  it("普通模式下再点一条，换成新的那一条，不攒成一队", () => {
    const { state } = drive(
      [
        { kind: "picked", rank: 0, itemId: "a", target: { where: "正文" }, now: t0 },
        { kind: "picked", rank: 0, itemId: "b", target: { where: "章树" }, now: t0 + 10 },
      ],
      liveInit<Spot>(false),
    );

    expect(state.queue.map((item) => item.itemId)).toEqual(["b"]);
    expect(liveShowing(state)?.itemId).toBe("b");
  });

  it("live 里点侧栏的卡，亮的是队列里原来那一条", () => {
    const { state, effects } = drive([
      proposed("a", t0),
      proposed("b", t0 + 100),
      { kind: "picked", rank: 0, itemId: "b", target: { where: "b" }, now: t0 + 200 },
    ]);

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
      { kind: "tick", now: t0 + 20_000 },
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

  it("队列是空的不算完（没有东西可完成）", () => {
    expect(liveAllHandled(liveInit<Spot>(true))).toBe(false);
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
    // 切版本不是「前进 / 后退」：没有接管本轮，自动跳照旧。
    expect(state.manual).toBe(false);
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

  it("作者在看别处时新一版到了：这一处重新算「没看过」，自动跳带他回来", () => {
    /*
      作者写完「这段再收一点」就翻去看下一处了，AI 这时候才答完。不清「看过」那一格
      的话，这一处早就算看过，`advance` 再也不会挑中它——新一版到了而主界面一动不动，
      他得自己想起来翻回去。
    */
    const { state, effects } = drive([
      proposed("v1", t0),
      proposed("b", t0 + 10),
      // 停够 5 秒，自动跳到第二处：作者此刻不在 v1 那一处上。
      { kind: "tick", now: t0 + DWELL + 1 },
      derived("v2", "v1", t0 + DWELL + 100),
      { kind: "tick", now: t0 + 2 * DWELL + 200 },
    ]);

    expect(revealed(effects)).toEqual(["v1", "b", "v2"]);
    expect(liveShowing(state)?.itemId).toBe("v2");
    expect(liveUnseenCount(state)).toBe(0);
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
      { kind: "tick", now: t0 + 20_000 },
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
    expect(source).toContain("LIVE_MIN_DWELL_MS");

    expect(source.match(/^\s*import\s.*$/gm)).toEqual(['import { STATUS_WORD, type CardStatus } from "./statusWords";']);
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
