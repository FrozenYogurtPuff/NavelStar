import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fieldWord } from "./historyChanges";
import { ItemTimeline } from "./ItemHistoryPage";
import { ITEM_HISTORY_EMPTY, changedItemVersions, itemVersionLine, type ItemHistory, type ItemVersion } from "./itemTakeBack";

/**
 * 「此项历史」只列这一项有变化的版本（作者 11-14：「「此项历史」中应该只显示当前条目发生变化的版本，不发生变化的条目直接过滤掉不显示」，单子
 * order-history-tabs-item-filter 第 2 条）。后端照旧一次回全部版本（新的在前），筛在前端 `changedItemVersions`。
 * 真后端那一条（一张卡跨几份只改过一次 → 只剩「此版本修改」+「最早的版本」）在 e2e `history-filter-item.spec.ts`。
 */

type Change = ItemVersion["change"];

function version(id: string, change: Change, extra: Partial<ItemVersion> = {}): ItemVersion {
  return {
    versionId: id,
    createdAt: "2026-11-14T08:00:00Z",
    label: `版本${id}`,
    source: "manual",
    readable: true,
    presence: "present",
    name: "沈砚",
    change,
    fields: [],
    plus: null,
    minus: null,
    ...extra,
  };
}

/** 新的在前，同后端 `item_history`；最后一份是最早的那一份（`change` 为空）。 */
const MIXED: ItemVersion[] = [
  version("v9", "unchanged"),
  version("v8", "changed"),
  version("v7", "unchanged"),
  version("v6", "deleted", { presence: "absent", name: null }),
  version("v5", "unchanged", { presence: "absent", name: null }),
  version("v4", "added"),
  version("v3", "unchanged", { presence: "absent", name: null }),
  version("v2", "unchanged", { presence: "absent", name: null }),
  version("v1", null, { presence: "absent", name: null }),
];

const ids = (list: readonly ItemVersion[]) => list.map((one) => one.versionId);

describe("changedItemVersions：只留有变化的那几份", () => {
  it("和上一版本一样的（两边都没有也算）不列；新增 / 修改 / 删除照列；最早那一份里本来没有它不列", () => {
    expect(ids(changedItemVersions(MIXED))).toEqual(["v8", "v6", "v4"]);
  });

  it("最早那一份里有它：照列（这一项最初的样子）", () => {
    const list = [version("v3", "unchanged"), version("v2", "changed"), version("v1", null)];
    expect(ids(changedItemVersions(list))).toEqual(["v2", "v1"]);
  });

  it("读不了的那一份、和它上下因此比不了（change 为空）的那几行：不知道变没变，照列", () => {
    // v3 读不了：v4 比不了 v3、v3 自己比不了 v2，后端都回 change 为空（`_item_change` 有一边读不了为空）。
    const list = [
      version("v5", "unchanged"),
      version("v4", null),
      version("v3", null, { readable: false, presence: null, name: null }),
      version("v2", "unchanged"),
      version("v1", null),
    ];
    expect(ids(changedItemVersions(list))).toEqual(["v4", "v3", "v1"]);
    // 读不了的那一份是最早的那一份：也照列。
    expect(ids(changedItemVersions([version("v2", "unchanged"), version("v1", null, { readable: false, presence: null })]))).toEqual(["v1"]);
    // 比不了的那一行里这一项不在：也照列（不知道是不是这一份删的）。
    expect(ids(changedItemVersions([version("v3", null, { presence: "absent" }), version("v2", null, { readable: false, presence: null }), version("v1", null)]))).toEqual([
      "v3",
      "v2",
      "v1",
    ]);
  });

  it("这一项不在任何一个历史版本里：一行都不剩", () => {
    const list = [version("v2", "unchanged", { presence: "absent" }), version("v1", null, { presence: "absent" })];
    expect(changedItemVersions(list)).toEqual([]);
    expect(changedItemVersions([])).toEqual([]);
  });
});

describe("itemVersionLine：留下来的每一行怎么说", () => {
  it("删掉这一项的那一份说「此版本删除」（这一份里它自然不在，~~从前先看不在、写成「此版本中没有」~~）", () => {
    expect(itemVersionLine(version("v6", "deleted", { presence: "absent", name: null }), false)).toBe("此版本删除");
  });

  it("新增 / 修改 / 读不了 / 最早有", () => {
    expect(itemVersionLine(version("v4", "added"), false)).toBe("此版本新增");
    expect(itemVersionLine(version("v8", "changed"), false)).toBe("此版本修改");
    expect(itemVersionLine(version("v3", null, { readable: false, presence: null }), false)).toBe("此版本无法读取");
    expect(itemVersionLine(version("v1", null), true)).toBe("最早的版本");
  });

  it("读不了那一份上下比不了的那一行不是最早的版本：说「无法与上一版本比较」", () => {
    expect(itemVersionLine(version("v4", null), false)).toBe("无法与上一版本比较");
    expect(itemVersionLine(version("v4", null, { presence: "absent", name: null }), false)).toBe("此版本中没有");
  });
});

/*
  ~~ItemHistoryView（面板右边那一栏）~~——作者 11-15 起「此项历史」在历史页单项那一半，画的是 `ItemTimeline`（各个版本一张卡片，单子 order-history-settings-pages）；
  原来那个组件没人挂了，删掉。判据原样搬过来：画出来的只有有变化的那几张、每一张怎么说、一张不剩时那一句。
*/
describe("ItemTimeline（历史页单项）：画出来的只有有变化的那几张，每一张照「此项历史」那一套说", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function serve(versions: ItemVersion[], current: Partial<ItemHistory["current"]> = {}) {
    const body: ItemHistory = {
      kind: "concept",
      id: "k1",
      name: "沈砚",
      current: { presence: "present", name: "沈砚", change: "unchanged", fields: [], plus: null, minus: null, ...current },
      versions,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/history/item?")) return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
        throw new Error(`没有预料到的请求 ${url}`);
      }),
    );
  }

  // 一张都不点开（`expanded={[]}`）：点开的那张要读对照，这里只问列哪几张、怎么说。
  const show = () =>
    render(
      <ItemTimeline
        kind="concept"
        itemId="k1"
        now={new Date("2026-11-14T12:00:00Z")}
        generation={0}
        expanded={[]}
        onExpanded={vi.fn()}
        restoreButton={() => null}
        onShowInBook={vi.fn()}
        onOpen={null}
      />,
    );
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-item-card]:not([data-item-card='current'])"));
  const lineOf = (row: HTMLElement) => row.querySelector("[data-item-version-line]")?.textContent;

  it("和上一版本一样的那几张不出（「与上一版本相同」全屏没有）；修改 / 删除 / 新增照出，各说各的", async () => {
    serve(MIXED);
    show();
    await screen.findByRole("heading", { name: "沈砚" });
    expect(rows().map((row) => row.dataset.itemCard)).toEqual(["v8", "v6", "v4"]);
    expect(rows().map(lineOf)).toEqual(["此版本修改", "此版本删除", "此版本新增"]);
    expect(screen.queryByText("与上一版本相同")).toBeNull();
    expect(document.querySelector("[data-item-history-empty]")).toBeNull();
    // 「当前」和最新那个版本一样：没有「当前 · 未保存」那一张。
    expect(document.querySelector("[data-item-card='current']")).toBeNull();
  });

  it("最早那一份里有它：留着、说「最早的版本」；读不了的那一份照出；比不了上一版本的说「无法与上一版本比较」（不说「相同」）", async () => {
    // v2 读不了：v3 比不了 v2、v2 比不了 v1，后端两行都回 change 为空；v1 是最早的那一份。
    serve([
      version("v4", "unchanged"),
      version("v3", null),
      version("v2", null, { readable: false, presence: null, name: null }),
      version("v1", null),
    ]);
    show();
    await screen.findByRole("heading", { name: "沈砚" });
    expect(rows().map((row) => row.dataset.itemCard)).toEqual(["v3", "v2", "v1"]);
    expect(rows().map(lineOf)).toEqual(["无法与上一版本比较", "此版本无法读取", "最早的版本"]);
  });

  it("修改那一张说改了哪几格（原型上那一行）；「当前 · 未保存」那一张比的是最新那个版本，说「改了 …」/「新增」，不说「此版本」", async () => {
    serve([version("v3", "changed", { fields: ["description"] }), version("v2", "unchanged"), version("v1", null)], {
      change: "changed",
      fields: ["title"],
    });
    show();
    await screen.findByRole("heading", { name: "沈砚" });
    expect(lineOf(rows()[0])).toBe(`改了 ${fieldWord("concept", "description")}`);
    const current = document.querySelector<HTMLElement>("[data-item-card='current']");
    expect(current).not.toBeNull();
    expect(lineOf(current!)).toBe(`改了 ${fieldWord("concept", "title")}`);
    cleanup();

    // 刚建、还没保存过版本的新卡：「当前 · 未保存 · 新增」那一张在，「历史版本中还没有这一项。」那一句也在（两样都是真的）。
    serve([version("v1", null, { presence: "absent", name: null })], { change: "added" });
    show();
    await screen.findByRole("heading", { name: "沈砚" });
    expect(lineOf(document.querySelector<HTMLElement>("[data-item-card='current']")!)).toBe("新增");
    expect(rows()).toHaveLength(0);
    expect(document.querySelector("[data-item-history-empty]")).toHaveTextContent(ITEM_HISTORY_EMPTY);
  });

  it("过滤完一张都不剩：说一句「历史版本中还没有这一项。」；抬头照旧是它的名字", async () => {
    serve([version("v2", "unchanged", { presence: "absent", name: null }), version("v1", null, { presence: "absent", name: null })]);
    show();
    expect(await screen.findByText(ITEM_HISTORY_EMPTY)).toBeInTheDocument();
    expect(ITEM_HISTORY_EMPTY).toBe("历史版本中还没有这一项。");
    expect(rows()).toHaveLength(0);
    // ~~「当前：沈砚」那一行~~：抬头就是名字。
    expect(screen.getByRole("heading", { name: "沈砚" })).toBeInTheDocument();
  });
});
