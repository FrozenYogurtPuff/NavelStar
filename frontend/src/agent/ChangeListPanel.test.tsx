import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WriteStatus } from "../api/writeQueue";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { ChangeApply, WorkText } from "../changeList";
import { emptyWork } from "../fixture";
import { VersionDiff } from "../variants/VersionDiff";
import { ChangeListPanel, type ChangeListPanelProps } from "./ChangeListPanel";

/**
 * 面板那一半。判定本身在 `changeList.test.ts` 里测，这里问的是**说出来的对不对**、
 * **按下去之后真的发生了什么**：措辞、着色、三条出路、以及采纳的那条不变量。
 *
 * 两处不许在这里重测：判定的分支（那是纯函数的事），以及请求发的是哪一条
 * （`api/writes.test.ts` 已经钉死了 URL 和 body 的形状）。
 */

type Sent = { url: string; method: string; body: string | null };

function stub(
  items: ChangeItemView[],
  sets?: ChangeSetView[],
  options: { historyFails?: boolean } = {},
): Sent[] {
  const sent: Sent[] = [];
  const list: ChangeSetView[] = sets ?? [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      sent.push({
        url,
        method,
        body: init?.body === undefined || init.body === null ? null : String(init.body),
      });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/history")) {
        if (options.historyFails === true) {
          return new Response(
            JSON.stringify({ error: "internal", detail: "历史库写不进去" }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        // 文案归后端：`before-apply` 那一档它自己写 label（`history.py:322`）。
        return json({
          id: "h1",
          createdAt: "2026-09-04T00:00:00Z",
          label: "应用变更前",
          packageTitle: "某本书",
          source: "before-apply",
        });
      }
      if (url.includes("/change-items/")) {
        // 真的记下来：条目的状态是**服务端的事实**，重读回来必须能看见它变了，
        // 否则「记上了没有」这件事在测试里根本无从分辨。
        const target = items.find((entry) => url.includes(entry.id));
        const patch = JSON.parse(String(init?.body ?? "{}"));
        if (target !== undefined && url.endsWith("/payload")) {
          // 后端就地改这一条（`change_set.py` 的 payload PATCH）：不新建条目、
          // 不动 `variantIndex`，只把「作者动过手」立起来。
          target.payload = patch["payload"];
          target.editedByAuthor = true;
        } else if (target !== undefined) {
          target.status = patch["status"];
        }
        return json(target);
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(entry.setId)));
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

type Harness = {
  applied: ChangeApply[];
  flushes: number;
  asked: string[];
};

/**
 * 挂一次面板。写作品的那三个口子由外面给，面板只说写什么（规格 §6.7）。
 *
 * `setSaveStatus` 就是替写入链走那几档：面板没有单笔完成 promise 可等，它读的是
 * 链的那一档，所以测试也从那一档喂。
 */
function mount(
  chapters: Record<string, string>,
  saveStatus: WriteStatus = "idle",
  options: {
    work?: Partial<WorkText>;
    timePoint?: ChangeListPanelProps["timePoint"];
  } = {},
) {
  const seen: Harness = { applied: [], flushes: 0, asked: [] };
  const panel = (status: WriteStatus) => (
    <ChangeListPanel
      threadId="t1"
      work={work({ chapters, ...options.work })}
      timePoint={options.timePoint ?? null}
      applyToWork={(apply) => seen.applied.push(apply)}
      flushWork={() => {
        seen.flushes += 1;
      }}
      saveStatus={status}
      onAskAgain={(text) => seen.asked.push(text)}
    />
  );
  const view = render(panel(saveStatus));
  return {
    ...view,
    seen,
    setSaveStatus: (status: WriteStatus) => view.rerender(panel(status)),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("面板 · 着色复用现成那一套", () => {
  /**
   * 判据 7。同一个应用里「加了什么、删了什么」只该有一种长相——另调一套颜色，
   * 作者就得在两处各学一遍，而且没有任何东西会提醒改色的人还有另一处。
   *
   * 断的是**两处一致**，不是「等于某个写死的串」：把颜色抄进测试里，就等于把
   * 三份手抄变成四份，改色的人照样可以只改一侧而全绿——他只要顺手把测试里那份
   * 也改了，两侧分叉依然没人拦。所以同一份内容在这里渲染两遍，一遍走版本对照、
   * 一遍走面板，让两边的 mark 出现在同一条断言的两侧。
   */
  const BEFORE = "开头改过甲乙丙结尾。";
  const AFTER = "开头改过丁戊己结尾。";

  /** 版本对照那一侧要有个时间点才画得出来；它没有更早的一版，比的就是 `description`。 */
  const POINT = {
    id: "p1",
    parentId: null,
    position: 0,
    kind: "point" as const,
    title: "某一刻",
    description: "",
  };

  it("和版本对照长成同一个样子——两边的「加了」「删了」类名相等", async () => {
    // 锚点与提议一个字都不重合，逐字 diff 才会把它们各归成一整串——
    // 否则 LCS 会在中间挑出共用的字，断言就成了在测 diff 的分块而不是颜色。
    stub([
      item({
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
      }),
    ]);
    mount({ c1: BEFORE });

    // 先把面板这一侧取到手：下面那次 render 会往 document 上再挂一棵树，
    // 同样的两串字就各有两个了，`screen` 从那一刻起分不清是谁的。
    const panelRemoved = await screen.findByText("甲乙丙");
    const panelAdded = screen.getByText("丁戊己");

    const diff = render(
      <VersionDiff
        currentWork={{ ...emptyWork, timeNodes: [POINT] }}
        card={{ description: BEFORE, snapshots: { p1: AFTER }, existsFrom: null, existsUntil: null }}
        viewingId="p1"
      />,
    );
    const diffRemoved = within(diff.container).getByText("甲乙丙");
    const diffAdded = within(diff.container).getByText("丁戊己");

    expect(panelRemoved.className).toBe(diffRemoved.className);
    expect(panelAdded.className).toBe(diffAdded.className);

    // 上面两条只说「两边一样」。这两条挡的是「两边一起变成空」和「加删同色」——
    // 都能让上面全绿，而屏幕上什么也看不出来。
    expect(panelAdded.className).not.toBe("");
    expect(panelRemoved.className).not.toBe(panelAdded.className);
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
    const { container } = mount({
      c1: "第一段，作者又添了半句。\n第二段有锚点在这里，收尾。",
    });

    expect(await screen.findByText("这一段可以照原样替换")).toBeTruthy();
    expect(container.textContent).not.toContain("本章");
    expect(container.textContent).not.toContain("整章");
  });
});

describe("面板 · 已变的那一档留着三条出路", () => {
  /** 同章别处被改过、锚点那一段也变了 → drifted。 */
  const drifted = () =>
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);

  it("offers all three ways out, not just apply-or-lose-it", async () => {
    // 判据 4。少掉「让 agent 按新原文重出」，作者就只剩「照旧原文硬写进去」和
    // 「白丢一条提议」两条——那正是这一档要避免的二选一。
    drifted();
    mount({ c1: "开头改过甲乙丙结尾。" });

    expect(await screen.findByText("原文已变")).toBeTruthy();
    expect(screen.getByRole("button", { name: "仍然应用" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "放弃" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "让 agent 按新原文重出" })).toBeTruthy();
  });

  it("asks again by talking, and carries the new wording along", async () => {
    // 「重出」不新增端点、不自己造条目——再要一版只能由 agent 再调一次写工具。
    // 所以这条路走完，网络上不该多出任何一次写。
    const sent = drifted();
    const { seen } = mount({ c1: "开头改过甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "让 agent 按新原文重出" }));

    expect(seen.asked).toHaveLength(1);
    // 带上现在的那一段：不给新原文，agent 多半会照旧原文再提一遍一模一样的东西。
    expect(seen.asked[0]).toContain("开头改过甲乙丙结尾。");
    expect(seen.applied).toHaveLength(0);
    expect(sent.every((one) => one.method === "GET")).toBe(true);
  });
});

describe("面板 · 清单不许撒谎", () => {
  /** 锚点那一段一个字没变 → 一致，屏幕上是「应用」。 */
  const ready = () =>
    stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);

  const patches = (sent: Sent[]) => sent.filter((one) => one.method === "PATCH");

  /** 让链走完一档、并把异步的尾巴放干净。 */
  const settle = async () => {
    await new Promise((done) => setTimeout(done, 0));
  };

  it("marks an item adopted only after the write has actually landed", async () => {
    const sent = ready();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    // 采纳先老实等历史点那一条答复回来（规格 §6.4），所以这里不是同步的。
    await waitFor(() =>
      expect(seen.applied).toEqual([
        { to: "chapter", chapterId: "c1", text: "开头丁戊己结尾。" },
      ]),
    );
    expect(seen.flushes).toBe(1);
    // 写还在半空中，这时候记 adopted 就是替它打包票。
    expect(patches(sent)).toHaveLength(0);

    setSaveStatus("saving");
    setSaveStatus("saved");

    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(patches(sent).map((one) => one.body)).toEqual(['{"status":"adopted"}']);
  });

  it("leaves the item pending when the write did not land", async () => {
    // 判据 5。`adopted ⟹ 真落盘` 这个方向必须永远成立：清单说「已采纳」而作品里
    // 没有那句话，作者就再也没有理由信这张清单了。反过来保守是可以的——顶多让他
    // 再点一次。
    const sent = ready();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("error");
    await settle();

    expect(seen.applied).toHaveLength(1); // 作品那一笔照发
    expect(patches(sent)).toHaveLength(0); // 状态一个字都没记
    expect(screen.queryByText("已采纳")).toBeNull();
    // 仍是 pending：出路还在，作者可以再点一次。
    expect(screen.getByRole("button", { name: "应用" })).toBeTruthy();
  });

  it("will not ride a healed chain when the failure was already there", async () => {
    // 判据 12。按下去那一刻链上就挂着一次没收场的失败：这一笔的结果不可知。
    // 而 `writeQueue.handleSuccess` 会在下一笔成功时把 `failed` 清掉、接着报
    // `saved`——骑着那一档记 `adopted`，等于拿别人的成功给这一笔担保。
    // 所以这是**点击那一刻**的闸，不是等出来的结果。
    const sent = ready();
    const { seen, setSaveStatus } = mount({ c1: "开头甲乙丙结尾。" }, "error");

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1)); // 作品那一笔照发
    expect(seen.flushes).toBe(1);

    // 链自愈了：别人的写入成功，`failed` 被清掉，整条链报 `saved`。
    setSaveStatus("saving");
    setSaveStatus("saved");
    await settle();

    expect(patches(sent)).toHaveLength(0);
    expect(screen.queryByText("已采纳")).toBeNull();
    expect(screen.getByRole("button", { name: "应用" })).toBeTruthy();
    // 也不许闷声不响：内容进去了、状态没记上，这件事得说给作者听
    //（`design.md §4.4` 的安全退化）。
    expect(
      screen.getByText("这一条已经写进作品了，但清单状态没记上；再点一次采纳会撞上「原文已变」。"),
    ).toBeTruthy();
  });
});

describe("面板 · 动手之前先留一个回得去的点", () => {
  /** 同一个 set 里两条都能应用的条目，锚点各在一处、互不重合。 */
  const pair = (options?: { historyFails?: boolean }) =>
    stub(
      [
        item({
          id: "i1",
          position: 0,
          target: { chapter_id: "c1", anchor: "甲乙丙" },
          payload: { text: "丁戊己" },
          base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
        }),
        item({
          id: "i2",
          position: 1,
          variantGroup: "g2",
          target: { chapter_id: "c1", anchor: "庚辛壬" },
          payload: { text: "癸子丑" },
          base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
        }),
      ],
      undefined,
      options ?? {},
    );

  const chapter = { c1: "开头甲乙丙中间庚辛壬结尾。" };
  const points = (sent: Sent[]) =>
    sent.filter((one) => one.method === "POST" && one.url.includes("/history"));

  it("saves a before-apply point first, and lets the backend name it", async () => {
    // 判据 8a。`08-25-history-versions/prd.md:17` 四个自动事件的第一条就是
    // 「应用变更集之前」，后端 `before_apply()` 从波 1 起就没人调过。
    const sent = pair();
    const { seen, setSaveStatus } = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));

    const body = JSON.parse(String(points(sent)[0].body));
    expect(body).toEqual({ source: "before-apply" });
    // 多带一个 label 就是把文案的第二个来源又造回来了（后端也会 422）。
    expect("label" in body).toBe(false);

    // 而且是**先**存点再动手：点没存下来就写进去，那扇门等于关着还说它开着。
    // （「存不下就不动手」那一半在下面第三条里，这里钉的是顺序。）
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    setSaveStatus("saving");
    setSaveStatus("saved");
    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(sent.findIndex((one) => one.url.includes("/history"))).toBeLessThan(
      sent.findIndex((one) => one.url.includes("/change-items/")),
    );
  });

  it("keeps one point per change set even across a remount", async () => {
    // 判据 8b。原文是「应用变更**集**之前」：逐条打点会让作者确认十条就多出十个
    // 几乎同时刻的点，正是 §5.2 那张表把「每次写入」判成不存的理由。
    //
    // 中间**特意重挂一次**：判据靠的必须是服务端回来的条目状态，不是组件里的一个
    // 布尔——布尔会跟着重挂回到 false，同一个 set 就又多一个点。
    const sent = pair();
    const first = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));
    first.setSaveStatus("saving");
    first.setSaveStatus("saved");
    expect(await screen.findByText("已采纳")).toBeTruthy();
    first.unmount();

    const second = mount(chapter);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(second.seen.applied).toHaveLength(1));

    expect(points(sent)).toHaveLength(1);
  });

  it("does not touch the work at all when the point could not be saved", async () => {
    // 判据 8c。历史点是为「回得去」而存在的；存不下还照样动手，就是把作者唯一
    // 想回到的那一刻抹掉。所以到此为止：不写入、不 PATCH、条目留 pending。
    const sent = pair({ historyFails: true });
    const { seen } = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "应用" }))[0]);
    await waitFor(() => expect(points(sent)).toHaveLength(1));

    expect(seen.applied).toHaveLength(0);
    expect(seen.flushes).toBe(0);
    expect(sent.filter((one) => one.method === "PATCH")).toHaveLength(0);
    expect(screen.queryByText("已采纳")).toBeNull();
    expect(screen.getAllByRole("button", { name: "应用" })).toHaveLength(2);
    // 而且要**点名是历史点**：含混成一句「保存失败」，作者会去看正文有没有变。
    expect(
      screen.getByText(
        "采纳前要先存一个「应用变更前」的历史点，这一步没成功，所以这一条没有写进作品、也没有记成已采纳。可以再点一次。",
      ),
    ).toBeTruthy();
  });

  it("still points in a set whose only settled item was superseded from another set", async () => {
    // 「已打过点」的凭据只能是**本 set 内由采纳留下的**那一份。`superseded` 不是：
    // `change_set.py` 的 `_group` 按 `{thread_id, kind, target}` 算，**不含 set_id**
    // （docstring 自己写着 cross-change-set），而变更集是按轮建的。所以「让 agent 按
    // 新原文重出」必然造出同 group、不同 set 的条目；采纳第一轮那条，会把第二轮
    // set 里的同组条目连带置成 `superseded`——那个 set 从来没有打过点。
    //
    // 这条钉的就是那个后果：作者的正文被改了，而他要回去的那一刻不存在。
    const sent = stub(
      [
        item({ id: "a", setId: "s1", variantGroup: "g1", status: "adopted" }),
        item({ id: "b", setId: "s2", variantGroup: "g1", status: "superseded" }),
        item({
          id: "c",
          setId: "s2",
          position: 1,
          variantGroup: "g2",
          target: { chapter_id: "c1", anchor: "庚辛壬" },
          payload: { text: "癸子丑" },
          base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间庚辛壬结尾。" },
        }),
      ],
      [
        { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
        { id: "s2", threadId: "t1", roundId: "r2", createdAt: "2026-09-04T00:01:00Z", status: "pending" },
      ],
    );
    const { seen } = mount(chapter);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    expect(points(sent)).toHaveLength(1);
  });

  it("still points after a discard — rejecting an item writes nothing, so nothing was pointed", async () => {
    // `rejected` 不算「已打过点」：否决一条不碰作品，也就不会有点。这一条把那个
    // 选择钉住——「简化成 `!== \"pending\"`」是下一个人非常自然会做的一次重构，
    // 做完就是：先放弃第一条、再应用第二条 → 第一次真正的写入前面没有点。
    const sent = pair();
    const { seen } = mount(chapter);

    fireEvent.click((await screen.findAllByRole("button", { name: "放弃" }))[0]);
    expect(await screen.findByText("已放弃")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(seen.applied).toHaveLength(1));
    expect(points(sent)).toHaveLength(1);
  });
});

describe("面板 · 落点和落差都得说出来", () => {
  it("says where an insert will land", async () => {
    // 判据 10。`text.insert` 没有锚，`target` 里也没有第二个位置字段——落点是本章
    // 末尾这件事，只有面板能告诉作者。不说，他看见的就是一段不知道会掉在哪儿的字。
    stub([
      item({
        kind: "text.insert",
        target: { chapter_id: "c1" },
        payload: { text: "补一段结语。" },
        base: { exists: true, chapter_id: "c1", text: "开头。" },
      }),
    ]);
    mount({ c1: "开头。" });

    expect(await screen.findByText("将追加到本章末尾")).toBeTruthy();
  });

  it("does not promise a landing spot for an insert whose chapter is gone", async () => {
    // 落点那句话只在**真能落**的两档说（`ready` / `drifted`）。`assessTextInsert`
    // 还会回 `missing` 和 `unrecognised`：章不在了，或者 `chapter_id`/`text` 根本读
    // 不出来。那两档也照说，面板就会在「目标已经找不到」底下紧接着说「将追加到本章
    // 末尾」——两句话互相打架，作者只会信其中一句，而信哪一句都不对。
    stub([
      item({
        kind: "text.insert",
        target: { chapter_id: "c9" },
        payload: { text: "补一段结语。" },
        base: { exists: false, chapter_id: "c9" },
      }),
    ]);
    mount({ c1: "开头。" });

    expect(await screen.findByText("目标已经找不到")).toBeTruthy();
    expect(screen.queryByText("将追加到本章末尾")).toBeNull();
  });

  const card = () =>
    stub([
      item({
        kind: "card.description",
        target: { kind: "concept", id: "k1" },
        payload: { description: "改后的描述。" },
        base: { exists: true, kind: "concept", id: "k1", description: "初始描述。" },
      }),
    ]);

  const NOTE =
    "这条改的是卡片的初始描述；你现在停在「第三章之后」，那一刻这张卡另有一份描述，屏幕上不会立刻变。";

  it("warns when the card reads differently at the moment the author is standing in", async () => {
    // 判据 11a。改的是**初始**那一列（`storage.py:135`），作者看的是这一刻的覆盖
    // （`card_snapshot`，`:150-156`）。采纳完屏幕上那句话一个字都不会变——不说，
    // 他会以为这一条根本没生效，然后再改一遍。
    card();
    mount(
      {},
      "idle",
      {
        work: { cardDescriptions: { "concept:k1": "初始描述。" } },
        timePoint: { name: "第三章之后", cardOverrides: { "concept:k1": "那一刻的描述。" } },
      },
    );

    expect(await screen.findByText(NOTE)).toBeTruthy();
  });

  it("keeps quiet when this moment has no override of its own", async () => {
    // 判据 11b。无条件挂着就成了一句谁都不看的常驻噪音——真正有落差的那一次也就
    // 跟着被略过了。作者停在一个时间点上，但**这张卡**在那一刻没有覆盖。
    card();
    mount(
      {},
      "idle",
      {
        work: { cardDescriptions: { "concept:k1": "初始描述。" } },
        timePoint: { name: "第三章之后", cardOverrides: { "concept:k9": "别人的覆盖。" } },
      },
    );

    expect(await screen.findByText("这一段可以照原样替换")).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe("面板 · 改一改不产生新版本", () => {
  it("edits the item in place instead of minting another variant", async () => {
    // 判据 6。同一个 `variantGroup` 里凭空多出一版，作者就得在两条几乎一样的提议
    // 之间挑；而「再要一版」只能由 agent 再调一次写工具（后端合同写死了）。
    // 所以改写只有一条出路：`PATCH …/payload` 就地改这一条。
    const sent = stub([
      item({
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
      }),
    ]);
    mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "改一改" }));
    const box = screen.getByLabelText("改写这一条提议") as HTMLTextAreaElement;
    expect(box.value).toBe("丁戊己"); // 从 agent 提的那一版接着改，不是从空白开始
    fireEvent.change(box, { target: { value: "庚辛壬" } });
    fireEvent.click(screen.getByRole("button", { name: "存下改动" }));

    expect(await screen.findByText("作者已改")).toBeTruthy();

    // 网络上只多了这一条：没有任何「再造一版」的请求。
    const wrote = sent.filter((one) => one.method !== "GET");
    expect(wrote).toHaveLength(1);
    expect(wrote[0].method).toBe("PATCH");
    expect(wrote[0].url.endsWith("/change-items/i1/payload")).toBe(true);
    expect(wrote[0].body).toBe('{"payload":{"text":"庚辛壬"}}');
    // 条目数不变。`variantIndex` 是后端的事，前端要做的是**不去要一个新版本**——
    // 本地再 append 一条，这一行立刻变成 2。
    expect(screen.getAllByRole("listitem")).toHaveLength(1);

    // 屏幕上是改后那一句，agent 原样提的那一句已经不在了。
    expect(screen.getByText("庚辛壬")).toBeTruthy();
    expect(screen.queryByText("丁戊己")).toBeNull();
  });
});

describe("面板 · 什么都没改就不要发那一条 PATCH", () => {
  /**
   * 和上面那条「真改了」用的是**同一份** fixture，只差点没点那个 textarea——
   * 两条并排读，差别就只剩「作者到底动没动手」这一件事。
   */
  function ready() {
    return item({
      base: { exists: true, chapter_id: "c1", text: "开头甲乙丙结尾。" },
      target: { chapter_id: "c1", anchor: "甲乙丙" },
      payload: { text: "丁戊己" },
    });
  }

  /**
   * 把事件循环放空一轮。
   *
   * 请求条数不需要它——`fetch` 在点击那一下是**同步**被调到的（`request` 里
   * `await fetch(...)` 那一行，先调用再挂起），所以少发一条当场就数得出来。
   * 需要它的是「作者已改」：那个记号要等一趟往返回来才冒得出来，不放空就直接断言
   * 它不在，「还没来得及出现」会伪装成「没有出现」，这条守卫也就白写了。
   */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("sends nothing when the author saves without changing a word", async () => {
    // 后端那条 UPDATE 是无条件的：收到就把「作者已改」立起来。所以一次没有内容的
    // 保存会给这一条永久挂上一个假记号——屏幕上那句话还是 agent 原样提的那一句。
    const sent = stub([ready()]);
    mount({ c1: "开头甲乙丙结尾。" });

    fireEvent.click(await screen.findByRole("button", { name: "改一改" }));
    const box = screen.getByLabelText("改写这一条提议") as HTMLTextAreaElement;
    expect(box.value).toBe("丁戊己");
    fireEvent.click(screen.getByRole("button", { name: "存下改动" }));

    // 编辑框照样关掉，也没有任何「你没有改动」之类的话：这不是错误，是无事发生。
    await waitFor(() => expect(screen.queryByLabelText("改写这一条提议")).toBeNull());
    expect(sent.filter((one) => one.method !== "GET")).toHaveLength(0);

    await settle();
    expect(screen.queryByText("作者已改")).toBeNull();
    // 那句话本来就是 agent 原样提的，还在原处。
    expect(screen.getByText("丁戊己")).toBeTruthy();
  });

  it("keeps an already-earned mark and still sends nothing on a no-op save", async () => {
    // 作者之前**真的**改过这一条。这次点开又原样存——同样不发，而那个记号说的是
    // 「这一条被作者动过手」，那是真的，不该被这次空跑顺手清掉。
    const sent = stub([{ ...ready(), editedByAuthor: true }]);
    mount({ c1: "开头甲乙丙结尾。" });

    expect(await screen.findByText("作者已改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "改一改" }));
    fireEvent.click(screen.getByRole("button", { name: "存下改动" }));

    await waitFor(() => expect(screen.queryByLabelText("改写这一条提议")).toBeNull());
    expect(sent.filter((one) => one.method !== "GET")).toHaveLength(0);

    await settle();
    expect(screen.getByText("作者已改")).toBeTruthy();
  });
});

describe("面板 · 把判定说出来", () => {
  it("lists every hit with its own context when the anchor is not unique", async () => {
    const twice = "第一段有锚点在这里，收尾。\n第二段又有锚点在这里，也收尾。";
    stub([item({ base: { exists: true, chapter_id: "c1", text: twice } })]);
    mount({ c1: twice });

    expect(await screen.findByText("目标不止一处")).toBeTruthy();
    expect(screen.getAllByText("锚点在这里")).toHaveLength(2);
  });

  it("hands back the proposed wording when the target is gone", async () => {
    stub([item({ base: { exists: true, chapter_id: "c1", text: "从前有锚点在这里。" } })]);
    mount({ c1: "整段删掉了。" });

    expect(await screen.findByText("目标已经找不到")).toBeTruthy();
    // 提议内容照给，作者自行安放——面板不替他指一个落点。
    expect(screen.getByText("换成这一句")).toBeTruthy();
  });

  it("says so plainly instead of guessing at a kind it does not know", async () => {
    stub([item({ kind: "plan.node.move", target: { id: "n1" }, payload: {} })]);
    mount({});

    expect(await screen.findByText("这一条我暂时不认识")).toBeTruthy();
  });

  it("reads the items in the order the agent proposed them", async () => {
    // 后端不保证返回顺序；agent 提的顺序就是作者该读的顺序。
    stub([
      item({ id: "i2", position: 1, target: { chapter_id: "c1", anchor: "第二处" } }),
      item({ id: "i1", position: 0, target: { chapter_id: "c1", anchor: "第一处" } }),
    ]);
    mount({ c1: "只留第一处。" });

    await waitFor(() => expect(screen.getAllByRole("listitem").length).toBeGreaterThan(1));
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toContain("原文已变"); // position 0，锚点还在
    expect(rows[1].textContent).toContain("目标已经找不到"); // position 1，锚点没了
  });
});

describe("面板 · 作者能自己叫它再读一遍", () => {
  it("re-reads on the author's own refresh — nothing else will bring a new proposal in", async () => {
    // 裁决 Q3 的第四个时机。这一格**不轮询**（定时刷新会在作者读到一半时把列表换
    // 掉），也没有谁在 agent 刚提完之后推给它（那要扩 `CollabThread.tsx`，另一个波
    // 次）。两条都没有，作者盯着这一格的时候 agent 新提出来的那一条就没有任何一条路
    // 能出现在屏幕上——除非他自己叫一声。
    const items = [
      item({
        id: "i1",
        position: 0,
        target: { chapter_id: "c1", anchor: "甲乙丙" },
        payload: { text: "丁戊己" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间癸子丑结尾。" },
      }),
    ];
    stub(items);
    mount({ c1: "开头甲乙丙中间癸子丑结尾。" });

    expect(await screen.findByText("丁戊己")).toBeTruthy();
    expect(screen.queryByText("庚辛壬")).toBeNull();

    // agent 又提了一条。屏幕上这份清单是上一次读回来的，它不会自己知道。
    items.push(
      item({
        id: "i2",
        position: 1,
        target: { chapter_id: "c1", anchor: "癸子丑" },
        payload: { text: "庚辛壬" },
        base: { exists: true, chapter_id: "c1", text: "开头甲乙丙中间癸子丑结尾。" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    expect(await screen.findByText("庚辛壬")).toBeTruthy();
  });
});
