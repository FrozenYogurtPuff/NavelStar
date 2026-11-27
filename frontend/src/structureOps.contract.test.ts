import { act, createElement } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `tests/test_structure_ops_contract.py` 拿代码真造的东西比的是同一个文件（`?raw`，同 adoptCases.contract.test.ts）。
import contractRaw from "../../contracts/structure-ops.json?raw";
import { API_BASE } from "./api/client";
import { fetchTimeMoveImpact, relocateTimeNode, TIME_MOVE_INVERTS, type ChangeItemView } from "./api/writes";
import { applicationOf, assess, assessUndo } from "./changeList";
import { backendRecordOf } from "./test-fixtures/backendRecord";
import { moveTimeNode } from "./model";
import { work } from "./fixture";
import { chapterStructureNow } from "./manuscriptStructure";
import { SessionProvider, useSession, type Session } from "./session";
import { manuscriptOf, plannedChapterMerge } from "./structureSplit.testkit";
import { INVERTED_DETAIL, SWAP_LINE, TIME_MOVE_AFTER_CONFIRM } from "./timeMove";
import { undoWorkOf, workTextOf } from "./variants/VariantAWrite";

/**
 * 拆章 / 合章、挪时间点那一单（EXP-BATCH3 单 10 · T6 + EXP-BATCH4 P3，单子 order-fe-structure-ops 第三条）：前端认的几样名字等于
 * `contracts/structure-ops.json`。**每一条都拿合同里写的名字去打真代码**（规矩「自证的合同测试」），不是拿合同比合同：
 *
 * - `timeMove.impact`：真 `fetchTimeMoveImpact` 发出去的路径、方法、参数名；照合同那几格的名字造回包，真代码认得出那几张卡，少一格就不认；
 * - `timeMove.move.confirmField`：真会话挪一个确认过的时间点，`PUT` 体里那一格叫合同那个名字；
 * - `timeMove.refusal`：照合同的 `status` / `error` / `cards` 造 409，真 `relocateTimeNode` 认得出是「会颠倒」、拿得到那几张卡；`detail` 那一句的模板同代码；
 * - `timeMove.afterConfirm`：确认以后怎么处理（`swap`）、确认框上每张卡那一句的模板同代码；
 * - `timeMove.application`：真 `applicationOf` 记下当场对调了的那几张，那一格叫合同那个名字、每张恰好合同那几格；真 `assessUndo` 照合同那一格把它带到
 *   撤回那一笔上；
 * - `chapterMerge.preview`：照合同的键挂上会去掉的时间点，真 `assess` 在合章卡上说出它；合出来的正文就是 `after.chapters[0].text`。
 *
 * 只动合同（改一个名字）红在这里；只动代码（改代码里那个名字），这里和写死后端真名字的那几条行为测试（`variants/time-move-gate.test.tsx`、
 * `chapter-merge-card.test.tsx`）一起红。
 */

type Contract = {
  timeMove: {
    impact: { method: string; path: string; query: string[]; response: string[]; card: string[] };
    move: { method: string; path: string; confirmField: string };
    refusal: { status: number; error: string; fields: string[]; detail: string };
    afterConfirm: { value: string; line: string };
    application: { kind: string; field: string; card: string[] };
  };
  chapterMerge: { preview: { keys: string[]; droppedTimePoint: string[] } };
};
const contract = JSON.parse(contractRaw) as Contract;

/** 合同路径那一格的占位换回去、去掉 `/api` 那一头，就是合同那种写法。 */
const NODE = "node-mark";
const pathOf = (url: string) => new URL(url, "http://x").pathname.replace(API_BASE, "").replace(`/${NODE}/`, "/{node_id}/");

/** 照合同那几格的名字造一张卡（`impact.card` / `refusal` 的 `cards`）。 */
const SAMPLE_CARD: Record<string, unknown> = { kind: "concept", id: "k3", title: "青绫纸" };
const cardOf = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, SAMPLE_CARD[key]]));

type Seen = { url: string; method: string; body: unknown };

function recorder(reply: () => Response): { seen: Seen[] } {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: String(input instanceof Request ? input.url : input),
        method: (init?.method ?? "GET").toUpperCase(),
        body: init?.body === undefined || init.body === null ? undefined : JSON.parse(String(init.body)),
      });
      return reply();
    }),
  );
  return { seen };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("timeMove.impact（挪之前问会不会颠倒）", () => {
  it("路径、方法、参数名就是合同那几样（parentId 一格、orderedSiblingIds 重复带）", async () => {
    const { seen } = recorder(() => json(200, { [contract.timeMove.impact.response[0]]: [] }));
    await fetchTimeMoveImpact(NODE, { parentId: "sf2", orderedSiblingIds: ["t2", "t1", "sf3"] });
    expect(seen).toHaveLength(1);
    expect(pathOf(seen[0].url)).toBe(contract.timeMove.impact.path);
    expect(seen[0].method).toBe(contract.timeMove.impact.method.toUpperCase());
    const query = new URL(seen[0].url, "http://x").searchParams;
    expect([...new Set(query.keys())].sort()).toEqual([...contract.timeMove.impact.query].sort());
    const [parentKey, orderKey] = contract.timeMove.impact.query;
    expect(query.get(parentKey)).toBe("sf2");
    expect(query.getAll(orderKey)).toEqual(["t2", "t1", "sf3"]);
  });

  it("回包：合同那一格里、合同那几格的卡认得出；少一格、换个名字都不认", async () => {
    const [field] = contract.timeMove.impact.response;
    recorder(() => json(200, { [field]: [cardOf(contract.timeMove.impact.card)] }));
    expect(await fetchTimeMoveImpact(NODE, { parentId: null, orderedSiblingIds: [] })).toEqual({ ok: true, value: [SAMPLE_CARD] });
    for (const missing of contract.timeMove.impact.card) {
      recorder(() => json(200, { [field]: [cardOf(contract.timeMove.impact.card.filter((key) => key !== missing))] }));
      expect((await fetchTimeMoveImpact(NODE, { parentId: null, orderedSiblingIds: [] })).ok, `卡上少了 ${missing}`).toBe(false);
    }
    recorder(() => json(200, { [`${field}X`]: [] }));
    expect((await fetchTimeMoveImpact(NODE, { parentId: null, orderedSiblingIds: [] })).ok).toBe(false);
  });
});

describe("timeMove.move（确认过以后挪）", () => {
  it("真会话挪一个确认过的时间点：路径、方法是合同那两样，体里确认那一格叫合同那个名字、放的是确认过的卡 id", async () => {
    const { seen } = recorder(() => json(200, { revision: 2 }));
    let session: Session | null = null;
    function Probe() {
      session = useSession();
      return null;
    }
    render(createElement(SessionProvider, { work, children: createElement(Probe) }));
    act(() => {
      (session as unknown as Session).relocateTimeNode("t1", "sf2", 2, { confirmInverted: ["k3"] });
    });
    await vi.waitFor(() => expect(seen.some((one) => one.method !== "GET")).toBe(true));
    const put = seen.find((one) => one.method !== "GET") as Seen;
    expect(pathOf(put.url.replace("/time-nodes/t1/", `/time-nodes/${NODE}/`))).toBe(contract.timeMove.move.path);
    expect(put.method).toBe(contract.timeMove.move.method.toUpperCase());
    expect((put.body as Record<string, unknown>)[contract.timeMove.move.confirmField]).toEqual(["k3"]);
  });
});

describe("timeMove.refusal（会颠倒、没全确认）", () => {
  const refusalOf = (overrides: Record<string, unknown> = {}) =>
    Object.fromEntries(
      contract.timeMove.refusal.fields.map((key) => [
        key,
        key === "error" ? contract.timeMove.refusal.error : key === "cards" ? [cardOf(contract.timeMove.impact.card)] : "挪了以后……",
      ]),
    ) as Record<string, unknown> & typeof overrides;

  it("照合同的 status / error / cards 造的回话：认得出是「会颠倒」、拿到那几张卡；error 换个名字就不认（照一般失败走）", async () => {
    expect(TIME_MOVE_INVERTS).toBe(contract.timeMove.refusal.error);
    recorder(() => json(contract.timeMove.refusal.status, refusalOf()));
    const result = await relocateTimeNode(NODE, { parentId: null, orderedSiblingIds: [] });
    expect(result.ok).toBe(false);
    expect("inverted" in result ? result.inverted : null).toEqual([SAMPLE_CARD]);
    recorder(() => json(contract.timeMove.refusal.status, { ...refusalOf(), error: `${contract.timeMove.refusal.error}_x` }));
    const other = await relocateTimeNode(NODE, { parentId: null, orderedSiblingIds: [] });
    expect("inverted" in other).toBe(false);
  });

  it("detail 那一句的模板同代码（确认框照它拼）", () => {
    expect(INVERTED_DETAIL).toBe(contract.timeMove.refusal.detail);
  });
});

describe("timeMove.afterConfirm（确认以后那几张卡）", () => {
  it("起止对调（swap）；确认框上每张卡那一句的模板同代码", () => {
    expect(TIME_MOVE_AFTER_CONFIRM).toBe(contract.timeMove.afterConfirm.value);
    expect(SWAP_LINE).toBe(contract.timeMove.afterConfirm.line);
  });
});

describe("timeMove.application（采纳记录记下当场对调了哪几张，撤回照它）", () => {
  it("记录抄本（同后端 adopt_moves）记下的那一格叫合同那个名字、每张恰好合同那几格；真 assessUndo 照那一格把它带到撤回那一笔上；没对调就不带；产品 applicationOf 不拼", () => {
    const moved = { ...work, timeNodes: moveTimeNode(work.timeNodes, "t1", "sf2", 2) };
    const apply = { to: "timePointMove" as const, id: "t1", parentId: "sf2", afterId: "t2" };
    expect(applicationOf(apply, undoWorkOf(work), undoWorkOf(moved), { createdId: null, swapped: [{ kind: "concept", id: "k3" }] })).toBeNull();
    const record = backendRecordOf(apply, undoWorkOf(work), undoWorkOf(moved), {
      createdId: null,
      swapped: [{ kind: "concept", id: "k3" }],
    }) as Record<string, unknown> | null;
    expect(record?.kind).toBe(contract.timeMove.application.kind);
    const cards = record?.[contract.timeMove.application.field] as Record<string, unknown>[];
    expect(cards).toHaveLength(1);
    expect(Object.keys(cards[0]).sort()).toEqual([...contract.timeMove.application.card].sort());
    const undo = assessUndo(
      {
        id: "m1",
        versionRootId: "m1",
        versionNumber: 1,
        setId: "s1",
        position: 0,
        kind: "time.point.move",
        target: { id: "t1" },
        payload: { parent_id: "sf2", after_id: "t2" },
        rationale: "",
        base: { exists: true, id: "t1", parent_id: "sf2", after_id: null },
        variantGroup: "m1",
        variantIndex: 0,
        editedByAuthor: false,
        status: "adopted",
        application: { ...record, [contract.timeMove.application.field]: [{ kind: "concept", id: "k3" }] },
      },
      undoWorkOf(moved),
    );
    expect(undo).toMatchObject({ outcome: "revertible", apply: { to: "timePointMove", id: "t1", swapped: [{ kind: "concept", id: "k3" }] } });
    const plain = backendRecordOf(apply, undoWorkOf(work), undoWorkOf(moved), { createdId: null, swapped: [] }) as Record<string, unknown> | null;
    expect(plain).not.toHaveProperty(contract.timeMove.application.field);
  });
});

describe("chapterMerge.preview（合章卡、live 预览）", () => {
  const before = chapterStructureNow(manuscriptOf(work), ["c1", "c2"]);
  if (before === null) throw new Error("fixture broken: 第 1、2 章现算不出结构");
  const after = plannedChapterMerge(before, ["c1", "c2"], "c1");
  const item = (preview: Record<string, unknown>): ChangeItemView => ({
    id: "m1",
    versionRootId: "m1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "chapter.merge",
    target: { chapterIds: ["c1", "c2"] },
    payload: { chapterIds: ["c1", "c2"], keepChapterId: "c1", preview },
    rationale: "",
    base: before,
    variantGroup: "m1",
    variantIndex: 0,
    editedByAuthor: false,
    status: "pending",
  });

  it("照合同的键挂上会去掉的时间点：真 assess 在卡上说出它（第 2 章钉住的「名册被点」）；合出来的正文就是 after.chapters[0].text", () => {
    const [beforeKey, afterKey, droppedKey] = contract.chapterMerge.preview.keys;
    const [chapterKey, pointKey] = contract.chapterMerge.preview.droppedTimePoint;
    const verdict = assess(
      item({ [beforeKey]: before, [afterKey]: after, [droppedKey]: [{ [chapterKey]: "c2", [pointKey]: "t2" }] }),
      workTextOf(work, {}),
    );
    expect(verdict.outcome).toBe("ready");
    const detail = verdict.outcome === "ready" && verdict.detail.of === "structure" ? verdict.detail : null;
    expect(detail?.notes).toContain("会去掉「名册」钉住的时间点「名册被点」");
    expect(detail?.merged).toEqual({ chapterId: "c1", text: after.chapters[0].text });
  });
});
