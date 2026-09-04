import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { WorkText } from "../changeList";
import { ChangeListPanel } from "./ChangeListPanel";

/**
 * 面板那一半。判定本身在 `changeList.test.ts` 里测，这里问的是**说出来的对不对**：
 * 措辞、着色、以及作者按下去之后真的发生了什么。
 *
 * 两处不许在这里重测：判定的分支（那是纯函数的事），以及请求发的是哪一条
 * （`api/writes.test.ts` 已经钉死了 URL 和 body 的形状）。
 */

type Sent = { url: string; method: string; body: string | null };

function stub(items: ChangeItemView[], sets?: ChangeSetView[]): Sent[] {
  const sent: Sent[] = [];
  const list: ChangeSetView[] = sets ?? [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      sent.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body === undefined || init.body === null ? null : String(init.body),
      });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/items")) return json(items.filter((item) => url.includes(item.setId)));
      if (url.includes("/change-sets")) return json(list);
      return json({});
    }),
  );
  return sent;
}

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "锚点在这里" },
    payload: { text: "换成这一句" },
    rationale: "因为",
    base: { exists: true, chapter_id: "c1", text: "" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

function work(overrides: Partial<WorkText> = {}): WorkText {
  return { chapters: {}, nodeBodies: {}, cardDescriptions: {}, ...overrides };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("面板 · 着色复用现成那一套", () => {
  it("paints added and removed with VersionDiff's own three classes", async () => {
    // 判据 7。同一个应用里「加了什么、删了什么」只该有一种长相——另调一套颜色，
    // 作者就得在两处各学一遍，而且没有任何东西会提醒改色的人还有另一处。
    // 锚点与提议一个字都不重合，逐字 diff 才会把它们各归成一整串——
    // 否则 LCS 会在中间挑出共用的字，断言就成了在测 diff 的分块而不是颜色。
    stub([
      item({
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
      }),
    ]);
    render(
      <ChangeListPanel threadId="t1" work={work({ chapters: { c1: "开头改过甲乙丙结尾。" } })} />,
    );

    const removed = await screen.findByText("甲乙丙");
    expect(removed.className).toBe("rounded bg-[#f6e0e0] text-[#9c4c4c] line-through");
    expect(screen.getByText("丁戊己").className).toBe("rounded bg-[#dff0e2] text-[#2f6b41]");
  });
});

describe("面板 · 措辞只说到这一段", () => {
  it("never claims the whole chapter is untouched", async () => {
    // 裁决 §七。判定按自然段比，从来没算过整章——`ready` 只意味着「这一段可以
    // 照原样替换」。面板替它把话说满（「本章未改动」之类），就是拿一句应用无从
    // 知道的事去哄作者：同一章别处可能刚被改过。
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "第一段。\n第二段有锚点在这里，收尾。" },
      }),
    ]);
    const { container } = render(
      <ChangeListPanel
        threadId="t1"
        work={work({ chapters: { c1: "第一段，作者又添了半句。\n第二段有锚点在这里，收尾。" } })}
      />,
    );

    expect(await screen.findByText("这一段可以照原样替换")).toBeTruthy();
    expect(container.textContent).not.toContain("本章");
    expect(container.textContent).not.toContain("整章");
  });
});

describe("面板 · 把判定说出来", () => {
  it("lists every hit with its own context when the anchor is not unique", async () => {
    const twice = "第一段有锚点在这里，收尾。\n第二段又有锚点在这里，也收尾。";
    stub([item({ base: { exists: true, chapter_id: "c1", text: twice } })]);
    render(<ChangeListPanel threadId="t1" work={work({ chapters: { c1: twice } })} />);

    expect(await screen.findByText("目标不止一处")).toBeTruthy();
    expect(screen.getAllByText("锚点在这里")).toHaveLength(2);
  });

  it("hands back the proposed wording when the target is gone", async () => {
    stub([
      item({ base: { exists: true, chapter_id: "c1", text: "从前有锚点在这里。" } }),
    ]);
    render(
      <ChangeListPanel threadId="t1" work={work({ chapters: { c1: "整段删掉了。" } })} />,
    );

    expect(await screen.findByText("目标已经找不到")).toBeTruthy();
    // 提议内容照给，作者自行安放——面板不替他指一个落点。
    expect(screen.getByText("换成这一句")).toBeTruthy();
  });

  it("says so plainly instead of guessing at a kind it does not know", async () => {
    stub([item({ kind: "plan.node.move", target: { id: "n1" }, payload: {} })]);
    render(<ChangeListPanel threadId="t1" work={work()} />);

    expect(await screen.findByText("这一条我暂时不认识")).toBeTruthy();
  });

  it("reads the items in the order the agent proposed them", async () => {
    // 后端不保证返回顺序；agent 提的顺序就是作者该读的顺序。
    stub([
      item({ id: "i2", position: 1, target: { chapter_id: "c1", anchor: "第二处" } }),
      item({ id: "i1", position: 0, target: { chapter_id: "c1", anchor: "第一处" } }),
    ]);
    render(
      <ChangeListPanel
        threadId="t1"
        work={work({ chapters: { c1: "只留第一处。" } })}
      />,
    );

    await waitFor(() => expect(screen.getAllByRole("listitem").length).toBeGreaterThan(1));
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toContain("原文已变"); // position 0，锚点还在
    expect(rows[1].textContent).toContain("目标已经找不到"); // position 1，锚点没了
  });
});
