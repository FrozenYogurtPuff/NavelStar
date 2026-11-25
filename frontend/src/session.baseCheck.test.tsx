import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文（同 adoptCases.contract.test.ts，`?raw`：tsconfig 没开 resolveJsonModule）。后端 test_base_check.py 读的是同一个文件。
import contractRaw from "../../contracts/base-check.json?raw";
import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";
import type { Work } from "./types";

/*
 * 会话这一层带底稿、认 409（BASECHECK）：
 * - 合同 `endpoints` 里每一个接口，会话里那几种写法发出去都带 `base`，键不出合同那几格、不是空的（前端某一格漏了底稿，这一条红）；
 * - 撞上 409：`session.conflicts` 有那一格（`cell` 给原地那一行认）、屏幕上留着作者那一份；〔改用最新内容〕屏幕换成库里那一份；
 * - 接书时作者那一格还排着没发、后端恰好改了它（F4）：那一笔带接书之前那一份当底稿去，撞上 409，屏幕上留着作者那一份。
 */

type Endpoint = { method: string; path: string; base: string[] };
const contract = JSON.parse(contractRaw) as { endpoints: Record<string, Endpoint> };

afterEach(() => {
  vi.unstubAllGlobals();
});

type Answer = { status: number; body: unknown };
type Sent = { url: string; method: string; body: Record<string, unknown> | undefined };

function backend(answer: (url: string, method: string, body: unknown) => Answer | undefined) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const given = answer(url, method, body) ?? (url === "/api/card-categories" ? { status: 200, body: { cardCategories: source.cardCategories } } : { status: 200, body: { revision: 2 } });
    return new Response(JSON.stringify(given.body), { status: given.status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

const traffic = (spy: ReturnType<typeof backend>): Sent[] =>
  spy.mock.calls.map(([input, init]) => ({
    url: String(input),
    method: (init?.method ?? "GET").toUpperCase(),
    body: init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>),
  }));

function live(from: Work) {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  render(
    <SessionProvider work={from}>
      <Capture />
    </SessionProvider>,
  );
  return () => {
    if (seen.current === null) throw new Error("session missing");
    return seen.current;
  };
}

const NOW = "2026-11-25T00:00:00Z";
/** 样书再补几样合同里要用的（笔记、守则、文件夹、带字段的分类和线）。 */
const source: Work = {
  ...work,
  notes: [{ id: "note1", body: "旧笔记", createdAt: NOW, updatedAt: NOW, folderId: null }],
  writingRules: [{ id: "rule1", text: "少用比喻", enabled: true, createdAt: NOW, updatedAt: NOW, sourceChangeItemId: null, scope: [] }],
  noteFolders: [{ id: "folder1", parentId: null, title: "旧文件夹" }],
  cardCategories: (work.cardCategories ?? []).map((one) =>
    one.id === "cat-person" ? { ...one, fields: [{ id: "F1", name: "备注", type: "text" as const, options: [] }] } : one,
  ),
  lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [{ id: "L1", name: "备注", type: "text" as const, options: [] }] } : line)),
};

const k1 = source.concepts.find((one) => one.id === "k1");
const n1 = source.nodes.find((one) => one.id === "n1");
if (k1 === undefined || n1 === undefined) throw new Error("fixture broken");

/** 合同里每个接口 → 会话里写到它的那一种写法（几种写法写同一个接口的，各列一条）。 */
const writers: { endpoint: string; url: string; act: (session: Session) => void }[] = [
  { endpoint: "chapterText", url: "/api/chapters/c4/text", act: (s) => s.setDraftText("c4", "第四章补了一句。") },
  { endpoint: "chapterOutline", url: "/api/chapters/c2/outline", act: (s) => void s.setOutlineText("chapter", "c2", "新章纲") },
  { endpoint: "volumeOutline", url: "/api/volumes/v1/outline", act: (s) => void s.setOutlineText("volume", "v1", "新卷纲") },
  { endpoint: "planNode", url: "/api/plan-nodes/n1", act: (s) => s.updateNode("n1", { body: "节点新正文" }) },
  { endpoint: "planNode", url: "/api/plan-nodes/n1", act: (s) => void s.setNodeFieldValues("n1", { L1: "填一格" }) },
  { endpoint: "cardText", url: "/api/cards/concept/k1/text", act: (s) => s.writeCardText("concept", "k1", null, "新描述") },
  { endpoint: "cardText", url: "/api/cards/concept/k1/text", act: (s) => s.writeCardText("concept", "k1", "t1", "那一刻的描述") },
  { endpoint: "cardFieldValues", url: "/api/cards/concept/k1/field-values", act: (s) => s.writeCardFieldValues("concept", "k1", null, { F1: "备注一句" }) },
  { endpoint: "cardFieldValues", url: "/api/cards/concept/k1/field-values", act: (s) => s.clearCardFieldValues("concept", "k1", "t1", ["F1"]) },
  { endpoint: "cardExistence", url: "/api/cards/concept/k1/existence", act: (s) => s.setCardExistence("concept", "k1", { existsFrom: "t1" }) },
  { endpoint: "concept", url: "/api/concepts/k1", act: (s) => s.updateConcept("k1", { title: "沈砚之" }) },
  { endpoint: "concept", url: "/api/concepts/k1", act: (s) => s.writeCardAliases("concept", "k1", ["砚"]) },
  { endpoint: "relation", url: "/api/relations/rel1", act: (s) => s.updateRelation("rel1", { value: "疑心" }) },
  { endpoint: "timeNode", url: "/api/time-nodes/t1", act: (s) => s.updateTimeNode("t1", { description: "新说明" }) },
  { endpoint: "chapter", url: "/api/chapters/c1", act: (s) => void s.renameChapter("c1", "入司夜") },
  { endpoint: "volume", url: "/api/volumes/v1", act: (s) => void s.renameVolume("v1", "卷一 · 新名") },
  { endpoint: "material", url: "/api/materials/m1", act: (s) => s.updateMaterial("m1", { body: "新资料" }) },
  { endpoint: "writingRule", url: "/api/writing-rules/rule1", act: (s) => s.updateWritingRule("rule1", { text: "少用比喻和排比" }) },
  { endpoint: "note", url: "/api/notes/note1", act: (s) => s.updateNote("note1", "新笔记") },
  { endpoint: "noteFolder", url: "/api/note-folders/folder1", act: (s) => s.renameNoteFolder("folder1", "新文件夹") },
  { endpoint: "beat", url: "/api/beats/b1", act: (s) => s.renameBeat("c1", "b1", "新节拍名") },
  { endpoint: "beat", url: "/api/beats/b1", act: (s) => s.setBeatColor("b1", "#123456") },
  { endpoint: "storyLine", url: "/api/story-lines/l2", act: (s) => void s.renameStoryLine("l2", "新线名") },
  { endpoint: "storyLine", url: "/api/story-lines/l2", act: (s) => void s.setStoryLineDescription("l2", "新的作用") },
  { endpoint: "cardCategory", url: "/api/card-categories/cat-faction", act: (s) => void s.renameCardCategory("cat-faction", "门派") },
  { endpoint: "cardCategory", url: "/api/card-categories/cat-faction", act: (s) => void s.setCardCategoryTemplate("cat-faction", "新模板") },
  { endpoint: "cardCategory", url: "/api/card-categories/cat-faction", act: (s) => void s.setCardCategoryDescription("cat-faction", "新说明") },
  { endpoint: "textRef", url: `/api/text-refs/${n1.textRefs[0]?.id ?? ""}`, act: (s) => s.updateTextRef("n1", n1.textRefs[0]?.id ?? "", { timePointId: "t2" }) },
  { endpoint: "work", url: "/api/work", act: (s) => s.setWorkTitle("新书名") },
];

describe("会话里每一种整格写法都带底稿，键照合同", () => {
  it("合同 endpoints 里每一个接口都有至少一种写法列在这里", () => {
    expect(new Set(writers.map((one) => one.endpoint))).toEqual(new Set(Object.keys(contract.endpoints)));
  });

  for (const writer of writers) {
    it(`${writer.endpoint}：${writer.url}`, async () => {
      const spy = backend(() => undefined);
      const session = live(source);
      act(() => writer.act(session()));
      act(() => session().flushAllWrites());
      await waitFor(() => expect(traffic(spy).some((call) => call.url === writer.url && call.method !== "GET")).toBe(true));
      const sent = traffic(spy).filter((call) => call.url === writer.url && call.method !== "GET");
      const endpoint = contract.endpoints[writer.endpoint];
      if (endpoint === undefined) throw new Error(`合同里没有 ${writer.endpoint}`);
      for (const call of sent) {
        expect(call.method.toLowerCase()).toBe(endpoint.method);
        const held = call.body?.base as Record<string, unknown> | undefined;
        expect(held, `${writer.url} 没带 base`).toBeDefined();
        const keys = Object.keys(held ?? {});
        expect(keys.length, `${writer.url} 的 base 是空的`).toBeGreaterThan(0);
        for (const key of keys) expect(endpoint.base).toContain(key);
      }
    });
  }
});

describe("撞上 409 base_changed：扣下、说一句、两颗钮", () => {
  const refuse = (current: Record<string, unknown>): Answer => ({
    status: 409,
    body: { error: "base_changed", detail: "这一项在你编辑期间已被其他地方修改", fields: Object.keys(current), current },
  });

  it("章纲撞上：conflicts 有那一格（cell 给原地那一行认），屏幕上是作者那一份、不再发；〔改用最新内容〕屏幕换成库里那一份", async () => {
    let refused = true;
    const spy = backend((url, method) => (method === "PUT" && url === "/api/chapters/c2/outline" && refused ? refuse({ text: "别处改的章纲" }) : undefined));
    const session = live(source);
    act(() => void session().setOutlineText("chapter", "c2", "作者打的章纲"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().conflicts).toHaveLength(1));
    const [conflict] = session().conflicts;
    expect(conflict?.cell).toBe("chapterOutline:c2");
    expect(conflict?.label).toBe("「第2章 名册」的章纲");
    expect(session().planWork.chapters.find((one) => one.id === "c2")?.outline).toBe("作者打的章纲");
    expect(session().saveStatus).toBe("error");
    // 没选之前接着打字也不发。
    refused = false;
    act(() => void session().setOutlineText("chapter", "c2", "作者打的章纲，又补一句"));
    act(() => session().flushAllWrites());
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c2/outline")).toHaveLength(1);
    act(() => session().takeLatest(conflict?.key ?? ""));
    expect(session().planWork.chapters.find((one) => one.id === "c2")?.outline).toBe("别处改的章纲");
    expect(session().conflicts).toEqual([]);
  });

  it("〔保留我的修改〕：拿库里那一份当底稿，把作者那一份（连扣着时接着打的）再存一次", async () => {
    let refused = true;
    const spy = backend((url, method) => (method === "PUT" && url === "/api/chapters/c2/outline" && refused ? refuse({ text: "别处改的章纲" }) : undefined));
    const session = live(source);
    act(() => void session().setOutlineText("chapter", "c2", "作者打的章纲"));
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().conflicts).toHaveLength(1));
    act(() => void session().setOutlineText("chapter", "c2", "作者打的章纲，又补一句"));
    refused = false;
    act(() => session().keepMine(session().conflicts[0]?.key ?? ""));
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    const puts = traffic(spy).filter((call) => call.method === "PUT" && call.url === "/api/chapters/c2/outline");
    expect(puts.at(-1)?.body).toEqual({ text: "作者打的章纲，又补一句", base: { text: "别处改的章纲" } });
    expect(session().conflicts).toEqual([]);
  });

  it("F4：接书时作者那一格还排着没发、后端恰好改了它——那一笔带接书之前那一份当底稿去（后端才拦得住），屏幕上留着作者那一份", async () => {
    const c2 = source.chapters.find((one) => one.id === "c2");
    if (c2 === undefined) throw new Error("fixture broken");
    const remote: Work = { ...source, revision: source.revision + 3, chapters: source.chapters.map((one) => (one.id === "c2" ? { ...one, outline: "AI 改的章纲" } : one)) };
    const spy = backend((url, method, body) => {
      if (method === "GET" && url === "/api/work") return { status: 200, body: remote };
      if (method === "PUT" && url === "/api/chapters/c2/outline") {
        const sent = body as { base?: { text?: string } };
        return sent.base?.text === "AI 改的章纲" ? undefined : refuse({ text: "AI 改的章纲" });
      }
      return undefined;
    });
    const session = live(source);
    // 作者打了字、还在防抖里没发；后端（AI 那一路）写了同一格，页面接书。
    act(() => void session().setOutlineText("chapter", "c2", `${c2.outline}作者补的一句`));
    const run = session().openRemoteRun();
    run.adopted = 1;
    await act(async () => {
      await session().closeRemoteRun(run);
    });
    act(() => session().flushAllWrites());
    await waitFor(() => expect(session().conflicts).toHaveLength(1));
    const put = traffic(spy).find((call) => call.method === "PUT" && call.url === "/api/chapters/c2/outline");
    expect((put?.body?.base as { text?: string } | undefined)?.text).toBe(c2.outline);
    expect(session().planWork.chapters.find((one) => one.id === "c2")?.outline).toBe(`${c2.outline}作者补的一句`);
  });
});
