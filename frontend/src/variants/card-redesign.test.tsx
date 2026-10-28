import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { CardPeek } from "../agent/proposalFaces";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 侧栏提议卡改版（作者 2026-09-23 晚，CONTROL 的读法 P1）：
 *
 * 「理由可以写到卡片外面，类似正文……才是卡片」「目标已经找不到、主界面上画不出来……这些描述太啰嗦抽象，直接删除。这种无法被利用的
 * 情况，应该直接让卡片变色，如和采纳、放弃一个颜色，然后状态改为失败（而不是待处理）」「状态badge改成多标签式的……卡片首行应当是三个
 * badge」「提议类型的 badge 开头加对应 icon」「侧边卡片的预览面积进一步缩小……修改字段（显示前两行）」。
 *
 * 从真挂载点画：`VariantA` + 真的协作栏 + 真的提议卡，只把网络换成桩。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapter3 = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function prose(id: string, position: number, anchor: string, text: string, rationale: string, base = chapter3): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale,
    base: { exists: true, chapter_id: "c3", text: base },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

function stub(items: ChangeItemView[]) {
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-01T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      // 写作品那几趟晚一拍回来，同真网络（`proposal-groups.test.tsx` 那份桩写了为什么）。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "第 1 轮",
              assistantText: "提好了。",
              toolCalls: items.map((item) => ({
                name: "propose_text_change",
                args: {},
                result: { message: "已记入清单", item },
              })),
            },
          ],
        });
      }
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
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
const card = (itemId: string) =>
  sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;

/** 这一轮只有一条，不合成一行，卡直接摆着。 */
async function oneCard(item: ChangeItemView) {
  stub([item]);
  open();
  await waitFor(() => expect(card(item.id)).not.toBeNull());
  return card(item.id) as HTMLElement;
}

/** 在第 3 章「雨停」后面新添一拍（结构族，形状同 `change-apply.test.tsx` 的 `addItem`）。 */
function beatAdd(id: string, position: number): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: "beat.add",
    target: { chapterId: "c3", afterId: "b4" },
    payload: { beatId: "b9", chapterId: "c3", afterId: "b4", title: "旧纸", rangeStart: 39, rangeEnd: 103, color: "#b45309", tailFollowing: true },
    rationale: "",
    base: {},
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 给第 3 章改名（章的结构类）。 */
function chapterRename(id: string, position: number): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: "chapter.rename",
    target: { chapterId: "c3" },
    payload: { chapterId: "c3", title: "青绫纸 · 一" },
    rationale: "",
    base: { title: "青绫纸" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

describe("提议类型 badge · 节拍单成一类", () => {
  /*
    作者 2026-09-27：「节拍proposal的badge也改成节拍，不要还叫大纲」。~~节拍、章都是「☰大纲」~~。
  */
  it("节拍新增卡：badge 是「节拍」，打头一个画出来的图标；章改名卡照旧是「☰大纲」", async () => {
    stub([beatAdd("bn", 0), chapterRename("rn", 1)]);
    open();
    await waitFor(() => expect(card("bn")).not.toBeNull());
    await waitFor(() => expect(card("rn")).not.toBeNull());

    const family = (itemId: string) => (card(itemId) as HTMLElement).querySelector<HTMLElement>("[data-family-badge]");
    expect(family("bn")).toHaveAttribute("data-family-badge", "beat");
    expect(family("bn")?.textContent).toBe("节拍");
    const icon = family("bn")?.firstElementChild;
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon?.querySelector("svg")).not.toBeNull();

    expect(family("rn")).toHaveAttribute("data-family-badge", "outline");
    expect(family("rn")?.textContent).toBe("☰大纲");
  });
});

describe("单张提议卡", () => {
  it("首行三个 badge：状态 / 提议类型（带图标）/ 修改类型；理由在卡外；修改的字段只两行；判定句不见了", async () => {
    const one = await oneCard(prose("a", 0, "雨落到第三更才停", "雨一直下到天亮", "开头要慢一点。"));

    const badges = [...(one.querySelector("[data-card-badges]")?.children ?? [])] as HTMLElement[];
    expect(badges.slice(0, 3).map((badge) => badge.textContent)).toEqual(["待处理", "✎正文", "修改"]);
    expect(badges[0]).toHaveAttribute("data-status-badge", "pending");
    expect(badges[1]).toHaveAttribute("data-family-badge", "text");
    // 图标是 `Glyph`（`aria-hidden` 那一层），打头。
    expect(badges[1].firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(badges[2]).toHaveAttribute("data-act-badge", "edit");

    // 理由在卡的正上方、卡框外面。
    const why = within(one).getByText("开头要慢一点。");
    expect(why).toHaveAttribute("data-card-rationale");
    expect(one.querySelector("[data-card]")).not.toContainElement(why);
    expect(why.compareDocumentPosition(one.querySelector("[data-card]") as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 修改的字段只两行：收着那一块是 `line-clamp-2`。
    expect(one.querySelector("[data-card-peek]")).toHaveClass("line-clamp-2");
    // 判定句一句都没有。
    for (const sentence of ["这一段可以照原样替换", "这一条可以照原样应用", "目标已经找不到", "待你处理"]) {
      expect(within(one).queryByText(sentence)).toBeNull();
    }
    expect(within(one).queryByText(/主界面上画不出来/)).toBeNull();
    // 应用 / 放弃这些照旧在一行里。
    expect(within(one).getByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(within(one).getByRole("button", { name: "放弃" })).toBeInTheDocument();
  });

  it("原文已变（drifted）不算失败：状态待处理，按钮旁一句「原文已变」，照旧能「仍然应用」", async () => {
    // 提议那一刻这一段是另一个样子（作者后来改过同一段）：判定是 drifted。
    const earlier = chapter3.replace("沈砚站在巡夜司廊下", "沈砚站在廊下");
    const one = await oneCard(prose("d", 0, "被潮气浸透一角", "被雨气浸透了半边", "雨下了一夜。", earlier));
    expect(within(one).getByText("原文已变")).toBeInTheDocument();
    expect(one.querySelector("[data-status-badge]")?.textContent).toBe("待处理");
    expect(within(one).getByRole("button", { name: "仍然应用" })).toBeInTheDocument();
    expect(one).not.toHaveAttribute("data-dim");
  });
});

describe("用不上的那一条：失败", () => {
  /** 一轮两条正文修改：一条照原样替换得上，另一条要改的那句已经不在书里了（missing）。 */
  const pair = () => [
    prose("ok", 0, "雨落到第三更才停", "雨一直下到天亮", "开头要慢一点。"),
    prose("gone", 1, "这一句早就删掉了", "换成这一句", "这一句后来不在了。"),
  ];

  it("卡上写「失败」、灰暗，不摆应用 / 放弃；合成那一行的状态句里不算待处理", async () => {
    stub(pair());
    open();
    const row = await waitFor(() => {
      const found = sidebar().querySelector<HTMLElement>('[data-proposal-group="正文修改"]');
      if (found === null) throw new Error("那一行还没出来");
      return found;
    });
    await waitFor(() =>
      expect(row.querySelector("[data-proposal-group-status]")?.textContent).toBe("1 条待处理 · 1 条失败"),
    );
    fireEvent.click(within(row).getByRole("button", { name: /^展开这 2 条$/ }));
    await waitFor(() => expect(card("gone")).not.toBeNull());
    const gone = card("gone") as HTMLElement;
    expect(gone.querySelector("[data-status-badge]")?.textContent).toBe("失败");
    expect(gone).toHaveAttribute("data-card-status", "failed");
    // 和已采纳、已拒绝同一套灰暗配色：平时压暗。
    expect(gone).toHaveAttribute("data-dim");
    expect(within(gone).queryByRole("button", { name: "应用" })).toBeNull();
    expect(within(gone).queryByRole("button", { name: "放弃" })).toBeNull();
    // 提议的那一句照给。
    expect(within(gone).getByText("换成这一句")).toBeInTheDocument();
  });

  it("不进 live 队列：点那一条待处理的进预览，这一次的队列只有 1 条", async () => {
    stub(pair());
    open();
    const row = await waitFor(() => {
      const found = sidebar().querySelector<HTMLElement>('[data-proposal-group="正文修改"]');
      if (found === null) throw new Error("那一行还没出来");
      return found;
    });
    fireEvent.click(within(row).getByRole("button", { name: /^展开这 2 条$/ }));
    await waitFor(() => expect(card("gone")).not.toBeNull());
    await act(async () => undefined);
    fireEvent.click(within(card("ok") as HTMLElement).getByRole("button", { name: "第3章 青绫纸" }));
    await waitFor(() => expect(position()).toBe("1/1"));
    // 点失败的那一张：不进预览、光标不动（它不在队列里）。
    fireEvent.click(card("gone") as HTMLElement);
    await act(async () => undefined);
    expect(position()).toBe("1/1");
  });
});

describe("收着那两行（`CardPeek`）", () => {
  const peek = (before: string, after: string) => {
    const { container } = render(<CardPeek view={{ of: "faces", faces: { of: "text", before, after } }} />);
    return container.querySelector("[data-card-peek]") as HTMLElement;
  };

  it("小改：逐字着色，删的和添的都在", () => {
    const one = peek("雨落到第三更才停。", "雨落到五更才停。");
    expect(one.textContent).toContain("第三");
    expect(one.textContent).toContain("五");
    expect(one.querySelector(".line-through")).not.toBeNull();
  });

  /*
    fe-peek（B 方案，作者 09-26 选了 B，改起点：「从有 diff 的那一句开始显示，不要直接显示结尾啊」）：两行窗口对准**第一处改动所在
    的那一句**。~~一律从开头摆~~——改动落在第三行以后，两行里全是没改的开头，看不到红绿（章纲卡，fe-newkinds 截图 1b）。
    ~~只留改动前最多 12 个字~~——句首离改动十几二十个字时从句子中间起。开头没改的不超过 20 个字（改动本来就在前两行里）不动；
    再长就从那一句的句首起（对白整段当一句，从开引号起），前面收成「…」；那一句太长才退到句中的逗号（`peekStart`）。
  */
  const PREFIX = "沈砚进巡夜司第一天拿到名册，逐页对人头，发现夜巡的班次对不上。巡夜司的规矩他都背熟了。";

  it("两行窗口 · 改动就在前两行里：从开头摆，不加「…」", () => {
    const one = peek("沈砚进巡夜司第一天拿到名册。他没声张。", "沈砚进巡夜司第一天拿到名册。他记下了。");
    expect(one.textContent?.startsWith("沈砚进巡夜司第一天拿到名册。")).toBe(true);
    expect(one.textContent).not.toContain("…");
  });

  it("两行窗口 · 改动在后面（逐字那一支）：开头收成「…」，从改动所在那一句起，红绿照旧", () => {
    // ~~「他没声张。」→「他拍案而起。」~~：作者 10-07 起按句判，那一句改掉一半以上（整句换掉）是先红后绿那一种、两行里只摆改后，
    // 问不到逐字那一支了。换一句只改两个字的。
    const one = peek(`${PREFIX}他一直没声张。`, `${PREFIX}他始终没声张。`);
    expect(one.textContent?.startsWith("…他")).toBe(true);
    expect(one.textContent).not.toContain("沈砚进巡夜司");
    expect(one.querySelector(".line-through")?.textContent).toBe("一直");
    expect(one.querySelector(".bg-\\[\\#dff0e2\\]")?.textContent).toBe("始终");
  });

  it("两行窗口 · 长段里只那一句改碎（按句判）：开头收成「…」，那一句只摆改后、新字标绿，前面那一句的一处小改照旧红绿", () => {
    const one = peek(`${PREFIX}他一直没声张。他没声张。`, `${PREFIX}他始终没声张。他拍案而起。`);
    expect(one.textContent?.startsWith("…他")).toBe(true);
    expect([...one.querySelectorAll(".line-through")].map((node) => node.textContent)).toEqual(["一直"]);
    // 那一句的原句（「他没声张。」）一个字都不在：只剩改后「他拍案而起。」。
    expect(one.textContent).toBe("…他一直始终没声张。他拍案而起。");
  });

  it("两行窗口 · 句首离改动十几个字（两行摆得下）：从那一句的句首起，含句首那几个字，不从逗号起", () => {
    // 句首「他本不该认得」离改动 18 个字。~~只留改动前 12 个字~~ 就是「…，可三年前……」——从半句中间、从逗号起。
    const head = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时";
    const one = peek(`${head}摸过同样的一批。`, `${head}见过一模一样的一批。`);
    expect(one.textContent?.startsWith("…他本不该认得，可三年前他在北衙抄档时")).toBe(true);
    expect(one.textContent).not.toContain("浆色也对不上");
  });

  it("两行窗口 · 改动在一句带「的对白里：从开引号起", () => {
    const head = "沈砚站在廊下，雨还没停。「我昨夜在北衙见过这封信，它是用";
    const one = peek(`${head}青绫纸封的。」`, `${head}旧年的青绫纸封的。」`);
    expect(one.textContent?.startsWith("…「我昨夜在北衙见过这封信，它是用")).toBe(true);
  });

  it("两行窗口 · 句末后面紧跟的收尾引号算在前一句里：窗口不从「」」起", () => {
    // 对白「……火光。」合上之后，下一句「沈砚没有立刻回话……」才是改动所在那一句。
    const head = "伍长说：「南市方向有火光。」沈砚没有立刻回话，他在想";
    const one = peek(`${head}那张纸。`, `${head}那张青绫纸。`);
    expect(one.textContent?.startsWith("…沈砚没有立刻回话，他在想")).toBe(true);
  });

  /*
    句末不只句号（CONTROL 核 fe-peek 时那一刀：`PEEK_SENTENCE_ENDS` 去掉「！」「？」只留句号，全绿）。前一句以「！」「？」收尾，窗口照样
    从改动那一句的句首起；不认它们的话，这一整段成了一句、离改动超过 20 个字，窗口退到前一句里的逗号之后，把前一句也带了进来。
  */
  it("两行窗口 · 前一句以「！」收尾：从改动那一句的句首起", () => {
    const head = "伍长在廊下喊了一声，南市起火了！沈砚放下灯笼，转身去";
    const one = peek(`${head}找火班。`, `${head}北衙报信。`);
    expect(one.textContent?.startsWith("…沈砚放下灯笼，转身去")).toBe(true);
    expect(one.textContent).not.toContain("起火了");
  });

  it("两行窗口 · 前一句以「？」收尾：从改动那一句的句首起", () => {
    const head = "沈砚问伍长，那封信是谁送来的？伍长摇头，只说是夜里";
    const one = peek(`${head}递进来的。`, `${head}从门缝塞进来的。`);
    expect(one.textContent?.startsWith("…伍长摇头，只说是夜里")).toBe(true);
    expect(one.textContent).not.toContain("谁送来的");
  });

  it("两行窗口 · 那一句太长、从句首摆两行看不到改动：退到句中离改动 20 个字以内最靠前的那个逗号之后", () => {
    // 这一句从头到改动 36 个字（「便」前后都有，算在没改的里；两行摆不下）；第一个逗号之后离改动 18 个字，是 20 个字以内最靠前的那个，
    // 从那儿起。第二个逗号贴着改动，~~取最近的那个~~就只剩改动本身。
    const head = "沈砚把那封信翻过来又翻过去看了很久，只觉得浆色和内库里那一批一模一样，";
    const one = peek(`${head}便收进了袖里。`, `${head}便悄悄收进了袖里。`);
    expect(one.textContent?.startsWith("…只觉得浆色和内库里那一批一模一样，")).toBe(true);
    expect(one.textContent).not.toContain("翻过去");
  });

  it("两行窗口 · 开头没改的二十几个字（摊开时的口子不折）：两行里也折——侧栏最窄一行约 14 个字，不折改动就落到第三行", () => {
    // 真浏览器截图里撞到的那一段：开头 29 个字没改，改动从第 30 个字起。~~照摊开时的口子（留 12、藏得下 20 才折）~~ 不折，两行里看不到它。
    const head = "「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。";
    const one = peek(`${head}按旧例，该报火班，不该报我们。」`, `${head}照老规矩这事归火班管，轮不到咱们。」`);
    expect(one.textContent).not.toContain("「大人。」");
    // 改的是对白的后半句：这段对白整段当一句，从它的开引号起。~~从「按旧例」那半句起~~——作者看着像直接跳到了段尾。
    expect(one.textContent?.startsWith("…「南市方向有火光。")).toBe(true);
  });

  it("两行窗口 · 改动在后面（改得碎、上下对照那一支）：开头收成「…」，从改动所在那一句起，只摆改完之后那一段", () => {
    const one = peek(`${PREFIX}他没声张，只记下缺的那三个名字。`, `${PREFIX}他在名册末页发现一行被刮去的名字，决定当夜去北衙对质。`);
    expect(one.textContent?.startsWith("…他")).toBe(true);
    expect(one.textContent).not.toContain("沈砚进巡夜司");
    expect(one.textContent).toContain("决定当夜去北衙对质");
    expect(one.querySelector(".line-through")).toBeNull();
  });

  it("整段重写（摊开时是上下对照的那种）：只摆改完之后那一段，新旧字不交错", () => {
    // e2e 真浏览器里看到过：逐字交错成「巡夜司夜官。三年闸前曾在北衙抄档，对外从不的第一条提起议。」，一句都读不出来。
    const one = peek("巡夜司夜官。三年前曾在北衙抄档，对外从不提起。", "闸前的第一条提议。");
    expect(one.textContent).toBe("闸前的第一条提议。");
    expect(one.querySelector(".line-through")).toBeNull();
  });
});
