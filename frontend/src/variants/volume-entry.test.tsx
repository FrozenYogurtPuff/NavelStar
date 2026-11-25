import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WRITE_DELAY } from "../api/writeQueue";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 「卷与章」入口改版（作者 2026-09-12）：
 *
 * > 「现在原本的+改成「+ 新增卷」，点击后弹出窗口新建卷名。在卷上最右侧添加+号，点击+号后在该
 * > 卷结尾新增章节。原本的卷上hover出现的跳转符号在+号右边，两个都设置为一直显示，不再响应
 * > hover事件hide&show。」
 *
 * 以及同一天那一句：「一个卷都没有时，章建进「未分卷」；有了卷以后只建进卷里。」
 *
 * 这个文件管三件：「+ 新增卷」那个小窗、卷那一行上 ↗ 和〔＋〕的摆法与常显、以及没有卷时
 * 「未分卷」那一行的〔＋〕。卷上〔＋〕落在哪一卷、代价是什么，在 `VariantAWrite.test.tsx`
 * 的「卷上那颗〔＋〕」那一族；空书引导那颗「建第一章」在 `Onboarding.test.tsx`。
 */

afterEach(restoreScrollProbe);

function openWrite(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

const structure = () => screen.getAllByRole("complementary")[0];
const newVolumeButton = () => within(structure()).getByRole("button", { name: "+ 新增卷" });
const dialog = () => screen.getByRole("dialog", { name: "新增卷" });
const titleField = () => within(dialog()).getByRole("textbox", { name: "卷名" });
const confirmButton = () => within(dialog()).getByRole("button", { name: "确认" });

/** 写入排在队列里发，所以断言之前要把队列跑完。同 `VariantAWrite.test.tsx`。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

function posts(path: "/volumes" | "/chapters") {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.map(([input, init]) => ({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
    }))
    .filter((sent) => sent.method === "POST" && sent.url.endsWith(path));
}

/** 卷那一行：卷名那一格往上找到带 `data-tree-row` 的那一层。 */
function volumeRow(title: string): HTMLElement {
  const row = within(structure()).getByText(title).closest<HTMLElement>("[data-tree-row]");
  if (row === null) throw new Error(`卷「${title}」那一行不在树上`);
  return row;
}

describe("「+ 新增卷」", () => {
  it("抬头那颗印着「+ 新增卷」：点了开一个小窗，不建章，手落在卷名上", async () => {
    openWrite();

    fireEvent.click(newVolumeButton());
    await settleWrites();

    expect(dialog()).toBeInTheDocument();
    expect(document.activeElement).toBe(titleField());
    expect(posts("/chapters")).toHaveLength(0);
    expect(posts("/volumes")).toHaveLength(0);
  });

  it("卷名去掉首尾空白后是空的：确认按不下去，回车也不算", async () => {
    openWrite();
    fireEvent.click(newVolumeButton());

    fireEvent.change(titleField(), { target: { value: "   " } });
    expect(confirmButton()).toBeDisabled();
    fireEvent.keyDown(titleField(), { key: "Enter" });
    await settleWrites();

    expect(posts("/volumes")).toHaveLength(0);
    // 小窗还开着：什么都没发生，作者还在原地。
    expect(dialog()).toBeInTheDocument();
  });

  /**
   * 回车确认；新卷排在**所有卷的最后**。发的是 `{id, position: 卷数, title}`——`position`
   * 就是末尾那一格本来的号，不靠服务端的钳位。卷名只去首尾空白，**不剥「第X卷」**（卷名
   * 今天没有规范化规则，作者没裁）。
   */
  it("回车确认：新卷排在所有卷的最后，发的是那一格本来的号，卷名不剥「第X卷」", async () => {
    openWrite();
    fireEvent.click(newVolumeButton());

    fireEvent.change(titleField(), { target: { value: "  第三卷 夜巡  " } });
    fireEvent.keyDown(titleField(), { key: "Enter" });
    await settleWrites();

    expect(screen.queryByRole("dialog", { name: "新增卷" })).toBeNull();
    const sent = posts("/volumes");
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({
      id: expect.any(String),
      position: work.volumes.length,
      title: "第三卷 夜巡",
    });
    // 树上那一行排在原来最后那一卷**之后**。
    const last = volumeRow(work.volumes[work.volumes.length - 1].title);
    expect(last.compareDocumentPosition(volumeRow("第三卷 夜巡")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Esc 取消：小窗关掉，什么都不发", async () => {
    openWrite();
    fireEvent.click(newVolumeButton());
    fireEvent.change(titleField(), { target: { value: "卷三" } });

    fireEvent.keyDown(document, { key: "Escape" });
    await settleWrites();

    expect(screen.queryByRole("dialog", { name: "新增卷" })).toBeNull();
    expect(posts("/volumes")).toHaveLength(0);
  });

  it("确认之后树把新的那一卷滚到正中，只滚了树那一个容器", async () => {
    const probe = recordScrolls();
    openWrite();
    fireEvent.click(newVolumeButton());
    fireEvent.change(titleField(), { target: { value: "卷三" } });

    fireEvent.click(confirmButton());
    await settleWrites();

    // 不用 `scrolledRow`（它取第一个量过的非容器元素，而正文那边也在量东西）：正着问——写的
    // 只有树这一个容器，新的那一卷那一行在被量过的里面。
    expect(probe.written).toHaveLength(1);
    const row = volumeRow("卷三");
    expect(probe.written[0]).toContainElement(row);
    expect(probe.measured).toContain(row);
  });
});

/**
 * 卷那一行：〔＋〕在左、↗ 在右，**两颗一直看得见**；章那一行不动（↗ 和 × 仍旧指到那一行才显）。
 *
 * **钉的是 class**：jsdom 不跑 Tailwind，`opacity-0` / `group-hover:opacity-100` 在这里一条
 * CSS 规则都没有，`toBeVisible()` 对它们永远说「看得见」。所以问的是「这一格该带哪几个类」，
 * 理由同 `VariantAWrite.test.tsx`「添加节奏那颗 ✓」那一族。
 */
describe("卷那一行：↗ 常显，章那一行不动", () => {
  const volume = work.volumes[0];
  const classes = (element: HTMLElement) => element.className.split(/\s+/);

  it("卷上的 ↗ 不带任何悬停才显的机关", () => {
    openWrite();
    const jump = within(structure()).getByRole("button", {
      name: `去故事计划改「${volume.title}」的卷纲`,
    });

    expect(classes(jump)).not.toContain("opacity-0");
    expect(jump.className).not.toContain("group-hover:");
    // ~~那一行也不再带 `group`：它子树里再没有用得着它的东西。~~ 作者 2026-09-30 要删卷：「鼠标hover到卷上的时候，↗ 旁边也
    // 出现一个 x」——那颗 × 照章那一行指到才显，靠的就是这一行的 `group`。用得着它的只有那颗 ×，↗ 自己照旧常显（上面两句）。
    expect(classes(volumeRow(volume.title))).toContain("group");
    const cross = within(volumeRow(volume.title)).getByRole("button", { name: `删除「${volume.title}」` });
    expect(cross.className).toContain("group-hover:opacity-100");
  });

  it("章上的 ↗ 照旧悬停才显——作者只说了卷", () => {
    openWrite();
    const chapter = work.chapters[0];
    const jumps = within(structure()).getAllByRole("button", { name: /的章纲$/ });
    const jump = jumps.find((one) => (one.getAttribute("aria-label") ?? "").includes(chapter.title));
    if (jump === undefined) throw new Error(`第一章「${chapter.title}」那一行的 ↗ 不在树上`);

    expect(classes(jump)).toContain("opacity-0");
    expect(classes(jump)).toContain("group-hover:opacity-100");
  });

  /**
   * ~~〔＋〕在 ↗ 的左边~~——作者 2026-09-14：「删掉卷标题旁的新建章按钮。改成每卷末尾一行「+ 添加
   * 章」」。卷那一行上只剩折叠那一颗和 ↗，~~↗ 仍是最后一个、贴着右缘~~（10-21 起最右边是锁定那颗锁，↗ 紧挨在它左边）。
   */
  it("卷那一行上没有建章的按钮了，最后三颗从左到右是删卷 ×、锁、↗，↗ 贴着右缘", () => {
    openWrite();
    const row = volumeRow(volume.title);
    const jump = within(row).getByRole("button", { name: `去故事计划改「${volume.title}」的卷纲` });

    expect(within(row).queryByRole("button", { name: /新建一章|添加章/ })).toBeNull();
    expect(within(row).queryByRole("textbox")).toBeNull();
    // ~~`row.lastElementChild` 就是 ↗~~：2026-09-30 起 ↗ 左边多了删卷那颗 ×，两颗装在 `OutlineJump` 那一摞里（同章那一行）。
    // ~~↗ 仍是这一行最后一颗按钮~~：~~10-21 起最后一颗是锁定那颗锁，↗ 紧挨在锁左边~~——作者 11-15「统一成× 🔒↗ 吧」：从左到右 ×、锁、↗，
    // 锁夹在中间（`OutlineJump` 的 `lock`），↗ 又是这一行最后一颗。
    const buttons = within(row).getAllByRole("button");
    const lock = row.querySelector(`[data-lock-target="volume:${volume.id}"]`);
    const remove = within(row).getByRole("button", { name: `删除「${volume.title}」` });
    expect(buttons.slice(-3)).toEqual([remove, lock, jump]);
    expect(row.lastElementChild?.lastElementChild).toBe(jump);
  });
});

/**
 * 「一个卷都没有时，章建进「未分卷」；有了卷以后只建进卷里。」（作者 2026-09-12）
 *
 * 书里已经有章、但一个卷都没有——比如导入的 TXT 没认出卷——「未分卷」那一行挂一颗〔＋〕。判的
 * 是「书里有没有卷」，不是「未分卷」这三个字。有卷时那一行不挂，见 `VariantAWrite.test.tsx`。
 */
describe("书里一个卷都没有时，「未分卷」那一行挂〔＋〕", () => {
  const noVolumes: Work = {
    ...work,
    volumes: [],
    chapters: work.chapters.map((chapter, index) => ({
      ...chapter,
      volumeId: null,
      position: index,
    })),
  };

  it("在那一行建：建进「未分卷」、排在那一组的末尾", async () => {
    openWrite(noVolumes);

    // ~~先在框里敲「新的一章」再按 ✓~~——2026-10-04 起点一下就建（见下面「点一下就建」那一族）。
    fireEvent.click(within(structure()).getByRole("button", { name: "在「未分卷」末尾添加章" }));
    await settleWrites();

    const sent = posts("/chapters");
    expect(sent).toHaveLength(1);
    expect(sent[0].body.volumeId).toBeNull();
    expect(sent[0].body.position).toBe(noVolumes.chapters.length);
    expect(sent[0].body.title).toBe("未命名");
  });
});

/** 卷那一行上折 / 开的那一颗：三角、卷名、纲目预览是同一颗按钮。 */
function foldOf(title: string): HTMLElement {
  const fold = volumeRow(title).querySelector<HTMLElement>("button[aria-expanded]");
  if (fold === null) throw new Error(`卷「${title}」那一行上没有折叠的按钮`);
  return fold;
}

/**
 * 作者 2026-09-14：「结构树：卷也要能折叠（和章一样）。」
 *
 * 默认全开；点卷名（和它左边那个三角是同一颗）收起这一卷的章连同末尾那一行「＋ 添加章」，再点一下
 * 回来。卷那一行自己不走——收起来之后还得有地方点开它（component-guidelines「Removing an expanded
 * item's own row … without checking that something else can fold it back」）。
 */
describe("卷能折叠", () => {
  const [first, second] = work.volumes;
  const chaptersOf = (id: string) => work.chapters.filter((chapter) => chapter.volumeId === id);
  /**
   * 那一章那一行在不在树上。认 `data-tree-row`（章 id），不认章名：章名在树上不止出现一处——卷纲、
   * 章纲那一行预览里完全可以写着别的章的名字（样例书里「名册」就是）。
   */
  const shown = (chapterId: string) =>
    structure().querySelector(`[data-tree-row="${chapterId}"]`) !== null;

  it("点卷名：这一卷的章和「＋ 添加章」一起收起来，别的卷不动；再点一下回来", () => {
    // 地基：两卷各有章，不然「别的卷不动」问不出来。
    expect(chaptersOf(first.id).length).toBeGreaterThan(0);
    expect(chaptersOf(second.id).length).toBeGreaterThan(0);
    openWrite();
    const fold = foldOf(first.title);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(fold.querySelector("[data-caret]")).toHaveAttribute("data-caret", "open");
    for (const chapter of chaptersOf(first.id)) expect(shown(chapter.id)).toBe(true);

    fireEvent.click(fold);

    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(fold.querySelector("[data-caret]")).toHaveAttribute("data-caret", "closed");
    for (const chapter of chaptersOf(first.id)) expect(shown(chapter.id)).toBe(false);
    // ~~`textbox`~~：「＋ 添加章」2026-10-04 起是一颗按钮。
    expect(
      within(structure()).queryByRole("button", { name: `在「${first.title}」末尾添加章` }),
    ).toBeNull();
    // 没收起来的那一卷还挂着——不然上面那句对一个哪儿都没有的按钮也成立。
    expect(
      within(structure()).getByRole("button", { name: `在「${second.title}」末尾添加章` }),
    ).toBeInTheDocument();
    for (const chapter of chaptersOf(second.id)) expect(shown(chapter.id)).toBe(true);
    // 卷那一行还在，↗ 也在。
    expect(
      within(volumeRow(first.title)).getByRole("button", {
        name: `去故事计划改「${first.title}」的卷纲`,
      }),
    ).toBeInTheDocument();

    fireEvent.click(fold);

    expect(fold).toHaveAttribute("aria-expanded", "true");
    for (const chapter of chaptersOf(first.id)) expect(shown(chapter.id)).toBe(true);
  });
});

/**
 * ~~作者 2026-09-14：「改成每卷末尾一行「+ 添加章」，交互照抄「+ 添加节奏」：点上去输入章名，有字时右侧
 * 出现 ✓，点 ✓ 建新章。」调度：「复用添加节奏那套，不要另写一份。」~~
 *
 * 作者 2026-10-04 改成点一下就建：「在左侧边章节列表，点击添加章的时候，先创建好新章节（默认名 未命名）、再进入章名
 * 编辑模式 默认全选文本，可以直接输入文字替换，旁边仍然有 ✅ 号」。从前那一族（「没字 ✓ 藏着」「回车等于点 ✓」）问的
 * 那几件事没丢，挪到了新那一行的章名框上。
 *
 * 判据钉 class 的理由同 `VariantAWrite.test.tsx`「添加节奏那颗 ✓」那一族：jsdom 不跑 Tailwind，
 * `invisible` 在这里没有 CSS，`toBeVisible()` 对它永远说「看得见」。
 */
describe("每卷末尾那一行「＋ 添加章」：点一下就建「未命名」，新那一行进章名编辑", () => {
  const volume = work.volumes[0];
  const inVolume = work.chapters.filter((chapter) => chapter.volumeId === volume.id);
  const addButton = () =>
    within(structure()).getByRole("button", { name: `在「${volume.title}」末尾添加章` });
  /** 新那一章排在这一卷最后：号是这一卷原有章数加一（样例书卷一就是全书开头）。 */
  const label = `第${inVolume.length + 1}章章名`;
  const nameField = () => within(structure()).getByRole<HTMLInputElement>("textbox", { name: label });
  const nameConfirm = () => within(structure()).getByRole("button", { name: `确认${label}` });
  /** 树上还有没有哪一行在改名。按样子认，不按号——问的是「整棵树上一个都没有」。 */
  const anyNameField = () => within(structure()).queryByRole("textbox", { name: /^第\d+章章名$/ });

  /** 发出去的改章名请求（`PATCH /api/chapters/{id}`）。 */
  function chapterPatches() {
    return vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input, init]) => ({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
      }))
      .filter((sent) => sent.method === "PATCH" && /\/api\/chapters\/[^/?]+$/.test(sent.url))
      .map((sent) => ({ url: sent.url, body: sent.body }));
  }

  /**
   * 数「一笔改名都没发」之前先把合并器那一窗等过去：改名走 `chapterSlot.patch`，压 `WRITE_DELAY` 才发，只跑微任务就数
   * 的话，「Esc 也改名」那一刀照样数到 0。
   */
  async function passWriteWindow() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, WRITE_DELAY + 50));
    });
    await settleWrites();
  }

  /** 点一下，等建章那一笔发出去，回新那一章的 id。 */
  async function addOne(): Promise<string> {
    fireEvent.click(addButton());
    await settleWrites();
    const sent = posts("/chapters");
    expect(sent).toHaveLength(1);
    return String(sent[0].body.id);
  }

  /** 那一章那一行（认 `data-tree-row`，不认章名——要问的正是名字）。 */
  function rowOf(id: string): HTMLElement {
    const row = structure().querySelector<HTMLElement>(`[data-tree-row="${id}"]`);
    if (row === null) throw new Error(`${id} 那一行不在树上`);
    return row;
  }

  it("点一下：发了建章请求、名字是「未命名」、落在这一卷末尾；新那一行是章名框，聚焦、全选，旁边有 ✓", async () => {
    openWrite();
    const id = await addOne();

    const [sent] = posts("/chapters");
    expect(sent.body.title).toBe("未命名");
    expect(sent.body.volumeId).toBe(volume.id);
    expect(sent.body.position).toBe(inVolume.length);

    // 框长在新那一章自己那一行上。
    expect(rowOf(id)).toContainElement(nameField());
    expect(nameField()).toHaveValue("未命名");
    expect(document.activeElement).toBe(nameField());
    expect(nameField().selectionStart).toBe(0);
    expect(nameField().selectionEnd).toBe(3);
    expect(rowOf(id)).toContainElement(nameConfirm());
    expect(nameConfirm()).toBeEnabled();
    expect(nameConfirm().className.split(" ")).not.toContain("invisible");
    // 正文抬头那个章名框不跟着打开：两个框抢一个光标（`createChapterIn` 头上）。
    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
    // 建出来就叫「未命名」，没有第二笔改名。
    expect(chapterPatches()).toEqual([]);
  });

  /**
   * 敲「第九章 雨夜」落下来的是「雨夜」：号是 `session.renameChapter` 那一头剥的（`normalizeChapterTitle`），落进去的名字
   * 是剥过的——这一条问的就是「走的是那一条现成的路，不是自己发了一个 PATCH」。
   */
  it("敲字替换后按 ✓：走 renameChapter（号剥掉），左栏是新名、退出编辑", async () => {
    openWrite();
    const id = await addOne();

    fireEvent.change(nameField(), { target: { value: "第九章 雨夜" } });
    // ✓ 按下去不让框先失焦（见 `ChapterNameField` 头上）：`mousedown` 的缺省动作被拦掉了。
    expect(fireEvent.mouseDown(nameConfirm())).toBe(false);
    fireEvent.click(nameConfirm());

    await waitFor(() =>
      expect(chapterPatches()).toEqual([{ url: expect.stringMatching(new RegExp(`/api/chapters/${id}$`)), body: { title: "雨夜" } }]),
    );
    expect(anyNameField()).toBeNull();
    expect(within(rowOf(id)).getByText("雨夜")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("雨夜");
  });

  it("回车和 ✓ 一样：落名字、退出编辑", async () => {
    openWrite();
    const id = await addOne();

    fireEvent.change(nameField(), { target: { value: "雨夜" } });
    fireEvent.keyDown(nameField(), { key: "Enter" });

    await waitFor(() =>
      expect(chapterPatches()).toEqual([{ url: expect.stringMatching(new RegExp(`/api/chapters/${id}$`)), body: { title: "雨夜" } }]),
    );
    expect(anyNameField()).toBeNull();
    expect(within(rowOf(id)).getByText("雨夜")).toBeInTheDocument();
  });

  it("框空着（含全是空格）：✓ 藏着、按不下去，回车也不落，框还开着", async () => {
    openWrite();
    await addOne();

    for (const blank of ["", "   "]) {
      fireEvent.change(nameField(), { target: { value: blank } });
      expect(nameConfirm()).toBeDisabled();
      expect(nameConfirm().className.split(" ")).toContain("invisible");

      fireEvent.keyDown(nameField(), { key: "Enter" });
      fireEvent.click(nameConfirm());
      await passWriteWindow();

      expect(chapterPatches()).toEqual([]);
      expect(nameField()).toHaveValue(blank);
    }
  });

  it("Esc：敲了字也不改名，退出编辑，那一章还叫「未命名」", async () => {
    openWrite();
    const id = await addOne();

    fireEvent.change(nameField(), { target: { value: "雨夜" } });
    fireEvent.keyDown(nameField(), { key: "Escape" });
    await passWriteWindow();

    expect(chapterPatches()).toEqual([]);
    expect(anyNameField()).toBeNull();
    expect(within(rowOf(id)).getByText("未命名")).toBeInTheDocument();
    expect(within(rowOf(id)).queryByText("雨夜")).toBeNull();
  });

  it("点别处和 Esc 一样；切到别的程序（窗口失焦）不算点别处，框和敲了一半的字都留着", async () => {
    openWrite();
    const id = await addOne();
    fireEvent.change(nameField(), { target: { value: "雨" } });

    // 窗口失焦：框也会收到一次 `blur`，那一刻 `document.hasFocus()` 是 false。
    const away = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.blur(nameField());
    away.mockRestore();
    expect(nameField()).toHaveValue("雨");

    // 点别处。
    fireEvent.blur(nameField());
    await passWriteWindow();

    expect(chapterPatches()).toEqual([]);
    expect(anyNameField()).toBeNull();
    expect(within(rowOf(id)).getByText("未命名")).toBeInTheDocument();
  });

  it("一个字没改就按回车：不发改名", async () => {
    openWrite();
    await addOne();

    fireEvent.keyDown(nameField(), { key: "Enter" });
    await passWriteWindow();

    expect(chapterPatches()).toEqual([]);
    expect(anyNameField()).toBeNull();
  });

  /**
   * 节拍调整态（选中了一拍）这一栏是灰的、点不着：「＋ 添加章」那一行跟章那几行一起。钉 class 的理由同上——jsdom 里
   * `pointer-events-none` 挡不住 `fireEvent.click`。
   */
  it("选中一拍时那一行跟章那几行一起淡、点不着", () => {
    openWrite();
    // 先切到「青绫纸」（c3，「未拆的信」那一拍在它底下），再点那一拍。
    const c3 = structure().querySelector<HTMLElement>('[data-tree-row="c3"] [data-chapter-row] > button');
    if (c3 === null) throw new Error("青绫纸那一行不在树上");
    fireEvent.click(c3);
    expect(addButton().closest("[data-tree-tail]")?.className.split(" ")).not.toContain("pointer-events-none");
    fireEvent.click(within(structure()).getByRole("button", { name: /节拍「未拆的信」字数/ }));

    const tail = addButton().closest("[data-tree-tail]");
    expect(tail?.className.split(" ")).toEqual(expect.arrayContaining(["pointer-events-none", "opacity-35"]));
  });

  it("和节奏那一行还是同一种虚线框；「添加章」那三个字和「添加节奏」占位字同一个颜色（默认主题对比度单：一起换成 8d8277）", () => {
    openWrite();
    const beatField = within(structure()).getByRole("textbox", { name: "添加节奏" });

    const frame = beatField.parentElement?.className.split(" ") ?? [];
    expect(frame.length).toBeGreaterThan(0);
    expect(addButton().className.split(" ")).toEqual(expect.arrayContaining(frame));
    expect(addButton()).toHaveTextContent("＋添加章");
    expect(within(addButton()).getByText("添加章").className).toContain("text-(color:--c-8d8277)");
    expect(beatField.className).toContain("placeholder:text-(color:--c-8d8277)");
  });
});
