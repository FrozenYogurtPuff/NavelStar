import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { recordScrolls, restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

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
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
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
describe("卷那一行：〔＋〕和 ↗ 常显，章那一行不动", () => {
  const volume = work.volumes[0];
  const classes = (element: HTMLElement) => element.className.split(/\s+/);

  it("卷上的 ↗ 不带任何悬停才显的机关", () => {
    openWrite();
    const jump = within(structure()).getByRole("button", {
      name: `去故事计划改「${volume.title}」的卷纲`,
    });

    expect(classes(jump)).not.toContain("opacity-0");
    expect(jump.className).not.toContain("group-hover:");
    // 那一行也不再带 `group`：它子树里再没有用得着它的东西。
    expect(classes(volumeRow(volume.title))).not.toContain("group");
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

  it("〔＋〕在 ↗ 的左边，↗ 仍是这一行最后一个、贴着右缘", () => {
    openWrite();
    const row = volumeRow(volume.title);
    const add = within(row).getByRole("button", { name: `在「${volume.title}」末尾新建一章` });
    const jump = within(row).getByRole("button", { name: `去故事计划改「${volume.title}」的卷纲` });

    expect(add.compareDocumentPosition(jump) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.lastElementChild).toBe(jump);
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

  it("点它：建进「未分卷」、排在那一组的末尾", async () => {
    openWrite(noVolumes);

    fireEvent.click(
      within(structure()).getByRole("button", { name: "在「未分卷」末尾新建一章" }),
    );
    await settleWrites();

    const sent = posts("/chapters");
    expect(sent).toHaveLength(1);
    expect(sent[0].body.volumeId).toBeNull();
    expect(sent[0].body.position).toBe(noVolumes.chapters.length);
  });
});
