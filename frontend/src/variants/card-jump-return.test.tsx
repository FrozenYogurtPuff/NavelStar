import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { revertInMemory } from "../liveRevert";
import { ADOPTED_CASES } from "../liveRevert.testkit";
import { liveRevertTargetOf, liveThenTargetOf } from "../liveThen";
import { LiveLockedStep, SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";
import { railButton } from "./railTestKit";
import { openConversationTab } from "./conversationTab.testkit";

/**
 * 卡上 ↗ 进 live、退出以后**回到 ↗ 之前那一处**（作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」；单子
 * order-fe-card-jump-diff 末尾「10-29 作者追加」）：原来在别的页（设定卡……）就回到那一页、那一张；原来在正文就回到那一章、滚回原来的位置。待处理的卡
 * （`toggleChangePreview`）和已处理的卡（`recallChange`，只能看）一样。熄掉（再点一下 ↗）同退出；作者自己换走了，之后退出不再把他拽回去。
 *
 * 从真会话、真 `VariantA` 进去，落点是真的 `liveTargetOf` / `liveThenTargetOf`（同 `OutlineLive.test.tsx`）。jsdom 不排版：滚动位置拿 `scrollProbe`
 * 记（写进去多少、读出来就是多少），问的是「写回去的是不是 ↗ 之前那个数、写在正文那一格上」。
 */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = (): Session => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

afterEach(restoreScrollProbe);

function open(surface: "write" | "world") {
  current = null;
  render(
    <SessionProvider work={work} initialSurface={surface}>
      <Probe />
      {/* 锁着时那一步旁边那一句（导入、切换、还原……都是这一句），摆一份在旁边看它怎么说。 */}
      <p data-testid="lock-step">
        <LiveLockedStep what="导入" />
      </p>
      <VariantA />
    </SessionProvider>,
  );
  // 右组新开一个对话标签：live 只跟看得见的对话标签（作者 11-16「回到主页就收掉」，`conversationTab.testkit.ts`）——审阅胶囊画在它上面。
  openConversationTab();
}

const C2 = "名册上第三十七行被墨点过。";
/** 改第 2 章那一句。 */
function change(status: ChangeItemView["status"], id = status): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c2", anchor: "第三十七行" },
    payload: { text: "第三十八行" },
    rationale: "因为",
    base: { exists: true, chapter_id: "c2", text: C2 },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status,
  };
}

const textWork = () => workTextOf(session().planWork, session().drafts);

/** 待处理的卡上点 ↗。 */
function press(one: ChangeItemView) {
  const target = liveTargetOf(one, textWork());
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  act(() => session().toggleChangePreview(target));
}

/** 已处理的卡上点 ↗。 */
function recall(one: ChangeItemView) {
  const then = liveThenTargetOf(one, textWork());
  if (then === null) throw new Error("夹具坏了：画不出当时的改动");
  act(() => session().recallChange({ itemId: one.id, outcome: one.status as "rejected", then }));
}

/** 正文那一格的滚动区（`PlainTextManuscript` 最外那一层）。 */
function manuscriptScroll(): HTMLElement {
  const editor = screen.getByRole("textbox", { name: "章节正文" });
  for (let at: HTMLElement | null = editor.parentElement; at !== null; at = at.parentElement) {
    if (at.className.includes("overflow-y-auto")) return at;
  }
  throw new Error("找不到正文那一格的滚动区");
}

/** 在世界观页、设定卡那一格，选着「巡夜司」。 */
function onSettingCard() {
  open("world");
  act(() => {
    session().setWorldPane("setting");
    session().setSettingView("concept");
    session().setConceptId("k2");
  });
}

const backOnSettingCard = () => {
  expect(session().surface).toBe("world");
  expect(session().worldPane).toBe("setting");
  expect(session().settingView).toBe("concept");
  expect(session().conceptId).toBe("k2");
};

describe("卡上 ↗ 进 live，退出回到 ↗ 之前那一处", () => {
  it("设定卡那一页点待处理正文卡的 ↗：到第 2 章看 diff；退出 live 回到那张设定卡", async () => {
    onSettingCard();
    press(change("pending"));
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c2");
    expect(await screen.findByLabelText("正文预览")).toBeInTheDocument();

    act(() => session().liveExit());
    backOnSettingCard();
    expect(session().changePreview).toBeNull();
  });

  it("设定卡那一页点已放弃正文卡的 ↗：进 live、到第 2 章画它当时提的那一版、只能看；退出回到那张设定卡", async () => {
    onSettingCard();
    recall(change("rejected"));
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c2");
    expect(session().liveActive).toBe(true);
    expect(session().liveRecalled).toEqual({ itemId: "rejected", outcome: "rejected", moved: false });
    expect(session().liveLocked).toBe(true);
    const preview = await screen.findByLabelText("正文预览");
    expect(preview.querySelector('[data-diff="removed"]')?.textContent).toContain("七");
    expect(preview.querySelector('[data-diff="added"]')?.textContent).toContain("八");
    expect(document.querySelector('[data-live-recalled="rejected"]')?.textContent).toContain("历史修改 · 已拒绝");

    act(() => session().liveExit());
    backOnSettingCard();
    expect(session().liveRecalled).toBeNull();
    expect(session().liveLocked).toBe(false);
  });

  it("正文第 1 章中间点 ↗ 到第 2 章：退出回到第 1 章、滚回原来那一处（写在正文那一格上）", async () => {
    const probe = recordScrolls();
    open("write");
    act(() => session().setChapterId("c1"));
    manuscriptScroll().scrollTop = 480;

    press(change("pending"));
    expect(session().chapterId).toBe("c2");
    await screen.findByLabelText("正文预览");

    probe.written.length = 0;
    act(() => session().liveExit());
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c1");
    expect(session().manuscriptRestore).toMatchObject({ chapterId: "c1", top: 480 });
    await waitFor(() => expect(manuscriptScroll().scrollTop).toBe(480));
    expect(probe.written).toContain(manuscriptScroll());
  });

  it("同一章里点 ↗（预览把正文整块换掉）：退出照样滚回原处", async () => {
    recordScrolls();
    open("write");
    act(() => session().setChapterId("c2"));
    manuscriptScroll().scrollTop = 120;
    recall(change("rejected"));
    await screen.findByLabelText("正文预览");
    act(() => session().liveExit());
    await waitFor(() => expect(manuscriptScroll().scrollTop).toBe(120));
  });

  it("再点一下 ↗ 熄掉，也回到 ↗ 之前那一处（待处理、已处理都是）", async () => {
    onSettingCard();
    press(change("pending"));
    expect(session().surface).toBe("write");
    press(change("pending"));
    backOnSettingCard();

    recall(change("rejected"));
    expect(session().surface).toBe("write");
    recall(change("rejected"));
    backOnSettingCard();
    expect(session().liveRecalled).toBeNull();
  });

  it("连着点两张卡的 ↗：退出回到头一次之前那一处，不是第一张卡那一处", async () => {
    onSettingCard();
    recall(change("rejected"));
    press(change("pending"));
    expect(session().liveRecalled).toBeNull();
    act(() => session().liveExit());
    backOnSettingCard();
  });

  it("看着的时候作者自己换了一章：之后退出 live 不再把他拽回 ↗ 之前那一处", async () => {
    onSettingCard();
    press(change("pending"));
    await screen.findByLabelText("正文预览");
    act(() => session().setChapterId("c3"));
    await waitFor(() => expect(session().changePreview).toBeNull());
    act(() => session().liveExit());
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c3");
  });
});

/*
  已采纳、照记录画不出来的那几类（fix1，作者 10-29「其它卡片同理」）：看历史修改的那一会儿，各页照**内存里撤掉那一条之后**那一份书画（`Session.planWork`），
  那一条当作待处理画在上面；真的那一份（`bookWork`）一个字不动。熄掉、退出就换回真的那一份。
*/
describe("已采纳的卡 ↗：看历史修改时各页照内存里撤完那一份画", () => {
  it("删掉的那张设定卡（程录事）：进 live 到那张卡、卡回来了；真的书里没有它；退出就换回真的那一份", async () => {
    const one = ADOPTED_CASES["card.remove"];
    current = null;
    render(
      <SessionProvider work={one.book} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    const real = session().bookWork;
    const then = liveRevertTargetOf(one.item, real, one.tombstones ?? {}, (book: Work) => workTextOf(book, {}), false);
    if (then === null) throw new Error("夹具坏了：撤不出来");
    act(() => session().recallChange({ itemId: one.item.id, outcome: "adopted", then }));

    expect(session().liveRecalled).toEqual({ itemId: one.item.id, outcome: "adopted", moved: false });
    expect(session().surface).toBe("world");
    expect(session().conceptId).toBe("k5");
    expect(session().planWork).toBe(then.work);
    expect(session().planWork.concepts.map((card) => card.id)).toContain("k5");
    expect(session().bookWork).toBe(real);
    expect(session().bookWork.concepts.map((card) => card.id)).not.toContain("k5");
    expect((await screen.findAllByText("程录事")).length).toBeGreaterThan(0);

    act(() => session().liveExit());
    expect(session().liveRecalled).toBeNull();
    expect(session().planWork).toBe(real);
    expect(session().planWork.concepts.map((card) => card.id)).not.toContain("k5");
  });
});

/*
  看历史修改时主界面照内存里撤完那一份书画（`Session.planWork`），凡是能动的写入口写回去的就是撤完那一份（CONTROL 10-29 22:1x）。这几处原来没读锁：正文（只在
  拆 / 合冻结时只读）、正文工具条和查找条、卷与章那一页的章纲 / 卷纲框、锁定那一颗。看的时候只能看，退出就照旧能写。
*/
describe("看历史修改时撤完那一份不许写回书：那几处只能看", () => {
  const recallCase = (kind: string) => {
    const one = ADOPTED_CASES[kind];
    const then = liveRevertTargetOf(one.item, session().bookWork, one.tombstones ?? {}, (book: Work) => workTextOf(book, {}), false);
    if (then === null) throw new Error("夹具坏了：撤不出来");
    act(() => session().recallChange({ itemId: one.item.id, outcome: "adopted", then }));
  };
  const mount = (kind: string) => {
    current = null;
    render(
      <SessionProvider work={ADOPTED_CASES[kind].book} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
  };
  const editor = () => screen.getByRole("textbox", { name: "章节正文" });
  const TOOLS = ["撤销", "重做", "章内查找", "粘贴"];
  /** 锁定那几颗（章树上每一章、每一卷各一颗）。 */
  const locks = () => [...document.querySelectorAll<HTMLButtonElement>("button[data-lock]")];

  it("已采纳的拆章：正文是拆之前那一整章、只读，撤销 / 重做 / 查找 / 粘贴那一条不画，章树上锁定那几颗按不下去；退出换回今天那一章、能写", () => {
    mount("chapter.split");
    act(() => session().setChapterId("sA"));
    expect(editor()).toHaveAttribute("contenteditable", "true");
    expect(editor().textContent).not.toContain("火起。");
    for (const name of TOOLS) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    expect(locks().length).toBeGreaterThan(0);
    for (const lock of locks()) expect(lock).not.toBeDisabled();

    recallCase("chapter.split");
    expect(session().chapterId).toBe("sA");
    // 撤完那一份：拆之前那一整章（「火起。」那一段还在这一章里）。
    expect(editor().textContent).toContain("火起。");
    expect(editor()).toHaveAttribute("contenteditable", "false");
    expect(editor()).toHaveAttribute("aria-readonly", "true");
    for (const name of TOOLS) expect(screen.queryByRole("button", { name })).toBeNull();
    // 锁定那一颗：这一页上画的是撤完那一份（拆出来的那一章还不在），锁它写给的是另一本书。
    expect(locks().length).toBeGreaterThan(0);
    for (const lock of locks()) {
      expect(lock).toBeDisabled();
      expect(lock).toHaveAttribute("title", "正在查看历史修改，先不能改锁定。退出审阅提议再做。");
    }

    act(() => session().liveExit());
    expect(editor().textContent).not.toContain("火起。");
    expect(editor()).toHaveAttribute("contenteditable", "true");
    for (const name of TOOLS) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    for (const lock of locks()) expect(lock).not.toBeDisabled();
  });

  it("已采纳的删卷：卷与章那一页上删掉的那一卷画回来了，章纲 / 卷纲框只读；退出照旧能写", () => {
    mount("volume.remove");
    // 卷与章那一页：故事计划顶上那一排里的「大纲」（同 `volumes.test.tsx` 的 `openOutlinePane`）。
    const openVolumes = () => {
      act(() => session().setSurface("plan"));
      fireEvent.click(railButton("大纲"));
    };
    openVolumes();
    const boxes = () => screen.getAllByRole("textbox").filter((one) => /^(章纲|卷纲) · /.test(one.getAttribute("aria-label") ?? ""));
    expect(boxes().length).toBeGreaterThan(0);
    for (const box of boxes()) expect(box).not.toHaveAttribute("readonly");

    recallCase("volume.remove");
    expect(session().surface).toBe("plan");
    // 撤完那一份里那一卷还在：它的卷纲框也在——今天的书里没有这一卷，往这一格写就是写给书里没有的东西。
    expect(screen.getByRole("textbox", { name: "卷纲 · 卷三 · 空" })).toBeInTheDocument();
    expect(boxes().length).toBeGreaterThan(1);
    for (const box of boxes()) expect(box).toHaveAttribute("readonly");

    act(() => session().liveExit());
    openVolumes();
    expect(screen.queryByRole("textbox", { name: "卷纲 · 卷三 · 空" })).toBeNull();
    for (const box of boxes()) expect(box).not.toHaveAttribute("readonly");
  });
});

/*
  看历史修改时各页影子上的小标签（CONTROL 10-30 定 fix1 报告里那一处）：那时画的是已经采纳了的那一笔，「提议新增」「要删掉」「将挪到 …」是反话——换成「新增」「删掉」
  「挪到 …」，分类那一句「新增的分类」，ProposedCard 那一句「已采纳，只能看。」（不用「提议」「要」「将」「当时」）。预览待处理照旧说原来那几句，待处理那一句改短成
  「还没采纳，不在书里。」。

  同一类两样各走一遍：看历史修改是今天的书（采纳以后）+ 已采纳的那一条 ↗；预览待处理是采纳之前那一份书（`revertInMemory`）+ 同一条当待处理按 ↗。画法（颜色、划线、
  位置）两边一样，只差小标签那几个字。
*/
describe("看历史修改时影子上的小标签换说法；预览待处理照旧", () => {
  const mountBook = (book: Work) => {
    current = null;
    render(
      <SessionProvider work={book} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
  };
  const viewHistory = (kind: string) => {
    const one = ADOPTED_CASES[kind];
    mountBook(one.book);
    const then = liveRevertTargetOf(one.item, session().bookWork, one.tombstones ?? {}, (book: Work) => workTextOf(book, {}), false);
    if (then === null) throw new Error(`夹具坏了：${kind} 撤不出来`);
    act(() => session().recallChange({ itemId: one.item.id, outcome: "adopted", then }));
    expect(session().liveRecalled).not.toBeNull();
  };
  const previewPending = (kind: string) => {
    const one = ADOPTED_CASES[kind];
    const before = revertInMemory(one.book, one.item, one.tombstones);
    if (before === null) throw new Error(`夹具坏了：${kind} 撤不出采纳之前那一份`);
    mountBook(before);
    const target = liveTargetOf({ ...one.item, status: "pending" }, workTextOf(before, {}));
    if (isUnlocatable(target)) throw new Error(`夹具坏了：${kind} 当待处理定位不住（${target.unlocatable}）`);
    act(() => session().toggleChangePreview(target));
    expect(session().liveRecalled).toBeNull();
    expect(session().liveActive).toBe(true);
  };
  const shown = (text: string) => screen.queryAllByText(text, { exact: true }).length;

  const CASES: { kind: string; what: string; history: string; pending: string }[] = [
    { kind: "card.add", what: "新增设定卡（世界观左栏那一张）", history: "新增", pending: "提议新增" },
    { kind: "plan.node.add", what: "新增节点（大纲那一行）", history: "新增", pending: "提议新增" },
    { kind: "chapter.add", what: "新增一章（章树那一行）", history: "新增", pending: "提议新增" },
    { kind: "card.remove", what: "删设定卡（左栏那一张、主区那一张）", history: "删掉", pending: "要删掉" },
    { kind: "plan.node.move", what: "挪节点（原位那一行挂的小签）", history: "挪到 沈砚入巡夜司 后面", pending: "将挪到 沈砚入巡夜司 后面" },
    { kind: "card_category.add", what: "新增分类（主区那一块）", history: "新增的分类", pending: "提议新增的分类，应用之后才建出来" },
  ];
  for (const { kind, what, history, pending } of CASES) {
    it(`${kind} · ${what}：看历史修改时「${history}」，预览待处理时「${pending}」`, () => {
      viewHistory(kind);
      expect(shown(history), `看历史修改时没画「${history}」`).toBeGreaterThan(0);
      expect(shown(pending), `看历史修改时还画着「${pending}」`).toBe(0);
      cleanup();

      previewPending(kind);
      expect(shown(pending), `预览待处理时没画「${pending}」`).toBeGreaterThan(0);
      expect(shown(history), `预览待处理时画成了「${history}」`).toBe(0);
    });
  }

  it("card.add · 主区那一块（ProposedCard）：看历史修改时「历史修改」「已采纳，只能看。」；预览待处理时「提议新增」「还没采纳，不在书里。」", () => {
    viewHistory("card.add");
    const block = () => document.querySelector<HTMLElement>("[data-world-main]")!;
    expect(within(block()).getByText("历史修改", { exact: true })).toBeInTheDocument();
    expect(within(block()).getByText("已采纳，只能看。", { exact: true })).toBeInTheDocument();
    expect(block().textContent).not.toMatch(/提议|还没采纳|当时/);
    cleanup();

    previewPending("card.add");
    expect(within(block()).getByText("提议新增", { exact: true })).toBeInTheDocument();
    expect(within(block()).getByText("还没采纳，不在书里。", { exact: true })).toBeInTheDocument();
  });
});

/*
  锁着时那几句分开说（CONTROL 10-29 定自查表）：看历史修改（已处理的卡 ↗）时说「正在查看历史修改，先不能…。退出审阅提议再做。」——那时没有「把待处理的提议处理完」
  可言；预览提议时照旧。
*/
describe("锁着时那一句：预览提议 / 查看历史修改分开说", () => {
  it("看历史修改时不提「预览提议」「待处理」；预览待处理的卡时照旧", async () => {
    open("write");
    recall(change("rejected"));
    const step = () => screen.getByTestId("lock-step").textContent ?? "";
    expect(session().liveLocked).toBe(true);
    expect(step()).toBe("正在查看历史修改，先不能导入。退出审阅提议再做。");
    expect(step()).not.toMatch(/预览提议|待处理/);

    act(() => session().liveExit());
    press(change("pending"));
    expect(session().liveLocked).toBe(true);
    expect(step()).toBe("正在审阅提议，先不能导入。退出审阅提议，或者把待处理的提议处理完。");
  });
});
