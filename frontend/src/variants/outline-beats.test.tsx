import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { reloadAppearanceStore } from "../appearance";
import type { Work } from "../types";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { beatsInTextOrder } from "../model";
import { SessionProvider, useSession, type Session } from "../session";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";
import { railButton } from "./railTestKit";

/**
 * 故事计划 →「大纲」里列出当前章的节拍（作者 10-06：「大纲界面现在应该也要在界面中列举显示当前章的节拍」）。
 *
 * 当前章 = 创作页正开着的那一章（`session.chapterId`）。三处：左边章树里当前章那一行底下（`rail`）、右边那张章卡的章纲下面
 * （`card`）、当前章的章纲单编抬头底下（`strip`）。点一拍跳到创作页、选中那一拍；live 下同一份影子。
 *
 * 样例书：第 1 章两拍（夜试、名册）、第 2 章一拍（旧档）、第 3 章三拍（雨停、未拆的信、南市火光）、第 4 章一拍都没有。
 */

afterEach(restoreScrollProbe);

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

/** 开在故事计划页、换到「大纲」，当前章换成 `chapterId`。 */
function openOutline(chapterId: string, book: Work = work) {
  current = null;
  render(
    <SessionProvider work={book} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  act(() => session().setChapterId(chapterId));
  fireEvent.click(railButton("大纲"));
}

const lists = (variant: "rail" | "card" | "strip") => [...document.querySelectorAll<HTMLElement>(`[data-outline-beats="${variant}"]`)];
/** 某一处列出来的那几拍：id，照屏幕上的先后。 */
const listed = (variant: "rail" | "card" | "strip") =>
  lists(variant).flatMap((list) => [...list.querySelectorAll<HTMLElement>("[data-outline-beat]")].map((row) => row.dataset.outlineBeat));
const rowIn = (variant: "rail" | "card" | "strip", beatId: string) => {
  const row = lists(variant)[0]?.querySelector<HTMLElement>(`[data-outline-beat="${beatId}"]`);
  if (row === null || row === undefined) throw new Error(`${variant} 里没有 ${beatId}`);
  return row;
};
const rail = () => screen.getByRole("complementary", { name: "卷与章" });
/**
 * 大纲左栏一章那一行叫什么：那一行按钮的可访问名（「第3章 青绫纸」）。~~按那一行的字~~：作者 11-14 批的左侧导航把这一行换成列表栏骨架——左边一格
 * 号、中间名字、右边字数（「3」「青绫纸」「291」），屏幕上的字不再拼成「第3章 青绫纸」，名字照旧是它（`aria-label`）。
 */
const chapterRowName = (row: Element | null | undefined) => row?.querySelector("button")?.getAttribute("aria-label") ?? row?.getAttribute("aria-label") ?? "";
const inOrder = (chapterId: string) =>
  beatsInTextOrder(work.chapters.find((one) => one.id === chapterId)?.beats ?? []).map((beat) => beat.id);

describe("大纲 · 当前章的节拍", () => {
  it("当前章的节拍按正文里的次序列在章树和章卡里，号、名字都在；别的章一拍都不列", () => {
    openOutline("c3");
    expect(inOrder("c3")).toEqual(["b4", "b5", "b6"]);
    expect(listed("rail")).toEqual(["b4", "b5", "b6"]);
    expect(listed("card")).toEqual(["b4", "b5", "b6"]);
    // 只列当前章：别的章（第 1 章两拍、第 2 章一拍）一拍都不出现，整页只有一份章树列表、一份章卡列表。
    expect(lists("rail")).toHaveLength(1);
    expect(lists("card")).toHaveLength(1);
    for (const other of ["b1", "b2", "b3"]) {
      expect(document.querySelector(`[data-outline-beat="${other}"]`)).toBeNull();
    }
    expect(rowIn("rail", "b5").textContent).toBe("2未拆的信");
    expect(rowIn("card", "b5").textContent).toMatch(/^2未拆的信\d+$/); // 章卡右边多一格字数
    // 列在第 3 章那一行底下、那张章卡里。
    expect(chapterRowName(lists("rail")[0].previousElementSibling)).toBe("第3章 青绫纸");
    expect(lists("card")[0].closest("[data-outline-row]")?.getAttribute("data-outline-row")).toBe("c3");
  });

  it("次序是正文里的先后、不是存下的次序：没定范围的那一拍排到最后（同创作页左栏）", () => {
    // 第 3 章「雨停」（position 0）的范围清掉：存下的次序还是 雨停、未拆的信、南市火光，正文里的先后变成 未拆的信、南市火光、雨停。
    const book: Work = {
      ...work,
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c3"
          ? { ...chapter, beats: chapter.beats.map((beat) => (beat.id === "b4" ? { ...beat, range: null } : beat)) }
          : chapter,
      ),
    };
    openOutline("c3", book);
    expect(listed("rail")).toEqual(["b5", "b6", "b4"]);
    expect(listed("card")).toEqual(["b5", "b6", "b4"]);
    // 号跟着屏幕上的先后：没定范围的那一拍是第 3 个，也没有字数。
    expect(rowIn("card", "b4").textContent).toBe("3雨停");
  });

  it("「正在写」只挂在当前章：章树那一行旁、章卡标题旁各一个", () => {
    openOutline("c3");
    const marks = [...document.querySelectorAll<HTMLElement>("[data-writing-now]")];
    expect(marks).toHaveLength(2);
    expect(within(rail()).getByText("正在写").previousElementSibling?.getAttribute("aria-label")).toBe("第3章 青绫纸");
    expect(marks.find((mark) => !rail().contains(mark))?.closest("[data-outline-row]")?.getAttribute("data-outline-row")).toBe("c3");
    // 按钮名字不带它：按章名认这一行照旧认得出。
    expect(within(rail()).getByRole("button", { name: "第3章 青绫纸" })).toBeInTheDocument();
  });

  it("换了当前章，列表跟着换", () => {
    openOutline("c3");
    expect(listed("card")).toEqual(["b4", "b5", "b6"]);
    act(() => session().setChapterId("c1"));
    expect(listed("rail")).toEqual(["b1", "b2"]);
    expect(listed("card")).toEqual(["b1", "b2"]);
    expect(document.querySelector('[data-outline-beat="b5"]')).toBeNull();
    expect(lists("card")[0].closest("[data-outline-row]")?.getAttribute("data-outline-row")).toBe("c1");
  });

  it("当前章没有节拍：只写一句「这一章还没有节拍」", () => {
    openOutline("c4");
    expect(lists("rail")[0].textContent).toBe("这一章还没有节拍");
    expect(lists("card")[0].textContent).toBe("这一章还没有节拍");
    expect(listed("rail")).toEqual([]);
  });

  it.each(["rail", "card"] as const)("点%s里的第二拍：跳到创作页、那一章、选中的是第二拍，正文要滚到它", (variant) => {
    openOutline("c3");
    fireEvent.click(rowIn(variant, "b5"));
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c3");
    expect(session().beatId).toBe("b5");
    // 滚过去那一下是 `openWritingAt` 的一次性请求：带着这一拍（创作页正文吃它，`PlainTextManuscript`）。
    expect(session().writingTarget).toMatchObject({ chapterId: "c3", beatId: "b5" });
  });

  it("当前章不是第一章、从章卡点：先换到那一章（从别的章过来也对）", () => {
    openOutline("c3");
    act(() => session().setChapterId("c1"));
    fireEvent.click(rowIn("card", "b2"));
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c1");
    expect(session().beatId).toBe("b2");
  });

  it("章纲单编：当前章的抬头底下有「本章节拍」那一行，点一拍同样跳过去；别的章的单编没有", () => {
    openOutline("c3");
    fireEvent.click(screen.getByRole("button", { name: "展开第3章全屏编辑" }));
    expect(screen.getByText("本章节拍")).toBeInTheDocument();
    expect(listed("strip")).toEqual(["b4", "b5", "b6"]);
    fireEvent.click(within(rail()).getByRole("button", { name: "第2章 名册" }));
    expect(screen.getByRole("region", { name: "第2章章纲文档" })).toBeInTheDocument();
    expect(screen.queryByText("本章节拍")).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: "第3章 青绫纸" }));
    fireEvent.click(rowIn("strip", "b6"));
    expect(session().surface).toBe("write");
    expect(session().beatId).toBe("b6");
  });
});

/** 一条提议交给会话（同 `live-structure.test.tsx` 的 `pick`：落点是真的 `liveTargetOf`，影子是真的 `liveShadow.ts`）。 */
function pick(one: ChangeItemView) {
  const target = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  act(() => session().toggleChangePreview(target));
}
function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}
/** 节拍那几类的落点在创作页（会话换过去）：回到大纲来看这一处画了什么。 */
function backToOutline() {
  act(() => session().setSurface("plan"));
  fireEvent.click(railButton("大纲"));
}
/** 改第 3 章「未拆的信」的范围（同 `live-structure.test.tsx` 那一条）。 */
const rangeItem = item({
  id: "brg1",
  kind: "beat.range",
  target: { beatId: "b5" },
  payload: { beatId: "b5", rangeStart: 96, rangeEnd: 220 },
  base: { chapterId: "c3", rangeStart: 28, rangeEnd: 96 },
});
const ghostsIn = (variant: "rail" | "card" | "strip") =>
  lists(variant).flatMap((list) => [...list.querySelectorAll<HTMLElement>("[data-live-ghost]")].map((one) => one.dataset.liveGhost));

describe("大纲 · 当前章的节拍 · live", () => {
  it("新添一拍：章树、章卡、单编里各多一行 / 一颗绿影（提议新增），真实那几拍一拍没多", () => {
    openOutline("c3");
    pick(
      item({
        id: "ba1",
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: { beatId: "b9", chapterId: "c3", afterId: "b5", title: "火光", rangeStart: 96, rangeEnd: 220, color: "#64748b", tailFollowing: false },
      }),
    );
    backToOutline();
    expect(ghostsIn("rail")).toEqual(["火光"]);
    expect(ghostsIn("card")).toEqual(["火光"]);
    expect(lists("card")[0].textContent).toContain("提议新增");
    expect(listed("card")).toEqual(["b4", "b5", "b6"]);
    fireEvent.click(screen.getByRole("button", { name: "展开第3章全屏编辑" }));
    expect(ghostsIn("strip")).toEqual(["火光"]);
  });

  it("删一拍：那一行原地罩红（还在、照旧能点），章树、章卡、单编三处一样", () => {
    openOutline("c3");
    pick(
      item({
        id: "br1",
        kind: "beat.remove",
        target: { beatId: "b5" },
        payload: { beatId: "b5" },
        base: { chapterId: "c3", title: "未拆的信" },
      }),
    );
    backToOutline();
    expect(rowIn("rail", "b5").dataset.liveMark).toBe("removed");
    expect(rowIn("card", "b5").dataset.liveMark).toBe("removed");
    expect(rowIn("card", "b4").dataset.liveMark).toBeUndefined();
    expect(listed("card")).toEqual(["b4", "b5", "b6"]);
    fireEvent.click(screen.getByRole("button", { name: "展开第3章全屏编辑" }));
    expect(rowIn("strip", "b5").dataset.liveMark).toBe("removed");
  });

  it("别的章的节拍提议：当前章的列表一行影子都不画（影子一章一组）", () => {
    openOutline("c3");
    pick(
      item({
        id: "br2",
        kind: "beat.remove",
        target: { beatId: "b2" },
        payload: { beatId: "b2" },
        base: { chapterId: "c1", title: "名册" },
      }),
    );
    // 落点会把作者带到第 1 章：回到大纲、当前章换回第 3 章来看。
    act(() => session().setChapterId("c3"));
    backToOutline();
    // 第 1 章正画着影子，这时也临时列着（「显示全部节拍」那一组）；问的是第 3 章那一份。
    const own = lists("card").find((list) => list.closest("[data-outline-row]")?.getAttribute("data-outline-row") === "c3");
    if (own === undefined) throw new Error("第 3 章那张章卡没有列节拍");
    expect(own.querySelectorAll("[data-live-mark], [data-live-ghost]")).toHaveLength(0);
  });

  it("改范围：那一行只靠底色和「改动」说「被动了」，不画范围那一格（列表只画它显示的字段）", () => {
    openOutline("c3");
    pick(rangeItem);
    backToOutline();
    for (const variant of ["rail", "card"] as const) {
      expect(rowIn(variant, "b5").dataset.liveMark).toBe("changed");
      expect(rowIn(variant, "b5").querySelector("[data-diff]")).toBeNull();
      expect(within(rowIn(variant, "b5")).getByText("改动")).toBeInTheDocument();
    }
  });

  it("改名（逐字）：名字画成改前改后——列表画的是它显示的那一格（名字）", () => {
    // 节拍现在没有「改名」那一类提议（六类：新增、挪动、删除、改范围、拆、合），整条链造不出这一格。拿改范围那一条的真落点，
    // 往它前后那几格里补一格名字：影子照旧是真的 `liveShadow.ts` 算的、屏幕照旧是真的大纲页，只有「名字也改了」是补的。
    openOutline("c3");
    const target = liveTargetOf(rangeItem, workTextOf(session().planWork, session().drafts));
    if (isUnlocatable(target) || target.paint.of !== "fields") throw new Error("夹具坏了：改范围那一条不是字段那一种");
    const renamed = {
      ...target,
      paint: {
        ...target.paint,
        before: { ...target.paint.before, title: { label: "节拍名", value: "未拆的信" } },
        after: { ...target.paint.after, title: { label: "节拍名", value: "拆开的信" } },
      },
    };
    act(() => session().toggleChangePreview(renamed));
    backToOutline();
    for (const variant of ["rail", "card"] as const) {
      const parts = [...rowIn(variant, "b5").querySelectorAll<HTMLElement>("[data-diff]")].map(
        (part) => `${part.dataset.diff}:${part.textContent}`,
      );
      // 未拆的信 → 拆开的信：删「未」、加「开」，「拆」「的信」没动。
      expect(parts).toEqual(["removed:未", "added:开"]);
    }
  });
});

/**
 * 「显示全部节拍」勾选框（作者 10-06 加在「卷与章」那条快速道上方；10-07 挪到卷胶囊那一排下面，并改名、改成「勾上列所有章的节拍，不勾
 * 只列当前章」）。一个开关管整页三处（章树、章卡、章纲单编那一条），记在外观设置里（`appearance.ts` 的 `outlineAllBeats`，缺省不勾；
 * ~~`outlineBeats`：勾上列当前章、不勾一章都不列~~）。不勾时 live 正画着哪一章节拍的影子，那一章也临时列出来，live 一收回到作者的选择。
 *
 * 样例书三章有节拍（第 1 章两拍、第 2 章一拍、第 3 章三拍），一共八章。
 */
describe("大纲 · 「显示全部节拍」勾选框", () => {
  const box = () => within(rail()).getByRole("checkbox", { name: "显示全部节拍" }) as HTMLInputElement;
  /** 列了节拍的是哪几章（章树那一处按它前面那一行的章名、章卡那一处按卡认）。 */
  const railChapters = () => lists("rail").map((list) => chapterRowName(list.previousElementSibling));
  const cardChapters = () => lists("card").map((list) => list.closest("[data-outline-row]")?.getAttribute("data-outline-row"));
  /** 某一章的章纲单编里列没列那一条。 */
  const stripShown = (number: number) => {
    fireEvent.click(screen.getByRole("button", { name: `展开第${number}章全屏编辑` }));
    const shown = lists("strip").length;
    fireEvent.click(screen.getByRole("button", { name: `退出第${number}章全屏编辑` }));
    return shown;
  };

  /**
   * 作者 10-07：「显示节拍移动到胶囊下面，也就是我画绿色线的位置」——截图那条线画在最后一排卷胶囊和「卷一 · 青绫」分组标题之间。
   * ~~卷那一排上面~~。~~证伪：挪回上面——红在「排在最后一颗胶囊之后」那一句。~~
   * 作者 11-14 批的左侧导航：卷胶囊那一排并进了分组标题（单子「原来顶上那排卷的小标签改成分组」），这一格摆在上面那一套控件（「全部 / 有章纲 /
   * 没章纲」分段）下面、第一卷的分组标题上面——同一个位置关系。证伪：挪到分段上面——红在「排在分段之后」那一句。
   */
  it("摆在筛选那一条分段下面、第一卷的分组标题上面（~~卷胶囊那一排下面~~）", () => {
    openOutline("c3");
    const label = box().closest("label");
    if (label === null) throw new Error("勾选框不在 label 里");
    const segments = rail().querySelector("[data-list-segments]");
    if (segments === null) throw new Error("找不到「全部 / 有章纲 / 没章纲」那一条");
    const firstGroup = rail().querySelector("section");
    if (firstGroup === null) throw new Error("找不到第一卷的分组");
    expect(firstGroup.textContent).toContain("卷一");
    const after = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(after(segments, label), "勾选框得排在分段之后").toBe(true);
    expect(after(label, firstGroup), "勾选框得排在第一卷的分组标题之前").toBe(true);
    expect(segments.contains(label)).toBe(false);
  });

  it("名字是「显示全部节拍」（~~「显示节拍」~~）；缺省不勾：章树、章卡、单编三处只列当前章", () => {
    openOutline("c3");
    expect(within(rail()).queryByRole("checkbox", { name: "显示节拍" })).toBeNull();
    expect(box().checked).toBe(false);
    expect(railChapters()).toEqual(["第3章 青绫纸"]);
    expect(cardChapters()).toEqual(["c3"]);
    expect(listed("card")).toEqual(["b4", "b5", "b6"]);
    expect(stripShown(3)).toBe(1);
    expect(stripShown(1)).toBe(0);
  });

  /** 证伪：勾上也只列当前章——红在「三章」那一句；不勾一章都不列——红在上面那一条。 */
  it("勾上：有节拍的三章都列（别的章一拍都没有，不摆「这一章还没有节拍」）；取消：回到只列当前章", () => {
    openOutline("c3");
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    expect(cardChapters()).toEqual(["c1", "c2", "c3"]);
    expect(railChapters()).toEqual(["第1章 入司", "第2章 名册", "第3章 青绫纸"]);
    expect(listed("rail")).toEqual(["b1", "b2", "b3", "b4", "b5", "b6"]);
    expect(listed("card")).toEqual(["b1", "b2", "b3", "b4", "b5", "b6"]);
    expect(stripShown(1)).toBe(1);
    fireEvent.click(box());
    expect(cardChapters()).toEqual(["c3"]);
    expect(listed("rail")).toEqual(["b4", "b5", "b6"]);
  });

  it("不勾时跟着当前章走：创作页换到第 1 章，大纲里列的就换成第 1 章那两拍", () => {
    openOutline("c3");
    act(() => session().setChapterId("c1"));
    expect(cardChapters()).toEqual(["c1"]);
    expect(listed("rail")).toEqual(["b1", "b2"]);
    expect(listed("card")).toEqual(["b1", "b2"]);
  });

  it("当前章一拍都没有：勾不勾都照旧说「这一章还没有节拍」（只有当前章说）", () => {
    openOutline("c4");
    expect(cardChapters()).toEqual(["c4"]);
    expect(lists("card")[0].textContent).toContain("这一章还没有节拍");
    fireEvent.click(box());
    expect(cardChapters()).toEqual(["c1", "c2", "c3", "c4"]);
    expect(screen.getAllByText("这一章还没有节拍").length).toBe(2);
  });

  /** 证伪：不记住（只在组件里记）——红在重新挂上之后那一句。 */
  it("记得住：勾上之后刷新（重新读一遍存下的外观设置、重新挂上）还是勾着、全部列着", () => {
    openOutline("c3");
    fireEvent.click(box());
    cleanup();
    reloadAppearanceStore();
    openOutline("c3");
    expect(box().checked).toBe(true);
    expect(cardChapters()).toEqual(["c1", "c2", "c3"]);
  });

  /** 证伪：沿用老键（`outlineBeats: true` 读成勾着）——一升级就成了全部展开，红在这一条。 */
  it("10-06 那一版存下的老键 `outlineBeats: true` 不认：照样不勾、只列当前章", () => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ outlineBeats: true }));
    reloadAppearanceStore();
    openOutline("c3");
    expect(box().checked).toBe(false);
    expect(cardChapters()).toEqual(["c3"]);
  });

  /** 证伪：live 时不临时显示（只认勾选框和当前章）——红在 pick 之后那一句。 */
  it("不勾时 live 正画着别的章节拍的影子：那一章临时列出来（勾选框照旧不勾）；live 一收，回到只列当前章", () => {
    openOutline("c3");
    pick(
      item({
        id: "br9",
        kind: "beat.remove",
        target: { beatId: "b2" },
        payload: { beatId: "b2" },
        base: { chapterId: "c1", title: "名册" },
      }),
    );
    // 落点会把作者带到第 1 章：当前章换回第 3 章再看。
    act(() => session().setChapterId("c3"));
    backToOutline();
    expect(cardChapters()).toEqual(["c1", "c3"]);
    expect(rowIn("card", "b2").dataset.liveMark).toBe("removed");
    expect(box().checked).toBe(false);

    act(() => session().liveExit());
    expect(cardChapters()).toEqual(["c3"]);
    expect(box().checked).toBe(false);
  });
});
