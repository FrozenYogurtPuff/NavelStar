import { act, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveCard, type CardRef, type CardSource } from "../cardTemplates";
import { work } from "../fixture";
import type { LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { CardCategory, FieldDef, Work } from "../types";
import { fieldLiveKey } from "./CardFieldValues";
import { stubCardServer, type Sent } from "./cardServer.testkit";
import { CollabDock } from "./CollabDock";
import { FloatCard } from "./FloatCard";
import { VariantA } from "./VariantA";

/**
 * 卡上的字段值（C2，作者 10-10）在卡片编辑（`TensedEditor`）和浮窗卡（`FloatCard`）上：按那一刻显示、从这一刻起改、撤掉这一刻的改动、
 * live 时只读并画「旧的划掉、新的绿」。写入落在 `cardServer.testkit.ts` 那份假后端上：问「发出去的是什么」（`server.log`），也问
 * 「书里变成了什么」（`server.concept`）——乐观更新让屏幕先变，书没变的那种对不上只有问书才看得出来。
 *
 * 样例书上加一套「人物」分类的字段：单选「阵营」（正派 / 反派）、任意值「境界」、多选「标签」（甲 / 乙 / 丙）。沈砚（k1，人物）：
 * 阵营最初正派、「名册被点」（t2）起反派；境界最初炼气、「青绫抵司」（t3）起金丹；标签没填。另有一格「旧分类」的值（不在人物的字段表里，
 * 换过分类留下来的那种）——它不该画出来。
 */

const FACTION: FieldDef = {
  id: "f-faction",
  name: "阵营",
  type: "single",
  options: [
    { id: "o-good", label: "正派" },
    { id: "o-evil", label: "反派" },
  ],
};
const REALM: FieldDef = { id: "f-realm", name: "境界", type: "text", options: [] };
const TAGS: FieldDef = {
  id: "f-tags",
  name: "标签",
  type: "multi",
  options: [
    { id: "o-a", label: "甲" },
    { id: "o-b", label: "乙" },
    { id: "o-c", label: "丙" },
  ],
};
const CLOSENESS: FieldDef = {
  id: "f-close",
  name: "亲疏",
  type: "single",
  options: [
    { id: "o-near", label: "亲" },
    { id: "o-far", label: "疏" },
  ],
};
const RELATION_PERSON: CardCategory = {
  id: "cat-rel-person",
  kind: "relation",
  name: "人物关系",
  template: "",
  position: 0,
  description: "",
  fields: [CLOSENESS],
};

const book: Work = {
  ...work,
  cardCategories: [
    ...work.cardCategories.map((one) => (one.name === "人物" ? { ...one, fields: [FACTION, REALM, TAGS] } : one)),
    RELATION_PERSON,
  ],
  concepts: work.concepts.map((card) =>
    card.id === "k1"
      ? {
          ...card,
          fieldValues: {
            "f-faction": { "": "o-good", t2: "o-evil" },
            "f-realm": { "": "炼气", t3: "金丹" },
            "f-left-behind": { "": "换分类前留下的值" },
          },
        }
      : card,
  ),
  relations: work.relations.map((one) => (one.id === "rel1" ? { ...one, type: "人物关系", fieldValues: { "f-close": { "": "o-far" } } } : one)),
};

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function open(at: string | null = "t1") {
  current = null;
  const server = stubCardServer(book);
  render(
    <SessionProvider work={book} initialSurface="world">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  act(() => {
    session().setConceptId("k1");
    session().setSettingView("concept");
  });
  view(at);
  return { server };
}

/** 世界观页正看着的那一刻（同点版本轴）。 */
function view(at: string | null) {
  act(() => session().setWorldTimeId(at));
}

/** 写入排队发、落定——几轮宏任务跑完再断言。打字那几笔走合并器（静止才发），先让它们出门（同失焦）。 */
async function settle() {
  await act(async () => {
    current?.flushCardWrites();
    for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

const block = () => {
  const found = document.querySelector<HTMLElement>("[data-world-main] [data-card-fields]");
  if (found === null) throw new Error("卡片编辑里没有字段那一块");
  return found;
};
const row = (fieldId: string) => {
  const found = block().querySelector<HTMLElement>(`[data-card-field="${fieldId}"]`);
  if (found === null) throw new Error(`字段那一块里没有 ${fieldId}`);
  return found;
};
const realm = () => within(block()).getByLabelText("境界") as HTMLInputElement;
const faction = () => within(block()).getByLabelText("阵营") as HTMLSelectElement;
/** 这一格「是哪一刻写的」那一行：`own` = 这一刻自己写的；时间点 id = 沿用那一刻；空串 = 沿用最初；`null` = 没有这一行。 */
const fromOf = (fieldId: string) => row(fieldId).querySelector("[data-card-field-from]")?.getAttribute("data-card-field-from") ?? null;
const fieldWrites = (log: Sent[], kind = "concept", id = "k1") =>
  log.filter((one) => one.method === "PUT" && one.path === `/cards/${kind}/${id}/field-values`).map((one) => one.body);

describe("卡片编辑 · 字段值按那一刻显示", () => {
  it("两个时刻显示不同的值，而且**每一格各自**按那一刻取（阵营从 t2 起变、境界从 t3 起变）", () => {
    open("t1");
    expect(faction().value).toBe("o-good");
    expect(realm().value).toBe("炼气");
    view("t2");
    // 变异点：整块按一个时刻取（比如照描述那样只认 t3 那一版）——这里阵营还是正派，红。
    expect(faction().value).toBe("o-evil");
    expect(realm().value).toBe("炼气");
    view("t3");
    expect(faction().value).toBe("o-evil");
    expect(realm().value).toBe("金丹");
    view(null);
    expect(faction().value).toBe("o-good");
    expect(realm().value).toBe("炼气");
  });

  it("「沿用」的那一格说清从哪一刻起；点那一刻的名字跳过去", () => {
    open("t3");
    // 阵营沿用「名册被点」那一刻，境界是这一刻自己写的，标签哪一刻都没填（不说沿用谁）。
    expect(fromOf("f-faction")).toBe("t2");
    expect(row("f-faction").querySelector("[data-card-field-from]")!.textContent).toBe("沿用「名册被点」");
    expect(fromOf("f-realm")).toBe("own");
    expect(row("f-realm").textContent).toContain("从这一刻起改的");
    expect(fromOf("f-tags")).toBeNull();

    fireEvent.click(within(row("f-faction")).getByRole("button", { name: "跳到「名册被点」" }));
    expect(session().worldTimeId).toBe("t2");
    // 到了 t2：阵营是这一刻自己的，境界沿用最初。
    expect(fromOf("f-faction")).toBe("own");
    expect(fromOf("f-realm")).toBe("");
    expect(row("f-realm").querySelector("[data-card-field-from]")!.textContent).toBe("沿用最初");
    // 最初那一份：整块都是它自己的，每一格不再说沿用谁。
    view(null);
    expect(fromOf("f-faction")).toBeNull();
    expect(fromOf("f-realm")).toBeNull();
  });

  it("只画现在这个分类里的字段：留下来的别的分类的值不显示；分类没有字段就没有这一块", () => {
    open("t1");
    expect([...block().querySelectorAll("[data-card-field]")].map((one) => one.getAttribute("data-card-field"))).toEqual([
      "f-faction",
      "f-realm",
      "f-tags",
    ]);
    expect(block().textContent).not.toContain("换分类前留下的值");
    // 巡夜司是「势力」，那一类没有字段。
    act(() => session().setConceptId("k2"));
    expect(document.querySelector("[data-world-main] [data-card-fields]")).toBeNull();
  });
});

describe("卡片编辑 · 从这一刻起改", () => {
  it("在后面某一刻改「境界」：发的是那一刻（`timePointId`），最初那一份、前面那一刻都不动", async () => {
    const { server } = open("t4");
    // t4 沿用 t3 的金丹。
    expect(realm().value).toBe("金丹");
    expect(fromOf("f-realm")).toBe("t3");
    fireEvent.change(realm(), { target: { value: "元婴" } });
    await settle();
    // 变异点：写的时刻丢了（发成 `null` = 最初那一份）——这里红，书里最初那一格也会变。
    expect(fieldWrites(server.log)).toEqual([{ timePointId: "t4", values: { "f-realm": "元婴" } }]);
    expect(server.concept("k1")!.fieldValues["f-realm"]).toEqual({ "": "炼气", t3: "金丹", t4: "元婴" });
    expect(fromOf("f-realm")).toBe("own");
    view("t3");
    expect(realm().value).toBe("金丹");
    view(null);
    expect(realm().value).toBe("炼气");
  });

  it("站在最初那一份上改，改的是最初那一份（`timePointId: null`），后面那一刻自己的那一格不动", async () => {
    const { server } = open(null);
    fireEvent.change(realm(), { target: { value: "筑基" } });
    await settle();
    expect(fieldWrites(server.log)).toEqual([{ timePointId: null, values: { "f-realm": "筑基" } }]);
    expect(server.concept("k1")!.fieldValues["f-realm"]).toEqual({ "": "筑基", t3: "金丹" });
  });

  it("改单选发的是**选项 id**，不是选项文字；选「未填」发 `null`（从这一刻起清空）", async () => {
    const { server } = open("t1");
    fireEvent.change(faction(), { target: { value: "o-evil" } });
    await settle();
    expect(fieldWrites(server.log)).toEqual([{ timePointId: "t1", values: { "f-faction": "o-evil" } }]);
    expect(server.concept("k1")!.fieldValues["f-faction"]).toEqual({ "": "o-good", t1: "o-evil", t2: "o-evil" });

    view("t2");
    fireEvent.change(faction(), { target: { value: "" } });
    await settle();
    expect(fieldWrites(server.log).at(-1)).toEqual({ timePointId: "t2", values: { "f-faction": null } });
    expect(server.concept("k1")!.fieldValues["f-faction"].t2).toBeNull();
    expect(faction().value).toBe("");
    expect(row("f-faction").textContent).toContain("从这一刻起清空");
  });

  it("多选：勾两项，发的是选项 id 的数组、按选项表的先后", async () => {
    const { server } = open("t1");
    const tags = within(block()).getByRole("group", { name: "标签" });
    fireEvent.click(within(tags).getByLabelText("丙"));
    fireEvent.click(within(tags).getByLabelText("甲"));
    await settle();
    expect(fieldWrites(server.log).at(-1)).toEqual({ timePointId: "t1", values: { "f-tags": ["o-a", "o-c"] } });
    expect(server.concept("k1")!.fieldValues["f-tags"]).toEqual({ t1: ["o-a", "o-c"] });
    expect((within(tags).getByLabelText("甲") as HTMLInputElement).checked).toBe(true);
    expect((within(tags).getByLabelText("乙") as HTMLInputElement).checked).toBe(false);
  });

  it("撤掉这一刻的改动：发 `unset`，那一格回到沿用前面的值；沿用的那一格没有这颗按钮", async () => {
    const { server } = open("t3");
    expect(within(row("f-faction")).queryByRole("button", { name: "撤掉这一刻的改动" })).toBeNull();
    fireEvent.click(within(row("f-realm")).getByRole("button", { name: "撤掉这一刻的改动" }));
    await settle();
    // 变异点：撤的时候不带 `unset`（比如写一个空值进去）——这里红；书里 t3 那一格也还在。
    expect(fieldWrites(server.log)).toEqual([{ timePointId: "t3", values: {}, unset: ["f-realm"] }]);
    expect(server.concept("k1")!.fieldValues["f-realm"]).toEqual({ "": "炼气" });
    expect(realm().value).toBe("炼气");
    expect(fromOf("f-realm")).toBe("");
  });

  it("关系卡同一套：分类有字段就有这一块，写到 `/cards/relation/…`", async () => {
    const { server } = open("t3");
    act(() => {
      session().setRelationId("rel1");
      session().setSettingView("relation");
    });
    const close = within(block()).getByLabelText("亲疏") as HTMLSelectElement;
    expect(close.value).toBe("o-far");
    fireEvent.change(close, { target: { value: "o-near" } });
    await settle();
    expect(fieldWrites(server.log, "relation", "rel1")).toEqual([{ timePointId: "t3", values: { "f-close": "o-near" } }]);
    expect(server.relation("rel1")!.fieldValues["f-close"]).toEqual({ "": "o-far", t3: "o-near" });
  });
});

/**
 * live 那一条：改沈砚的「境界」金丹 → 元婴。判定层怎么把 `card.field_values` 摆成这一份（子单 C 的 `liveTarget`）不归这里，这里只问画面：
 * 那几格的键是 `field:<字段 id>`（`fieldLiveKey`），原地改几格（`from` / `to` 都是 `null`）。
 */
function realmProposal(): LiveTarget {
  const key = fieldLiveKey("f-realm");
  return {
    itemId: "live-k1-realm",
    kind: "card.fields",
    place: { page: "world", worldPane: "setting", settingView: "concept", conceptId: "k1", relationId: null },
    paint: {
      of: "fields",
      subject: "k1",
      before: { [key]: { label: "境界", value: "金丹" } },
      after: { [key]: { label: "境界", value: "元婴" } },
      from: null,
      to: null,
    },
    drifted: false,
  };
}

/** 同 `realmProposal`，改的是「阵营」（反派 → 正派）：「境界」那一格这一条没碰。 */
function factionProposal(): LiveTarget {
  const key = fieldLiveKey("f-faction");
  return {
    ...realmProposal(),
    itemId: "live-k1-faction",
    paint: {
      of: "fields",
      subject: "k1",
      before: { [key]: { label: "阵营", value: "反派" } },
      after: { [key]: { label: "阵营", value: "正派" } },
      from: null,
      to: null,
    },
  };
}

const marked = (root: Element | null, kind: "added" | "removed") =>
  [...(root?.querySelectorAll(`[data-diff="${kind}"]`) ?? [])].map((one) => one.textContent).join("");

describe("卡片编辑 · live", () => {
  /*
    ~~拿「改境界」那一条试~~：作者 10-15 起改了的那一格只画前后、没有控件，「境界」那个输入框正好被换掉了。锁守的是**没被这一条改到**的那几格，
    改拿「改阵营」那一条试：境界、标签照常在、锁着。
  */
  it("live 锁着时改不了：没被这一条改到的输入框只读、勾选灰掉，硬改、点撤掉都发不出去", async () => {
    const { server } = open("t3");
    act(() => session().toggleChangePreview(factionProposal()));
    view("t3");
    expect(realm()).toHaveAttribute("readonly");
    expect(within(block()).queryByLabelText("阵营")).toBeNull();
    for (const box of within(within(block()).getByRole("group", { name: "标签" })).getAllByRole("checkbox")) expect(box).toBeDisabled();
    // 变异点：拿掉 `write` 里那道 `locked` 闸——下面这一笔就发出去了，红。
    fireEvent.change(realm(), { target: { value: "化神" } });
    fireEvent.click(within(row("f-realm")).getByRole("button", { name: "撤掉这一刻的改动" }));
    await settle();
    expect(fieldWrites(server.log)).toEqual([]);
    expect(server.concept("k1")!.fieldValues["f-realm"]).toEqual({ "": "炼气", t3: "金丹" });
  });

  /*
    ~~正画着的那几格另铺一块「旧的划掉、新的绿」（`data-live-card-fields`），真实那一格照旧~~——作者 10-15：「现在上面有diff细节，下面又有之前的
    原文，冗余了……对应原始控件在diff界面中直接不显示」。改了的那一格就在自己那一行上画前后，输入框和「沿用 / 从这一刻起改的」那一行不画。
  */
  it("正画着的那一格就地画「旧的划掉、新的绿」，它的输入框不画；没改的那几格照常；登场退场那一行不画字段", () => {
    open("t3");
    act(() => session().toggleChangePreview(realmProposal()));
    view("t3");
    const shown = row("f-realm").querySelector("[data-live-card-field]");
    expect(marked(shown, "removed")).toBe("金丹");
    expect(marked(shown, "added")).toBe("元婴");
    // 只画改的那一格；~~上面另铺的那一块~~不在。
    expect(block().querySelectorAll("[data-live-card-field]").length).toBe(1);
    expect(block().querySelector("[data-live-card-fields]")).toBeNull();
    expect(within(row("f-realm")).queryByLabelText("境界")).toBeNull();
    expect(row("f-realm").querySelector("[data-card-field-from]")).toBeNull();
    // 变异点：没改的那几格也被藏了——阵营那个下拉不在，红。
    expect(faction()).toBeInTheDocument();
    expect(faction().value).not.toBe("");
    // 变异点：`liveFields` 不滤 `field:` 开头的那几条——登场退场那一行多出一格「境界」，红。
    expect(document.querySelector("[data-world-main] [data-live-existence]")).toBeNull();
  });
});

/* ==========================================================================
 * 浮窗卡
 * ========================================================================== */

const K1: CardRef = { kind: "concept", id: "k1" };

function floatCard(nowTimeId: string | null) {
  const src: CardSource = { work: book, drafts: {}, nowTimeId };
  const card = resolveCard(src, K1);
  if (card === null) throw new Error("样例书里没有 k1");
  render(<FloatCard card={card} source={src} onOpen={vi.fn()} />);
  return document.querySelector<HTMLElement>('[data-card="concept:k1"]')!;
}

/** 浮窗里那一格的字（`CardFieldValues` 的 `dd`）。 */
const floatValue = (root: HTMLElement, name: string) =>
  root.querySelector(`[data-card-fields-at] [data-field-name="${name}"] dd`)?.textContent ?? null;

describe("浮窗卡 · 字段值", () => {
  it("显示**这张卡自己看的那一刻**的值；在它的版本轴上换一刻，字段值跟着换（同描述）", () => {
    const root = floatCard("t1");
    expect(root.querySelector("[data-card-fields-at]")!.getAttribute("data-card-fields-at")).toBe("t1");
    expect(floatValue(root, "阵营")).toBe("正派");
    expect(floatValue(root, "境界")).toBe("炼气");
    expect(floatValue(root, "标签")).toBe("未填");
    // 不在现在这个分类里的值不画。
    expect(root.textContent).not.toContain("换分类前留下的值");

    const rail = within(root);
    const fold = rail.queryByRole("button", { name: "展开 青绫案发" });
    if (fold !== null) fireEvent.click(fold);
    fireEvent.click(rail.getByRole("button", { name: "查看 青绫抵司 · 更新" }));
    // 变异点：字段值按「此刻」（`now`）取而不是按这张卡正看着的那一刻——这里还是炼气，红。
    expect(root.querySelector("[data-card-fields-at]")!.getAttribute("data-card-fields-at")).toBe("t3");
    expect(floatValue(root, "阵营")).toBe("反派");
    expect(floatValue(root, "境界")).toBe("金丹");
  });

  it("分类没有字段的卡，浮窗里没有字段那一格", () => {
    const src: CardSource = { work: book, drafts: {}, nowTimeId: "t1" };
    render(<FloatCard card={resolveCard(src, { kind: "concept", id: "k2" })!} source={src} onOpen={vi.fn()} />);
    expect(document.querySelector('[data-card="concept:k2"] [data-card-fields-at]')).toBeNull();
  });

  it("live 正画着这张卡的字段：浮窗里那一格旧的划掉、新的绿（`edit.liveLayers`）", () => {
    /*
      浮窗在应用里挂在 `CollabDock` 里面（`VariantA` 的 `Workbench`），diff 那一层（`LiveHit`）要它；这里照那样包一层，`edit` 照
      `FloatWindows` 交的那样给（`liveLayers: session.liveLayers`）。
    */
    current = null;
    stubCardServer(book);
    function Float() {
      const live = useSession();
      const src: CardSource = { work: live.planWork, drafts: live.drafts, nowTimeId: "t3" };
      return (
        <FloatCard
          card={resolveCard(src, K1)!}
          source={src}
          onOpen={vi.fn()}
          edit={{
            writers: live,
            liveLocked: live.liveLocked,
            frozenChapters: live.frozenChapters,
            mainChapterId: null,
            liveLayers: live.liveLayers,
          }}
        />
      );
    }
    render(
      <SessionProvider work={book} initialSurface="world">
        <Probe />
        <CollabDock body={null}>
          <Float />
        </CollabDock>
      </SessionProvider>,
    );
    const root = () => document.querySelector<HTMLElement>('[data-card="concept:k1"] [data-card-fields-at]')!;
    expect(marked(root(), "added")).toBe("");
    act(() => session().toggleChangePreview(realmProposal()));
    const cell = root().querySelector('[data-field-name="境界"]');
    expect(marked(cell, "removed")).toBe("金丹");
    expect(marked(cell, "added")).toBe("元婴");
    // 没改的那一格照旧是字。
    expect(floatValue(document.querySelector<HTMLElement>('[data-card="concept:k1"]')!, "阵营")).toBe("反派");
  });
});
