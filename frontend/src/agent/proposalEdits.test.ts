import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";

/**
 * 作者在 diff 上改的字怎么存（作者 10-15 第 4 条）：停手才存、只发一次；同一条两格先后改不互相覆盖；整份改回 AI 原稿就恢复原稿（干净）；存不上留一句
 * 人话。网络那一层桩掉（`api/writes`），问的是发了什么、发了几次。
 *
 * **每条重新导入一次 `proposalEdits`**（`vi.resetModules` 之后动态导入）：`test-setup.ts` 每条测试之间要清空它，早就把它连同真的 `api/writes` 导入过了，
 * 这里的 `vi.mock` 落不到那一份上——不重导，桩形同虚设，发出去的是真请求。
 */

vi.mock("../api/writes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/writes")>();
  return { ...actual, setChangeItemPayload: vi.fn(), resetChangeItemPayload: vi.fn() };
});

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    setId: "s1",
    position: 0,
    kind: "material.edit",
    target: {},
    payload: { materialId: "m1", before: { body: "旧" }, after: { title: "唐代巡夜", body: "夜漏尽。" } },
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    originalPayload: null,
    ...overrides,
  };
}

let edits: typeof import("./proposalEdits");
let writes: typeof import("../api/writes");

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  writes = await import("../api/writes");
  edits = await import("./proposalEdits");
  vi.mocked(writes.setChangeItemPayload).mockReset();
  vi.mocked(writes.resetChangeItemPayload).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("在 diff 上改的字怎么存", () => {
  it("停手才存、只发一次：打了三下，停手之后一趟 PATCH，带的是最后那一份；存上了叫一声", async () => {
    edits.rememberProposals("t1", [item()]);
    vi.mocked(writes.setChangeItemPayload).mockImplementation(async (_id, payload) => ({ ok: true, value: item({ payload, editedByAuthor: true }) }));
    const onSaved = vi.fn();
    edits.editProposalText("i1", ["after", "body"], "夜漏", onSaved);
    edits.editProposalText("i1", ["after", "body"], "夜漏尽", onSaved);
    edits.editProposalText("i1", ["after", "body"], "夜漏尽，街使巡行。", onSaved);
    expect(edits.editStateOf("i1")).toEqual({ of: "waiting" });
    await vi.advanceTimersByTimeAsync(edits.EDIT_SAVE_DELAY_MS - 1);
    expect(writes.setChangeItemPayload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(writes.setChangeItemPayload).toHaveBeenCalledTimes(1);
    expect(vi.mocked(writes.setChangeItemPayload).mock.calls[0]).toEqual([
      "i1",
      { materialId: "m1", before: { body: "旧" }, after: { title: "唐代巡夜", body: "夜漏尽，街使巡行。" } },
    ]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(edits.editStateOf("i1")).toBeNull();
    expect(edits.proposalOf("i1")?.editedByAuthor).toBe(true);
  });

  it("同一条两格先后改（资料的标题、正文）：后改的那一格在前一格还没存的那份上接着改，两格都在", async () => {
    edits.rememberProposals("t1", [item()]);
    vi.mocked(writes.setChangeItemPayload).mockImplementation(async (_id, payload) => ({ ok: true, value: item({ payload, editedByAuthor: true }) }));
    edits.editProposalText("i1", ["after", "title"], "唐代巡夜职掌", vi.fn());
    edits.editProposalText("i1", ["after", "body"], "夜漏尽，鼓声绝。", vi.fn());
    await edits.flushProposalEdit("i1");
    expect(vi.mocked(writes.setChangeItemPayload).mock.calls.at(-1)?.[1]).toEqual({
      materialId: "m1",
      before: { body: "旧" },
      after: { title: "唐代巡夜职掌", body: "夜漏尽，鼓声绝。" },
    });
  });

  it("整份改回和 AI 原稿一模一样（改过的那一条）：恢复原稿，不发 PATCH", async () => {
    const ai = { materialId: "m1", before: { body: "旧" }, after: { title: "唐代巡夜", body: "夜漏尽。" } };
    edits.rememberProposals("t1", [item({ payload: { ...ai, after: { title: "唐代巡夜", body: "夜漏尽了。" } }, editedByAuthor: true, originalPayload: ai })]);
    vi.mocked(writes.resetChangeItemPayload).mockResolvedValue({ ok: true, value: item({ payload: ai }) });
    edits.editProposalText("i1", ["after", "body"], "夜漏尽。", vi.fn());
    await edits.flushProposalEdit("i1");
    expect(writes.resetChangeItemPayload).toHaveBeenCalledWith("i1");
    expect(writes.setChangeItemPayload).not.toHaveBeenCalled();
  });

  it("没改过的那一条改了又改回原样：什么都不发", async () => {
    edits.rememberProposals("t1", [item()]);
    edits.editProposalText("i1", ["after", "body"], "夜漏尽了。", vi.fn());
    edits.editProposalText("i1", ["after", "body"], "夜漏尽。", vi.fn());
    await edits.flushProposalEdit("i1");
    expect(writes.setChangeItemPayload).not.toHaveBeenCalled();
    expect(writes.resetChangeItemPayload).not.toHaveBeenCalled();
    expect(edits.editStateOf("i1")).toBeNull();
  });

  it("存不上：留一句人话（后端 detail 原样），这一份留着、接着改会再存", async () => {
    edits.rememberProposals("t1", [item()]);
    vi.mocked(writes.setChangeItemPayload).mockResolvedValue({
      ok: false,
      failure: { kind: "bad_payload", detail: "「after.title」这一格不能是空的" },
    });
    edits.editProposalText("i1", ["after", "title"], "", vi.fn());
    await edits.flushProposalEdit("i1");
    expect(edits.editStateOf("i1")).toEqual({ of: "failed", failure: "没存上：「after.title」这一格不能是空的" });
  });
});

describe("采纳时会规整的那几格：存规整后的（作者手上的字不动）", () => {
  const rename = (payload: Record<string, unknown>, kind = "chapter.rename") =>
    item({ id: "i2", kind, payload, editedByAuthor: false, originalPayload: null });

  it("章名末尾打了空格（浏览器在行尾存成不换行空格）：存进去的是去掉空格的，不冒「没存上」", async () => {
    edits.rememberProposals("t1", [rename({ chapterId: "c3", title: "青绫信笺" })]);
    vi.mocked(writes.setChangeItemPayload).mockImplementation(async (_id, payload) => ({ ok: true, value: rename(payload) }));
    // 变异点：存之前不规整。
    edits.editProposalText("i2", ["title"], `青绫信笺残页${String.fromCharCode(0xa0)}`, vi.fn());
    await edits.flushProposalEdit("i2");
    expect(vi.mocked(writes.setChangeItemPayload).mock.calls.at(-1)?.[1]).toEqual({ chapterId: "c3", title: "青绫信笺残页" });
    expect(edits.editStateOf("i2")).toBeNull();
  });

  it("章名照采纳那一侧的规整（`normalizeChapterTitle`）：「第五章」那一截不存", async () => {
    edits.rememberProposals("t1", [rename({ chapterId: "c3", title: "青绫信笺" })]);
    vi.mocked(writes.setChangeItemPayload).mockImplementation(async (_id, payload) => ({ ok: true, value: rename(payload) }));
    edits.editProposalText("i2", ["title"], "第五章 青绫残页", vi.fn());
    await edits.flushProposalEdit("i2");
    expect(vi.mocked(writes.setChangeItemPayload).mock.calls.at(-1)?.[1]).toEqual({ chapterId: "c3", title: "青绫残页" });
  });

  it("规整后和 AI 原稿一样（只在两头多打了空格）：什么都不发", async () => {
    edits.rememberProposals("t1", [rename({ categoryId: "cat1", name: "器物" }, "card_category.rename")]);
    edits.editProposalText("i2", ["name"], " 器物 ", vi.fn());
    await edits.flushProposalEdit("i2");
    expect(writes.setChangeItemPayload).not.toHaveBeenCalled();
    expect(writes.resetChangeItemPayload).not.toHaveBeenCalled();
  });

  it("写书时原样写的格子（资料标题）：照原样存，不规整", async () => {
    edits.rememberProposals("t1", [item()]);
    vi.mocked(writes.setChangeItemPayload).mockImplementation(async (_id, payload) => ({ ok: true, value: item({ payload, editedByAuthor: true }) }));
    edits.editProposalText("i1", ["after", "title"], "唐代巡夜 ", vi.fn());
    await edits.flushProposalEdit("i1");
    expect(vi.mocked(writes.setChangeItemPayload).mock.calls.at(-1)?.[1]).toEqual({
      materialId: "m1",
      before: { body: "旧" },
      after: { title: "唐代巡夜 ", body: "夜漏尽。" },
    });
  });
});
