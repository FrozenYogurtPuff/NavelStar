import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { materialKeywords, USE_WHEN_HINT } from "./contextList";
import { work } from "./fixture";
import { isUlid } from "./ids";
import { SessionProvider, useSession, type Session } from "./session";
import type { LiveTarget } from "./liveTarget";
import type { Work } from "./types";
import { VariantA } from "./variants/VariantA";
import { railButton, railLabel } from "./variants/railTestKit";
import { withoutBase } from "./test-fixtures/withoutBase";

/**
 * 资料 is the first slice that actually reaches disk (parent design 3.4 stage
 * 1). Before this, the body was a `defaultValue` with no `onChange`: the
 * author could type into it and the next reload took the lot. So these tests
 * are about two things only — the edit leaves the browser, and when it cannot,
 * the screen stops claiming it did.
 */

type Call = { url: string; method: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const accepted = (revision = 7) => json(200, { revision });

/** Every request the app made, in order. */
function stubService(respond: (call: Call) => Response = () => accepted()): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (withoutBase(JSON.parse(init.body)) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      return respond(call);
    }),
  );
  return calls;
}

/**
 * 这一页自己发出去的写请求，按方法筛。
 *
 * `/agent/` 那几趟摘掉：世界观页的右栏上现在挂着「协作」（2026-09-09 起三个页面
 * 同一份），它一挂上来就自己去探一次模型、读一次这条脉络的记录。那几趟跟「资料改
 * 了有没有出去」是两件事，留在名单里只会让这一份测试跟着协作那边的实现走——它一
 * 多发一趟，这里第一条 POST 就成了别人的。
 */
const writes = (calls: Call[], method: string) =>
  calls.filter((call) => call.method === method && !call.url.includes("/agent/"));

let observedSession: Session | null = null;

function MaterialSessionProbe() {
  observedSession = useSession();
  return null;
}

function activeSession(): Session {
  if (observedSession === null) throw new Error("资料页会话还没有挂载");
  return observedSession;
}

function openMaterials(seed: Work = work) {
  observedSession = null;
  render(
    <SessionProvider work={seed} initialSurface="world">
      <MaterialSessionProbe />
      <VariantA />
    </SessionProvider>,
  );
  // 这一格的切换从左列顶上搬到了顶栏，名字也从「资料」改成了作者定的「参考资料」。
  fireEvent.click(screen.getByRole("button", { name: "参考资料" }));
}

const body = () => screen.getByLabelText("参考资料正文") as HTMLTextAreaElement;
const title = () => screen.getByLabelText("参考资料标题") as HTMLTextAreaElement;

/**
 * 删掉列表里叫这个名字的那一份资料。
 *
 * ~~从前是右栏那一颗「删除资料」，删的是**右边正开着的那一份**~~——2026-09-20 作者让
 * 增删搬到最左那一列（「移动到已有条目上hover有删除按钮」），于是删除长在**每一行自己
 * 身上**，删的是**指着的那一行**。不传名字时删的是这一屏默认开着的那一份，好让下面那几条
 * 「删了之后发什么请求」原样问得出来；「指着的 ≠ 开着的」那件事另有一条专门问
 * （`删的是指着的那一份 —— 开着的那一份不受影响`）。
 */
const removeMaterial = (name?: string) =>
  fireEvent.click(
    screen.getByRole("button", { name: `删除 ${name ?? title().value}` }),
  );
const useWhen = () => screen.getByLabelText("何时参考") as HTMLInputElement;
const materialDocumentEditor = () =>
  screen.getByRole("textbox", { name: "参考资料正文" });

function writeMaterialDocument(text: string) {
  const editor = materialDocumentEditor();
  editor.textContent = text;
  fireEvent.input(editor);
}

async function settleWithoutAdvancingTimers() {
  for (let round = 0; round < 8; round += 1) {
    await act(async () => undefined);
  }
}

const materialLiveTarget: LiveTarget = {
  itemId: "material-live-test",
  kind: "material.update",
  place: { page: "world", worldPane: "material", materialId: "m1" },
  paint: {
    of: "fields",
    subject: "参考资料正文",
    before: {},
    after: {},
    from: null,
    to: null,
  },
  drifted: false,
};

/**
 * The 资料 list in the left-hand pane, by card name.
 *
 * 世界页上现在有两个 landmark：左边这份列表，和右边那条统一侧边栏（它有自己的
 * `aria-label`）。不加限定的 `getByRole("complementary")` 会同时撞上两个，所以这里
 * 明说要的是**左边那一份**。
 */
const listed = () =>
  /*
   * **只数列表里那些行**（`[data-world-list]`），不是左栏里所有的按钮。
   *
   * ~~从前是 `getAllByRole("button")` 扫整个左栏~~：那时候左栏里除了行就只有一颗筛选
   * 按钮，多数一颗还对得上。2026-09-20 左栏多了「＋ 新建」、每一行又多了一颗 ×，
   * 这把尺当场就不准了——删一行数目会掉 2，而不是 1。
   *
   * 行是**没有 `aria-label`** 的那些：× 的可及名字是「删除 …」，行自己的名字就是它的
   * 文字。这一条分得开，不必给行再加一个属性。
   */
  [
    ...(document
      .querySelector("[data-world-list]")
      ?.querySelectorAll("button") ?? []),
  ]
    .filter((button) => button.getAttribute("aria-label") === null)
    .map((button) => button.textContent ?? "");

function probe(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work}>
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("资料 · 文档态入口", () => {
  const expand = () =>
    screen.getByRole("button", { name: "展开参考资料正文全屏编辑" });
  const shrink = () =>
    screen.getByRole("button", { name: "退出参考资料正文全屏编辑" });

  it("只给参考资料正文提供命名 group 下的 28×28 双箭头入口", () => {
    stubService();
    openMaterials();

    const button = expand();
    const group = button.closest('[data-material-body="m1"]');
    expect(group).not.toBeNull();
    expect(group?.className).toContain("group/material-body");
    expect(button).toHaveAttribute("title", "展开参考资料正文全屏编辑");
    expect(button.className).toContain("h-7");
    expect(button.className).toContain("w-7");
    expect(button.className).toContain("opacity-0");
    expect(button.className).toContain(
      "group-hover/material-body:opacity-100",
    );
    expect(button.className).toContain(
      "group-focus-within/material-body:opacity-100",
    );
    expect(button.className).toContain("focus-visible:opacity-100");
    expect(
      Array.from(
        button
          .querySelector('[data-testid="fullscreen-expand-icon"]')
          ?.querySelectorAll("path") ?? [],
        (path) => path.getAttribute("d"),
      ),
    ).toEqual([
      "M9.5 2.5h4v4M13.5 2.5 9 7",
      "M6.5 13.5h-4v-4M2.5 13.5 7 9",
    ]);
    expect(title().closest('[data-material-body="m1"]')).toBeNull();
    expect(useWhen().closest('[data-material-body="m1"]')).toBeNull();
  });

  it("展开后中间换成共享标准文档面，TopBar、资料清单、统一侧边栏与协作格都留着", () => {
    stubService();
    openMaterials();
    const materialTitle = title().value;
    screen.getByTestId("world-list-scroll").scrollTop = 137;
    fireEvent.click(expand());

    const documentMode = screen.getByRole("region", {
      name: "参考资料正文文档",
    });
    const editor = materialDocumentEditor();
    // ~~顶栏（`banner`）还在~~：作者 11-14 批的左侧导航拆了顶栏，换页那一条是最左边的图标栏，照样还在。
    expect(screen.getByRole("navigation", { name: "页面" })).toBeInTheDocument();
    expect(documentMode).toHaveAttribute("data-document-editor-mode", "");
    expect(documentMode).toHaveTextContent("参考资料 · 正文");
    expect(documentMode).toHaveTextContent(materialTitle);
    expect(documentMode).toHaveTextContent(/正文 \d+ 字/);
    expect(documentMode.className).not.toContain("fixed");
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(editor).toHaveFocus();
    expect(shrink()).toBeVisible();
    expect(shrink()).toHaveAttribute("title", "退出参考资料正文全屏编辑");
    // 总览那一层（整页一起滚）换成了「清单自己滚 + 编辑器自己滚」。
    expect(screen.queryByTestId("world-list-scroll")).toBeNull();
    // 进单编是换了一层：左边清单从顶上开始，不带着总览的滚动距离（同一个 DOM 节点被复用
    // 时 scrollTop 会原样留下）。
    expect(screen.getByTestId("world-list-rail").scrollTop).toBe(0);
    // 作者 2026-09-23：「全屏时协作栏和两边的侧边栏都应该留着」。
    expect(listed()).toEqual(["唐代巡夜职掌摘录", "青绫与笺纸笔记"].map(
      (name) => expect.stringContaining(name),
    ));
    const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
    expect(sidebar.querySelector('[data-collab-slot="pane"]')).not.toBeNull();
    // 正文卡（右边那一格的总览版）不在：中间只有这一份文档。
    expect(screen.queryByLabelText("参考资料标题")).toBeNull();
  });

  it("单编模式里在清单点另一份资料：先落下这一份的正文，再换成那一份接着编", async () => {
    vi.useFakeTimers();
    const calls = stubService();
    openMaterials();
    fireEvent.click(expand());
    calls.length = 0;

    writeMaterialDocument("换资料之前必须落盘。");
    expect(writes(calls, "PATCH")).toEqual([]);
    // `fireEvent.click` 不挪焦点：编辑器不失焦，失焦那一次排空替不了换资料这一次。
    const row = [
      ...(document.querySelector("[data-world-list]")?.querySelectorAll("button") ?? []),
    ].find((button) => button.textContent?.includes("青绫与笺纸笔记"));
    if (row === undefined) throw new Error("清单里没有 m2");
    fireEvent.click(row);
    await settleWithoutAdvancingTimers();

    expect(writes(calls, "PATCH")).toEqual([
      {
        url: "/api/materials/m1",
        method: "PATCH",
        body: { body: "换资料之前必须落盘。" },
      },
    ]);
    const documentMode = screen.getByRole("region", { name: "参考资料正文文档" });
    expect(documentMode).toHaveTextContent("青绫与笺纸笔记");
    expect(materialDocumentEditor()).toHaveFocus();
    expect(activeSession().materialId).toBe("m2");

    fireEvent.click(shrink());
    expect(expand()).toHaveFocus();
    expect(title()).toHaveValue("青绫与笺纸笔记");
  });

  it("真实 contenteditable 只改当前 material.body，标题、何时参考和章节正文不变", async () => {
    vi.useFakeTimers();
    const calls = stubService();
    openMaterials();
    const titleBefore = title().value;
    const useWhenBefore = useWhen().value;
    const chapterTextBefore = activeSession().planWork.chapters.map(
      (chapter) => chapter.text,
    );
    fireEvent.click(expand());
    calls.length = 0;

    writeMaterialDocument("只属于这一份资料的新正文。");

    expect(
      activeSession().planWork.materials.find((item) => item.id === "m1")?.body,
    ).toBe("只属于这一份资料的新正文。");
    expect(
      activeSession().planWork.materials.find((item) => item.id === "m1")?.title,
    ).toBe(titleBefore);
    expect(
      activeSession().planWork.materials.find((item) => item.id === "m1")
        ?.useWhen,
    ).toBe(useWhenBefore);
    expect(
      activeSession().planWork.chapters.map((chapter) => chapter.text),
    ).toEqual(chapterTextBefore);
    expect(writes(calls, "PATCH")).toEqual([]);

    fireEvent.blur(materialDocumentEditor());
    await settleWithoutAdvancingTimers();
    expect(writes(calls, "PATCH")).toEqual([
      {
        url: "/api/materials/m1",
        method: "PATCH",
        body: { body: "只属于这一份资料的新正文。" },
      },
    ]);
    expect(calls.some((call) => call.url.includes("/chapters/"))).toBe(false);
  });

  it("点收起先 flush，再恢复资料清单滚动、expand 焦点与 compact 正文值", async () => {
    vi.useFakeTimers();
    const calls = stubService();
    openMaterials();
    const list = screen.getByTestId("world-list-scroll");
    list.scrollTop = 137;
    const button = expand();
    button.focus();
    fireEvent.click(button);
    calls.length = 0;

    writeMaterialDocument("从文档面带回 compact 的正文。");
    fireEvent.click(shrink());
    await settleWithoutAdvancingTimers();

    expect(writes(calls, "PATCH").map((call) => call.body)).toEqual([
      { body: "从文档面带回 compact 的正文。" },
    ]);
    expect(screen.queryByRole("region", { name: "参考资料正文文档" })).toBeNull();
    expect(screen.getByTestId("world-list-scroll")).toHaveProperty(
      "scrollTop",
      137,
    );
    expect(expand()).toHaveFocus();
    expect(body()).toHaveValue("从文档面带回 compact 的正文。");
  });

  it("Escape 先 flush 并回到参考资料正文的 expand 按钮", async () => {
    vi.useFakeTimers();
    const calls = stubService();
    openMaterials();
    fireEvent.click(expand());
    calls.length = 0;

    writeMaterialDocument("Escape 也得保存。");
    fireEvent.keyDown(document, { key: "Escape" });
    await settleWithoutAdvancingTimers();

    expect(writes(calls, "PATCH").map((call) => call.body)).toEqual([
      { body: "Escape 也得保存。" },
    ]);
    expect(expand()).toHaveFocus();
    expect(body()).toHaveValue("Escape 也得保存。");
  });

  it.each([
    ["切到设定卡", "设定卡"],
    ["离开世界观 surface", "故事计划"],
  ])("%s 时先 flush 文档正文", async (_label, destination) => {
    vi.useFakeTimers();
    const calls = stubService();
    openMaterials();
    fireEvent.click(expand());
    calls.length = 0;

    writeMaterialDocument(`去${destination}之前保存。`);
    // 换页 / 换格走图标栏那一项（作者 11-14 批的左侧导航；「故事计划」→ 那一页缺省那一格）。
    fireEvent.click(railButton(railLabel(destination)));
    await settleWithoutAdvancingTimers();

    expect(writes(calls, "PATCH").map((call) => call.body)).toEqual([
      { body: `去${destination}之前保存。` },
    ]);
    expect(screen.queryByRole("region", { name: "参考资料正文文档" })).toBeNull();
  });

  it("目标资料消失时先落下待写正文，再安全退出文档态", async () => {
    vi.useFakeTimers();
    const calls = stubService();
    openMaterials();
    fireEvent.click(expand());
    calls.length = 0;

    writeMaterialDocument("删除目标前最后一笔正文。");
    act(() => activeSession().deleteMaterial("m1"));
    await settleWithoutAdvancingTimers();

    const touching = calls.filter((call) => call.url.includes("/materials/m1"));
    expect(touching.map((call) => call.method)).toEqual(["PATCH", "DELETE"]);
    expect(touching[0]?.body).toEqual({ body: "删除目标前最后一笔正文。" });
    expect(screen.queryByRole("region", { name: "参考资料正文文档" })).toBeNull();
  });

  it("liveLocked 时文档正文只读，输入事件也不能改资料或发写请求", async () => {
    const calls = stubService();
    openMaterials();
    fireEvent.click(expand());
    const before = activeSession().planWork.materials.find(
      (item) => item.id === "m1",
    )?.body;
    act(() => activeSession().toggleChangePreview(materialLiveTarget));
    calls.length = 0;

    const editor = materialDocumentEditor();
    expect(editor).toHaveAttribute("contenteditable", "false");
    expect(editor).toHaveAttribute("aria-readonly", "true");
    writeMaterialDocument("锁住时不该写进去。");
    fireEvent.blur(editor);
    await settleWithoutAdvancingTimers();

    expect(
      activeSession().planWork.materials.find((item) => item.id === "m1")?.body,
    ).toBe(before);
    expect(writes(calls, "PATCH")).toEqual([]);
  });
});

describe("资料 · editing reaches the package", () => {
  it("holds the body the author typed instead of dropping it on the floor", async () => {
    const calls = stubService();
    openMaterials();
    fireEvent.change(body(), { target: { value: "改过的摘录" } });
    fireEvent.blur(body());

    // Controlled: the value survives the render the change caused.
    expect(body()).toHaveValue("改过的摘录");
    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(1));
    const [patch] = writes(calls, "PATCH");
    expect(patch.url).toBe("/api/materials/m1");
    expect(patch.body).toEqual({ body: "改过的摘录" });
  });

  it("writes the title and 何时参考 too, each on its own field", async () => {
    const calls = stubService();
    openMaterials();
    fireEvent.change(title(), { target: { value: "唐代夜禁" } });
    fireEvent.blur(title());
    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(1));
    expect(writes(calls, "PATCH")[0].body).toEqual({ title: "唐代夜禁" });

    fireEvent.change(useWhen(), { target: { value: "写夜里的规矩" } });
    fireEvent.blur(useWhen());
    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(2));
    expect(writes(calls, "PATCH")[1].body).toEqual({ useWhen: "写夜里的规矩" });
  });

  it("sends one write for a burst of typing, not one per keystroke", async () => {
    const calls = stubService();
    openMaterials();
    for (const value of ["一", "一二", "一二三"]) {
      fireEvent.change(body(), { target: { value } });
    }
    fireEvent.blur(body());
    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(1));
    // The last value wins; the two before it never became requests of their own.
    expect(writes(calls, "PATCH")[0].body).toEqual({ body: "一二三" });
  });

  it("commits a pause even when the field is never left", async () => {
    const calls = stubService();
    openMaterials();
    fireEvent.change(body(), { target: { value: "没有失焦也要存" } });
    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(1));
    expect(writes(calls, "PATCH")[0].body).toEqual({ body: "没有失焦也要存" });
  });

  it("creates a card with an id the server will accept, and lands on it", async () => {
    const calls = stubService();
    openMaterials();
    const before = work.materials.length;
    fireEvent.click(screen.getByRole("button", { name: /新建参考资料/ }));

    expect(title()).toHaveValue("新参考资料");
    await waitFor(() => expect(writes(calls, "POST")).toHaveLength(1));
    const [post] = writes(calls, "POST");
    expect(post.url).toBe("/api/materials");
    expect(isUlid(String(post.body?.id))).toBe(true);
    // Only what this endpoint writes: the models are `extra="forbid"`.
    expect(Object.keys(post.body ?? {}).sort()).toEqual([
      "body",
      "id",
      "position",
      "title",
      "useWhen",
    ]);
    expect(post.body?.position).toBe(before);
  });

  it("deletes the open card and moves to what is left", async () => {
    const calls = stubService();
    vi.stubGlobal("confirm", vi.fn(() => true));
    openMaterials();
    const removed = title().value;
    removeMaterial();

    await waitFor(() => expect(writes(calls, "DELETE")).toHaveLength(1));
    expect(writes(calls, "DELETE")[0].url).toBe("/api/materials/m1?tombstone=1");
    expect(listed().join()).not.toContain(removed);
    expect(title().value).not.toBe(removed);
  });

  it("改了正文马上删：先发出那一笔改动，再发删除", async () => {
    /*
      判据是**出到线上的顺序**，不是「两笔都发了」。

      正文那一笔压在 300 毫秒的合并器里。删除要是先到，那一笔改动回来就是 404——顺序不对，
      不是内容不对（规格 2.4）。`deleteMaterial` 开头那句 `queue.flush()` 管的就是这件事。

      **这道 flush 此前一条测试都没守**：2026-09-17 在游离树副本里把它整句拿掉，全仓 106 个
      文件 2859 条一条都没红。上面那条「deletes the open card」也不会红——它根本没有压着的
      编辑，删除是这一页唯一发出去的写。所以补这一条。

      **故意不碰失焦**：`onBlur` 自己会 flush，先失焦再删就成了「手动提交过再删」，删除路径
      上那道 flush 反而没人守——而那正是要守的东西。
    */
    const calls = stubService();
    vi.stubGlobal("confirm", vi.fn(() => true));
    openMaterials();

    /** 冲着**这一份资料**去的那些写请求，按发出顺序。 */
    const touching = () =>
      calls.filter(
        (call) => call.method !== "GET" && call.url.includes("/materials/m1"),
      );

    fireEvent.change(body(), { target: { value: "改到一半就删。" } });
    // 这一刻那一笔还在合并器里躺着。不先钉这一句，下面的顺序断言在「编辑本来就立刻发出去」
    // 的实现上也会绿——那样它就不是在守这道 flush 了。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(touching()).toEqual([]);

    removeMaterial();
    await waitFor(() => expect(touching()).toHaveLength(2));

    expect(touching().map((call) => call.method)).toEqual(["PATCH", "DELETE"]);
    expect(touching()[0].body).toEqual({ body: "改到一半就删。" });
  });

  it("asks before deleting, and does nothing at all when the answer is no", async () => {
    const calls = stubService();
    vi.stubGlobal("confirm", vi.fn(() => false));
    openMaterials();
    const kept = title().value;
    removeMaterial();

    expect(title().value).toBe(kept);

    /*
     * 删是**异步**出去的（上一条要 `waitFor` 才等得到那次 DELETE），所以问「有没有
     * 出去」之前得先让写入链走一拍。原来那一句 `expect(calls).toHaveLength(0)` 紧贴
     * 着点击写，其实从来没问到网络这一头——它绿是因为世界观页当时一个字也不往外发。
     */
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    /*
     * 这一页的侧边栏上现在挂着「协作」和「正在参考」（2026-09-09 起三个页面同一份；
     * 上一版这里挂的是「变更清单」，那一格整个撤了）。「协作」一挂上来就自己往
     * `/api/agent/*` 发几趟——读记录是 GET，探模型是 POST，两样都跟这一条问的事
     * 没有关系。所以判据收窄到「拒绝之后**这一页自己**一个写请求都没出去，也没有
     * 人碰过 `/materials`」。真删了的话那是 `DELETE /api/materials/m1`，两句都会红。
     */
    expect(
      calls.filter((call) => call.method !== "GET" && !call.url.includes("/agent/")),
    ).toHaveLength(0);
    expect(calls.filter((call) => call.url.includes("/materials"))).toHaveLength(0);
  });
});

describe("资料 · when the write does not land", () => {
  // EXP-BATCH2 单 4 · M2（作者 11-03 定 D-3）：资料正文是作者打的字，存不上留在屏幕上、等重试（~~puts the text back and says so~~）。
  // 存不上用的是一次被拒（422）：~~404「no such material」~~——EXP-BATCH7 单 25 · R5 起，打字那一笔回「找不到」是另一件事（那张资料不在书里了：扔掉、
  // 字摆出来，`session.landRemote.test.tsx` 的 R5 那一组），不再是「字留着等重发」。
  it("keeps the typed text on screen and says it is not saved, instead of letting it look saved", async () => {
    const calls = stubService((call) =>
      call.method === "PATCH"
        ? json(422, { error: "invalid_request", detail: "body too long" })
        : accepted(),
    );
    openMaterials();
    const original = body().value;
    fireEvent.change(body(), { target: { value: "存不下去的改动" } });
    fireEvent.blur(body());

    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("服务拒绝了这次写入。"));
    expect(screen.getByRole("alert").textContent).not.toContain("body too long");
    expect(body()).toHaveValue("存不下去的改动");
    expect(body()).not.toHaveValue(original);
    expect(screen.getByRole("alert").textContent).toContain("你写的字还在");
    expect(screen.getByRole("alert").textContent).not.toContain("已经还原");
  });

  it("takes a new card back off the list when the package refused it", async () => {
    const calls = stubService((call) =>
      call.method === "POST"
        ? json(409, { error: "duplicate_id", detail: "id already exists" })
        : accepted(),
    );
    openMaterials();
    const before = listed().length;
    fireEvent.click(screen.getByRole("button", { name: /新建参考资料/ }));
    expect(listed()).toHaveLength(before + 1);

    await waitFor(() => expect(writes(calls, "POST")).toHaveLength(1));
    await waitFor(() => expect(listed()).toHaveLength(before));
    expect(screen.getByRole("alert").textContent).toContain("这是程序的 bug");
    expect(screen.getByRole("alert").textContent).not.toContain("id already exists");
  });

  it("brings a deleted card back when the delete did not happen", async () => {
    const calls = stubService((call) =>
      call.method === "DELETE"
        ? json(500, { error: "package_error", detail: "磁盘满了" })
        : accepted(),
    );
    vi.stubGlobal("confirm", vi.fn(() => true));
    openMaterials();
    const before = listed();
    removeMaterial();
    expect(listed()).toHaveLength(before.length - 1);

    await waitFor(() => expect(writes(calls, "DELETE")).toHaveLength(1));
    await waitFor(() => expect(listed()).toEqual(before));
  });

  it("names an absent service rather than repeating a network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    openMaterials();
    fireEvent.change(body(), { target: { value: "服务没开" } });
    fireEvent.blur(body());

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("无法连接本机服务"),
    );
    expect(screen.getByRole("alert").textContent).not.toContain("Failed to fetch");
  });

  it("says the same thing when the dev proxy answers for the absent service", async () => {
    // Nothing listening upstream reaches the app as a 503 from the proxy, not
    // as a thrown fetch. Same situation, so it must read the same way — an
    // ECONNREFUSED is not something to put in front of an author.
    stubService(() =>
      json(503, {
        error: "backend_unreachable",
        detail: "connect ECONNREFUSED 127.0.0.1:8000",
      }),
    );
    openMaterials();
    fireEvent.change(body(), { target: { value: "代理答的 503" } });
    fireEvent.blur(body());

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("无法连接本机服务"),
    );
    expect(screen.getByRole("alert").textContent).not.toContain("ECONNREFUSED");
  });

  // 不当成存上了：横条挂着；字留在屏幕上等重试（D-3，~~放回去~~）。
  it("refuses a 200 that carries no revision — the write may not have landed", async () => {
    stubService(() => json(200, { ok: true }));
    openMaterials();
    const original = body().value;
    fireEvent.change(body(), { target: { value: "服务答了但没说 revision" } });
    fireEvent.blur(body());

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(body()).toHaveValue("服务答了但没说 revision");
    expect(body()).not.toHaveValue(original);
  });

  it("lets the author put the notice away", async () => {
    stubService(() => json(500, { error: "package_error", detail: "磁盘满了" }));
    openMaterials();
    fireEvent.change(body(), { target: { value: "存不下去" } });
    fireEvent.blur(body());
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    // Nothing else changes when this is clicked, so the notice is the only
    // thing that can make the session hand out a new value.
    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
  });

  it("drops the notice again once a write lands", async () => {
    let refuse = true;
    stubService(() =>
      refuse ? json(500, { error: "package_error", detail: "先失败" }) : accepted(),
    );
    openMaterials();
    fireEvent.change(body(), { target: { value: "第一次" } });
    fireEvent.blur(body());
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    refuse = false;
    fireEvent.change(body(), { target: { value: "第二次" } });
    fireEvent.blur(body());
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
  });
});

describe("资料 · a package with none", () => {
  const empty: Work = { ...work, materials: [] };

  it("says the pane is empty instead of crashing on a card that is not there", () => {
    stubService();
    openMaterials(empty);
    expect(screen.getByText("还没有参考资料")).toBeInTheDocument();
    // Nothing is open, so there is nothing to delete.
    expect(screen.queryByRole("button", { name: "删除资料" })).toBeNull();
  });

  it("takes the first card from there", async () => {
    const calls = stubService();
    openMaterials(empty);
    fireEvent.click(screen.getByRole("button", { name: /新建参考资料/ }));
    expect(title()).toHaveValue("新参考资料");
    await waitFor(() => expect(writes(calls, "POST")).toHaveLength(1));
    expect(writes(calls, "POST")[0].body?.position).toBe(0);
  });
});

describe("资料 · what the rest of the app relies on", () => {
  it("hands back the new id in the same tick, like every other insert", () => {
    stubService();
    const session = probe();
    let id = "";
    // Synchronously, before React has painted: `ensureChildAndDrill` and
    // friends are why ids are minted here rather than asked for (`ids.ts`).
    act(() => {
      id = session().insertMaterial();
    });
    expect(isUlid(id)).toBe(true);
    expect(session().planWork.materials.at(-1)?.id).toBe(id);
  });

  it("renumbers the survivors so the next insert does not reuse a position", async () => {
    const calls = stubService();
    const session = probe();
    const [first] = session().planWork.materials;
    act(() => session().deleteMaterial(first.id));
    await waitFor(() => expect(writes(calls, "DELETE")).toHaveLength(1));

    expect(session().planWork.materials.map((item) => item.position)).toEqual(
      session().planWork.materials.map((_, index) => index),
    );
    act(() => {
      session().insertMaterial();
    });
    await waitFor(() => expect(writes(calls, "POST")).toHaveLength(1));
    expect(writes(calls, "POST")[0].body?.position).toBe(
      work.materials.length - 1,
    );
  });

  it("moves the work's revision forward as the service reports it", async () => {
    const calls = stubService(() => accepted(41));
    const session = probe();
    expect(session().planWork.revision).toBe(work.revision);
    act(() => {
      session().insertMaterial();
    });
    await waitFor(() => expect(writes(calls, "POST")).toHaveLength(1));
    await waitFor(() => expect(session().planWork.revision).toBe(41));
  });
});

describe("资料 · 「何时参考」怎么写", () => {
  /*
    作者 10-21 转来的使用意见第 9 条：AI 工具规矩里写着「`use_when` 写关键词、顿号分开」，作者在界面上看不到。挑资料的是上下文清单
    （`contextList.ts` 的 `materialScore`）：「何时参考」按顿号（还有逗号、斜杠、空格）切成几个词，每个词在正文里出现一次算一次。
  */
  it("输入框底下一句怎么写（读屏也念：框挂着它），说的就是挑资料那一层的切法；占位字不再叫人写一整句", () => {
    openMaterials();
    const hint = document.getElementById(useWhen().getAttribute("aria-describedby") ?? "");
    expect(hint).toHaveTextContent("用顿号隔开几个关键词，比如：弹幕、直播、舆论。写成一整句匹配不上。");
    expect(hint?.textContent).toBe(USE_WHEN_HINT);
    // 照着那一句的例子写，切出来就是那三个词；写成一整句，切不开（得在正文里一字不差出现才算）。
    const example = /比如：(.+?)。/.exec(USE_WHEN_HINT)?.[1] ?? "";
    expect(materialKeywords(example)).toEqual(["弹幕", "直播", "舆论"]);
    expect(materialKeywords("写到直播间里弹幕刷屏的时候翻出来")).toEqual(["写到直播间里弹幕刷屏的时候翻出来"]);
    expect(useWhen()).toHaveAttribute("placeholder", "几个关键词，用顿号隔开");
  });
});

/*
  MDFIELDS（作者 11-22）：参考资料正文认出是 Markdown 就画出来，点「编辑」换回输入框改原文，离开再画回去；存的永远是原文。
  资料是模型写的那一类：GFM 表格、格子里换行写字面的 `<br>`（照转述造的，不是书里那一条）。
*/
describe("资料 · 正文认出是 Markdown（MDFIELDS）", () => {
  const MD_BODY = ["## 青绫纸的来历", "", "| 时期 | 用途 |", "|---|---|", "| 前朝 | 宫中誊录<br>只供内府 |", "| 本朝 | 北衙档案 |"].join("\n");
  const seeded = (): Work => ({ ...work, materials: work.materials.map((one) => (one.id === "m1" ? { ...one, body: MD_BODY } : one)) });
  const shown = () => screen.getByRole("document", { name: "参考资料正文" });

  it("平时按 Markdown 画（标题、表格、格子里的换行），没有输入框；认不出的那一份照旧是输入框", () => {
    stubService();
    openMaterials(seeded());
    expect(shown().querySelector("h4")?.textContent).toBe("青绫纸的来历");
    expect(shown().querySelector("table td br")).not.toBeNull();
    expect(screen.queryByRole("textbox", { name: "参考资料正文" })).toBeNull();
    // 另一份是普通的字：照旧是输入框。
    const row = [...(document.querySelector("[data-world-list]")?.querySelectorAll("button") ?? [])].find((button) =>
      button.textContent?.includes("青绫与笺纸笔记"),
    );
    if (row === undefined) throw new Error("清单里没有 m2");
    fireEvent.click(row);
    expect(body()).toHaveValue(work.materials[1].body);
  });

  it("点「编辑」是原文；改一格、离开：写下去的是整段原文（记号、`<br>` 都在），再画回去", async () => {
    const calls = stubService();
    openMaterials(seeded());
    fireEvent.click(screen.getByRole("button", { name: "编辑参考资料正文" }));
    expect(body()).toHaveValue(MD_BODY);
    expect(body()).toHaveFocus();
    const next = MD_BODY.replace("北衙档案", "北衙文书");
    fireEvent.change(body(), { target: { value: next } });
    fireEvent.blur(body());
    await waitFor(() => expect(writes(calls, "PATCH")).toHaveLength(1));
    expect(writes(calls, "PATCH")[0].body).toEqual({ body: next });
    expect(activeSession().planWork.materials.find((one) => one.id === "m1")?.body).toBe(next);
    expect(screen.queryByRole("textbox", { name: "参考资料正文" })).toBeNull();
    expect(shown().querySelector("table")?.textContent).toContain("北衙文书");
  });
});
