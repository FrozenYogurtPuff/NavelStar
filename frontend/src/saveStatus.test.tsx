import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";
import { VariantA } from "./variants/VariantA";

/**
 * 顶栏那颗点。**三档，一档都不多**：保存中 / 已保存 / 未保存。
 *
 * 这个文件不测链的状态机——那是 `api/writeQueue.test.ts` 的活，而且那里不需要
 * DOM。这里问的只有一件事：**屏幕上那颗点说的是不是链算出来的那一档**。它在这
 * 一波之前是写死的 `bg-emerald-500 已保存`，一颗永远说「都好」的绿点，比没有还
 * 糟：作者据它相信自己的字已经进了包里。
 *
 * 所以每一条都得能证伪。把 `SaveDot` 改回写死的「已保存」，下面「保存中」与
 * 「未保存」那几条必须当场红——只断言「三档渲染得出来」是不够的，那种断言在写死
 * 的实现上照样绿。
 */

const dot = () => screen.getByTestId("save-status").textContent ?? "";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 一次卡住不回的写入，好让「保存中」是可观察的，而不是一闪而过。 */
function heldService() {
  let release: (response: Response) => void = () => {};
  const answered = new Promise<Response>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answered),
  );
  return { release };
}

/** 一次失败的写入，谁发的都一样。 */
function refusingService() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json(500, { error: "package_error", detail: "磁盘满了" }),
    ),
  );
}

/**
 * jsdom 没有实现 `scrollIntoView`，所以这里自己装一个——顺便把它是**在哪个元素
 * 上**被调用的记下来。只断言「被调用过」是不够的：滚到一个别的东西上，那种断言
 * 照样绿。
 */
function recordScrolls(): Element[] {
  const scrolled: Element[] = [];
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: function (this: Element) {
      scrolled.push(this);
    },
    writable: true,
    configurable: true,
  });
  return scrolled;
}

afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function mount(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

describe("顶栏那颗点 · 三档", () => {
  it("says 已保存 before anything has been written", () => {
    mount();
    // 刚载入的包，屏幕上每一个字都是从包里读出来的。说它「未保存」是撒谎。
    expect(dot()).toContain("已保存");
  });

  it("says 保存中 while the write is still out, and 已保存 once it lands", async () => {
    const { release } = heldService();
    const session = mount();

    act(() => {
      session().insertMaterial();
    });
    // 请求还没回来。这一档必须在这段时间里看得见——否则作者点了「新建」之后，
    // 屏幕上那颗绿点正在替一次还没落库的写入打包票。
    await waitFor(() => expect(dot()).toContain("保存中"));

    await act(async () => {
      release(json(200, { revision: 8 }));
      await Promise.resolve();
    });
    await waitFor(() => expect(dot()).toContain("已保存"));
  });

  it("says 未保存 when the write did not land, and keeps saying it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(500, { error: "package_error", detail: "磁盘满了" }),
      ),
    );
    const session = mount();

    act(() => {
      session().insertMaterial();
    });
    await waitFor(() => expect(dot()).toContain("未保存"));

    // 失败之后链上再没有别的写入了，但那一档不会自己好起来：它说的是「屏幕上
    // 的东西和磁盘上的不一样」，而这件事还没有解决。
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(dot()).toContain("未保存");
  });

  /**
   * **没有「冲突」这一档**（规格 4.2、父设计 3.2，用户 2026-08-23 已定）。
   *
   * 409 在这个项目里只有一个意思：新建时 id 撞了，那是唯一性校验，不是两个人同
   * 时改了同一样东西。多造一档出来，等于让顶栏说一件应用无从知道的事。
   */
  it("reads a 409 as 未保存 rather than inventing a 冲突 band", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(409, { error: "duplicate_id", detail: "id already exists" }),
      ),
    );
    const session = mount();

    act(() => {
      session().insertMaterial();
    });
    await waitFor(() => expect(dot()).toContain("未保存"));
    expect(dot()).not.toContain("冲突");
  });
});

/**
 * `design.md:164`：`saving` 是「链上有未完成的写入，**或防抖里有待发的补丁**」。
 *
 * 后半句才是难的那一半。作者敲完一句话、手停下来，那 300 毫秒里请求一个都还没
 * 发出去——链上空空如也，可屏幕上那句话磁盘上没有。顶栏在这段窗口里说「已保存」
 * 就是**在它最该说实话的时候说了假话**，而这正是接它上去要消灭的那件事。
 *
 * 所以这一节驱的不是「saving 这一档渲染得出来」（上面那条已经驱过了），是
 * **防抖窗口内顶栏说什么**。
 */
describe("顶栏那颗点 · 防抖窗口里也得说实话", () => {
  it("says 保存中 the moment the keystroke lands, before any request goes out", async () => {
    const fetchMock = vi.fn(async () => json(200, { revision: 9 }));
    vi.stubGlobal("fetch", fetchMock);
    const session = mount();
    const [first] = session().planWork.materials;

    act(() => {
      session().updateMaterial(first.id, { body: "刚敲进去的一句" });
    });

    // 300 毫秒还没到：这一笔还躺在合并器里，一个请求都没发出去。
    //
    // **微任务要先排干净再问这句话。** `send` 走的是 promise 链，同步断言会在
    // 请求真的发出去之前就跑完——那样的话，防抖被整个拆掉这条也照样绿，而它名字
    // 里那半句 "before any request goes out" 正是它该管的事（评审记录在案）。
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    // 但屏幕上这句话，磁盘上没有。
    expect(dot()).toContain("保存中");

    // 收尾：把它发出去，别把一个定时器留给下一条测试。
    await act(async () => {
      session().flushMaterialWrites();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    await waitFor(() => expect(dot()).toContain("已保存"));
  });

  it("does not let an unrelated write's success speak for the edit still waiting", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(200, { revision: 9 })),
    );
    const session = mount();
    const [first] = session().planWork.materials;

    act(() => {
      session().updateMaterial(first.id, { body: "还等在防抖里" });
    });
    // 另一笔立刻发出去的写入落库了——它不是刚才那一笔，它替不了刚才那一笔说话。
    await act(async () => {
      session().insertConcept();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(dot()).toContain("保存中");

    await act(async () => {
      session().flushMaterialWrites();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    await waitFor(() => expect(dot()).toContain("已保存"));
  });
});

/**
 * `design.md:170`：现有的资料专用横条**扩成四片共用**；`design.md:166`：红点
 * 「未保存（可点）」，点它滚到横条。
 *
 * 顶栏只放得下一个词。作者读到「未保存」之后的下一个问题一定是「什么没保存、
 * 我的东西还在不在」，而那句话在横条上——横条要是只挂在资料页，作者在设定页把
 * 卡片改坏了，就只剩一个红点和无处可去。
 */
describe("失败横条 · 四片共用的那一条", () => {
  it("shows the whole sentence on the page the author is actually on", async () => {
    refusingService();
    const session = mount();
    // 世界观 · 设定页，不是资料页。
    act(() => {
      session().setSurface("world");
      session().setWorldPane("setting");
    });

    act(() => {
      session().insertConcept();
    });

    const alert = await screen.findByRole("alert");
    // 「哪一样 · 什么状态 · 为什么」三件都在。
    expect(alert.textContent).toContain("设定卡");
    expect(alert.textContent).toContain("已经还原");
    expect(alert.textContent).toContain("磁盘满了");
  });

  it("takes the author from the red dot to that sentence", async () => {
    const scrolled = recordScrolls();
    refusingService();
    const session = mount();

    act(() => {
      session().insertConcept();
    });
    await waitFor(() => expect(dot()).toContain("未保存"));

    fireEvent.click(screen.getByTestId("save-status"));

    // 滚到的必须是横条本身，不是「滚了一下」而已。
    expect(scrolled).toEqual([screen.getByRole("alert")]);
  });

  it("offers nothing to click when there is nowhere to go", () => {
    mount();
    expect(dot()).toContain("已保存");
    expect(screen.getByTestId("save-status").tagName).toBe("SPAN");
  });

  /**
   * 「未保存」这一档要等下一次写入成功才会离开，而横条按一下「知道了」就没了。
   * 中间那段时间**两句话只剩一句还是真的**：「未保存」仍然属实，「去看是哪一笔
   * 没存住」已经无处可去——点下去只会静默地什么都不发生，读屏用户听到的却是
   * 「……按钮」。
   *
   * 这一条同时钉住反方向：让「知道了」顺手把那一档也收掉的话，顶栏会对着一次没
   * 恢复的失败说「已保存」，`未保存` 那句断言当场红。
   */
  it("stops offering the trip once the author has put the sentence away", async () => {
    refusingService();
    const session = mount();

    act(() => {
      session().insertConcept();
    });
    await waitFor(() =>
      expect(screen.getByTestId("save-status").tagName).toBe("BUTTON"),
    );

    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    // 那件事还没解决，所以这一档不许改口。
    expect(dot()).toContain("未保存");
    // 但那句话已经不在屏幕上了，顶栏就不该再承诺带谁去看它。
    expect(screen.getByTestId("save-status").tagName).toBe("SPAN");
  });
});
