import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider, useSession, type Session } from "../session";
import { work } from "../fixture";
import type { Work } from "../types";
import { VariantA } from "./VariantA";
import { latestDelete, resetDeleteUndo } from "../history/deleteUndo";
import { timeDeleteConfirmText, timeDeleteImpact } from "../timeDelete";

/**
 * EXP-BATCH4 单 18 · B1：删一个只带「卡片字段值」的时间点（exp 复现 `exp-batch4-evidence/h/br/probe-timeline-delete.mjs`）。
 *
 * 场景照探针：北衙（k4）的分类「地点」有一个任意值字段「境界」，最初那一份「练气」，在新加的时间点「突破之夜」（t9）写了「筑基」——除此之外
 * 没有任何东西引用 t9。~~行上「0节点·0快照」、算进「无引用」、详情「这一刻没有设定改写」、确认框全是 0；删下去后端回 `cleared.cards = ["concept:k4"]`、
 * 前端预计 `[]` → cascade_mismatch → 整笔回滚 + 横条「没能从包里删掉，刚才的改动已经还原」，盘上已经没了的那一行又回到屏幕上~~。
 *
 * 删那一笔的回包照后端真回的写（`backend/cards.py` 的 `card_ids_referencing_time_nodes`：快照、字段值、登场 / 退场三样 UNION），不是照前端算的抄。
 */

const FIELD = "fld-realm";
const POINT = "t9";

const realmWork: Work = {
  ...work,
  cardCategories: work.cardCategories.map((category) =>
    category.kind === "concept" && category.name === "地点"
      ? { ...category, fields: [{ id: FIELD, name: "境界", type: "text" as const, options: [] }] }
      : category,
  ),
  timeNodes: [
    ...work.timeNodes,
    { id: POINT, parentId: null, position: 99, kind: "point" as const, title: "突破之夜", description: "" },
  ],
  concepts: work.concepts.map((card) =>
    card.id === "k4" ? { ...card, fieldValues: { [FIELD]: { "": "练气", [POINT]: "筑基" } } } : card,
  ),
};

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = (): Session => {
  if (current === null) throw new Error("session missing");
  return current;
};

function openTimeline(book: Work = realmWork) {
  render(
    <SessionProvider work={book} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
}

const listPanel = () => screen.getByLabelText("筛选时间点").closest("aside")!;
const row = () => document.querySelector(`[data-row-id="${POINT}"]`);
const dot = () => screen.getByTestId("save-status").textContent ?? "";

/** 后端删 t9 那一笔真回的样子：被删的是它自己，清掉的卡是北衙（它在 t9 写了一格字段值）。 */
function backendDeletes(cards: string[]) {
  const fallback = globalThis.fetch;
  const deletes: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if ((init?.method ?? "GET").toUpperCase() === "DELETE" && url.includes(`/time-nodes/${POINT}`)) {
        deletes.push(url);
        return new Response(
          JSON.stringify({ revision: 7, deleted: [POINT], cleared: { planNodes: [], textRefs: [], chapters: [], cards } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return fallback(input, init);
    }),
  );
  return deletes;
}

describe("EXP-BATCH4 B1：只带卡片字段值的时间点", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    current = null;
  });

  it("行上说得出那一格：「0节点·0快照·1字段值」", () => {
    openTimeline();
    expect(row()?.textContent).toContain("0节点·0快照·1字段值");
  });

  it("「无引用」不收它（「全部删除」就清不掉北衙在那一刻的值）", () => {
    openTimeline();
    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    expect(within(listPanel()).queryByRole("button", { name: /^突破之夜/ })).toBeNull();
  });

  it("详情「此刻改变的设定与关系」列出北衙：境界 练气 → 筑基；描述没在这一刻改，不画描述那两行", () => {
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^突破之夜/ }));
    const changing = screen.getByRole("group", { name: "此刻改变的设定与关系" });
    expect(changing.textContent).not.toContain("这一刻没有设定改写");
    const card = within(changing).getByRole("button", { name: /北衙/ });
    const field = card.querySelector('[data-field-change="境界"]');
    expect(field?.textContent).toBe("− 境界：练气＋ 境界：筑基");
    // 描述那两行（「− 文官档案所在……」「＋ 文官档案所在……」）这一刻没改，不画。
    expect(card.textContent).not.toContain("文官档案所在");
  });

  it("确认框说那一格会被删：「1 张设定/关系卡在这一刻写的 1 格字段值会被删除」，初始那一份不动", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^突破之夜/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(String(confirm.mock.calls[0][0]).split("\n")).toEqual([
      "删除「突破之夜」？",
      "",
      "会受影响：",
      "  0 个计划节点的对应时间会被清空",
      "  0 处对应正文的对应时间会被清空",
      "  0 个章节钉住的时间点会被清空",
      "  0 张设定/关系卡在这一刻的快照会被删除",
      "  1 张设定/关系卡在这一刻写的 1 格字段值会被删除",
      "  0 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
      "",
      "初始描述、初始字段值不受影响。",
    ]);
  });

  it("删下去：后端回清掉了北衙——对得上，不回滚、不挂横条，那一行不回来；本地北衙只剩最初那一份「练气」", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const deletes = backendDeletes(["concept:k4"]);
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^突破之夜/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(deletes).toHaveLength(1));
    await waitFor(() => expect(dot()).not.toContain("保存中"));
    // 等一拍：回滚是 `.then()` 里跑的，那一行回不回来要在它之后看。
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(screen.queryByRole("alert")?.textContent ?? null).toBeNull();
    expect(dot()).toContain("已保存");
    expect(row()).toBeNull();
    expect(session().planWork.timeNodes.some((node) => node.id === POINT)).toBe(false);
    expect(session().planWork.concepts.find((card) => card.id === "k4")?.fieldValues).toEqual({ [FIELD]: { "": "练气" } });
  });

  it("对账那一份照样咬得住：后端说清掉的卡和这边数的不一样（多了一张），照旧判对不上、回滚", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    backendDeletes(["concept:k1", "concept:k4"]);
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^突破之夜/ }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByRole("alert")?.textContent ?? "").toContain("没能从包里删掉"));
    expect(row()).not.toBeNull();
  });
});

describe("EXP-BATCH4 P1：作者自己连内容删文件夹，框里同样列全", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("「卷一 · 青绫」：点名里面的 5 个时间点和 1 个文件夹，六样后果各一行（~~只说「这会清空它们的引用与快照」~~）", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openTimeline(work);
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^卷一 · 青绫/ }));
    fireEvent.click(screen.getByRole("button", { name: "连内容删除" }));
    // 数照 exp 子代理在同一份夹具上量的（`exp-batch4-evidence/f/tp_remove.out.json` 的 sf2）：6 个计划节点、4 处对应正文、3 章、3 张卡的快照、
    // 3 张卡的登场 / 退场。
    expect(String(confirm.mock.calls[0][0]).split("\n")).toEqual([
      "连同「卷一 · 青绫」里的全部时间点一起删除？",
      "",
      "里面的 5 个时间点一起删除：入司夜、名册被点、青绫抵司、南市火后、结案前夜；还有 1 个文件夹：青绫案发。",
      "",
      "会受影响：",
      "  6 个计划节点的对应时间会被清空",
      "  4 处对应正文的对应时间会被清空",
      "  3 个章节钉住的时间点会被清空",
      "  3 张设定/关系卡在这几刻的快照会被删除",
      "  0 张设定/关系卡在这几刻写的 0 格字段值会被删除",
      "  3 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
      "",
      "初始描述、初始字段值不受影响。",
    ]);
  });
});

/*
  BATCHDELETE 第 1 步：列表那一行行尾「× 🔒」（作者 11-15「统一成× 🔒↗ 吧」）。× 走详情抬头那一颗同一条路（`askAndDeleteTime`）：同一个框、带墓碑删、底下那一行
  记一笔；文件夹那一行的 × 是「连内容删除」（CONTROL 11-21 定，解散分组留在详情里）。删掉的那一棵里有正选中的，选中清空；删的是别的，选中不动。
*/
describe("BATCHDELETE 第 1 步：时间点 / 文件夹那一行的 ×", () => {
  // 底下那一行的登记表是模块里一份（`deleteUndo.ts`）：上面那几条删过的会留在里面，每条开头清一次。
  beforeEach(() => resetDeleteUndo());
  afterEach(() => {
    vi.restoreAllMocks();
    resetDeleteUndo();
    current = null;
  });
  const rowRemove = (name: string) => within(listPanel()).getByRole("button", { name });

  it("时间点那一行：同详情「删除」那一个框、那几行字；取消一个 DELETE 都不发", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const deletes = backendDeletes(["concept:k4"]);
    openTimeline();
    fireEvent.click(rowRemove("删除「突破之夜」"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0][0])).toBe(timeDeleteConfirmText(timeDeleteImpact(realmWork, POINT)!));
    expect(deletes).toEqual([]);
    expect(row()).not.toBeNull();
    expect(latestDelete()).toBeNull();
  });

  it("确认：带墓碑删、底下那一行记一笔（「突破之夜」）；删的是正选中的那一个，选中清空", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const deletes = backendDeletes(["concept:k4"]);
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^突破之夜/ }));
    expect(session().timeNodeId).toBe(POINT);
    fireEvent.click(rowRemove("删除「突破之夜」"));
    await waitFor(() => expect(deletes).toHaveLength(1));
    expect(deletes[0]).toContain("tombstone=1");
    expect(latestDelete()?.label).toBe("突破之夜");
    expect(session().timeNodeId).toBeNull();
    await waitFor(() => expect(row()).toBeNull());
  });

  it("删的不是选中的那一个：选中不动", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const deletes = backendDeletes(["concept:k4"]);
    openTimeline();
    fireEvent.click(within(listPanel()).getByRole("button", { name: /^入司夜/ }));
    fireEvent.click(rowRemove("删除「突破之夜」"));
    await waitFor(() => expect(deletes).toHaveLength(1));
    expect(session().timeNodeId).toBe("t1");
  });

  it("文件夹那一行的 × 是「连内容删除」：同详情「连内容删除」那一个框；取消什么都不动", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openTimeline(work);
    fireEvent.click(rowRemove("连内容删除「卷一 · 青绫」"));
    expect(String(confirm.mock.calls[0][0])).toBe(timeDeleteConfirmText(timeDeleteImpact(work, "sf2")!));
    expect(String(confirm.mock.calls[0][0]).split("\n")[0]).toBe("连同「卷一 · 青绫」里的全部时间点一起删除？");
    expect(document.querySelector('[data-row-id="sf2"]')).not.toBeNull();
  });

  it("× 不套在行按钮里（按钮里不许再有按钮），排在那一行的锁左边", () => {
    openTimeline();
    const remove = rowRemove("删除「突破之夜」");
    expect(remove.parentElement?.closest("button")).toBeNull();
    const lock = remove.parentElement?.querySelector('[data-lock-target="time_point:t9"]');
    expect(lock).not.toBeNull();
    expect(remove.compareDocumentPosition(lock!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
