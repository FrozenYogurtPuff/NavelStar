import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { CardFaces, CardPeek } from "../agent/proposalFaces";
import { work as fixtureWork } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import type { Work } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/*
  **模块探针**：把真 `CardFaces` 包成 `vi.fn`，问待处理和已处理两种卡的「前→后」是不是同一个画法画的
  （CONTROL 2026-09-23：「走待处理那一支的同一批渲染函数，加一个『已处理』的开关，不另写一份」）。
*/
vi.mock("../agent/proposalFaces", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/proposalFaces")>();
  return { ...actual, CardFaces: vi.fn(actual.CardFaces), CardPeek: vi.fn(actual.CardPeek) };
});

/**
 * 已处理的卡画回完整内容（作者 2026-09-23：「已采纳或放弃的卡片在侧边栏现在过于简略，应该也有正常的内容显示，
 * 可以颜色是dim的或者是灰色的表示已经应用或拒绝，具体实现你来设计」）。
 *
 * 从真挂载点画：`VariantA` + 真的协作栏 + 真的提议卡，只把网络换成桩。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.mocked(CardFaces).mockClear();
  vi.mocked(CardPeek).mockClear();
  vi.restoreAllMocks();
});

const OLD = "浆色也对不上";
const NEW = "浆色怎么也仿不出来";
const chapter3 = (() => {
  const found = fixtureWork.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();
/** 采纳之后的第 3 章：作品里已经是新字了。 */
const adoptedChapter3 = chapter3.replace(OLD, NEW);
const at = adoptedChapter3.indexOf(NEW);

/**
 * 作品：第 3 章已经是采纳之后的样子，第 2 章已经改了名。**卡上画的必须还是它们自己记下的旧 → 新**——照这份作品
 * 重判，改写那一条找不到锚点、改名那一条前后一样。
 */
const work: Work = {
  ...fixtureWork,
  chapters: fixtureWork.chapters.map((one) =>
    one.id === "c3"
      ? { ...one, text: adoptedChapter3 }
      : one.id === "c2"
        ? { ...one, title: "名册（新）" }
        : one,
  ),
};

const common = { variantIndex: 1, editedByAuthor: false };

/** 已采纳的正文改写，带采纳记录（前后两版 + 两头各 20 字上下文，同 `applicationOf`）。 */
const adoptedProse: ChangeItemView = {
  ...common,
  id: "a",
  versionRootId: "a",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "text.replace",
  target: { chapter_id: "c3", anchor: OLD },
  payload: { text: NEW },
  rationale: "上一段说纸是旧的，仿不出来更顺",
  base: { exists: true, chapter_id: "c3", text: chapter3 },
  variantGroup: "g-a",
  status: "adopted",
  application: {
    kind: "chapter",
    chapterId: "c3",
    before: OLD,
    after: NEW,
    contextBefore: adoptedChapter3.slice(Math.max(0, at - 20), at),
    contextAfter: adoptedChapter3.slice(at + NEW.length, at + NEW.length + 20),
  },
};

/** 已采纳的改章名，带采纳记录。 */
const adoptedRename: ChangeItemView = {
  ...common,
  id: "n",
  versionRootId: "n",
  versionNumber: 1,
  setId: "s2",
  position: 0,
  kind: "chapter.rename",
  target: { chapterId: "c2" },
  payload: { chapterId: "c2", title: "名册（新）" },
  rationale: "这一章讲的是新名册",
  base: { title: "名册" },
  variantGroup: "g-n",
  status: "adopted",
  application: { kind: "chapterRename", chapterId: "c2", before: { title: "名册" }, after: { title: "名册（新）" } },
};

/** 已放弃的新资料卡，作者写了为什么。 */
const rejectedMaterial: ChangeItemView = {
  ...common,
  id: "m",
  versionRootId: "m",
  versionNumber: 1,
  setId: "s3",
  position: 0,
  kind: "material.add",
  target: {},
  payload: { materialId: "mat-m", title: "沈砚手札", body: "他随身带着的手札。", useWhen: "写到沈砚时", afterId: null },
  rationale: "第三章要翻出来",
  base: {},
  variantGroup: "g-m",
  status: "rejected",
  outcomeNote: "太直白了",
};

/** 已放弃的新设定卡，没写为什么。 */
const rejectedConcept: ChangeItemView = {
  ...common,
  id: "k",
  versionRootId: "k",
  versionNumber: 1,
  setId: "s4",
  position: 0,
  kind: "card.add",
  target: { kind: "concept", id: "k-new" },
  payload: { id: "k-new", title: "巡夜司主簿", type: "人物", description: "管名册的人。", exists_from: null, exists_until: null },
  rationale: "名册要有人管",
  base: {},
  variantGroup: "g-k",
  status: "rejected",
};

/** 还待处理的一张，拿来比「同一个画法」。 */
const pendingMaterial: ChangeItemView = {
  ...common,
  id: "p",
  versionRootId: "p",
  versionNumber: 1,
  setId: "s5",
  position: 0,
  kind: "material.add",
  target: {},
  payload: { materialId: "mat-p", title: "青绫纸样", body: "北衙内库的纸。", useWhen: "写到青绫纸时", afterId: null },
  rationale: "要有实物可查",
  base: {},
  variantGroup: "g-p",
  status: "pending",
};

const TOOL_OF: Record<string, string> = {
  "text.replace": "propose_text_change",
  "chapter.rename": "propose_chapter",
  "material.add": "propose_material",
  "card.add": "propose_card",
};

function stub(items: ChangeItemView[]) {
  const sets: ChangeSetView[] = items.map((item, index) => ({
    id: item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      // 写作品那几趟晚一拍回来，同真网络（`proposal-groups.test.tsx` 那份桩写了为什么）。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          // 一条一轮：这一份问的是已处理的卡怎么画，不让「同类合成一行」掺进来。
          rounds: items.map((item, index) => ({
            id: `stored-round-${index}`,
            userMessage: `第 ${index + 1} 轮`,
            assistantText: "提好了。",
            toolCalls: [{ name: TOOL_OF[item.kind], args: {}, result: { message: "已记入清单第 1 条", item } }],
          })),
        });
      }
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "撤回变更前", packageTitle: "巡夜录", source: "before-revert" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && url.endsWith("/revert")) {
          // 真后端（`revert_status`）：撤回 = 回到采纳之前。
          target.status = "pending";
          target.application = null;
        } else if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) target.application = patch["application"] as ChangeItemView["application"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
    }),
  );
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
const card = (itemId: string) => {
  const found = sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
  if (found === null) throw new Error(`卡 ${itemId} 不在`);
  return found;
};
const tag = (element: HTMLElement) => element.querySelector("[data-settled-tag]")?.textContent ?? null;

function all() {
  return [
    structuredClone(adoptedProse),
    structuredClone(adoptedRename),
    structuredClone(rejectedMaterial),
    structuredClone(rejectedConcept),
    structuredClone(pendingMaterial),
  ];
}

async function ready() {
  stub(all());
  open();
  await waitFor(() => expect(tag(card("a"))).toBe("已采纳"));
  await waitFor(() => expect(tag(card("k"))).toBe("已拒绝"));
}

describe("已处理的卡：完整内容、画它自己那一版、压暗", () => {
  it("已采纳：看得到对象名、前→后那一块、依据原文", async () => {
    await ready();
    const rename = card("n");
    expect(tag(rename)).toBe("已采纳");
    // 标题行（章名修改的标题名是「旧名 → 新名」，旧名取提议那一刻的 base）。~~「章名修改：……」~~：类名由首行 badge 说（作者 2026-09-23）。
    expect(within(rename).getByText("名册 → 名册（新）", { selector: "[data-card-title]" })).toBeInTheDocument();
    // 收着的两行里：旧名划掉、新名。
    expect(within(rename).getByText("名册", { selector: "[data-card-peek] *" })).toHaveClass("line-through");
    // 展开：逐字段那一份，旧 → 新。
    fireEvent.click(within(rename).getByRole("button", { name: "展开" }));
    expect(within(rename).getByText("名册（新）", { selector: "dd *" })).toBeInTheDocument();
    // 依据原文。
    expect(within(rename).getByText("这一章讲的是新名册")).toBeInTheDocument();
  });

  it("已采纳的正文改写画的是记下的旧 → 新，不拿现在的作品重判（作品里已经是新字）", async () => {
    await ready();
    const prose = card("a");
    // 照现在的作品判，锚点「浆色也对不上」已经找不到了——卡上要是这么判，这一处只剩新字或者一句「找不到」。
    expect(adoptedChapter3).not.toContain(OLD);
    // 逐字、对照、按句（作者 10-07：这一句改碎了，整句红、整句绿）几种摆法都认：删掉的那几个字在红底上，加进来的在绿底上。收着那两行
    // 判成对照时只摆改完之后那一段（fead9a8），完整的前→后在「展开」里——已处理的卡看全文就在这儿（作者 2026-09-23）。
    fireEvent.click(within(prose).getByRole("button", { name: "展开" }));
    const struck = [...prose.querySelectorAll("[class*='bg-(color:--c-f6e0e0)']")].map((one) => one.textContent).join("");
    const added = [...prose.querySelectorAll("[class*='bg-(color:--c-dff0e2)']")].map((one) => one.textContent).join("");
    expect(struck).toMatch(/对.*上/);
    // 逐字比：「浆色也对不上」→「浆色怎么也仿不出来」，删的是「对」「上」，加的是「怎么」「仿」「出来」（「不」两边都有）。
    expect(added).toContain("怎么");
    expect(added).toContain("出来");
    expect(within(prose).getByText("上一段说纸是旧的，仿不出来更顺")).toBeInTheDocument();
  });

  it("已放弃：同样的内容，外加作者写过的理由；没写理由的那一张没有那一行", async () => {
    await ready();
    const material = card("m");
    expect(tag(material)).toBe("已拒绝");
    expect(within(material).getByText("沈砚手札", { selector: "[data-card-title]" })).toBeInTheDocument();
    expect(within(material).getByText("第三章要翻出来")).toBeInTheDocument();
    // 它当初提的那一版：标题 / 正文 / 使用提示那几格。
    expect(within(material).getByText("他随身带着的手札。")).toBeInTheDocument();
    expect(within(material).getByText("放弃理由：太直白了")).toBeInTheDocument();

    const concept = card("k");
    expect(within(concept).getByText("巡夜司主簿", { selector: "[data-card-title]" })).toBeInTheDocument();
    expect(within(concept).getByText("管名册的人。")).toBeInTheDocument();
    expect(concept.querySelector("[data-outcome-note]")).toBeNull();
  });

  it("已处理的卡平时压暗（红绿走淡那一档）；鼠标移上去、焦点落进来恢复正常对比度", async () => {
    await ready();
    const prose = card("a");
    const addedMark = () => prose.querySelector("[class*='bg-(color:--c-dff0e2)']") as HTMLElement;
    expect(prose).toHaveAttribute("data-dim");
    expect(addedMark().className).toContain("bg-(color:--c-dff0e2)/40");

    fireEvent.mouseEnter(prose);
    expect(prose).not.toHaveAttribute("data-dim");
    expect(addedMark().className).not.toContain("/40");
    fireEvent.mouseLeave(prose);
    expect(addedMark().className).toContain("bg-(color:--c-dff0e2)/40");

    // 键盘：焦点落进卡里那颗按钮上。
    const button = within(prose).getAllByRole("button")[0];
    act(() => button.focus());
    expect(prose).not.toHaveAttribute("data-dim");
    expect(addedMark().className).not.toContain("/40");

    // 待处理的那一张从来不压暗。
    expect(card("p")).not.toHaveAttribute("data-dim");
  });

  it("已处理和待处理的「前→后」是同一个画法（模块探针）：收着是同一个 `CardPeek`、展开是同一个 `CardFaces`，只差一个 faint", async () => {
    await ready();
    // 收着（作者 2026-09-23：修改的字段只两行）：两种卡都走 `CardPeek`。
    const peeks = vi.mocked(CardPeek).mock.calls.map(([props]) => props);
    const settledPeek = peeks.filter((props) => props.faint === true);
    const pendingPeek = peeks.filter((props) => (props.faint ?? false) === false);
    expect(settledPeek.length).toBeGreaterThan(0);
    expect(pendingPeek.length).toBeGreaterThan(0);

    // 展开：两种卡都走 `CardFaces`。
    fireEvent.click(within(card("m")).getByRole("button", { name: "展开" }));
    fireEvent.click(within(card("p")).getByRole("button", { name: "展开" }));
    const calls = vi.mocked(CardFaces).mock.calls.map(([props]) => props);
    const settled = calls.filter((props) => props.layoutKey === "m");
    const pending = calls.filter((props) => props.layoutKey === "p");
    expect(settled.length).toBeGreaterThan(0);
    expect(pending.length).toBeGreaterThan(0);
    expect(settled[settled.length - 1].faint).toBe(true);
    expect(pending[pending.length - 1].faint ?? false).toBe(false);
  });

  it("撤回之后那张卡回到正常画法：不压暗、没有已采纳标签、批阅按钮回来", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await ready();
    fireEvent.click(within(card("a")).getByRole("button", { name: "撤回" }));
    await waitFor(() => expect(tag(card("a"))).toBeNull());
    const back = card("a");
    expect(back).not.toHaveAttribute("data-dim");
    expect(within(back).getByText("待处理")).toBeInTheDocument();
    expect(within(back).getByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(within(back).getByRole("button", { name: "放弃" })).toBeInTheDocument();
  });
});
