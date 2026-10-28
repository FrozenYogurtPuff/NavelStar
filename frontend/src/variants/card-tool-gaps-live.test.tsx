import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { stubCardServer } from "./cardServer.testkit";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * E 单（作者 10-15「建议做的全做」）的 live 画法：改名、改别名、改关系两端 / 方向、删概念卡。**改了的那一格只画 diff，原控件不画**（作者 10-15，
 * fe-card-diff-no-dup 那条规矩）；钩子名字是 be 的 e2e 要认的那几个（契约「四、DOM 钩子」）。
 *
 * 目标走真路：提议（`ChangeItemView`）→ 判定层 → `liveTargetOf`（`workTextOf` 拼的那一份作品，同接线层）→ 会话那一层亮起来
 * （`toggleChangePreview`）→ 世界观页上画。只造提议那一格，不手拼 `LiveTarget`：手拼的那一份和判定层交出来的不一样时，这里绿、屏幕上不画。
 *
 * 样例书：沈砚（k1）、巡夜司（k2）、北衙（k4）、程录事（k5）；rel1 沈砚 → 程录事、rel2 沈砚 → 巡夜司（都有向）。
 */

const book = { ...work, concepts: work.concepts.map((card) => (card.id === "k1" ? { ...card, aliases: ["老沈"] } : card)) };

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

afterEach(() => {
  vi.restoreAllMocks();
});

function proposal(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "e1",
    versionRootId: "e1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "card.fields",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g-e1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 挂上世界观页、打开那张卡，再把这一条亮起来（同作者在协作栏点那张提议卡）。 */
function openWith(one: ChangeItemView, open: { kind: "concept" | "relation"; id: string }) {
  current = null;
  stubCardServer(book);
  render(
    <SessionProvider work={book} initialSurface="world">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  act(() => {
    if (open.kind === "concept") session().setConceptId(open.id);
    else session().setRelationId(open.id);
    session().setSettingView(open.kind);
  });
  const target = liveTargetOf(one, workTextOf(book, {}));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：这一条定位不住（${target.unlocatable}）`);
  act(() => session().toggleChangePreview(target));
}

const main = () => {
  const found = document.querySelector<HTMLElement>("[data-world-main]");
  if (found === null) throw new Error("没有世界观中间那一块");
  return found;
};
const row = (id: string) => {
  const found = document.querySelector<HTMLElement>(`[data-setting-row="${id}"]`);
  if (found === null) throw new Error(`卡片那一列没有 ${id} 那一行`);
  return found;
};
const marked = (root: Element | null, kind: "added" | "removed") =>
  [...(root?.querySelectorAll(`[data-diff="${kind}"]`) ?? [])].map((one) => one.textContent).join("|");

const conceptBase = { exists: true, kind: "concept", id: "k1", cardType: "人物", description: book.concepts[0].description, title: "沈砚", aliases: ["老沈"] };
const rel2 = book.relations.find((one) => one.id === "rel2")!;
const relationBase = {
  exists: true,
  kind: "relation",
  id: "rel2",
  cardType: "",
  description: rel2.description,
  value: rel2.value,
  aId: "k1",
  bId: "k2",
  directed: true,
  aliases: [],
};

describe("live · 概念卡改名（E 单）", () => {
  it("名字那一格整格换：旧名划掉、新名绿（`data-live-card-title`），「设定标题」那个输入框不画；登场退场那一行不接住它", () => {
    openWith(proposal({ target: { kind: "concept", id: "k1" }, payload: { title: "沈大人" }, base: conceptBase }), { kind: "concept", id: "k1" });
    const title = main().querySelector("[data-live-card-title]");
    expect(marked(title, "removed")).toBe("沈砚");
    expect(marked(title, "added")).toBe("沈大人");
    // 变异点：原控件照画——输入框还在，红。按名字认、不认标签种类：~~`input[aria-label="设定标题"]`~~——标题那一格 10-21 起是折行的
    // `textarea`（`OneLineTitle`），只认 `input` 的话框照画也找不到，这一句恒真。
    expect(main().querySelector('[aria-label="设定标题"]')).toBeNull();
    // 变异点：`liveOthers` 照旧接住 `title`——登场退场那一行下面多一行「标题」，红。
    expect(main().querySelector("[data-live-card-other]")).toBeNull();
    // 卡片那一列那一行的名字同样画前后（`LiveName`）。
    expect(marked(row("k1"), "added")).toContain("大人");
  });
});

describe("live · 改别名（E 单）", () => {
  it("别名那一段一个别名一块：去掉的划掉、加的绿、没变的原样（`data-live-aliases`），那几个输入框、删除钮不画", () => {
    openWith(
      proposal({ target: { kind: "concept", id: "k1" }, payload: { aliases: ["沈大人"] }, base: conceptBase }),
      { kind: "concept", id: "k1" },
    );
    const aliases = main().querySelector("[data-live-aliases]");
    expect(marked(aliases, "removed")).toBe("老沈");
    expect(marked(aliases, "added")).toBe("沈大人");
    expect(main().querySelector('input[aria-label="别名 1"]')).toBeNull();
    expect(main().querySelector('[aria-label="删除别名 1"]')).toBeNull();
    expect(main().querySelector("[data-live-card-other]")).toBeNull();
  });

  it("没变的那一个原样一块（不挂 `data-diff`）；全清空写「没有别名」那一侧由别的格说，这一段照样只画前后", () => {
    openWith(
      proposal({ target: { kind: "concept", id: "k1" }, payload: { aliases: ["老沈", "沈大人"] }, base: conceptBase }),
      { kind: "concept", id: "k1" },
    );
    const aliases = main().querySelector("[data-live-aliases]")!;
    const blocks = [...aliases.querySelectorAll("li")].map((one) => [one.textContent, one.getAttribute("data-diff")]);
    expect(blocks).toEqual([
      ["老沈", null],
      ["沈大人", "added"],
    ]);
  });
});

describe("live · 关系卡改两端 / 方向（E 单）", () => {
  it("改两端：变了的那一端整格换（`data-live-relation-end`，旧卡名划掉、新卡名绿），没变的那一端照旧是钮；卡片那一列那一行的两端也画", () => {
    openWith(
      proposal({ target: { kind: "relation", id: "rel2" }, payload: { aId: "k1", bId: "k4" }, base: relationBase }),
      { kind: "relation", id: "rel2" },
    );
    const end = main().querySelector('[data-live-relation-end="b"]');
    expect(marked(end, "removed")).toBe("巡夜司");
    expect(marked(end, "added")).toBe("北衙");
    expect(main().querySelector('[data-live-relation-end="a"]')).toBeNull();
    // 变异点：原钮照画——b 端那颗「巡夜司」钮还在，红。
    expect([...main().querySelectorAll("h2 button")].map((one) => one.textContent)).toEqual(["沈砚"]);
    expect(marked(row("rel2").querySelector('[data-relation-end="b"]'), "added")).toBe("北衙");
    expect(main().querySelector("[data-live-card-other]")).toBeNull();
  });

  it("改方向：「关系方向」那颗钮整格换（`data-live-relation-direction`，「有向」划掉、「无向」绿），钮不画；箭头跟着画成无向", () => {
    openWith(proposal({ target: { kind: "relation", id: "rel2" }, payload: { directed: false }, base: relationBase }), { kind: "relation", id: "rel2" });
    const direction = main().querySelector("[data-live-relation-direction]");
    expect(marked(direction, "removed")).toBe("有向");
    expect(marked(direction, "added")).toBe("无向");
    expect(main().querySelector('[aria-label="关系方向"]')).toBeNull();
    expect(main().querySelector("h2 [data-relation-arrow]")?.getAttribute("data-relation-arrow")).toBe("none");
  });

  it("改方向、起点换到另一端（两端对调）：钮上画「甲 → 乙」→「乙 → 甲」，两端不当成换了卡，箭头掉个头指回 a 端", () => {
    openWith(
      proposal({ target: { kind: "relation", id: "rel2" }, payload: { directed: true, aId: "k2", bId: "k1" }, base: relationBase }),
      { kind: "relation", id: "rel2" },
    );
    const direction = main().querySelector("[data-live-relation-direction]");
    expect(marked(direction, "removed")).toBe("沈砚 → 巡夜司");
    expect(marked(direction, "added")).toBe("巡夜司 → 沈砚");
    expect(main().querySelector("[data-live-relation-end]")).toBeNull();
    expect(main().querySelector("h2 [data-relation-arrow]")?.getAttribute("data-relation-arrow")).toBe("left");
    expect(row("rel2").querySelector("[data-relation-arrow]")?.getAttribute("data-relation-arrow")).toBe("left");
  });
});

describe("live · 删概念卡（E 单）", () => {
  it("卡片那一列那一行罩红「要删掉」（`data-live-mark`）；外键连带删掉的那两张关系卡那两行也罩红；没沾边的那一行不画", () => {
    openWith(
      proposal({
        kind: "card.remove",
        target: { kind: "concept", id: "k1" },
        payload: {},
        // 提议那一刻连带的就是这两张（同书里现在），这一条是 ready。
        base: {
          exists: true,
          id: "k1",
          title: "沈砚",
          type: "人物",
          relations: [
            { id: "rel1", aId: "k1", bId: "k5", aTitle: "沈砚", bTitle: "程录事", value: "怀疑", type: "" },
            { id: "rel2", aId: "k1", bId: "k2", aTitle: "沈砚", bTitle: "巡夜司", value: "隶属", type: "" },
          ],
          mentions: 0,
        },
      }),
      { kind: "concept", id: "k1" },
    );
    expect(row("k1").getAttribute("data-live-mark")).toBe("removed");
    expect(row("k1").textContent).toContain("要删掉");
    // 变异点：`withCascade` 不发——这两行没有记号，红。
    expect(row("rel1").getAttribute("data-live-mark")).toBe("removed");
    expect(row("rel2").getAttribute("data-live-mark")).toBe("removed");
    expect(row("k4").getAttribute("data-live-mark")).toBeNull();
    // 那张卡自己的抬头也说一句（落点跳过来的就是它）。
    expect(main().textContent).toContain("要删掉");
  });
});
