import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { RESPONSE_SHAPE, textBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 审批按钮的加载态和批量的进度（作者 2026-09-28：「点击审批按钮应用时，应该有加载动画，尤其是前述全部应用按钮，应该在loading动画
 * （如胶囊下方出现一个正在应用的转圈icon）时显示进度」「点击前述全部应用按钮，等待全部条目加载完成后，没有自动跳转到需要审批的下一条」）。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-check-all.test.tsx`），**多一个闸**：「应用」
 * 那一趟 `POST /change-items/adopt`（✕ 是「记下状态」那一趟 PATCH）可以扣住，测试一条一条放行——按下去到落定之间是什么样、批量走到第几条是
 * 什么样，逐步断言。~~扣的是「记下状态」那一趟 PATCH~~：正文两类的采纳搬到了后端（第 4 批，单子 order-adopt-b4），判、写、记在后端一趟做完，
 * 前端逐条调一次 adopt，扣的就是它。
 */

afterEach(restoreScrollProbe);

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 八轮八条，互不重叠：队列里第 1–8 处就是 a–h（正文里的先后）。 */
function eight(): ChangeItemView[] {
  return [
    rewrite("a", "s1", "雨落到第三更才停", "雨下到三更才歇"),
    rewrite("b", "s2", "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("c", "s3", "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("d", "s4", "值夜的伍长把灯笼又举高了一寸", "值夜的伍长把灯笼举高了"),
    rewrite("e", "s5", "南市方向有火光", "南边坊里有火光"),
    rewrite("f", "s6", "先报火班，再报我", "先报火班，后报我"),
    rewrite("g", "s7", "远处隐约的铜铃声", "远处隐隐的铜铃"),
    rewrite("h", "s8", "巡夜司不查文官私信", "巡夜司向来不查文官的私信"),
  ];
}

const setsOf = (items: readonly ChangeItemView[]): ChangeSetView[] =>
  items.map((item, index) => ({
    id: item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

type Call = { url: string; method: string; body: Record<string, unknown> | null };

/**
 * 后端桩，外加一个闸：`gate.hold` 为真时，「应用」那一趟 `POST /change-items/adopt`、「放弃」那一趟 PATCH（`/change-items/{id}/status`）
 * 扣住不回，`gate.release()` 放行最早扣住的那一趟。`gate.waiting()` 是此刻扣着几趟。~~扣的只是「记下状态」那一趟 PATCH~~：采纳那一路
 * 搬到了后端（第 4 批，单子 order-adopt-b4），不再发 PATCH。
 */
function stub(items: ChangeItemView[]) {
  const calls: Call[] = [];
  const sets = setsOf(items);
  const held: (() => void)[] = [];
  const gate = {
    hold: false,
    waiting: () => held.length,
    release: () => held.shift()?.(),
  };
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 「应用」那一趟（后端一趟判、写、记，第 4 批）先过闸再交给替身：扣着的时候后端一个字没写。
      if (gate.hold && method === "POST" && url.includes("/change-items/adopt")) {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      if (gate.hold && method === "PATCH" && url.includes("/change-items/") && url.endsWith("/status")) {
        await new Promise<void>((resolve) => held.push(resolve));
      }
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      // 空体那一趟是探测模型配没配：回 400 = 配了。
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/history")) {
        return json({ id: `h${calls.length}`, createdAt: "2026-09-28T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
    }),
  );
  return { calls, gate };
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
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const capsuleDeck = () => within(capsule()).getByRole("group", { name: "批阅" });
const panelDeck = () => within(screen.getByRole("group", { name: "审阅提议导航" })).getByRole("group", { name: /^批阅/ });
/** 胶囊下面「正在应用」那一行的字（转圈 / 减少动态效果时那个「…」不算）；没有那一行是 `null`。 */
const applying = () =>
  document.querySelector("[data-live-applying]") === null
    ? null
    : (document.querySelector("[data-live-applying-text]")?.textContent?.replace(/\s+/g, " ").trim() ?? "");
const note = () => document.querySelector("[data-live-check-all-note]")?.querySelector("p")?.textContent ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

/** 放行一趟扣住的「记下状态」（先等它真的扣上了）。 */
async function releaseOne(gate: { waiting: () => number; release: () => void }) {
  await waitFor(() => expect(gate.waiting()).toBeGreaterThan(0));
  act(() => gate.release());
}

/** 一组批阅按钮：哪几颗带 `aria-busy`、哪几颗按不下去。 */
function deckState(group: HTMLElement) {
  const buttons = within(group).getAllByRole("button");
  return {
    busy: buttons.filter((one) => one.getAttribute("aria-busy") === "true").map((one) => one.getAttribute("aria-label")),
    enabled: buttons.filter((one) => !(one as HTMLButtonElement).disabled).map((one) => one.getAttribute("aria-label")),
  };
}

describe("审批按钮的加载态", () => {
  it("胶囊上 ✓ 按下去到落定之间：它转圈（aria-busy）、胶囊和面板上的批阅按钮都按不下去；落定之后跳到下一条，加载态没了", async () => {
    const items = eight().slice(0, 3);
    const { gate } = stub(items);
    open();
    await enter(3);
    gate.hold = true;
    fireEvent.click(within(capsuleDeck()).getByRole("button", { name: "应用" }));

    await waitFor(() => expect(gate.waiting()).toBe(1));
    expect(deckState(capsuleDeck())).toEqual({ busy: ["应用"], enabled: [] });
    /*
      按下去、后端那一趟还没回来：胶囊不许跟着闪成失败的淡灰（读屏那一段也不说「失败」）。~~正文已经写进去、状态还没记上，这一拍它对着新正文判
      「找不到」~~：正文两类的采纳搬到了后端（第 4 批，单子 order-adopt-b4），写和记在后端一趟做完，扣着的是那一趟 adopt。
    */
    expect(capsule().getAttribute("data-live-tone")).toBe("plain");
    expect(capsule().querySelector("[data-live-status]")?.textContent ?? null).not.toBe("失败");
    // 面板上那一颗是同一份入口：一样转、一样按不下去。
    expect(deckState(panelDeck()).busy).toEqual(["应用"]);
    expect(deckState(panelDeck()).enabled).not.toContain("应用");
    expect(deckState(panelDeck()).enabled).not.toContain("放弃");
    expect(capsule().querySelector("[data-spinner]")).not.toBeNull();

    gate.hold = false;
    act(() => gate.release());
    await waitFor(() => expect(position()).toBe("2/3"));
    await waitFor(() => expect(deckState(capsuleDeck()).busy).toEqual([]));
    expect(capsule().querySelector("[data-spinner]")).toBeNull();
    expect(statusOf(items)).toEqual(["a:adopted", "b:pending", "c:pending"]);
  });

  it("胶囊上 ✕（理由框提交之后）到落定之间：「放弃」转圈、别的按不下去；落定之后跳到下一条", async () => {
    const items = eight().slice(0, 3);
    const { gate } = stub(items);
    open();
    await enter(3);
    gate.hold = true;
    fireEvent.click(within(capsuleDeck()).getByRole("button", { name: "放弃" }));
    // 点一下就放弃（作者 2026-10-11）。~~胶囊底下开理由框，框里那颗「放弃」才是确认~~。
    if (document.querySelector("[data-live-deck-dialog]") !== null) throw new Error("胶囊上 ✕ 开出了框：放弃应该点一下就生效");

    await waitFor(() => expect(gate.waiting()).toBe(1));
    await waitFor(() => expect(deckState(capsuleDeck()).busy).toEqual(["放弃"]));
    expect(deckState(capsuleDeck()).enabled).toEqual([]);

    gate.hold = false;
    act(() => gate.release());
    await waitFor(() => expect(position()).toBe("2/3"));
    expect(statusOf(items)[0]).toBe("a:rejected");
  });

  it("面板上 ✓ 按下去：面板那一颗转圈，胶囊上同一条的 ✓ 也转圈；两边别的批阅按钮都按不下去", async () => {
    const items = eight().slice(0, 3);
    const { gate } = stub(items);
    open();
    await enter(3);
    gate.hold = true;
    fireEvent.click(within(panelDeck()).getByRole("button", { name: "应用" }));

    await waitFor(() => expect(gate.waiting()).toBe(1));
    expect(capsule().getAttribute("data-live-tone")).toBe("plain");
    expect(deckState(panelDeck()).busy).toEqual(["应用"]);
    expect(deckState(panelDeck()).enabled).not.toContain("应用");
    expect(deckState(panelDeck()).enabled).not.toContain("放弃");
    expect(deckState(capsuleDeck())).toEqual({ busy: ["应用"], enabled: [] });

    gate.hold = false;
    act(() => gate.release());
    await waitFor(() => expect(position()).toBe("2/3"));
    await waitFor(() => expect(deckState(panelDeck()).busy).toEqual([]));
    expect(document.querySelector("[data-spinner]")).toBeNull();
  });
});

describe("✓✓ / 批量的进度", () => {
  it("✓✓ 走 7 条：胶囊下面「正在应用 k / 7」一条一条往上走；全部写成之后那一行没了、不留话，跳到当前之后第一条待处理的预览", async () => {
    const items = eight();
    const { gate } = stub(items);
    const session = open();
    await enter(8);
    for (const to of ["2/8", "3/8", "4/8", "5/8", "6/8", "7/8"]) await step(to);
    gate.hold = true;
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "连同前面的一起同意" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "连同前面的一起同意" }));

    await waitFor(() => expect(applying()).toBe("正在应用 0 / 7"));
    expect(document.querySelector("[data-live-applying]")?.getAttribute("role")).toBe("status");
    expect(document.querySelector("[data-live-applying] [data-spinner]")).not.toBeNull();
    for (const done of [1, 2, 3]) {
      await releaseOne(gate);
      await waitFor(() => expect(applying()).toBe(`正在应用 ${done} / 7`));
    }
    // 走到第 3 条：「正在应用 3 / 7」，前三条记成已采纳，后面的还没动；光标没被拽走。
    expect(applying()).toBe("正在应用 3 / 7");
    // 走着的时候胶囊和面板上的批阅按钮一颗都按不下去（光标这一条的入口是另一张卡登记的，它自己不知道那边在跑）。
    expect(deckState(capsuleDeck()).enabled).toEqual([]);
    expect(deckState(panelDeck()).enabled).not.toContain("应用");
    expect(deckState(panelDeck()).enabled).not.toContain("放弃");
    // ~~「在此基础上修改」~~：作者 10-11 改名「继续抽卡」，旧名字在这里恒真。
    expect(deckState(panelDeck()).enabled).not.toContain("继续抽卡");
    expect(statusOf(items).slice(0, 4)).toEqual(["a:adopted", "b:adopted", "c:adopted", "d:pending"]);
    expect(position()).toBe("7/8");
    for (const done of [4, 5, 6]) {
      await releaseOne(gate);
      await waitFor(() => expect(applying()).toBe(`正在应用 ${done} / 7`));
    }
    await releaseOne(gate);
    gate.hold = false;
    await waitFor(() => expect(statusOf(items).slice(0, 7).every((one) => one.endsWith(":adopted"))).toBe(true));
    // 全部写成：那一行没了、不留话；跳到当前（第 7 处）之后第一条待处理的——第 8 处的预览。
    await waitFor(() => expect(position()).toBe("8/8"));
    expect(applying()).toBeNull();
    expect(note()).toBeNull();
    expect(session().liveTarget?.itemId).toBe("h");
    expect(session().liveFormalPlace).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("面板多选 3 条批量采纳：胶囊下面同样「正在应用 k / 3」；写完那一行没了，光标那一条没选上、还待处理，不动", async () => {
    const items = eight().slice(0, 5);
    const { gate } = stub(items);
    open();
    await enter(5);
    fireEvent.click(within(panel()).getByRole("button", { name: "多选" }));
    for (const place of [2, 3, 4]) fireEvent.click(within(panel()).getByRole("checkbox", { name: `选中第 ${place} 处` }));
    gate.hold = true;
    fireEvent.click(within(panelDeck()).getByRole("button", { name: "应用选中的 3 条" }));

    await waitFor(() => expect(applying()).toBe("正在应用 0 / 3"));
    /*
      走着的时候批阅那一组一颗都按不下去。~~认胶囊上那一组（「批阅这一条」，光标那一条的）~~——2026-10-05 胶囊并进卡的抬头，全卡只剩
      一组：多选开着时它就是「批阅选中的几条」那一组，光标那一条的那几颗这时不摆。认抬头上那一组，不管它此刻是哪一种。
    */
    expect(panelDeck()).toBe(within(capsule()).getByRole("group", { name: /^批阅/ }));
    expect(deckState(panelDeck()).enabled).toEqual([]);
    for (const done of [1, 2]) {
      await releaseOne(gate);
      await waitFor(() => expect(applying()).toBe(`正在应用 ${done} / 3`));
    }
    await releaseOne(gate);
    gate.hold = false;
    await waitFor(() => expect(statusOf(items)).toEqual(["a:pending", "b:adopted", "c:adopted", "d:adopted", "e:pending"]));
    await waitFor(() => expect(applying()).toBeNull());
    expect(note()).toBeNull();
    expect(position()).toBe("1/5");
  });

  it("中途停下：「正在应用」那一行换成停下那一句，光标落在停下的那一条上", async () => {
    // `x` 要改的「浸透一角」就在 `b` 要换掉的那一截里：`b` 一写，`x` 就找不到了。
    const items = [
      rewrite("a", "s1", "雨落到第三更才停", "雨下到三更才歇"),
      rewrite("b", "s2", "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s3", "浸透一角", "浸透了一角"),
      rewrite("d", "s4", "南市方向有火光", "南边坊里有火光"),
    ];
    const { gate } = stub(items);
    open();
    await enter(4);
    for (const to of ["2/4", "3/4", "4/4"]) await step(to);
    gate.hold = true;
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "连同前面的一起同意" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "连同前面的一起同意" }));
    await waitFor(() => expect(applying()).toBe("正在应用 0 / 4"));
    await releaseOne(gate);
    await waitFor(() => expect(applying()).toBe("正在应用 1 / 4"));
    gate.hold = false;
    // `b` 那一趟在放行 `a` 之前就可能已经扣上了（关闸只管之后来的）；扣着就放。`x` 那一趟后端判找不到，一字不写。
    await waitFor(() => expect(gate.waiting() > 0 || statusOf(items)[1] === "b:adopted").toBe(true));
    act(() => gate.release());

    // 停下的理由是后端那一句（第 4 批，单子 order-adopt-b4）：~~「目标已经找不到」~~ 是前端老路的说法。
    await waitFor(() =>
      expect(note()).toBe(
        `一次同意停在第 3 / 4 条（第 3 处）：${RESPONSE_SHAPE.sentences.textReplaceGone}。后面 1 条没有写。已经写进作品的 2 条不回滚。`,
      ),
    );
    expect(applying()).toBeNull();
    await waitFor(() => expect(position()).toBe("3/4"));
  });
});
