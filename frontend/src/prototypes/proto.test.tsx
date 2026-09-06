import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Surface } from "../types";
import { VariantA } from "../variants/VariantA";
import { PROTOS, ProtoProvider, ProtoSwitch } from "./proto";

/**
 * 三个侧边栏原型的存在性守卫。
 *
 * 这几个原型不是功能，是**摆给作者挑的三份提案**——所以这里守的不是「它们做得
 * 对不对」，而是「它们还在不在、还分不分得开」。合并、重构、顺手清理，都能在
 * 谁都不注意的时候把其中一份摘掉：三个 `aside` 少一个，屏幕上少的是一整个候选
 * 方案，而剩下两个照样绿。
 *
 * 判据说的是「把 `PROTOS` 里任意一个原型删掉，必须有一条测试红」。所以下面第一条
 * 把那份名单**写死**再和切换器上真列出来的比——从 `PROTOS` 里读一份期望值再拿去
 * 比它自己，删掉一条时两边一起变，那种断言永远绿。
 *
 * 剩下几条各盯一个形态，而且盯的是**它们彼此不同的那件事**：只断言「渲染出一个
 * 统一侧边栏」的话，三个壳退化成同一个也照样绿，而那时候作者就没得挑了。
 */

/**
 * `?proto=` 是原型的唯一入口（`readInitial`：URL 赢过 localStorage），所以每条
 * 测试自己把地址栏摆成要测的那一个。
 */
function open(search: string, surface: Surface = "write") {
  window.history.replaceState(null, "", search);
  render(
    <ProtoProvider>
      <SessionProvider work={work} initialSurface={surface}>
        <VariantA />
      </SessionProvider>
    </ProtoProvider>,
  );
}

function sidebar() {
  return screen.getByLabelText("统一侧边栏");
}

beforeEach(() => {
  // 上一条测试点过切换器的话，选择会留在 localStorage 里。地址栏没写
  // `?proto=` 的那一条正是要看默认值，被上一条的残留顶掉就白测了。
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("侧边栏原型 · 三个都还在", () => {
  it("切换器把「现状」加三个原型逐个摆出来", () => {
    render(
      <ProtoProvider>
        <ProtoSwitch />
      </ProtoProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "切换侧边栏原型" }));

    // 名单写死在这里。`PROTOS` 少一条、多一条、换个次序，这一句都会红——这就是
    // 判据四要的那条会红的断言。
    const items = screen
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-label") === null);
    expect(items.map((button) => button.querySelector("span")?.textContent)).toEqual([
      "现状",
      "一 · 折叠段落",
      "二 · 连续脉络",
      "三 · 轨道抽屉",
    ]);
    // 每一条都得有那句说明，否则作者只看得到三个编号，挑不出所以然。
    items.forEach((button, index) => {
      expect(button.textContent).toContain(PROTOS[index].blurb);
    });
  });

  it("切换器就挂在 App 上，不是只导出了一个组件", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? "GET").toUpperCase() !== "GET")
          throw new Error("这条只读作品");
        return new Response(JSON.stringify(work), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    render(<App />);
    // 作品是异步读进来的，读完之前 `SessionProvider` 渲染的是「正在打开作品…」。
    expect(
      await screen.findByRole("button", { name: "切换侧边栏原型" }),
    ).toBeInTheDocument();
  });

  it("不带 ?proto= 时是改动前的样子：页边协作那三格 tab，没有统一侧边栏", () => {
    open("/");
    expect(screen.queryByLabelText("统一侧边栏")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^正在参考/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "协作脉络" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "变更清单" })).toBeInTheDocument();
  });

  it.each(["a", "b", "c"])(
    "?proto=%s 在创作页换上统一侧边栏，两段内容都在",
    (id) => {
      open(`/?proto=${id}`);
      const aside = sidebar();
      // 三个原型共用同一份内容，只在「怎么摆」上分叉。轨道抽屉里同一个段名会
      // 出现两次（轨道上一次、摊开的那段抬头一次），所以数的是有没有，不是几个。
      expect(within(aside).getAllByText("正在参考").length).toBeGreaterThan(0);
      expect(within(aside).getAllByText("协作脉络").length).toBeGreaterThan(0);
      // tab 废掉了，所以页边协作那三格的切换按钮不该还在。
      expect(screen.queryByRole("button", { name: "变更清单" })).toBeNull();
    },
  );

  it.each<[string, Surface]>([
    ["创作页", "write"],
    ["故事计划页", "plan"],
    ["世界观页", "world"],
  ])("原型在%s上都接了统一侧边栏", (_name, surface) => {
    open("/?proto=b", surface);
    expect(sidebar()).toBeInTheDocument();
  });

  it("原型一 · 折叠段落：段标题按得下去，按完那一段收起来", () => {
    open("/?proto=a");
    const aside = sidebar();
    expect(within(aside).getByText("打开完整脉络")).toBeInTheDocument();

    // 「协作脉络」那一段的标题条。段里那个「打开完整脉络」按钮名字里没有
    // 「协作脉络」，所以这个取法只会取到标题条。
    fireEvent.click(within(aside).getByRole("button", { name: /协作脉络/ }));

    // 收起 = 身体不渲染。折不起来的话这一句是红的，而那正是原型二。
    expect(within(aside).queryByText("打开完整脉络")).toBeNull();
  });

  it("原型二 · 连续脉络：一段也收不起来，段标题根本不是按钮", () => {
    open("/?proto=b");
    const aside = sidebar();
    expect(within(aside).getAllByText("协作脉络").length).toBeGreaterThan(0);
    // 「能收起就等于承认它们各自独立，那正是 tab 的毛病」——所以这里连开关都
    // 不给。给回去了，这一句红。
    expect(within(aside).queryByRole("button", { name: /协作脉络/ })).toBeNull();
    expect(within(aside).getByText("打开完整脉络")).toBeInTheDocument();
  });

  it("原型三 · 轨道抽屉：轨道常驻，同一时刻只摊开一段", () => {
    open("/?proto=c");
    const aside = sidebar();
    // 轨道上每段一个按钮，名字就是段名。第一段默认摊开，所以脉络那一段还没有。
    const rail = within(aside).getByRole("button", { name: "协作脉络" });
    expect(within(aside).queryByText("打开完整脉络")).toBeNull();

    fireEvent.click(rail);

    expect(within(aside).getByText("打开完整脉络")).toBeInTheDocument();
    // 换过去之后另一段收走了——「把看得全换成看得深」是这个原型唯一的代价，
    // 两段同时在眼前就说明它退化成原型一了。
    expect(within(aside).getByRole("button", { name: "正在参考" })).toBeInTheDocument();
    expect(rail).toHaveAttribute("aria-current", "true");
  });
});
