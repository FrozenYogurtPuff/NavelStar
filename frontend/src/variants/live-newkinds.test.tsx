import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { reloadCollabSettings } from "../settings/collabStore";
import type { Work } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * Live 预览里的提议卡 fe-newkinds 那十类（派单第 3 条）：
 *
 * - 章纲 / 卷纲修改：**默认用单编（全屏）看**——切到故事计划页的大纲那一格、开那一章 / 那一卷的单编，编辑区换成 diff、章纲
 *   改不动；作者这一次 live 里自己缩小回总览了，下一条纲不再拽回单编，总览里那一行照样画 diff；走开（下一条不是纲、退出 live）
 *   单编还原。
 * - 故事线、卷：影子画在对应的列表上——线在故事计划页线那一栏的胶囊上，卷在大纲页左边那条快速道上。
 *
 * 从 `session` 那一头进去（同 `live-structure.test.tsx`）：落点是真的 `liveTargetOf`、影子是真的 `liveShadow.ts`、屏幕是真的
 * `VariantA`；live 开着（设置里那个勾），队列走 `noteProposalLocated` + `toggleChangePreview`，同 `live-switch.test.tsx`。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.unstubAllGlobals();
});

const book: Work = {
  ...work,
  lines: [...work.lines, { id: "l3", position: work.lines.length, title: "空线", color: "#5b8def", description: "", fields: [] }],
  volumes: [...work.volumes, { id: "v3", position: work.volumes.length, title: "空卷", outline: "" }],
};

function stubLiveOn() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/settings/collaboration")) {
        return new Response(
          JSON.stringify({ collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: false, liveModeEnabled: true }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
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

async function open() {
  current = null;
  stubLiveOn();
  render(
    <SessionProvider work={book} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  await act(async () => {
    await reloadCollabSettings();
  });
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

/** 这几条排进 live 队列（面板报上来的「定位」），再点第一条进预览。 */
function queue(items: ChangeItemView[]) {
  act(() => {
    items.forEach((one, index) => session().noteProposalLocated(one.id, targetOf(one), null, index, 1));
  });
  act(() => session().toggleChangePreview(targetOf(items[0])));
}

const outline = (id: string, chapterId: string, text: string) =>
  item(id, {
    kind: "chapter.outline",
    target: { chapter_id: chapterId },
    payload: { outline: text },
    base: { exists: true, chapter_id: chapterId, outline: book.chapters.find((one) => one.id === chapterId)?.outline ?? "" },
  });

describe("live · 章纲 / 卷纲修改：默认全屏单编看 diff", () => {
  it("进 live 自动到故事计划页大纲那一格、开那一章的单编，编辑区是 diff，章纲改不动", async () => {
    await open();
    queue([outline("o1", "c3", "沈砚认出了青绫纸。")]);

    await waitFor(() => expect(session().surface).toBe("plan"));
    expect(session().planPane).toBe("volumes");
    const pane = await screen.findByRole("region", { name: "第3章章纲文档" });
    // 编辑区整块换成 diff：绿的是这一条要加的字；编辑器（那个可打字的框）不在了。
    const added = within(pane).getByText("沈砚认出了青绫纸。");
    expect(added.className).toContain("bg-[#dff0e2]");
    expect(within(pane).queryByRole("textbox")).toBeNull();
  });

  it("作者自己缩小回总览：这一次 live 里下一条纲不再拽回单编，总览里那一行画 diff；退出 live 就不再画", async () => {
    await open();
    queue([outline("o1", "c3", "沈砚认出了青绫纸。"), outline("o2", "c2", "名册上多了一个名字。")]);
    const pane = await screen.findByRole("region", { name: "第3章章纲文档" });
    fireEvent.click(within(pane).getByRole("button", { name: "退出第3章全屏编辑" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "第3章章纲文档" })).toBeNull());
    expect(session().liveOutlineOverview).toBe(true);
    // 总览里第 3 章那一行：框换成 diff。
    const row3 = document.querySelector<HTMLElement>('[data-outline-row="c3"]');
    expect(row3?.querySelector("[data-live-outline]")?.textContent).toBe("沈砚认出了青绫纸。");

    act(() => session().liveStep(1));
    await waitFor(() => expect(session().liveTarget?.itemId).toBe("o2"));
    // 不拽回单编：第 2 章的单编没开，总览里那一行画 diff。
    expect(screen.queryByRole("region", { name: "第2章章纲文档" })).toBeNull();
    await waitFor(() =>
      expect(
        document.querySelector<HTMLElement>('[data-outline-row="c2"] [data-live-outline]')?.textContent,
      ).toContain("名册上多了一个名字。"),
    );

    act(() => session().liveExit());
    await waitFor(() => expect(document.querySelector("[data-live-outline]")).toBeNull());
    expect(session().liveOutlineOverview).toBe(false);
  });

  /**
   * 作者 10-05：「diff情况下也应该正常显示换行，不要所有的内容都塌缩在一行里」。总览里那一行的章纲 diff 照样分段（那一格带 pre-wrap），
   * 加上的换行有一枚绿「↵」。单编里那一份是 `PreviewManuscript`，在 `diffNewlines.test.tsx` 里问。
   */
  it("总览里那一行的章纲 diff：照样分段，加上的换行有记号", async () => {
    await open();
    queue([outline("o1", "c3", "沈砚认出了青绫纸。\n他没有声张。")]);
    const pane = await screen.findByRole("region", { name: "第3章章纲文档" });
    fireEvent.click(within(pane).getByRole("button", { name: "退出第3章全屏编辑" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "第3章章纲文档" })).toBeNull());
    const diff = document.querySelector<HTMLElement>('[data-outline-row="c3"] [data-live-outline]');
    expect(diff).toHaveClass("whitespace-pre-wrap");
    expect(diff?.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    expect(diff?.textContent).toContain("\n");
  });

  /**
   * 作者 10-06：改得碎的那一段先红后绿。总览里那一框和单编（`PreviewManuscript`，在 `diffStacked.test.tsx` 里问）同一个分法：第 1 章
   * 的章纲三处改动、夹缝一两个字，原文（红、删除线）一整块在上、改后（绿）一整块在下。
   */
  it("总览里那一行的章纲改得碎：原文一整块在上、改后一整块在下", async () => {
    await open();
    queue([outline("o1", "c1", "沈砚进北衙，头回见着青绫信。")]);
    const pane = await screen.findByRole("region", { name: "第1章章纲文档" });
    fireEvent.click(within(pane).getByRole("button", { name: "退出第1章全屏编辑" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "第1章章纲文档" })).toBeNull());
    const diff = document.querySelector<HTMLElement>('[data-outline-row="c1"] [data-live-outline]');
    expect(diff).not.toBeNull();
    const before = within(diff!).getByRole("group", { name: "原文" });
    const after = within(diff!).getByRole("group", { name: "改后" });
    expect(before.textContent).toBe("沈砚入巡夜司，第一次摸到青绫纸。");
    expect(after.textContent).toBe("沈砚进北衙，头回见着青绫信。");
    expect(before).toHaveClass("line-through");
    expect(after).not.toHaveClass("line-through");
  });

  it("走开就还原：下一条不是纲，live 开的单编收起来", async () => {
    await open();
    queue([
      outline("o1", "c3", "沈砚认出了青绫纸。"),
      item("v1r", {
        kind: "volume.rename",
        target: { volumeId: "v2" },
        payload: { volumeId: "v2", title: "卷二 · 旧档" },
        base: { exists: true, title: "卷二 · 未名" },
      }),
    ]);
    await screen.findByRole("region", { name: "第3章章纲文档" });
    act(() => session().liveStep(1));
    await waitFor(() => expect(session().liveTarget?.itemId).toBe("v1r"));
    await waitFor(() => expect(screen.queryByRole("region", { name: "第3章章纲文档" })).toBeNull());
    // 走开不算「作者缩小过」。
    expect(session().liveOutlineOverview).toBe(false);
  });

  it("卷纲修改同样开那一卷的单编、编辑区是 diff", async () => {
    await open();
    queue([
      item("vo", {
        kind: "volume.outline",
        target: { volume_id: "v2" },
        payload: { outline: "旧档重启那一年。" },
        base: { exists: true, volume_id: "v2", outline: "" },
      }),
    ]);
    const pane = await screen.findByRole("region", { name: "卷二 · 未名卷纲文档" });
    expect(within(pane).getByText("旧档重启那一年。").className).toContain("bg-[#dff0e2]");
    expect(within(pane).queryByRole("textbox")).toBeNull();
  });
});

describe("live · 故事线的影子画在故事计划页线那一栏", () => {
  const lines = () => screen.getByRole("complementary", { name: "故事线" });

  it("故事线新增：落到计划页，主线后面插一颗绿影胶囊（带提议里的颜色）", async () => {
    await open();
    queue([
      item("la", {
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5LNE", title: "南市火案", color: "#d9822b" },
        base: { siblings: ["l1", "l2", "l3"] },
      }),
    ]);
    await waitFor(() => expect(session().surface).toBe("plan"));
    expect(session().planPane).toBe("tree");
    const ghost = await within(lines()).findByText("南市火案");
    const capsule = ghost.closest<HTMLElement>("[data-live-ghost]");
    expect(capsule?.dataset.liveGhost).toBe("南市火案");
    // 排在「主线」那一颗后面。
    expect(capsule?.previousElementSibling?.textContent).toContain("主线");
    expect(within(capsule as HTMLElement).getByText("提议新增")).toBeInTheDocument();
    // 名字前面那个点是提议里的颜色（`#d9822b`）。
    const dot = [...(capsule as HTMLElement).querySelectorAll<HTMLElement>("span")].find(
      (one) => one.style.backgroundColor !== "",
    );
    expect(dot?.style.backgroundColor).toBe("rgb(217, 130, 43)");
  });

  it("故事线删除：那一颗胶囊罩红、写着「要删掉」；改名：逐字 diff", async () => {
    await open();
    queue([
      item("ld", {
        kind: "story_line.remove",
        target: { id: "l3" },
        payload: {},
        base: { exists: true, title: "空线", color: "#5b8def", position: 2 },
      }),
      item("lr", {
        kind: "story_line.rename",
        target: { id: "l2" },
        payload: { title: "北衙旧档" },
        base: { exists: true, title: "北衙旧案" },
      }),
    ]);
    await waitFor(() => expect(lines().querySelector('[data-live-mark="removed"]')?.textContent).toContain("空线"));
    expect(lines().querySelector('[data-live-mark="removed"]')?.textContent).toContain("要删掉");
    act(() => session().liveStep(1));
    await waitFor(() => expect(lines().querySelector('[data-live-mark="changed"]')).not.toBeNull());
    // 逐字：「案」划掉（红），「档」加上（绿）。
    const changed = lines().querySelector<HTMLElement>('[data-live-mark="changed"]') as HTMLElement;
    expect(within(changed).getByText("案").className).toContain("line-through");
    expect(within(changed).getByText("档").className).toContain("bg-[#dff0e2]");
  });
});

describe("live · 卷的影子画在大纲页的快速道上", () => {
  const lane = () => screen.getByRole("complementary", { name: "卷与章" });

  it("卷新增：落到大纲页（停在总览），快速道上「卷一」后面一颗绿影胶囊", async () => {
    await open();
    queue([
      item("va", {
        kind: "volume.add",
        target: { afterId: "v1" },
        payload: { volumeId: "01ARZ3NDEKTSV4RRFFQ69G5VOL", afterId: "v1", title: "卷三 · 南市", outline: "" },
        base: { siblings: ["v1", "v2", "v3"] },
      }),
    ]);
    await waitFor(() => expect(session().planPane).toBe("volumes"));
    await waitFor(() => expect(lane().querySelectorAll('[data-live-ghost="卷三 · 南市"]').length).toBeGreaterThan(0));
    const capsule = lane().querySelector<HTMLElement>('[data-live-ghost="卷三 · 南市"]');
    expect(capsule?.previousElementSibling?.textContent).toContain("卷一 · 青绫");
    // 停在总览：没有开任何单编。
    expect(document.querySelector("[data-document-editor-mode]")).toBeNull();
  });

  it("卷移动：原位那一卷罩红写「挪走」，新位置一颗「挪到这里」", async () => {
    await open();
    queue([
      item("vm", {
        kind: "volume.move",
        target: { volumeId: "v3" },
        payload: { volumeId: "v3", afterId: null },
        base: { siblings: ["v1", "v2", "v3"] },
      }),
    ]);
    await waitFor(() => expect(lane().querySelector('[data-live-mark="removed"]')).not.toBeNull());
    expect(lane().querySelector('[data-live-mark="removed"]')?.textContent).toContain("挪走");
    const moved = lane().querySelector<HTMLElement>('[data-live-ghost="空卷"]');
    expect(moved?.textContent).toContain("挪到这里");
  });

  it("本轮走过的那几条画浅、挂 data-live-faint（落到改动上时不认它，`landing.ts`）；正看着的这一条不挂", async () => {
    await open();
    queue([
      item("va", {
        kind: "volume.add",
        target: { afterId: null },
        payload: { volumeId: "01ARZ3NDEKTSV4RRFFQ69G5VOL", afterId: null, title: "卷零 · 序", outline: "" },
        base: { siblings: ["v1", "v2", "v3"] },
      }),
      item("vr1", {
        kind: "volume.rename",
        target: { volumeId: "v1" },
        payload: { volumeId: "v1", title: "卷一 · 入司" },
        base: { exists: true, title: "卷一 · 青绫" },
      }),
      item("vr2", {
        kind: "volume.rename",
        target: { volumeId: "v2" },
        payload: { volumeId: "v2", title: "卷二 · 北衙" },
        base: { exists: true, title: "卷二 · 未名" },
      }),
    ]);
    await waitFor(() => expect(lane().querySelectorAll('[data-live-ghost="卷零 · 序"]').length).toBe(2));
    // 正看着的是新添那一卷：胶囊、树里那一组的抬头都不挂。
    lane().querySelectorAll('[data-live-ghost="卷零 · 序"]').forEach((one) => expect(one).not.toHaveAttribute("data-live-faint"));
    // 一条一条走过去（一步跳两条的话，中间那一条没走过、不画）。
    act(() => session().liveStep(1));
    act(() => session().liveStep(1));
    await waitFor(() => expect(lane().querySelectorAll('[data-live-mark="changed"]').length).toBe(4));
    // 换到改卷二名字那一条：新添那一卷（点得开的那一种胶囊、树里那一组的抬头）、改过名的卷一（真胶囊、树里那一卷的抬头）都还画着、排在前面——浅的那一层，都挂上。
    const added = lane().querySelectorAll('[data-live-ghost="卷零 · 序"]');
    expect(added.length).toBe(2);
    added.forEach((one) => expect(one).toHaveAttribute("data-live-faint", ""));
    const changed = [...lane().querySelectorAll<HTMLElement>('[data-live-mark="changed"]')];
    const first = changed.filter((one) => one.textContent?.includes("卷一"));
    const second = changed.filter((one) => one.textContent?.includes("卷二"));
    expect(first.length).toBe(2);
    expect(second.length).toBe(2);
    first.forEach((one) => expect(one).toHaveAttribute("data-live-faint", ""));
    // 改卷二名字那一条是正看着的：不挂。
    second.forEach((one) => expect(one).not.toHaveAttribute("data-live-faint"));
  });
});

/*
  落到改动上（`landing.ts` 的 `firstLiveMark`）只认正看着的这一条：本轮走过的那几处还画着、可能排在前面，它们那一行要挂 `data-live-faint`。
  章树那一行由 e2e「章树同一棵树上两条」守着；节拍那一行、时间轴清单那一行样例书上造不出「浅的排在前面、远到看不见正看着的那一处」
  （一章只有三拍、时间轴一屏放得下），在这里直接问标记。
*/
describe("live · 本轮走过的那几行挂 data-live-faint，正看着的不挂", () => {
  it("章树节拍那一行：先删第一拍、再删第三拍，换到第二条——第一拍那一行挂、第三拍那一行不挂", async () => {
    await open();
    queue([
      item("ba", { kind: "beat.remove", target: { beatId: "b4" }, payload: { beatId: "b4" }, base: { chapterId: "c3", title: "雨停" } }),
      item("bb", { kind: "beat.remove", target: { beatId: "b6" }, payload: { beatId: "b6" }, base: { chapterId: "c3", title: "南市火光" } }),
    ]);
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-beat-row="${id}"]`);
    await waitFor(() => expect(row("b4")).toHaveAttribute("data-live-mark", "removed"));
    expect(row("b4")).not.toHaveAttribute("data-live-faint");
    act(() => session().liveStep(1));
    await waitFor(() => expect(row("b6")).toHaveAttribute("data-live-mark", "removed"));
    expect(row("b6")).not.toHaveAttribute("data-live-faint");
    expect(row("b4")).toHaveAttribute("data-live-mark", "removed");
    expect(row("b4")).toHaveAttribute("data-live-faint", "");
  });

  it("时间轴清单那一行（~~只有底色类名~~，摸底时一块记号都没量到）：删一个时刻、再改另一个的名，换到第二条——删的那一行罩红、挂浅", async () => {
    await open();
    queue([
      item("tr", { kind: "time.point.remove", target: { id: "t2" }, payload: {}, base: { exists: true, title: "名册被点" } }),
      item("tn", { kind: "time.point.rename", target: { id: "t1" }, payload: { title: "初雪那夜" }, base: { exists: true, title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" } }),
    ]);
    const row = (id: string) => document.querySelector<HTMLElement>(`[data-row-id="${id}"] button`);
    await waitFor(() => expect(row("t2")).toHaveAttribute("data-live-mark", "removed"));
    expect(row("t2")).not.toHaveAttribute("data-live-faint");
    act(() => session().liveStep(1));
    await waitFor(() => expect(row("t1")).toHaveAttribute("data-live-mark", "changed"));
    expect(row("t1")).not.toHaveAttribute("data-live-faint");
    expect(row("t2")).toHaveAttribute("data-live-mark", "removed");
    expect(row("t2")).toHaveAttribute("data-live-faint", "");
  });
});

/**
 * 节拍改一格（H 单 `beat.fields`）：落到那一章、那一拍那一行。颜色就显示在这一行（行头那颗点）——改色只画 diff：那颗能点的不画，换成前后两颗，
 * 行尾也不再多一句「改动」；「跟着正文长」这一行不显示，只靠底色和「改动」说这一拍被动了。
 */
describe("live · 节拍改一格画在章树那一拍上", () => {
  const beatNow = (id: string) => {
    const found = session().planWork.chapters.flatMap((chapter) => chapter.beats).find((one) => one.id === id);
    if (found === undefined) throw new Error(`夹具坏了：没有节拍 ${id}`);
    return found;
  };
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-beat-row="${id}"]`);
  const fields = (id: string, beatId: string, before: Record<string, unknown>, after: Record<string, unknown>) =>
    item(id, { kind: "beat.fields", target: { beatId }, payload: { beatId, before, after }, base: { chapterId: "c3", before } });

  it("改色：行头换成前后两颗点（旧的、新的），能点的那颗不在，不写「改动」", async () => {
    await open();
    const was = beatNow("b6").color;
    queue([fields("bc", "b6", { color: was }, { color: "#d4679a" })]);
    await waitFor(() => expect(row("b6")).toHaveAttribute("data-live-mark", "changed"));
    const dots = row("b6")!.querySelector("[data-live-beat-color]");
    expect(dots, "行头没画颜色的前后").not.toBeNull();
    expect(dots!.querySelector('[data-diff="removed"]')).toHaveAttribute("title", `原来的颜色 ${was}`);
    expect(dots!.querySelector('[data-diff="added"]')).toHaveAttribute("title", "改成的颜色 #d4679a");
    expect(screen.queryByRole("button", { name: "更改节拍「南市火光」颜色" })).toBeNull();
    expect(within(row("b6")!).queryByText("改动")).toBeNull();
  });

  it("改「跟着正文长」：这一行不显示它，只有底色和「改动」；行头那颗点照旧", async () => {
    await open();
    const was = beatNow("b6").tailFollowing;
    queue([fields("bt", "b6", { tailFollowing: was }, { tailFollowing: !was })]);
    await waitFor(() => expect(row("b6")).toHaveAttribute("data-live-mark", "changed"));
    expect(within(row("b6")!).getByText("改动")).toBeInTheDocument();
    expect(row("b6")!.querySelector("[data-live-beat-color]")).toBeNull();
    expect(screen.getByRole("button", { name: "更改节拍「南市火光」颜色" })).toBeInTheDocument();
  });
});
