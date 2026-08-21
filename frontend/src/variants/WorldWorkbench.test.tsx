import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

function openWorld() {
  render(
    <SessionProvider initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
}

const rail = () => screen.getByRole("group", { name: "版本轴" });
const description = () => screen.getByLabelText("描述") as HTMLTextAreaElement;

/** Every moment the rail is currently showing, in story order. */
const stops = () =>
  within(rail())
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label") ?? "");

const view = (title: string | RegExp) =>
  fireEvent.click(
    within(rail()).getByRole("button", {
      name: typeof title === "string" ? new RegExp(`^查看 ${title}`) : title,
    }),
  );

describe("world page: editing a concept", () => {
  it("saves a description instead of dropping it on the floor", () => {
    openWorld();
    // 这一页原本是个假页面：改了不保存。
    fireEvent.change(description(), { target: { value: "改过的沈砚" } });

    view("初始");
    view("青绫抵司");
    expect(description()).toHaveValue("改过的沈砚");
  });

  it("renames a concept and retypes it", () => {
    openWorld();
    fireEvent.change(screen.getByLabelText("设定标题"), {
      target: { value: "沈砚之" },
    });
    fireEvent.change(screen.getByLabelText("设定类型"), {
      target: { value: "主角" },
    });

    expect(screen.getByLabelText("设定标题")).toHaveValue("沈砚之");
    expect(screen.getByLabelText("设定类型")).toHaveValue("主角");
  });

  it("creates a new concept and lands on it", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: /新建设定/ }));
    expect(screen.getByLabelText("设定标题")).toHaveValue("新设定");
  });
});

describe("world page: the version rail", () => {
  it("marks the moments this card has its own words at", () => {
    openWorld();
    // 沈砚 只在「青绫抵司」改过一次。
    expect(stops()).toContain("查看 青绫抵司 · 有自己的版本");
    expect(stops()).toContain("查看 南市火后");
    expect(stops()).not.toContain("查看 南市火后 · 有自己的版本");
  });

  it("folds the stretches the author is not in", () => {
    openWorld();
    // 「入司之前」不是当前所在的那一段，收成一个可点开的块。
    expect(stops()).toContain("展开 入司之前");
    expect(stops()).not.toContain("查看 三年前");
  });

  it("opens a folded stretch at its first moment", () => {
    openWorld();
    fireEvent.click(within(rail()).getByRole("button", { name: "展开 入司之前" }));

    expect(stops()).toContain("查看 三年前");
  });

  it("keeps the rail open when stepping onto 初始", () => {
    openWorld();
    view("南市火后");
    view("初始");

    // 初始 在树外面。踩上去不该把整条轴收起来、把作者扔回开头。
    expect(stops()).toContain("查看 南市火后");
  });
});

describe("world page: writing at a moment", () => {
  it("shows an inherited version read-only rather than forking it silently", () => {
    openWorld();
    view("南市火后");

    // 作者常常只是想看看那时候它什么样。
    expect(description()).toHaveAttribute("readonly");
    expect(description()).toHaveValue(
      "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
    );
    expect(screen.getByText(/这一刻沿用《青绫抵司》的版本/)).toBeInTheDocument();
  });

  it("forks a new version only when asked", () => {
    openWorld();
    view("南市火后");
    fireEvent.click(screen.getByRole("button", { name: "从这一刻起改写" }));

    expect(description()).not.toHaveAttribute("readonly");
    expect(stops()).toContain("查看 南市火后 · 有自己的版本");
  });

  it("drops a moment's version and goes back to inheriting", () => {
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "删除这一刻的版本" }));

    expect(description()).toHaveAttribute("readonly");
    expect(stops()).not.toContain("查看 青绫抵司 · 有自己的版本");
  });

  it("always lets 初始 be edited, since it is the card's own words", () => {
    openWorld();
    view("初始");
    expect(description()).not.toHaveAttribute("readonly");
    expect(screen.getByText(/这是初始版本/)).toBeInTheDocument();
  });
});

describe("world page: existence range", () => {
  it("reads as 自始至终 when both ends are empty", () => {
    openWorld();
    expect(screen.getByLabelText("存在起点")).toHaveTextContent("自 初始 起");
    expect(screen.getByLabelText("存在终点")).toHaveTextContent("至 一直 止");
  });

  it("says what the range means for the moment being viewed", () => {
    openWorld();
    expect(screen.getByText(/这一刻（青绫抵司）：成立/)).toBeInTheDocument();
  });

  it("turns a moment before the start into 尚未出现", () => {
    openWorld();
    fireEvent.click(screen.getByLabelText("存在起点"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "选择 南市火后",
      }),
    );

    // 正在看的是青绫抵司，而它现在要到南市火后才成立。
    expect(screen.getByText(/这一刻（青绫抵司）：尚未出现/)).toBeInTheDocument();
  });
});

describe("world page: deleting a concept", () => {
  it("says how many relations go with it", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    // 沈砚 参与两条关系，作者有权在按下去之前知道。
    expect(confirm.mock.calls[0][0]).toContain("2 条关系");
    expect(screen.getByLabelText("设定标题")).toHaveValue("沈砚");
    confirm.mockRestore();
  });

  it("takes the relations with it once confirmed", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    openWorld();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    expect(screen.getByLabelText("设定标题")).not.toHaveValue("沈砚");
    confirm.mockRestore();
  });
});
