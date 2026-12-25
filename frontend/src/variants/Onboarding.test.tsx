import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { emptyWork } from "../fixture";
import { COMPOSING } from "../ime.testkit";
import { SessionProvider, useSession, type Session } from "../session";
import type { Surface } from "../types";
import { VariantA } from "./VariantA";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 空包上作者能做的三件事：起名（AC2）、建线（AC3）、建章（AC5、AC6），外加
 * 「三个入口都在」（AC7）。
 *
 * 五条判据放在一个文件里，是因为它们问的是**同一件事的五个面**——一个刚建出来
 * 的空包，作者按下去有没有东西真的发生。拆到 `VariantA.test.tsx` 和
 * `VariantAWrite.test.tsx` 两边，读的人要跳两个文件才凑得齐这一个故事。
 * AC1（插入位一个请求都不发）留在 `VariantA.test.tsx`：那条问的是计划页那个插入
 * 位的写入边界，不是开工引导。2026-10-04 起没有线时那个插入位整个不画（作者：「没有添加
 * 故事线的时候，不要显示中间的故事线层次」），那一组改叫「空包上的故事线视图」。
 */

/** 写入排在队列里发，所以断言之前要把队列跑完。同 `session.test.tsx:380`。 */
async function settleWrites() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

/** 默认写入桩本身就是一个 `vi.fn`（`test-setup.ts`），发过什么直接从它身上读。 */
function requestsTo(path: string) {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.map(([input, init]) => ({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: init?.body === undefined ? undefined : withoutBase(JSON.parse(String(init.body))),
    }))
    /*
      认的是**路径那一段**（`/api` 后面、`?` 前面），~~`url.includes(path)`~~：空书上协作钉在整本书上（2026-10-01），开页那一拍
      读的那条还没建的对话是 `GET /api/agent/threads/work~<ULID>`，子串里正好有一个 `/work`，被当成了改书名那一笔。
    */
    .filter((sent) => {
      const pathname = new URL(sent.url, "http://localhost").pathname;
      return pathname === `/api${path}` || pathname.startsWith(`/api${path}/`);
    });
}

/**
 * 打开一个空包。
 *
 * 会话按引用取：`useSession()` 每次渲染换一个新对象，交互之后要读的是**当时**
 * 那一个，不是第一次渲染留下的快照。
 */
function openEmpty(surface: Surface) {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  render(
    <SessionProvider work={emptyWork} initialSurface={surface}>
      <Capture />
      <VariantA />
    </SessionProvider>,
  );
  return () => {
    if (seen.current === null) throw new Error("session missing");
    return seen.current;
  };
}

describe("空包开工引导", () => {
  /**
   * AC2。盯的是**发出去的那一发**：只改本地 state 的实现在屏幕上和这个一模一样，
   * 区别只在有没有一个 `PATCH /work` 出去过。
   */
  it("renames the work over the wire, not just on screen", async () => {
    const session = openEmpty("plan");

    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    fireEvent.change(screen.getByRole("textbox", { name: "作品名" }), {
      target: { value: "青绫记" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "作品名" }), {
      key: "Enter",
    });
    await settleWrites();

    expect(requestsTo("/work")).toEqual([
      { url: "/api/work", method: "PATCH", body: { title: "青绫记" } },
    ]);
    expect(session().planWork.title).toBe("青绫记");
  });

  /**
   * 点开书名、一个字不改，回车 / 点去别处 / 前后多打几个空格都不发（NOWRITE，作者 12-25）：~~照样发一笔 `PATCH /work`~~——后端那一下是改书，打「当天第一次
   * 改动前」的点、记今日起点。改了名照旧发（上一条）。
   */
  it("书名没变：回车、失焦、只多了首尾空格都不发 PATCH /work", async () => {
    const session = openEmpty("plan");
    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    fireEvent.change(screen.getByRole("textbox", { name: "作品名" }), { target: { value: "青绫记" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "作品名" }), { key: "Enter" });
    await settleWrites();
    expect(requestsTo("/work")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "作品名" }), { key: "Enter" });
    await settleWrites();
    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    fireEvent.blur(screen.getByRole("textbox", { name: "作品名" }));
    await settleWrites();
    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    fireEvent.change(screen.getByRole("textbox", { name: "作品名" }), { target: { value: "  青绫记 " } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "作品名" }), { key: "Enter" });
    await settleWrites();

    expect(requestsTo("/work")).toHaveLength(1);
    expect(session().planWork.title).toBe("青绫记");
  });

  /**
   * AC3。两半缺一不可：建出来的线要发得出去，**并且当场就是选中的那一条**。
   * 不切过去的话，作者建完一条线，屏幕上什么都没变——和没建是同一个样子。
   */
  it("creates a story line and selects it", async () => {
    const session = openEmpty("plan");

    fireEvent.change(screen.getByRole("textbox", { name: "新建故事线" }), {
      target: { value: "主线" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "新建故事线" }), {
      key: "Enter",
    });
    await settleWrites();

    const sent = requestsTo("/story-lines");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].body).toEqual({
      id: expect.any(String),
      position: 0,
      title: "主线",
      color: expect.any(String),
      // 作用描述、节点模板（C2 B 步）：左栏新建的线都是空的，照样发。
      description: "",
      fields: [],
    });
    // 建完切过去。这一句红了就说明「新建」只做了一半。
    expect(session().lineId).toBe(sent[0].body.id);
  });

  /**
   * AC9。和 `VariantA.test.tsx` 那条 AC1 是一对，必须同时在：AC1 说「没有线的
   * 时候不发」，AC9 说「建了线就得发」。只有 AC1 的时候，一个「永远不发」的守卫
   * 也照样绿——两条一起才把它钉成**守的是没有线，而不是守死了**。
   *
   * 上一条（AC3）看的是 `session.lineId`，而插入位发不发请求看的是计划页自己
   * 那份活动线。两者曾经是两份状态，`session.lineId` 指过去了、计划页没跟上，
   * 于是 AC3 绿着、插入位一个请求都不发。这条盯的就是那道缝。
   */
  it("makes the first insert slot work once a line exists", async () => {
    openEmpty("plan");

    fireEvent.change(screen.getByRole("textbox", { name: "新建故事线" }), {
      target: { value: "主线" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "新建故事线" }), {
      key: "Enter",
    });
    await settleWrites();
    const lineId = requestsTo("/story-lines")[0].body.id;

    // ~~「在第 1 个位置插入节点」那颗插入位~~：2026-10-06 故事线换成竖向大纲，空线上是「这条线还没有节点，从这里写第一个」。
    fireEvent.click(
      screen.getByRole("button", { name: /这条线还没有节点/ }),
    );
    await settleWrites();

    const sent = requestsTo("/plan-nodes");
    expect(sent).toHaveLength(1);
    // 发的是新线的 id：既不是 `""`（那是 A-乙 之前那个会换回 404 的写法），
    // 也不是 null。
    expect(sent[0].body.lineId).toBe(lineId);
  });

  /**
   * AC5。这个按钮**本来就没有 `onClick`**——一个装饰件。所以这条测试的红态是
   * 当前形态，不需要人为造：把 `onClick` 摘掉，它当场回到红。
   *
   * 「切过去」和上一条同理，而且这里更要紧：建完不切，屏幕上和那个装饰按钮
   * 分毫不差。
   */
  it("creates the first chapter and opens it", async () => {
    const session = openEmpty("write");

    // 2026-09-12 起「卷与章」右边那颗是「+ 新增卷」，不建章了；空书引导第 ③ 条自带
    // 一颗「建第一章」（作者：「一个卷都没有时，章建进「未分卷」」）。限定在引导块里取。
    fireEvent.click(
      within(screen.getByTestId("empty-onboarding")).getByRole("button", { name: "建第一章" }),
    );
    await settleWrites();

    const sent = requestsTo("/chapters");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].body).toEqual({
      id: expect.any(String),
      // 第一章没有卷可进，落在「未分卷」里（岔路 B-甲）。
      volumeId: null,
      position: 0,
      // ~~「新的一章」~~：2026-10-05 起和「＋ 添加章」一样建「未命名」（作者：「可以」）。
      title: "未命名",
    });
    expect(session().chapterId).toBe(sent[0].body.id);
  });

  /**
   * 建完那一下和「＋ 添加章」同一套（作者 2026-10-05，`volume-entry.test.tsx` 那一族问的是那一颗）：左栏新那一行当场变成章名框，
   * 聚焦、「未命名」三个字全选、旁边有 ✓；~~正文抬头进编辑态~~——不再跟着打开，两个框抢一个光标。
   */
  it("建完：左栏那一行是章名框（聚焦、全选 0 / 3、旁边有 ✓），正文抬头没进编辑态", async () => {
    const session = openEmpty("write");

    fireEvent.click(
      within(screen.getByTestId("empty-onboarding")).getByRole("button", { name: "建第一章" }),
    );
    await settleWrites();

    const id = session().chapterId;
    const row = document.querySelector<HTMLElement>(`[data-tree-row="${id}"]`);
    if (row === null) throw new Error("新那一章那一行不在树上");
    const field = within(row).getByRole<HTMLInputElement>("textbox", { name: "第1章章名" });
    expect(field).toHaveValue("未命名");
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(3);
    const confirm = within(row).getByRole("button", { name: "确认第1章章名" });
    expect(confirm).toBeEnabled();
    expect(confirm.className.split(" ")).not.toContain("invisible");
    expect(screen.queryByRole("textbox", { name: "章标题" })).toBeNull();
  });

  /**
   * AC6。建出来不等于**看得见**：新章的 `volumeId` 是 `null`，侧栏原本只按卷
   * 分组渲染，没有「未分卷」那个桶的话，这一章发得出去、存得下来，却在树上
   * 找不到——一个只有重开作品才发现的洞。
   */
  it("puts that chapter in the tree where it can be clicked", async () => {
    const session = openEmpty("write");

    fireEvent.click(
      within(screen.getByTestId("empty-onboarding")).getByRole("button", { name: "建第一章" }),
    );
    await settleWrites();
    const created = session().chapterId;
    // 建完那一行是章名框（上一条）：敲个名字回车落下，那一行变回一颗按钮。
    fireEvent.change(screen.getByRole("textbox", { name: "第1章章名" }), { target: { value: "序章" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "第1章章名" }), { key: "Enter" });

    // 先取那一行——这条判据说的就是「侧栏里找得到它」，所以桶没了要红在这里，
    // 不是红在桶的标题上。结构树里那一行是以游标开头的那个（同
    // `VariantA.test.tsx` 的取法）；正文区里也有一个名字带章名的按钮，那是
    // 「添加说明文本」，不是树上的行。游标和章名之间还夹着章编号（`chapterHeading`
    // 那一段），所以中间留出一个数字的位置——起头那个游标才是认这一行的凭据。
    const row = screen.getByRole("button", { name: /^[▼·]\s*\d*\s*序章/ });
    // 点得到，且点完落回的还是这一章。
    fireEvent.click(row);
    expect(session().chapterId).toBe(created);
    /*
     * 它落在「未分卷」那个桶里（岔路 B-甲）。
     *
     * **认树里那一个**，不是 `getByText("未分卷")`：2026-09-20 起正文抬头上也印这四个字
     * （没有卷的章印「未分卷 · 第1章」，作者要的），屏幕上因此有两处，裸取会撞上
     * 「Found multiple elements」。取的是**这一行所在的那个桶的标题**——从章那一行往上
     * 找到它所在的那一段，桶没了就当场红，正是这条判据要说的话。
     */
    const bucket = row.closest("section, div[data-tree-row]")?.parentElement ?? null;
    expect(bucket).not.toBeNull();
    expect(
      within(bucket as HTMLElement).getByText("未分卷"),
    ).toBeInTheDocument();
  });

  /**
   * AC7。断言的是**控件**，不是那句文案：一句「这个包是空的」谁都写得出来，
   * 而作者要的是三件事按得下去。
   *
   * ~~三件事在屏幕上不在一处——起名和建线摆进空态那一块，建章就是它下面那个
   * 常驻按钮（岔路 C-甲：一处实现，两处摆放，不做只在空包里存在的向导）。~~
   * 2026-09-12 起「卷与章」右边那颗成了「+ 新增卷」，建章不在那里了，所以第三件事也
   * 摆进空态块：一颗「建第一章」（建进「未分卷」）。三条于是**都**限定在空态块内取：
   * 顶栏那个起名控件是常驻的，不限定的话空态块整块删掉它照样能取到。
   */
  it("puts all three ways to start on the empty tree", () => {
    openEmpty("write");

    const block = screen.getByTestId("empty-onboarding");
    expect(
      within(block).getByRole("button", { name: "给作品起名" }),
    ).toBeInTheDocument();
    expect(
      within(block).getByRole("textbox", { name: "新建故事线" }),
    ).toBeInTheDocument();
    expect(within(block).getByRole("button", { name: "建第一章" })).toBeInTheDocument();
    // 抬头那一颗不再建章：「卷与章」右边那颗是「+ 新增卷」，第 ③ 条的字也说的是它。
    expect(block.textContent ?? "").toContain("「+ 新增卷」");
  });
});

/**
 * 输入法选字时那一下回车是在选词，不是提交（`ime.ts`）。空包上这三个框——建线、作品名、第一章章名——都是作者打中文名字的地方：
 * 不守的话，打「主线」选字一回车，线就以没选完的拼音建出来了（10-06 在「新建故事线」上发现的）。每条先按带选字标记的回车（两种
 * 说法各一遍），再按一下不带标记的，问的是「同一下不带标记会提交、带了不提交」。
 */
describe("空包开工引导 · 输入法选字时回车不提交", () => {
  it.each(COMPOSING)("新建故事线（%s）：选字时回车不建线，不带选字标记的回车建线", async (_name, composing) => {
    openEmpty("plan");
    const field = screen.getByRole("textbox", { name: "新建故事线" });
    fireEvent.change(field, { target: { value: "主线" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    await settleWrites();
    expect(requestsTo("/story-lines")).toEqual([]);
    expect(field).toHaveValue("主线");

    fireEvent.keyDown(field, { key: "Enter" });
    await settleWrites();
    expect(requestsTo("/story-lines")).toHaveLength(1);
    // ~~框里清空~~：建出第一条线以后这一格收回去（作者 11-14 批的左侧导航：「新建故事线」进了列表栏的主按钮，一条线都没有时才一直摆着）。
    expect(field).not.toBeInTheDocument();
  });

  it.each(COMPOSING)("作品名（%s）：选字时回车不落名，不带选字标记的回车落名", async (_name, composing) => {
    const session = openEmpty("plan");
    fireEvent.click(screen.getByRole("button", { name: "给作品起名" }));
    const field = screen.getByRole("textbox", { name: "作品名" });
    fireEvent.change(field, { target: { value: "青绫记" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    await settleWrites();
    expect(requestsTo("/work")).toEqual([]);
    expect(screen.getByRole("textbox", { name: "作品名" })).toHaveValue("青绫记");

    fireEvent.keyDown(field, { key: "Enter" });
    await settleWrites();
    expect(requestsTo("/work")).toEqual([{ url: "/api/work", method: "PATCH", body: { title: "青绫记" } }]);
    expect(session().planWork.title).toBe("青绫记");
  });

  it.each(COMPOSING)("第一章章名（%s）：选字时回车不落名，不带选字标记的回车落名", async (_name, composing) => {
    const session = openEmpty("write");
    fireEvent.click(within(screen.getByTestId("empty-onboarding")).getByRole("button", { name: "建第一章" }));
    await settleWrites();
    const field = screen.getByRole("textbox", { name: "第1章章名" });
    fireEvent.change(field, { target: { value: "序章" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(screen.getByRole("textbox", { name: "第1章章名" })).toHaveValue("序章");
    expect(session().planWork.chapters[0]?.title).not.toBe("序章");

    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: "第1章章名" })).toBeNull();
    expect(session().planWork.chapters[0]?.title).toBe("序章");
  });
});
