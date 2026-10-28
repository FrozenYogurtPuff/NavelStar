import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import type { Work } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 提议卡 fe-newkinds 那十类（章纲 / 卷纲、故事线、卷）的卡，从真挂载点画：`VariantA` + 真的协作栏 + 真的提议卡，只把网络换成桩
 * （同 `kind-names.test.tsx`）。
 *
 * 判据（CONTROL 的派单第 2 条）：首行三个 badge（审核状态 / 提议类型 / 修改类型）、标题行、收着的两行字段预览；同类两条进合成一行。
 *
 * 样例书加一根「空线」`l3`、一卷「空卷」`v3`：删线、删卷、挪到最前那几条要一根空线、一卷空卷来提。
 */

afterEach(() => {
  restoreScrollProbe();
});

const book: Work = {
  ...work,
  lines: [...work.lines, { id: "l3", position: work.lines.length, title: "空线", color: "#5b8def", description: "", fields: [] }],
  volumes: [...work.volumes, { id: "v3", position: work.volumes.length, title: "空卷", outline: "" }],
};

type Call = { tool: string; args: Record<string, unknown>; item: ChangeItemView };

const common = { rationale: "因为", variantIndex: 1, editedByAuthor: false, status: "pending" as const, setId: "s1" };

function call(
  id: string,
  position: number,
  tool: string,
  args: Record<string, unknown>,
  item: Pick<ChangeItemView, "kind" | "target" | "payload" | "base">,
): Call {
  return { tool, args, item: { ...common, ...item, id, versionRootId: id, versionNumber: 1, position, variantGroup: `g-${id}` } };
}

const LINE = "01ARZ3NDEKTSV4RRFFQ69G5LNE";
const VOLUME = "01ARZ3NDEKTSV4RRFFQ69G5VOL";

/** 十类各一条：`[条目, 标题行, 提议类型 badge, 修改类型 badge, 收着那两行里该看见的字]`。 */
const TEN: [Call, string, string, string, string][] = [
  [
    call("co", 0, "propose_outline", { scope: "chapter", id: "c3", outline: "沈砚认出了青绫纸。" }, {
      kind: "chapter.outline",
      target: { chapter_id: "c3" },
      payload: { outline: "沈砚认出了青绫纸。" },
      base: { exists: true, chapter_id: "c3", outline: "" },
    }),
    "第3章 青绫纸",
    "☰大纲",
    "修改",
    "沈砚认出了青绫纸。",
  ],
  [
    call("vo", 0, "propose_outline", { scope: "volume", id: "v2", outline: "旧档重启那一年。" }, {
      kind: "volume.outline",
      target: { volume_id: "v2" },
      payload: { outline: "旧档重启那一年。" },
      base: { exists: true, volume_id: "v2", outline: "" },
    }),
    "卷二 · 未名",
    "☰大纲",
    "修改",
    "旧档重启那一年。",
  ],
  [
    call("la", 0, "propose_story_line", { action: "add", title: "南市火案", color: "#d9822b", after_id: "l1" }, {
      kind: "story_line.add",
      target: { after_id: "l1" },
      payload: { id: LINE, title: "南市火案", color: "#d9822b" },
      base: { siblings: ["l1", "l2", "l3"] },
    }),
    "南市火案",
    "故事线",
    "新增",
    "线名：南市火案 · 颜色：#d9822b · 排到：主线 后面",
  ],
  [
    call("lr", 0, "propose_story_line", { action: "rename", id: "l2", title: "北衙旧档" }, {
      kind: "story_line.rename",
      target: { id: "l2" },
      payload: { title: "北衙旧档" },
      base: { exists: true, title: "北衙旧案" },
    }),
    "北衙旧案 → 北衙旧档",
    "故事线",
    "修改",
    "线名：北衙旧案 北衙旧档",
  ],
  [
    call("lm", 0, "propose_story_line", { action: "move", id: "l3", after_id: null }, {
      kind: "story_line.move",
      target: { id: "l3" },
      payload: { after_id: null },
      base: { siblings: ["l1", "l2", "l3"] },
    }),
    "空线",
    "故事线",
    "移动",
    "排到：北衙旧案 后面 最前面",
  ],
  [
    call("ld", 0, "propose_story_line", { action: "remove", id: "l3" }, {
      kind: "story_line.remove",
      target: { id: "l3" },
      payload: {},
      base: { exists: true, title: "空线", color: "#5b8def", position: 2 },
    }),
    "空线",
    "故事线",
    "删除",
    "故事线：空线 删除",
  ],
  [
    call("va", 0, "propose_volume", { action: "add", title: "卷三 · 南市", outline: "南市那一年。", after_id: "v1" }, {
      kind: "volume.add",
      target: { afterId: "v1" },
      payload: { volumeId: VOLUME, afterId: "v1", title: "卷三 · 南市", outline: "南市那一年。" },
      base: { siblings: ["v1", "v2", "v3"] },
    }),
    "卷三 · 南市",
    "☰大纲",
    "新增",
    "卷名：卷三 · 南市 · 卷纲：南市那一年。 · 排到：卷一 · 青绫 后面",
  ],
  [
    call("vr", 0, "propose_volume", { action: "rename", id: "v2", title: "卷二 · 旧档" }, {
      kind: "volume.rename",
      target: { volumeId: "v2" },
      payload: { volumeId: "v2", title: "卷二 · 旧档" },
      base: { exists: true, title: "卷二 · 未名" },
    }),
    "卷二 · 未名 → 卷二 · 旧档",
    "☰大纲",
    "修改",
    "卷名：卷二 · 未名 卷二 · 旧档",
  ],
  [
    call("vm", 0, "propose_volume", { action: "move", id: "v3", after_id: null }, {
      kind: "volume.move",
      target: { volumeId: "v3" },
      payload: { volumeId: "v3", afterId: null },
      base: { siblings: ["v1", "v2", "v3"] },
    }),
    "空卷",
    "☰大纲",
    "移动",
    "排到：卷二 · 未名 后面 最前面",
  ],
  [
    call("vd", 0, "propose_volume", { action: "remove", id: "v3" }, {
      kind: "volume.remove",
      target: { volumeId: "v3" },
      payload: { volumeId: "v3" },
      base: { exists: true, title: "空卷", outline: "", position: 2 },
    }),
    "空卷",
    "☰大纲",
    "删除",
    "卷：空卷 删除",
  ],
];

function stub(rounds: readonly (readonly Call[])[]) {
  const items = rounds.flat().map((one) => one.item);
  const sets: ChangeSetView[] = rounds.map((round, index) => ({
    id: round[0].item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: rounds.map((round, index) => ({
            id: `stored-round-${index}`,
            userMessage: `第 ${index + 1} 轮`,
            assistantText: "提好了。",
            toolCalls: round.map((one) => ({
              name: one.tool,
              args: one.args,
              result: { message: "已记入清单", item: one.item },
            })),
          })),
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
    <SessionProvider work={book} initialSurface="write">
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
const rows = () => [...sidebar().querySelectorAll<HTMLElement>("[data-proposal-group]")];

describe("提议卡 fe-newkinds · 十类的卡：首行三个 badge、标题行、两行预览", () => {
  it.each(TEN)("$item.kind", async (one, title, family, act, peek) => {
    stub([[one]]);
    open();
    await waitFor(() => expect(card(one.item.id)).not.toBeNull());
    const shown = card(one.item.id) as HTMLElement;
    const badges = [...(shown.querySelector("[data-card-badges]")?.children ?? [])].map((badge) => badge.textContent);
    expect(badges.slice(0, 3)).toEqual(["待处理", family, act]);
    expect(within(shown).getByText(title, { selector: "[data-card-title]" })).toBeInTheDocument();
    expect(shown.querySelector("[data-card-peek]")?.textContent).toBe(peek);
  });

  it("故事线新增的颜色那一格前面有一个那种颜色的点，不只是一串十六进制", async () => {
    stub([[TEN[2][0]]]);
    open();
    await waitFor(() => expect(card("la")).not.toBeNull());
    const swatch = (card("la") as HTMLElement).querySelector<HTMLElement>("[data-card-peek] [data-color-swatch]");
    expect(swatch?.style.backgroundColor).toBe("rgb(217, 130, 43)");
  });
});

describe("提议卡 fe-newkinds · 同类两条进合成一行", () => {
  const head = (row: HTMLElement) => ({
    name: row.querySelector("[data-collection-name]")?.textContent ?? null,
    count: row.querySelector("[data-collection-count]")?.textContent ?? null,
  });

  it("一轮里两条故事线新增 + 两条卷修改 → 两行，抬头各是类名 + 圈 2", async () => {
    const [addLine] = TEN[2];
    const [renameVolume] = TEN[7];
    stub([
      [
        call("la1", 0, addLine.tool, addLine.args, addLine.item),
        call("la2", 1, "propose_story_line", { action: "add", title: "东市旧案", color: "#5b8def", after_id: null }, {
          kind: "story_line.add",
          target: { after_id: null },
          payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5LN2", title: "东市旧案", color: "#5b8def" },
          base: { siblings: ["l1", "l2", "l3"] },
        }),
        call("vr1", 2, renameVolume.tool, renameVolume.args, renameVolume.item),
        call("vr2", 3, "propose_volume", { action: "rename", id: "v1", title: "卷一 · 入司" }, {
          kind: "volume.rename",
          target: { volumeId: "v1" },
          payload: { volumeId: "v1", title: "卷一 · 入司" },
          base: { exists: true, title: "卷一 · 青绫" },
        }),
      ],
    ]);
    open();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((one) => one.dataset.proposalGroup)).toEqual(["故事线新增", "卷修改"]);
    await waitFor(() => expect(head(rows()[0])).toEqual({ name: "故事线新增", count: "2" }));
    expect(head(rows()[1])).toEqual({ name: "卷修改", count: "2" });
  });

  it("「过程」里那一步的开头是这一类的类名（同一张类名表）", async () => {
    stub([[TEN[2][0]]]);
    open();
    await waitFor(() => expect(card("la")).not.toBeNull());
    fireEvent.click(within(sidebar()).getByRole("tab", { name: /^过程 · / }));
    expect(await within(sidebar()).findByText(/^故事线新增 · 「南市火案」/)).toBeInTheDocument();
  });
});
