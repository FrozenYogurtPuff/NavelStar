import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { emptyWork, work as sample } from "../fixture";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { NO_VOLUMES_OR_CHAPTERS_YET } from "./Onboarding";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * live mode 里「空着时新增」（作者 2026-10-05：「那这个在live mode里显示有问题，没有正确预览，请修复。」）。
 *
 * 现场：作者的书 0 卷 0 章，AI 提了一条 `volume.add`（卷名 + 一大段带换行的卷纲，`afterId: null`、`base.siblings: []`）。大纲页那条快速道
 * ~~`buckets.length > 0 &&`~~ 在书里一卷一章都没有时整条不画，「第一卷前面」那颗绿影胶囊跟着一起没了；新卷自带的卷纲也没有地方画。
 *
 * 从 `session` 那一头进去（同 `live-newkinds.test.tsx`）：落点是真的 `liveTargetOf`、影子是真的 `liveShadow.ts`、屏幕是真的 `VariantA`。
 * 真后端那一头在 `e2e/live-empty-add.spec.ts`。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.unstubAllGlobals();
});

const VOLUME_ID = "01M3TNMY2N3FBYJEHS6M3VOL01";
const VOLUME_TITLE = "第一卷 · 配角不认命";
/** 长卷纲，带换行：三段。 */
const VOLUME_OUTLINE = "主角本是配角，却不肯按剧本退场。\n她在第一次放送里抢了主角的台词。\n卷末：观众第一次记住了她的名字。";
const CHAPTER_ID = "01M3TNMY2N3FBYJEHS6M3CHA01";
const CHAPTER_TITLE = "夜巡";
const CHAPTER_OUTLINE = "写他第一次巡夜。\n路上遇到青绫。";

function stubLiveOn() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
}

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
function session(): Session {
  if (current === null) throw new Error("还没挂上");
  return current;
}

async function open(book: Work) {
  current = null;
  stubLiveOn();
  render(
    <SessionProvider work={book} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  // ~~先把协作设置读回来（`reloadCollabSettings`）~~：那一份单 32 拿掉了；留一拍，同原来那一下的时机。
  await act(async () => undefined);
  // ~~`expect(session().liveEnabled).toBe(true)`~~：live mode 永远开着（作者 2026-10-15），会话上没有这一格了。
}

function item(id: string, one: Pick<ChangeItemView, "kind" | "target" | "payload" | "base">): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    rationale: "因为",
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...one,
  };
}

function targetOf(one: ChangeItemView): LiveTarget {
  const target = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  return target;
}

function queue(items: ChangeItemView[]) {
  act(() => {
    items.forEach((one, index) => session().noteProposalLocated(one.id, targetOf(one), null, index, 1));
  });
  act(() => session().toggleChangePreview(targetOf(items[0])));
}

/** 现场那一条：空书上新添第一卷，带长卷纲。 */
const volumeAdd = (afterId: string | null, siblings: string[]) =>
  item("va", {
    kind: "volume.add",
    target: { afterId },
    payload: { volumeId: VOLUME_ID, afterId, title: VOLUME_TITLE, outline: VOLUME_OUTLINE },
    base: { siblings },
  });

/** 新添一章，带章纲和正文（形状照后端 `propose_chapter_add`）。 */
const chapterAdd = (volumeId: string | null) =>
  item("ca", {
    kind: "chapter.add",
    target: { afterId: null, volumeId },
    payload: { chapterId: CHAPTER_ID, volumeId, afterId: null, title: CHAPTER_TITLE, text: "他推开门。", outline: CHAPTER_OUTLINE },
    base: {},
  });

const lane = () => screen.queryByRole("complementary", { name: "卷与章" });
/** 空书时快速道那一栏：在（列表栏常驻），只有那一句「还没有卷和章。」，没有一卷、一章、一条绿影。 */
const laneIsEmpty = () => {
  const found = lane();
  return found !== null && found.textContent?.includes("还没有卷和章。") === true && found.querySelector("[data-live-ghost], section") === null;
};

/**
 * 退出 live：回到点 ↗ 之前那一处（作者 10-29：「同时应该进live mode，这样退出之后又回到正常正文或者之前的界面」）——这几条都是在创作页点的卡，回到创作页；
 * 再走到故事计划那一格（`pane`），看画过的那一块收干净了没有（~~退出以后停在 live 落的那一页上~~）。
 */
async function exitThenVisit(pane: "volumes" | "tree") {
  act(() => session().liveExit());
  await waitFor(() => expect(session().surface).toBe("write"));
  act(() => {
    session().setPlanPane(pane);
    session().setSurface("plan");
  });
}
const newBlock = (key: string) => document.querySelector<HTMLElement>(`[data-live-new="${key}"]`);

/** 一块纲的 diff：全是绿字（没有一处删）、字一个不差、换行照留（每一处换行一枚绿「↵」，那一格 pre-wrap）。 */
function expectAllGreen(block: HTMLElement | null, text: string) {
  const diff = block?.querySelector<HTMLElement>("[data-live-outline]");
  expect(diff).not.toBeNull();
  // 加上的换行在原字前面多一枚「↵」（`markNewlines`）；拿掉那几枚，字一个不差。
  expect(diff?.textContent?.replaceAll("↵", "")).toBe(text);
  expect(diff).toHaveClass("whitespace-pre-wrap");
  expect(diff?.querySelectorAll('[data-diff="added"]').length).toBeGreaterThan(0);
  expect(diff?.querySelector('[data-diff="removed"]')).toBeNull();
  expect(diff?.querySelectorAll('[data-newline="added"]')).toHaveLength(text.split("\n").length - 1);
}

describe("live · 空书上新添一卷（带卷纲）", () => {
  it("快速道照样出来、画那颗绿影胶囊；总览一块绿色新卷：卷名 + 卷纲全文绿字、换行照留；退出 live 回到点卡之前的创作页，大纲那一格回到空书原样", async () => {
    /*
      证伪：
      - 把 `buckets.length > 0 &&` 那道放回去（快速道只看真卷）——红在 `lane()` 那一句；
      - 「新卷卷纲不画」（总览那一块不画 / 不带纲）——红在 `expectAllGreen`。
    */
    await open(emptyWork);
    // ~~空书时快速道整条不画~~：作者 11-14 批的左侧导航，列表栏常驻，空书这一栏照样在，只说一句「还没有卷和章。」、一条绿影都没有。
    expect(laneIsEmpty()).toBe(true);
    queue([volumeAdd(null, [])]);
    await waitFor(() => expect(session().planPane).toBe("volumes"));

    await waitFor(() => expect(lane()).not.toBeNull());
    expect(lane()?.querySelector(`[data-live-ghost="${VOLUME_TITLE}"]`)?.textContent).toContain("提议新增");

    const block = newBlock(`volume:${VOLUME_ID}`);
    expect(block?.textContent).toContain(VOLUME_TITLE);
    expect(block?.textContent).toContain("提议新增");
    expectAllGreen(block, VOLUME_OUTLINE);
    // 画着一卷新添的时候，「还没有卷章」那一句不说。
    expect(screen.queryByText(NO_VOLUMES_OR_CHAPTERS_YET)).toBeNull();
    // 停在总览：live 不替作者开单编（新添要看的是落在哪儿）。
    expect(document.querySelector("[data-document-editor-mode]")).toBeNull();

    await exitThenVisit("volumes");
    await waitFor(() => expect(newBlock(`volume:${VOLUME_ID}`)).toBeNull());
    expect(laneIsEmpty()).toBe(true);
    expect(screen.getByText(NO_VOLUMES_OR_CHAPTERS_YET)).toBeInTheDocument();
    expect(session().planWork.volumes).toEqual([]);
  });

  it("点那一块的全屏：单编里卷纲全是绿字、没有框可打字；退出 live 回到创作页，单编收起、大纲那一格回到空书", async () => {
    await open(emptyWork);
    queue([volumeAdd(null, [])]);
    await waitFor(() => expect(newBlock(`volume:${VOLUME_ID}`)).not.toBeNull());

    fireEvent.click(screen.getByRole("button", { name: `展开${VOLUME_TITLE}卷纲全屏预览` }));
    const pane = await screen.findByRole("region", { name: `${VOLUME_TITLE}卷纲文档` });
    const preview = within(pane).getByRole("article", { name: "正文预览" });
    expect(preview.textContent).toContain("她在第一次放送里抢了主角的台词。");
    expect(preview.querySelectorAll('[data-diff="added"]').length).toBeGreaterThan(0);
    expect(preview.querySelector('[data-diff="removed"]')).toBeNull();
    expect(within(pane).queryByRole("textbox")).toBeNull();
    expect(within(pane).getByText("卷纲 · 提议新增")).toBeInTheDocument();

    await exitThenVisit("volumes");
    await waitFor(() => expect(screen.queryByRole("region", { name: `${VOLUME_TITLE}卷纲文档` })).toBeNull());
    expect(laneIsEmpty()).toBe(true);
    expect(screen.getByText(NO_VOLUMES_OR_CHAPTERS_YET)).toBeInTheDocument();
  });
});

describe("live · 有卷的书上新添一卷（带卷纲）", () => {
  it("新卷插在对的位置（卷一后面），卷纲看得见", async () => {
    await open(sample);
    queue([volumeAdd("v1", sample.volumes.map((one) => one.id))]);
    await waitFor(() => expect(newBlock(`volume:${VOLUME_ID}`)).not.toBeNull());

    const block = newBlock(`volume:${VOLUME_ID}`);
    expectAllGreen(block, VOLUME_OUTLINE);
    // 紧挨在卷一那一块后面，第二卷前面。
    const first = document.querySelector('[data-volume-heading="v1"]')?.closest("section");
    expect(first?.nextElementSibling).toBe(block);
    const second = document.querySelector('[data-volume-heading="v2"]')?.closest("section");
    expect(block?.nextElementSibling).toBe(second);
  });
});

describe("live · 新添一章（带章纲）落在空书 / 空卷里", () => {
  it("空书：创作页章树一行绿影；大纲页总览「未分卷」那一组里一张绿卡，章纲全文绿字", async () => {
    /*
      证伪：大纲页换回 ~~`volumeBuckets(work)`~~（不为影子摆「未分卷」）——红在 `newBlock` 那一句。
    */
    await open(emptyWork);
    queue([chapterAdd(null)]);
    await waitFor(() => expect(document.querySelector(`[data-live-ghost="${CHAPTER_TITLE}"]`)).not.toBeNull());
    expect(session().surface).toBe("write");

    act(() => {
      session().setSurface("plan");
      session().setPlanPane("volumes");
    });
    await waitFor(() => expect(newBlock(`chapter:${CHAPTER_ID}`)).not.toBeNull());
    const block = newBlock(`chapter:${CHAPTER_ID}`);
    expect(block?.textContent).toContain(CHAPTER_TITLE);
    expectAllGreen(block, CHAPTER_OUTLINE);
    expect(block?.closest("section")?.querySelector("[data-volume-heading]")?.textContent).toContain("未分卷");

    await exitThenVisit("volumes");
    await waitFor(() => expect(newBlock(`chapter:${CHAPTER_ID}`)).toBeNull());
    expect(screen.getByText(NO_VOLUMES_OR_CHAPTERS_YET)).toBeInTheDocument();
  });

  it("空卷：创作页那一卷底下一行绿影；大纲页那一卷里一张绿卡，章纲全文绿字；全屏里也是", async () => {
    const book: Work = { ...emptyWork, volumes: [{ id: "v1", position: 0, title: "空卷", outline: "" }] };
    await open(book);
    queue([chapterAdd("v1")]);
    await waitFor(() =>
      expect(document.querySelector(`[data-tree-group="v1"] [data-live-ghost="${CHAPTER_TITLE}"]`)).not.toBeNull(),
    );

    act(() => {
      session().setSurface("plan");
      session().setPlanPane("volumes");
    });
    await waitFor(() => expect(newBlock(`chapter:${CHAPTER_ID}`)).not.toBeNull());
    const block = newBlock(`chapter:${CHAPTER_ID}`);
    expectAllGreen(block, CHAPTER_OUTLINE);
    expect(block?.closest("section")?.querySelector('[data-volume-heading="v1"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: `展开${CHAPTER_TITLE}章纲全屏预览` }));
    const pane = await screen.findByRole("region", { name: `${CHAPTER_TITLE}章纲文档` });
    const preview = within(pane).getByRole("article", { name: "正文预览" });
    expect(preview.textContent).toContain("路上遇到青绫。");
    expect(within(pane).queryByRole("textbox")).toBeNull();
  });
});

/*
  第 4 条自查里修的那一处：故事计划中间那条节点链，**这一层一个真节点都没有时整块换成虚线框**（`NodeChain` 的 ~~`nodes.length === 0`~~
  那一支），绿影没有地方画。空线上新添第一个节点，屏幕上一张卡都没有。2026-10-06 故事线换成大纲（`outline/OutlineWorkbench.tsx`），
  同一个毛病在大纲上是空线那一行「这条线还没有节点，从这里写第一个」：有影子时那一行换成绿影。
*/
describe("live · 空线上新添第一个节点（故事线大纲）", () => {
  const book: Work = {
    ...sample,
    lines: [...sample.lines, { id: "l3", position: sample.lines.length, title: "空线", color: "#5b8def", description: "", fields: [] }],
  };
  const outline = () => document.querySelector<HTMLElement>('[role="tree"]');
  const emptyLine = () => within(outline() as HTMLElement).queryByRole("button", { name: /这条线还没有节点/ });

  it("空线那一块画那一行绿影，不是「从这里写第一个」那一行；退出 live 回到创作页，那一格回到那一行", async () => {
    /*
      证伪：把 `lineBody` 里「有影子就画影子」那一支拿掉（空线一律那一行）——红在第一句 `querySelector`。
    */
    await open(book);
    queue([
      item("pn", {
        kind: "plan.node.add",
        target: { line_id: "l3", parent_id: null, after_id: null },
        payload: { id: "01M3TNMY2N3FBYJEHS6M3NODE1", title: "第一个节点", body: "她第一次站上舞台。" },
        base: { siblings: [] },
      }),
    ]);
    await waitFor(() => expect(outline()?.querySelector('[data-live-ghost="第一个节点"]')).not.toBeNull());
    expect(outline()?.querySelector('[data-live-ghost="第一个节点"]')?.closest('section[aria-label="空线"]')).not.toBeNull();
    expect(emptyLine()).toBeNull();

    await exitThenVisit("tree");
    await waitFor(() => expect(outline()?.querySelector('[data-live-ghost="第一个节点"]')).toBeNull());
    expect(emptyLine()).toBeInTheDocument();
  });
});

/*
  作者 10-05 看了合进 main 的这一单：「侧边栏现在会显示两条一模一样的新增」——快速道上面那一排一颗绿胶囊，下面那棵按卷分的树里
  ~~又一条胶囊样的绿影（`LiveGhostRow`）~~。照真卷的样子改：上面一颗胶囊，树里一个分组标题（圆点 + 卷名 + 章数，下面「还没有章。」），
  绿底、带「提议新增」；点标题 / 胶囊打开只读单编。
*/
/*
  作者 11-14 批的左侧导航：快速道上面那一排卷胶囊并进了分组标题（单子「原来顶上那排卷的小标签改成分组」）——~~上面一颗胶囊 + 树里一个分组标题~~，
  新添、挪动的那一卷在快速道里只剩树里那一个分组标题（作者 10-05 那一条「别画两颗一样的」照样守着：一处，不是两处）。
*/
describe("live · 快速道上新添的那一卷：树里一个分组标题（~~上面一颗胶囊~~），不是两颗一样的胶囊", () => {
  /** 快速道里画这一卷的那几处：上面那颗胶囊、树里那个分组标题。 */
  const railMarks = (title: string) =>
    Array.from(lane()?.querySelectorAll<HTMLElement>(`[data-live-ghost="${title}"]`) ?? []);
  const isCapsule = (one: HTMLElement) => one.className.includes("rounded-full");

  it("空书：分组标题一个（不是胶囊样、~~上面另有一颗胶囊~~），标题带「提议新增」、章数 0、「还没有章。」；点标题进只读单编", async () => {
    /*
      证伪：「树里照旧画胶囊样那一条」（`railGhost` 换回 `LiveGhostRow`）——红在「没有胶囊」那一句。
    */
    await open(emptyWork);
    queue([volumeAdd(null, [])]);
    await waitFor(() => expect(railMarks(VOLUME_TITLE)).toHaveLength(1));

    const marks = railMarks(VOLUME_TITLE);
    expect(marks.filter(isCapsule)).toHaveLength(0);
    const heading = marks.find((one) => !isCapsule(one));
    expect(heading).toBeDefined();
    expect(heading?.closest("[data-live-ghost-group]")).not.toBeNull();
    expect(heading?.textContent).toContain(VOLUME_TITLE);
    expect(heading?.textContent).toContain("提议新增");
    expect(heading?.textContent).toContain("0");
    expect(heading?.closest("section")?.textContent).toContain("还没有章。");
    // 绿底（底色 + 细描边），不是虚线胶囊。
    expect(heading?.className).toContain("bg-[#dff0e2]");
    expect(heading?.className).not.toContain("border-dashed");

    fireEvent.click(within(heading as HTMLElement).getByRole("button", { name: VOLUME_TITLE }));
    const pane = await screen.findByRole("region", { name: `${VOLUME_TITLE}卷纲文档` });
    expect(within(pane).queryByRole("textbox")).toBeNull();
  });

  /*
    ~~「点上面那颗胶囊：也进只读单编」~~——上面那一排卷胶囊没了（作者 11-14 批的左侧导航），只剩分组标题那一处，点它进只读单编（上一条）。这一条反过来守：
    快速道里新添的那一卷只有一处、没有胶囊样的那一颗。
  */
  it("快速道里新添的那一卷只有分组标题那一处，没有胶囊（~~上面那颗胶囊也进只读单编~~）", async () => {
    await open(emptyWork);
    queue([volumeAdd(null, [])]);
    await waitFor(() => expect(railMarks(VOLUME_TITLE)).toHaveLength(1));
    expect(railMarks(VOLUME_TITLE).filter(isCapsule)).toHaveLength(0);
    expect(railMarks(VOLUME_TITLE)[0].closest("[data-live-ghost-group]")).not.toBeNull();
  });

  it("有卷的书、新卷排在第二卷后面：树里那个分组标题紧跟在第二卷那一组后面；退出 live 回到创作页，两处都没了", async () => {
    await open(sample);
    queue([volumeAdd("v2", sample.volumes.map((one) => one.id))]);
    await waitFor(() => expect(railMarks(VOLUME_TITLE)).toHaveLength(1));

    expect(railMarks(VOLUME_TITLE).filter(isCapsule)).toHaveLength(0);
    const group = lane()?.querySelector<HTMLElement>(`[data-live-ghost-group="${VOLUME_TITLE}"]`);
    // 树里一组一个 `<section>`：新卷那一组的前一组就是第二卷。
    const previous = group?.previousElementSibling as HTMLElement | null;
    expect(previous?.textContent).toContain(sample.volumes[1].title);

    await exitThenVisit("volumes");
    await waitFor(() => expect(railMarks(VOLUME_TITLE)).toHaveLength(0));
    expect(lane()?.querySelector("[data-live-ghost-group]")).toBeNull();
  });

  it("挪一卷（同一个毛病）：树里是分组标题「挪到这里」、没有胶囊（~~上面「挪到这里」一颗胶囊~~）", async () => {
    await open(sample);
    queue([
      item("vm", {
        kind: "volume.move",
        target: { volumeId: "v2" },
        payload: { volumeId: "v2", afterId: null },
        base: { siblings: sample.volumes.map((one) => one.id) },
      }),
    ]);
    const title = sample.volumes[1].title;
    await waitFor(() => expect(railMarks(title).length).toBeGreaterThan(0));
    const marks = railMarks(title);
    expect(marks.filter(isCapsule)).toHaveLength(0);
    const heading = marks.find((one) => !isCapsule(one));
    expect(heading?.textContent).toContain("挪到这里");
    expect(heading?.closest("[data-live-ghost-group]")).not.toBeNull();
  });
});
