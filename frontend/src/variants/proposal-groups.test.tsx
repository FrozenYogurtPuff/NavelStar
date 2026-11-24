import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { ChangeListPanel } from "../agent/ChangeListPanel";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { inkTint, LINE_TINT, LINE_TINT_HOVER, STATUS_INK, type CardStatus } from "../statusWords";
import { enterLiveThread, getCardJump } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/*
  **模块探针**：把真 `ChangeListPanel` 包成 `vi.fn`，问「回复」里每一张卡是拿什么 props 画的。合起来那一行展开之后
  的卡和没合的那一张，调的必须是同一个组件、同一份 props（作者：「这个toggle展开后是现在的样子」）。
*/
vi.mock("../agent/ChangeListPanel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/ChangeListPanel")>();
  return { ...actual, ChangeListPanel: vi.fn(actual.ChangeListPanel) };
});

/**
 * 「回复」里同一轮同一类的几条合成一行（作者 2026-09-21：「一轮37条感觉可以合并一下，加上一些toggle，比如新
 * 资料卡：A；B；C，然后有一些最基本的内容，比如依据。这个toggle展开后是现在的样子，按照类别来重新arrange
 * 一下呈现方式。」）。
 *
 * **从真挂载点画**：`VariantA` + 真的协作栏（`CollabThread` → `CollabRound`）+ 真的提议卡，只把网络换成桩。
 * ~~整格清单里的 `CategoryRow`~~ 作者一行都看不到（整格清单 09-09 撤了），那里的测试不算证据。
 */

let animated: Element[] = [];
beforeEach(() => {
  animated = [];
  // jsdom 没有 Web Animations：闪那一圈光晕（`flashRing`）记下是闪在谁身上，判「滚到那张卡、闪了一下」。
  Element.prototype.animate = function animate(this: Element) {
    animated.push(this);
    return {} as Animation;
  } as unknown as Element["animate"];
});

afterEach(() => {
  restoreScrollProbe();
  vi.mocked(ChangeListPanel).mockClear();
  delete (Element.prototype as { animate?: unknown }).animate;
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

const base = {
  rationale: "",
  variantIndex: 1,
  editedByAuthor: false,
  status: "pending" as const,
};

/** 一张新资料卡（类名「参考资料新增」）。 */
function material(id: string, setId: string, position: number, title: string, why: string): ChangeItemView {
  return {
    ...base,
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "material.add",
    target: {},
    payload: { materialId: `mat-${id}`, title, body: `${title}的正文`, useWhen: "", afterId: null },
    rationale: why,
    base: {},
    variantGroup: `g-${id}`,
  };
}

/** 一处正文改写（类名「正文修改」；~~没有类名的那 14 类之一~~，这一轮只有它一条，不合）。 */
function prose(id: string, setId: string, position: number): ChangeItemView {
  return {
    ...base,
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: "浆色也对不上" },
    payload: { text: "浆色怎么也仿不出来" },
    rationale: "上一段说纸是旧的",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
  };
}

/** 一张新设定卡（类名「概念新增」，但这一轮只有它一张，不合）。 */
function concept(id: string, setId: string, position: number): ChangeItemView {
  return {
    ...base,
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "card.add",
    target: { kind: "concept", id: `k-${id}` },
    payload: {
      id: `k-${id}`,
      title: "巡夜司主簿",
      type: "人物",
      description: "",
      exists_from: null,
      exists_until: null,
    },
    rationale: "名册要有人管",
    base: {},
    variantGroup: `g-${id}`,
  };
}

const TOOL_OF: Record<string, string> = {
  "material.add": "propose_material",
  "text.replace": "propose_text_change",
  "card.add": "propose_card",
};

/**
 * 存下来的对话：每一轮按给的次序调一次提议工具，返回里带着那一条（后端 `propose_*` 就是这么回的：
 * `{"message": …, "item": {…整条…}}`）。
 */
function storedThread(rounds: readonly (readonly ChangeItemView[])[]) {
  return {
    rounds: rounds.map((items, index) => ({
      id: `stored-round-${index}`,
      userMessage: `第 ${index + 1} 轮：请提几条`,
      assistantText: "提好了。",
      toolCalls: items.map((item) => ({
        name: TOOL_OF[item.kind],
        args: {},
        result: { message: `已记入清单第 ${item.position + 1} 条`, item },
      })),
    })),
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stub(rounds: readonly (readonly ChangeItemView[])[]): Call[] {
  const calls: Call[] = [];
  const items = rounds.flat();
  const sets: ChangeSetView[] = rounds.map((round, index) => ({
    id: round[0].setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const pathOnly = new URL(url, "http://localhost").pathname;
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      /*
        写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。新资料卡是 `POST /materials`，
        不是 PUT——只晚 PUT 的话那一笔「保存中 → 已保存」合成一次，采纳链一直等它开头。
      */
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      if (method === "GET" && pathOnly === "/api/work") return json(work);
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThread(rounds));
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        return json({}, 200);
      }
      if (url.includes("/history")) {
        return json({
          id: `h${calls.length}`,
          createdAt: "2026-09-23T00:00:00Z",
          label: "应用变更前",
          packageTitle: "巡夜录",
          source: "before-apply",
        });
      }
      if (method === "POST" && pathOnly === "/api/change-items/adopt") {
        const [itemId] = (JSON.parse(raw ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        const target = items.find((entry) => entry.id === itemId);
        if (target !== undefined) target.status = "adopted";
        revision += 1;
        return json({
          results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }],
          stoppedAt: null,
          revision,
          historyVersionId: `h${calls.length}`,
        });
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
      if (url.includes("/items")) {
        return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      }
      if (url.includes("/change-sets")) return json(sets);
      revision += 1;
      return json({ revision });
    }),
  );
  return calls;
}

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const groupRows = () => [...sidebar().querySelectorAll<HTMLElement>("[data-proposal-group]")];
const card = (itemId: string) =>
  sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"]`);
/**
 * 右上角那颗 chevron（作者 2026-09-23 晚 P2：「展开按钮改到右上角，点击可以展开」）。~~卡底下一行「展开这 N 条」~~。按记号取：展开之后
 * 卡上也有「展开 / 收起」（看完整的前→后），按名字取会撞。
 */
const toggle = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-collection-toggle]") as HTMLElement;
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;

/** 一轮：三张新资料卡、一处正文改写、一张新设定卡。改写夹在第二、三张资料卡之间。 */
function oneRoundOfFive() {
  return [
    [
      material("m1", "s1", 0, "沈砚手札", "他随身带着，第三章要翻出来"),
      material("m2", "s1", 1, "程录事日记", "名册那条线要有人记下来"),
      prose("t1", "s1", 2),
      material("m3", "s1", 3, "青绫纸样", "北衙内库的纸要有实物可查"),
      concept("k1", "s1", 4),
    ],
  ];
}

describe("「回复」里同一轮同一类的几条合成一行", () => {
  it("三张新资料卡 + 两条别的：折着时是一张合成卡——抬头「参考资料新增」+ 圈 3、一条一行带分隔线和状态、状态句、背后叠两层；另外两条照旧单独在原位", async () => {
    stub(oneRoundOfFive());
    open();

    await waitFor(() => expect(groupRows()).toHaveLength(1));
    const row = groupRows()[0];
    await waitFor(() => expect(row.querySelector("[data-proposal-group-summary]")).not.toBeNull());
    /*
      抬头只有类名和那个圈（作者 2026-09-23 晚：「标题取消显示任何item标题，直接就是参考资料新增，右侧一个圈6」）。~~「参考资料新增：沈砚手札；
      程录事日记；青绫纸样」~~。
    */
    const head = row.querySelector<HTMLElement>("[data-collection-head]") as HTMLElement;
    expect([...head.children].map((one) => one.textContent)).toEqual(["参考资料新增", "3"]);
    expect(head.querySelector("[data-collection-count]")).toHaveClass("rounded-full");
    // 一条一行「标题 — 理由」；条与条之间一道细线（作者：「每一条可以有个小的分割，能看出来是好几条」）。
    const lines = [...row.querySelectorAll("[data-proposal-group-line]")].map((line) => line.textContent);
    expect(lines).toEqual([
      "沈砚手札 — 他随身带着，第三章要翻出来",
      "程录事日记 — 名册那条线要有人记下来",
      "青绫纸样 — 北衙内库的纸要有实物可查",
    ]);
    expect(row.querySelector("[data-collection-lines]")).toHaveClass("divide-y");
    expect([...row.querySelectorAll("[data-line-status]")].map((one) => one.textContent)).toEqual([
      "待处理",
      "待处理",
      "待处理",
    ]);
    expect(row.querySelector("[data-proposal-group-status]")?.textContent).toBe("3 条待处理");
    // 背后两层卡边（stack），展开那颗在卡的右上角、名字说展开几条；~~「展开这 3 条」那一行~~不在了。
    expect(row.querySelectorAll("[data-collection-stack]")).toHaveLength(2);
    expect(toggle(row)).toHaveAccessibleName("展开这 3 条");
    expect(toggle(row)).toHaveClass("absolute", "right-2", "top-2");
    expect(toggle(row).closest("[data-collection-card]")).not.toBeNull();
    expect(within(row).queryByText(/^展开这 \d+ 条$/)).toBeNull();
    // 折着：三张资料卡一张都不在屏幕上。
    expect(card("m1")).toBeNull();
    expect(card("m2")).toBeNull();
    expect(card("m3")).toBeNull();
    // 另外两条照旧单独画着。
    await waitFor(() => expect(card("t1")).not.toBeNull());
    expect(card("k1")).not.toBeNull();
    // 次序：那一行挂在第一张资料卡的位置上（在改写之前），没合的照旧在原位。
    const order = [
      ...sidebar().querySelectorAll<HTMLElement>("[data-proposal-group], [data-proposed-item-id]"),
    ].map((one) => one.dataset.proposedItemId ?? `row:${one.dataset.proposalGroup}`);
    expect(order).toEqual(["row:参考资料新增", "t1", "k1"]);
  });

  /*
    作者 2026-09-24：「合并状态的时候右上角可加一些堆叠效果和阴影，提示这是很多张卡片的堆叠」。~~往下错开、从卡片底边露出两层~~。
    jsdom 不排版，问的是那一组类：两层都往右上错开（`-right-*` `-top-*`，一层比一层远），不往下（没有 `-bottom-*`）；不挡点击；排在
    主卡前面（主卡后画、压在上面，chevron 在主卡里）。真浏览器里量位置、量点不点得到、量 260px 下有没有横向滚动：
    `e2e/collection-stack.spec.ts`。
  */
  it("折着时叠影从右上角露出来、带阴影，chevron 在最上面点得到；展开之后是一张普通外框，没有叠影也没有阴影", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    const row = () => groupRows()[0];
    await waitFor(() => expect(row().querySelector("[data-proposal-group-summary]")).not.toBeNull());

    const layers = [...row().querySelectorAll<HTMLElement>("[data-collection-stack]")];
    expect(layers.map((layer) => layer.dataset.collectionStack)).toEqual(["back", "front"]);
    // 往右上错开，后面那层更远。
    expect(layers[0]).toHaveClass("-right-2", "-top-2");
    expect(layers[1]).toHaveClass("-right-1", "-top-1");
    for (const layer of layers) {
      expect([...layer.classList].some((name) => name.startsWith("-bottom-"))).toBe(false);
      expect(layer).toHaveClass("pointer-events-none");
      expect(layer).toHaveAttribute("aria-hidden", "true");
      expect([...layer.classList].some((name) => name.startsWith("shadow-"))).toBe(true);
    }
    // 后面那层更浅：底色退一档（#f5f1ea 比前面那层的 #f1ece4 浅）。
    expect(layers[0]).toHaveClass("bg-(color:--c-f5f1ea)");
    expect(layers[1]).toHaveClass("bg-(color:--c-f1ece4)");
    // 主卡排在两层后面（后画、压在上面），自己带阴影；错开的那 8px 在这一格里面让出来。
    const main = row().querySelector<HTMLElement>("[data-collection-card]") as HTMLElement;
    for (const layer of layers) {
      expect(layer.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect([...main.classList].some((name) => name.startsWith("shadow-"))).toBe(true);
    expect(main.parentElement?.parentElement).toHaveClass("pr-2", "pt-2");
    // chevron 在主卡里，点得到。
    expect(main).toContainElement(toggle(row()));
    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m1")).not.toBeNull());

    // 展开：没有叠影、主卡不带阴影、不再让那 8px。
    expect(row().querySelectorAll("[data-collection-stack]")).toHaveLength(0);
    const flat = row().querySelector<HTMLElement>("[data-collection-card]") as HTMLElement;
    expect([...flat.classList].some((name) => name.startsWith("shadow-"))).toBe(false);
    expect(flat.parentElement?.parentElement).not.toHaveClass("pr-2");
  });

  /*
    作者 2026-09-24：「参考资料新增目前视觉上和下方展开物分不清界限，无法看出是一体的，可以改为全宽。并且在展开时，上方综述卡片只显示卡片
    表头，不显示现在的归纳条目和X条已采纳·X条已拒绝。」宽度那一半（表头贴满外框内宽）jsdom 量不出，在 `e2e/collection-stack.spec.ts`。
  */
  it("展开之后是一个整体：表头只剩类名、圈数、收起；汇总行和状态句不在 DOM 里；展开的卡都在同一个外框里", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    const row = () => groupRows()[0];
    // 折着：汇总行和状态句都在（改成「折着也不画」这里红）。
    await waitFor(() => expect(row().querySelectorAll("[data-proposal-group-line]")).toHaveLength(3));
    expect(row().querySelector("[data-proposal-group-status]")?.textContent).toBe("3 条待处理");

    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m3")).not.toBeNull());
    // 表头还在：类名、圈数、收起那颗。
    expect(row().querySelector("[data-collection-name]")?.textContent).toBe("参考资料新增");
    expect(row().querySelector("[data-collection-count]")?.textContent).toBe("3");
    expect(toggle(row())).toHaveAccessibleName("收起");
    // 汇总和状态句不画。
    expect(row().querySelectorAll("[data-proposal-group-line]")).toHaveLength(0);
    expect(row().querySelector("[data-collection-lines]")).toBeNull();
    expect(row().querySelector("[data-proposal-group-status]")).toBeNull();
    // 展开的三张卡都在合成卡那一个外框里，表头是这个外框顶上那一条（外框的第一个孩子里，排在卡前面）。
    const frame = row().querySelector<HTMLElement>("[data-collection-frame]") as HTMLElement;
    for (const itemId of ["m1", "m2", "m3"]) expect(frame).toContainElement(card(itemId));
    const header = row().querySelector<HTMLElement>("[data-collection-card]") as HTMLElement;
    expect(frame).toContainElement(header);
    expect(frame.firstElementChild).toContainElement(header);
    expect(header.compareDocumentPosition(card("m1") as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 收起来：汇总和状态句回来。
    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m1")).toBeNull());
    expect(row().querySelectorAll("[data-proposal-group-line]")).toHaveLength(3);
    expect(row().querySelector("[data-proposal-group-status]")?.textContent).toBe("3 条待处理");
  });

  it("展开之后是今天那几张卡：同一个组件、同一份 props，和没合的那一张一个样", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    await waitFor(() => expect(card("t1")).not.toBeNull());

    fireEvent.click(toggle(groupRows()[0]));
    await waitFor(() => expect(card("m3")).not.toBeNull());
    // 展开之后按 AI 提的次序。
    const inside = [...groupRows()[0].querySelectorAll<HTMLElement>("[data-proposed-item-id]")].map(
      (one) => one.dataset.proposedItemId,
    );
    expect(inside).toEqual(["m1", "m2", "m3"]);

    const propsFor = (itemId: string) => {
      const found = vi
        .mocked(ChangeListPanel)
        .mock.calls.map(([props]) => props)
        .filter((props) => props.onlyItemId === itemId);
      if (found.length === 0) throw new Error(`没有一张卡是拿 ${itemId} 画的`);
      return found[found.length - 1];
    };
    const shape = (props: ReturnType<typeof propsFor>) =>
      Object.fromEntries(
        Object.entries(props)
          .filter(([key]) => key !== "onlyItemId")
          .map(([key, value]) => [key, typeof value === "function" ? "fn" : value]),
      );
    // 合起来那一行里的卡和没合的那一张（`t1`），拿的是同一个组件、同一份 props（除了是哪一条）。
    for (const itemId of ["m1", "m2", "m3"]) {
      const inRow = shape(propsFor(itemId));
      const alone = shape(propsFor("t1"));
      expect(Object.keys(inRow).sort()).toEqual(Object.keys(alone).sort());
      expect(inRow["threadId"]).toBe(alone["threadId"]);
      expect(inRow["summaryOf"]).toBeUndefined();
      expect(inRow["deckOnly"]).toBeUndefined();
    }
  });

  it("展开之后那张卡和它单独摆着时逐字相同", async () => {
    // ① 单独摆着：这一轮新资料卡只有 `m2` 一张（一类一条不合）。
    stub([[material("m2", "s1", 0, "程录事日记", "名册那条线要有人记下来"), prose("t1", "s1", 1)]]);
    open();
    await waitFor(() => expect(card("m2")?.textContent ?? "").toContain("程录事日记"));
    const alone = card("m2")?.outerHTML;
    expect(groupRows()).toHaveLength(0);
    document.body.innerHTML = "";

    // ② 合进一行里，展开。
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    fireEvent.click(toggle(groupRows()[0]));
    await waitFor(() => expect(card("m2")?.textContent ?? "").toContain("程录事日记"));
    expect(card("m2")?.outerHTML).toBe(alone);
  });

  it("一类只有一条：不合", async () => {
    stub([[material("m1", "s1", 0, "沈砚手札", "他随身带着"), prose("t1", "s1", 1), concept("k1", "s1", 2)]]);
    open();
    await waitFor(() => expect(card("m1")).not.toBeNull());
    await waitFor(() => expect(card("k1")).not.toBeNull());
    expect(groupRows()).toHaveLength(0);
  });

  it("跨轮不合：两轮各一张新资料卡，各自单独", async () => {
    stub([
      [material("m1", "s1", 0, "沈砚手札", "他随身带着")],
      [material("m2", "s2", 0, "程录事日记", "名册那条线")],
    ]);
    open();
    await waitFor(() => expect(card("m1")).not.toBeNull());
    await waitFor(() => expect(card("m2")).not.toBeNull());
    expect(groupRows()).toHaveLength(0);
  });

  it("状态句跟着作者在卡上做的决定变：展开里应用一张 → 「2 条待处理 · 1 条已采纳」", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    const row = () => groupRows()[0];
    await waitFor(() => expect(row().querySelector("[data-proposal-group-status]")?.textContent).toBe("3 条待处理"));
    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m1")).not.toBeNull());
    fireEvent.click(within(card("m1") as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(card("m1")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    // 展开着只画表头、不画状态句（作者 2026-09-24：「在展开时，上方综述卡片只显示卡片表头」），收起来再看那一句。
    expect(row().querySelector("[data-proposal-group-status]")).toBeNull();
    fireEvent.click(toggle(row()));
    await waitFor(() =>
      expect(row().querySelector("[data-proposal-group-status]")?.textContent).toBe("2 条待处理 · 1 条已采纳"),
    );
  });

  it("live 预览落在合起来的第 2 张：那一行自己展开、那张卡亮着，胶囊上三颗批阅按钮在", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    await waitFor(() => expect(card("t1")).not.toBeNull());
    expect(card("m2")).toBeNull();

    /*
      点改写那一张进预览：它是**第 4 / 5 处**——队列照协作栏里卡片从上往下的先后排（作者 2026-09-27：「live mode队列为什么不按照输出
      的顺序显示？」），三张资料卡合成一行挂在第一张的位置上，改写排在那一行后面。~~第 3 / 5 处~~ 是照 `position` 数的。往回两处
      就是第二张资料卡（往回一处是第三张）。
    */
    fireEvent.click(getCardJump(card("t1") as HTMLElement, "第3章 青绫纸"));
    await waitFor(() => expect(position()).toBe("4/5"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("3/5"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("2/5"));

    // 那一行自己展开了，第二张资料卡画出来、而且是亮着的那一张；展开之后不再叠。
    await waitFor(() => expect(card("m2")).not.toBeNull());
    expect(toggle(groupRows()[0])).toHaveAttribute("aria-expanded", "true");
    expect(toggle(groupRows()[0])).toHaveAccessibleName("收起");
    expect(groupRows()[0].querySelectorAll("[data-collection-stack]")).toHaveLength(0);
    expect(within(card("m2") as HTMLElement).getByRole("button", { pressed: true })).toBeInTheDocument();
    const deck = within(capsule()).getByRole("group", { name: "批阅" });
    expect(within(deck).getByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(within(deck).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(within(deck).getByRole("button", { name: "继续抽卡" })).toBeInTheDocument();
  });

  it("在主界面点 diff 回侧栏：那张卡折在一行里 → 那一行展开、滚到那张卡、闪一下", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    await waitFor(() => expect(card("t1")).not.toBeNull());
    // 改写是第 4 / 5 处（卡片先后：资料卡那一行、改写、设定卡，见上一条）；往回两处是第二张资料卡。
    fireEvent.click(getCardJump(card("t1") as HTMLElement, "第3章 青绫纸"));
    await waitFor(() => expect(position()).toBe("4/5"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("3/5"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("2/5"));
    await waitFor(() => expect(card("m2")).not.toBeNull());

    // 作者自己把那一行收起来；光标还停在第二张资料卡上。
    fireEvent.click(toggle(groupRows()[0]));
    await waitFor(() => expect(card("m2")).toBeNull());
    animated = [];

    // 主界面上那一处绿影就是这一条：点它回侧栏。
    const hits = screen.getAllByRole("button", { name: "在协作栏里看提议" });
    await act(async () => {
      fireEvent.click(hits[0]);
    });
    await waitFor(() => expect(card("m2")).not.toBeNull());
    expect(toggle(groupRows()[0])).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(animated).toContain(card("m2")));
  });

  /*
    作者 2026-09-23 晚：「点击汇总卡片中的某个item也能展开并跳转到该item所在的卡片位置」「点击已采纳/已放弃的……可以跳转到该卡片，但是
    不再进入live mode」。走的是反向定位那一条路（`revealProposedItem` → `PROPOSAL_GROUP_REVEAL`），不另写。
  */
  it("点合成卡上的一行：这一叠展开、滚到那张卡、闪一下；已处理的那一行只跳、不进 live", async () => {
    stub(oneRoundOfFive());
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    const row = () => groupRows()[0];
    const line = (itemId: string) =>
      row().querySelector<HTMLElement>(`[data-collection-line="${itemId}"]`) as HTMLElement;
    await waitFor(() => expect(line("m1")).not.toBeNull());

    // 先在卡上应用第一张，再收起来：那一行是已采纳的（展开着只画表头、没有那几行，收起来才看得到）。
    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m1")).not.toBeNull());
    fireEvent.click(within(card("m1") as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(card("m1")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m1")).toBeNull());
    await waitFor(() => expect(line("m1").querySelector("[data-line-status]")?.textContent).toBe("已采纳"));
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
    animated = [];

    await act(async () => {
      fireEvent.click(line("m1"));
    });
    await waitFor(() => expect(card("m1")).not.toBeNull());
    expect(toggle(row())).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(animated).toContain(card("m1")));
    // 只跳：没有进入预览（胶囊不出现、正文不锁）。
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
    expect(screen.queryByLabelText("正文预览")).toBeNull();

    // 待处理的那一行同样只跳到卡上，进预览是卡头 ↗ 那一下的事（~~点卡身那一下~~，作者 10-28）。展开着没有那几行（只留表头），先收起来再点。
    // 先让「下一帧再定位一次」那一下过去（`CollabDock` 的 `revealItem`）：它要是落在收起之后，会找不到卡、把这一行又展开。
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
    fireEvent.click(toggle(row()));
    await waitFor(() => expect(card("m3")).toBeNull());
    animated = [];
    await act(async () => {
      fireEvent.click(line("m3"));
    });
    await waitFor(() => expect(animated).toContain(card("m3")));
    expect(screen.queryByRole("group", { name: "审阅提议导航" })).toBeNull();
  });
});

/**
 * 合成卡里一条一行的淡底（作者 2026-09-28：「侧栏协作界面的卡片，收缩为合并堆叠卡片的时候，proposal item也要变背景色，以更好让用户观察。
 * 颜色和现在墨点颜色一致，但是加一定透明度，淡色的背景即可」）。
 *
 * 判的是**和墨点同一个来源**：每一行的底色 = 它那颗墨点的色值加 `LINE_TINT` 的透明度，墨点和底色读出来是同一个 RGB；四档四个底色，
 * 一律同一个底色就红。展开之后摆的是真卡片，这层底不上。
 */
describe("合成卡里一条一行按墨点色上淡底", () => {
  /** 一处正文改写，指定锚点和状态。锚点在正文里找不到的那一条卡上是「失败」。 */
  function rewrite(id: string, position: number, anchor: string, status: ChangeItemView["status"]): ChangeItemView {
    return { ...prose(id, "s1", position), target: { chapter_id: "c3", anchor }, rationale: `第 ${position + 1} 处`, status };
  }
  const rgb = (hex: string) =>
    `rgb(${[1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
  const channels = (color: string) => (color.match(/\d+/g) ?? []).slice(0, 3).join(",");

  it("待处理 / 已采纳 / 已拒绝 / 失败各一行：每行底色是它自己墨点色加透明度，四行各不相同；展开之后单张卡上没有这层底", async () => {
    stub([
      [
        rewrite("t-p", 0, "浆色也对不上", "pending"),
        rewrite("t-a", 1, "南市方向有火光", "adopted"),
        rewrite("t-r", 2, "被潮气浸透一角", "rejected"),
        rewrite("t-f", 3, "这一句正文里没有", "pending"),
      ],
    ]);
    open();
    await waitFor(() => expect(groupRows()).toHaveLength(1));
    const row = groupRows()[0];
    await waitFor(() =>
      expect([...row.querySelectorAll<HTMLElement>("[data-line-status]")].map((one) => one.dataset.lineStatus)).toEqual([
        "pending",
        "adopted",
        "rejected",
        "failed",
      ]),
    );

    const tints = [...row.querySelectorAll<HTMLElement>("[data-collection-line]")].map((line) => {
      const status = line.querySelector<HTMLElement>("[data-line-status]")?.dataset.lineStatus as CardStatus;
      const dot = line.querySelector<HTMLElement>("[data-status-ink]") as HTMLElement;
      // 墨点就是那一档的色值；底色是同一个色值加透明度，悬停再深一档。
      expect(dot.style.backgroundColor).toBe(rgb(STATUS_INK[status]));
      expect(line.style.getPropertyValue("--line-tint")).toBe(inkTint(status, LINE_TINT));
      expect(line.style.getPropertyValue("--line-tint-hover")).toBe(inkTint(status, LINE_TINT_HOVER));
      expect(channels(line.style.getPropertyValue("--line-tint"))).toBe(channels(dot.style.backgroundColor));
      expect(line).toHaveClass("bg-[var(--line-tint)]");
      return line.style.getPropertyValue("--line-tint");
    });
    expect(new Set(tints).size).toBe(4);

    // 展开：摆的是真卡片，这层底不上（整片里一个带 `--line-tint` 的都没有）。
    fireEvent.click(toggle(row));
    await waitFor(() => expect(card("t-p")).not.toBeNull());
    expect(row.querySelector("[data-collection-line]")).toBeNull();
    expect([...row.querySelectorAll<HTMLElement>("[style]")].filter((one) => one.style.getPropertyValue("--line-tint") !== "")).toEqual([]);
  });
});
