import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { LAYER } from "../layers";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { SCRUB_CLOSE_MS } from "./LiveHead";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * live 胶囊的「‹ 1/6 ›」和悬停出来的拖动条（作者 09-26：「1/27 ‹ › 改成 ‹ 1/27 › 然后hover在1/27上下方出现一个滚动条，可以拖拽
 * 滚动条快速切换条目，到每个章节的部分要有一定吸附和阻尼感但是不宜过高」）。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + live 面板 + 胶囊），网络换成桩，桩同 `live-panel.test.tsx`。队列六条、落在三章：
 * 第 3 章三条、第 1 章两条、第 2 章一条——拖动条分三段，章首是第 0、3、5 条。
 *
 * jsdom 不排版：拖动条那一截的横向位置由每条测试自己给（`trackAt`），一格 50px。
 */

afterEach(() => {
  restoreScrollProbe();
});

const textOf = (chapterId: string) => {
  const found = work.chapters.find((item) => item.id === chapterId);
  if (found === undefined) throw new Error(`fixture broken: 没有 ${chapterId}`);
  return found.text;
};

function rewrite(
  id: string,
  setId: string,
  position: number,
  chapterId: string,
  anchor: string,
  text: string,
): ChangeItemView {
  const base = textOf(chapterId);
  if (base.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: chapterId, anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: chapterId, text: base },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 章纲 / 卷纲修改（落在故事计划·大纲那一格）。底是书里现在那一份纲。 */
function outlineEdit(
  id: string,
  setId: string,
  position: number,
  scope: "chapter" | "volume",
  targetId: string,
  text: string,
): ChangeItemView {
  const current =
    scope === "chapter"
      ? (work.chapters.find((one) => one.id === targetId)?.outline ?? "")
      : (work.volumes.find((one) => one.id === targetId)?.outline ?? "");
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: scope === "chapter" ? "chapter.outline" : "volume.outline",
    target: scope === "chapter" ? { chapter_id: targetId } : { volume_id: targetId },
    payload: { outline: text },
    rationale: "",
    base:
      scope === "chapter"
        ? { exists: true, chapter_id: targetId, outline: current }
        : { exists: true, volume_id: targetId, outline: current },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
  { id: "s3", threadId: "chapter:c3", roundId: "r3", createdAt: "2026-09-06T00:00:00Z", status: "pending" },
];

/** 六条三章，互不重叠。 */
function sixInThreeChapters(): ChangeItemView[] {
  return [
    rewrite("a", "s1", 0, "c3", "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", "s1", 1, "c3", "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("c", "s1", 2, "c3", "南市方向有火光", "南边坊里有火光"),
    rewrite("d", "s2", 0, "c1", "那个晚上", "那一夜"),
    rewrite("e", "s2", 1, "c1", "没有月亮", "不见月色"),
    rewrite("f", "s3", 0, "c2", "被墨点过", "被墨涂过"),
  ];
}

function stub(items: ChangeItemView[]) {
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      revision += 1;
      return json({ revision });
    }),
  );
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => {
  const found = screen.queryByRole("group", { name: "live mode 导航" });
  if (found === null) throw new Error("胶囊不在");
  return found;
};
const count = () => {
  const found = capsule().querySelector<HTMLElement>("[data-live-count]");
  if (found === null) throw new Error("胶囊上没有计数那一格");
  return found;
};
const scrubber = () => document.querySelector<HTMLElement>("[data-live-scrubber]");
const track = () => screen.getByRole("slider", { name: "拖动切换到第几处" });

/** 进 live mode，停在第 1 处。 */
async function enter(n: number): Promise<void> {
  await waitFor(() => expect(screen.getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
  await waitFor(() => expect(count().textContent).toBe(`1/${n}`));
}

const TRACK_LEFT = 100;
const CELL = 50;

/** 给拖动条那一截一个横向位置（jsdom 不排版）：左端 100px，一格 50px。 */
function trackAt(total: number): HTMLElement {
  const bar = track();
  bar.getBoundingClientRect = () =>
    ({ left: TRACK_LEFT, top: 0, right: TRACK_LEFT + total * CELL, bottom: 20, width: total * CELL, height: 20, x: TRACK_LEFT, y: 0 }) as DOMRect;
  return bar;
}

/** 第 `p` 条（第 i 格的正中是 i）的横向坐标。 */
const xOf = (p: number) => TRACK_LEFT + (p + 0.5) * CELL;

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe("live 胶囊：「‹ 1/N ›」", () => {
  it("上一处在计数左边、下一处在右边，三个挨着", async () => {
    stub(sixInThreeChapters());
    open();
    await enter(6);
    // 三个是同一格里挨着的三个兄弟（~~胶囊的头三个孩子~~：2026-10-05 起这一行在卡的抬头上，前面还有「live mode」那几个字）。
    const kids = [...(count().parentElement as HTMLElement).children];
    const prev = within(capsule()).getByRole("button", { name: "上一处" });
    const next = within(capsule()).getByRole("button", { name: "下一处" });
    expect(kids.indexOf(prev)).toBe(0);
    expect(kids.indexOf(count())).toBe(1);
    expect(kids.indexOf(next)).toBe(2);
    expect(`${prev.textContent}${count().textContent}${next.textContent}`).toBe("‹1/6›");
  });
});

describe("live 胶囊的拖动条", () => {
  it("鼠标停在计数上才出；离开计数一小会儿收起；从计数挪到拖动条上不收", async () => {
    stub(sixInThreeChapters());
    open();
    await enter(6);
    expect(scrubber()).toBeNull();

    fireEvent.mouseEnter(count());
    expect(scrubber()).not.toBeNull();
    // 离开计数、这一小会儿里挪到拖动条上：不收。
    fireEvent.mouseLeave(count());
    expect(scrubber()).not.toBeNull();
    fireEvent.mouseEnter(scrubber() as HTMLElement);
    await wait(SCRUB_CLOSE_MS + 150);
    expect(scrubber()).not.toBeNull();

    // 离开拖动条：一小会儿之后收起。
    fireEvent.mouseLeave(scrubber() as HTMLElement);
    expect(scrubber()).not.toBeNull();
    await waitFor(() => expect(scrubber()).toBeNull());
  });

  /*
    上一条的「挪到拖动条上」是同一拍里离开再进入，收起的计时器根本没机会走——把等待改成 0（离开立刻收）它照样绿（CONTROL 09-26 打的那一刀）。
    真手要走一段：计数到条中间隔着胶囊下沿和一道缝，挪过去要 100 来毫秒。这里按 120ms 真等，**不从 `SCRUB_CLOSE_MS` 推**：推出来的数会跟着
    常量一起变小，那一刀又红不了。

    **120ms 走的是虚拟时间，不是真时钟**（10-05）。~~`await wait(120)` 真等~~：满负载时（load 30+）进程要是在 `mouseLeave`（组件起
    250ms 那个收起计时器）和测试起 120ms 那个计时器之间被挂起超过 130ms，250ms 那个先到期，条在「途中」就被收掉——红的是机器忙，不是
    产品（`mouseLeave` 之后同步空转 140ms，50 次红 50 次）。进 live 照旧用真计时器（等的是请求和渲染），从第一下悬停起只假
    `setTimeout` / `clearTimeout`（同 `search.test.tsx`），两边的计时器在同一根虚拟时间上排先后。
  */
  it("从计数挪到拖动条途中（120ms）条一直在；离开两者 120ms 时还在，再过一会儿才收", async () => {
    stub(sixInThreeChapters());
    open();
    await enter(6);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.mouseEnter(count());
      fireEvent.mouseLeave(count());
      act(() => {
        vi.advanceTimersByTime(120);
      });
      expect(scrubber()).not.toBeNull();
      fireEvent.mouseEnter(scrubber() as HTMLElement);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(scrubber()).not.toBeNull();

      fireEvent.mouseLeave(scrubber() as HTMLElement);
      act(() => {
        vi.advanceTimersByTime(120);
      });
      expect(scrubber()).not.toBeNull();
      // 再过一会儿才收：再推一个 `SCRUB_CLOSE_MS`，从离开算起就一定过了它（这一句只问「最后会收」，可以从常量推）。
      act(() => {
        vi.advanceTimersByTime(SCRUB_CLOSE_MS);
      });
      expect(scrubber()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("分三段、段首是每一章的第一条；底下一行说当前这一条在哪一章", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    expect(session().liveProgress?.map((row) => row.itemId)).toEqual(["a", "b", "c", "d", "e", "f"]);
    fireEvent.mouseEnter(count());
    const segments = [...(scrubber() as HTMLElement).querySelectorAll<HTMLElement>("[data-live-scrub-segment]")];
    expect(segments.map((one) => [one.dataset.liveScrubSegment, one.title])).toEqual([
      ["0", "第3章 青绫纸"],
      ["3", "第1章 入司"],
      ["5", "第2章 名册"],
    ]);
    expect(scrubber()?.querySelector("[data-live-scrub-label]")?.textContent).toBe("第3章 青绫纸");
  });

  it("拖到第 k 格：计数、胶囊停着的那一条、主界面那一章都换成第 k 条；拖动期间鼠标离开也不收，松手后才收", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    fireEvent.mouseEnter(count());
    const bar = trackAt(6);

    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: xOf(1) });
    expect(count().textContent).toBe("2/6");
    expect(session().liveTarget?.itemId).toBe("b");

    // 拖着出了计数和拖动条：不收。
    fireEvent.mouseLeave(count());
    fireEvent.mouseLeave(scrubber() as HTMLElement);
    await wait(SCRUB_CLOSE_MS + 150);
    expect(scrubber()).not.toBeNull();

    fireEvent.pointerMove(bar, { pointerId: 1, clientX: xOf(4) });
    expect(count().textContent).toBe("5/6");
    expect(session().liveTarget?.itemId).toBe("e");
    expect(session().liveDeck?.itemId).toBe("e");
    expect(session().chapterId).toBe("c1");
    expect(track()).toHaveAttribute("aria-valuenow", "5");
    expect(scrubber()?.querySelector("[data-live-scrub-thumb]")?.getAttribute("data-live-scrub-thumb")).toBe("4");
    expect(scrubber()?.querySelector("[data-live-scrub-label]")?.textContent).toBe("第1章 入司");

    // 一下拖回头：只看手指在哪。
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: xOf(0) });
    expect(count().textContent).toBe("1/6");
    expect(session().liveTarget?.itemId).toBe("a");
    expect(session().chapterId).toBe("c3");

    fireEvent.pointerMove(bar, { pointerId: 1, clientX: xOf(5) });
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: xOf(5) });
    expect(count().textContent).toBe("6/6");
    expect(session().liveDeck?.itemId).toBe("f");
    expect(session().chapterId).toBe("c2");
    await waitFor(() => expect(scrubber()).toBeNull());

    // 松手以后再划过去，不算拖。
    fireEvent.mouseEnter(count());
    fireEvent.pointerMove(trackAt(6), { pointerId: 1, clientX: xOf(2) });
    expect(count().textContent).toBe("6/6");
  });

  it("画面还没重画就来了好几下 pointermove（快拖时一帧里常有）：落在最后那一下的那一格，不叠过头", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    fireEvent.mouseEnter(count());
    const bar = trackAt(6);
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: xOf(0) });
    const move = (p: number) =>
      bar.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: xOf(p), bubbles: true }));
    // 三下都在同一个 act 里：React 攒着一起画，处理第二、三下时画面上还是 1/6。
    act(() => {
      move(1);
      move(2);
      move(4);
    });
    expect(count().textContent).toBe("5/6");
    expect(session().liveDeck?.itemId).toBe("e");
  });

  it("点条上某一格直接跳过去", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    fireEvent.mouseEnter(count());
    const bar = trackAt(6);
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: xOf(2) });
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: xOf(2) });
    expect(count().textContent).toBe("3/6");
    expect(session().liveDeck?.itemId).toBe("c");
  });

  it("吸附：从前一章拖到离第 1 章章首那一格还差 4px 处松手，落在章首；差 10px 不吸", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    fireEvent.mouseEnter(count());
    const bar = trackAt(6);
    // 第 3 条（第 1 章章首）那一格左边在 100 + 3×50 = 250。
    const edge = TRACK_LEFT + 3 * CELL;
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: xOf(1) });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: edge - 10 });
    expect(count().textContent).toBe("3/6");
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: edge - 4 });
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: edge - 4 });
    expect(count().textContent).toBe("4/6");
    expect(session().liveDeck?.itemId).toBe("d");
  });

  it("阻尼：停在章首之后，往回拖出它那一格 7px 还拽着，拖出 12px 才走", async () => {
    stub(sixInThreeChapters());
    open();
    await enter(6);
    fireEvent.mouseEnter(count());
    const bar = trackAt(6);
    const edge = TRACK_LEFT + 3 * CELL;
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: xOf(3) });
    expect(count().textContent).toBe("4/6");
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: edge - 7 });
    expect(count().textContent).toBe("4/6");
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: edge - 12 });
    expect(count().textContent).toBe("3/6");
  });

  it("拿到焦点后 ←/→ 一条一条走，Home / End 到头尾", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    fireEvent.mouseEnter(count());
    fireEvent.keyDown(track(), { key: "ArrowRight" });
    expect(count().textContent).toBe("2/6");
    fireEvent.keyDown(track(), { key: "End" });
    expect(count().textContent).toBe("6/6");
    fireEvent.keyDown(track(), { key: "ArrowRight" });
    expect(count().textContent).toBe("6/6");
    fireEvent.keyDown(track(), { key: "ArrowLeft" });
    expect(count().textContent).toBe("5/6");
    fireEvent.keyDown(track(), { key: "Home" });
    expect(count().textContent).toBe("1/6");
    expect(session().liveDeck?.itemId).toBe("a");
  });

  it("开着的时候退出 live，再进来不自己弹出来（计数被拿掉那一下浏览器不报「离开」）", async () => {
    stub(sixInThreeChapters());
    open();
    await enter(6);
    fireEvent.mouseEnter(count());
    expect(scrubber()).not.toBeNull();
    fireEvent.click(within(capsule()).getByRole("button", { name: "退出 live mode" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "live mode 导航" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(count().textContent).toBe("1/6"));
    expect(scrubber()).toBeNull();
  });

  /*
    作者 2026-09-26：「现在大纲修改在滚动条中没有被正确聚类为大纲，而是分开的，并且显示的是章节名字」。落在故事计划·大纲那一格的
    （章纲、卷纲）一律是「大纲」那一段，~~章纲按章分、段名是章名，卷纲按卷~~。
  */
  it("连着 3 条不同章的章纲修改 + 1 条卷纲修改：一段，段名、底下那一行都是「大纲」", async () => {
    stub([
      outlineEdit("o1", "s1", 0, "chapter", "c1", "沈砚入司那晚的试炼。"),
      outlineEdit("o2", "s1", 1, "chapter", "c2", "名册第三十七行。"),
      outlineEdit("o3", "s1", 2, "chapter", "c3", "沈砚认出了青绫纸。"),
      outlineEdit("vo", "s1", 3, "volume", "v1", "卷一收在南衙认账。"),
    ]);
    const session = open();
    await enter(4);
    expect(session().liveProgress?.map((row) => row.itemId)).toEqual(["o1", "o2", "o3", "vo"]);
    fireEvent.mouseEnter(count());
    const segments = [...(scrubber() as HTMLElement).querySelectorAll<HTMLElement>("[data-live-scrub-segment]")];
    expect(segments.map((one) => [one.dataset.liveScrubSegment, one.title])).toEqual([["0", "大纲"]]);
    expect(scrubber()?.querySelector("[data-live-scrub-label]")?.textContent).toBe("大纲");
    // 拖到卷纲那一条：还是「大纲」，不写卷名。
    fireEvent.keyDown(track(), { key: "End" });
    expect(count().textContent).toBe("4/4");
    expect(scrubber()?.querySelector("[data-live-scrub-label]")?.textContent).toBe("大纲");
  });

  it("章纲修改夹在两条正文修改中间：三段，章名 / 大纲 / 章名", async () => {
    stub([
      rewrite("a", "s1", 0, "c3", "被潮气浸透一角", "被雨气浸透了半边"),
      outlineEdit("o", "s1", 1, "chapter", "c3", "沈砚认出了青绫纸。"),
      rewrite("b", "s1", 2, "c3", "南市方向有火光", "南边坊里有火光"),
    ]);
    const session = open();
    await enter(3);
    expect(session().liveProgress?.map((row) => row.itemId)).toEqual(["a", "o", "b"]);
    fireEvent.mouseEnter(count());
    const segments = [...(scrubber() as HTMLElement).querySelectorAll<HTMLElement>("[data-live-scrub-segment]")];
    expect(segments.map((one) => [one.dataset.liveScrubSegment, one.title])).toEqual([
      ["0", "第3章 青绫纸"],
      ["1", "大纲"],
      ["2", "第3章 青绫纸"],
    ]);
    fireEvent.keyDown(track(), { key: "ArrowRight" });
    expect(count().textContent).toBe("2/3");
    expect(scrubber()?.querySelector("[data-live-scrub-label]")?.textContent).toBe("大纲");
  });

  it("只有一条：鼠标停在计数上也不出（没得拖）", async () => {
    stub([rewrite("a", "s1", 0, "c3", "被潮气浸透一角", "被雨气浸透了半边")]);
    open();
    await enter(1);
    fireEvent.mouseEnter(count());
    expect(scrubber()).toBeNull();
  });
});

/*
  层级（CONTROL 09-30，`layers.ts`）：浮窗压在常驻的东西上面，但在所有临时弹出的东西下面。~~胶囊底下弹的几样（拖动条、停下那一句、批阅框）
  长在胶囊外面那一层里，弹着东西时整层抬到 `popup`，收了落回去~~——2026-10-05 胶囊并进协作栏那张卡的抬头：

  - **拖动条还是弹出来的**：portal 到 `<body>`、`fixed`、`popup` 那一档，贴在计数正下方、左右夹在视口里——协作栏那几层都 `overflow` 着，
    贴着抬头绝对定位会被裁掉（单子：「拖动条和 `ReviseBox` 要是弹出来，用 `popup`，别被协作栏裁掉」）。
  - 停下那一句、「正在应用」、批阅框**不再弹出来**，在卡里抬头下面那一格展开；卡和抬头都不带层级（批阅框那一样在 `live-deck.test.tsx`）。

  「那一点上到底是谁」在 `e2e/float-layers.spec.ts` 里量。
*/
describe("胶囊条上的拖动条弹在 `popup` 那一档（~~live 卡抬头的~~，作者 10-14 挪到顶上）", () => {
  const tiers = (node: Element) => Object.values(LAYER).filter((token) => node.classList.contains(token));
  /** 给计数一个框（jsdom 不排版）。 */
  const countAt = (left: number, width: number, bottom: number) => {
    count().getBoundingClientRect = () =>
      ({ left, top: bottom - 20, right: left + width, bottom, width, height: 20, x: left, y: bottom - 20 }) as DOMRect;
  };

  it("拖动条 portal 到 `<body>`、`fixed`、`popup`，贴在计数正下方、以计数中线为轴；靠右时夹在视口里；卡和胶囊条不带层级", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    try {
      stub(sixInThreeChapters());
      open();
      await enter(6);
      const card = panel();
      expect(tiers(card)).toEqual([]);
      expect(tiers(capsule())).toEqual([]);

      countAt(1180, 40, 230);
      fireEvent.mouseEnter(count());
      const bar = scrubber() as HTMLElement;
      expect(bar).not.toBeNull();
      expect(bar.parentElement).toBe(document.body);
      expect(card.contains(bar)).toBe(false);
      expect(bar.classList.contains("fixed")).toBe(true);
      expect(tiers(bar)).toEqual([LAYER.popup]);
      // 中线 1200、宽 320：左沿 1040；顶 = 计数下沿 + 4。
      expect(bar.style.left).toBe("1040px");
      expect(bar.style.top).toBe("234px");
      expect(bar.style.width).toBe("320px");
      fireEvent.mouseLeave(count());
      await wait(SCRUB_CLOSE_MS + 150);
      expect(scrubber()).toBeNull();

      // 计数贴着右边（协作栏在右）：条往右伸会出屏，夹回视口里、右边留 8px。
      countAt(1380, 40, 230);
      fireEvent.mouseEnter(count());
      expect((scrubber() as HTMLElement).style.left).toBe(`${1440 - 8 - 320}px`);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    }
  });

  // ~~「停下那一句在卡里、抬头下面，不弹出来、不带层级」~~——作者 2026-10-14 胶囊挪到页面顶上，那一句跟着胶囊走，贴着胶囊条底下浮着。
  it("停下那一句贴着胶囊条底下浮着：portal 到 body、fixed、popup，不在卡里；收起这句话就没了", async () => {
    stub(sixInThreeChapters());
    const session = open();
    await enter(6);
    act(() => session().setLiveBatchNote("一次同意没开始：这几条此刻采纳不了。"));
    const note = document.querySelector<HTMLElement>("[data-live-check-all-note]");
    expect(note).not.toBeNull();
    expect(note!.closest("[data-live-panel]")).toBeNull();
    const below = note!.closest<HTMLElement>("[data-live-below]");
    expect(below).not.toBeNull();
    expect(below!.parentElement).toBe(document.body);
    expect(tiers(below!)).toEqual([LAYER.popup]);
    // jsdom 不加载样式表（`css: false`），量不出算出来的 `position`：断类名。
    expect(below!.classList.contains("fixed")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "收起这句话" }));
    expect(document.querySelector("[data-live-check-all-note]")).toBeNull();
  });
});
