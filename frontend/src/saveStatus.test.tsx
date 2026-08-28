import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
