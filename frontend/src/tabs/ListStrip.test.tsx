import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { LeftRail, ListColumn, ListColumnGate, useRailInStrip } from "../variants/LeftRail";
import { VariantA } from "../variants/VariantA";
import { ListStripView, probeStripRows, type StripItem, type StripList } from "./ListStrip";

/**
 * 侧栏收起后那一条竖条（作者 11-21，单子 order-sidebar-strip 第 1 步骨架，`ListStrip.tsx`）。真浏览器那几条（摆在哪、多宽、两条并排、开收不重挂、滚进眼前）在
 * e2e `sidebar-strip.spec.ts`。这里问：
 * - 列表栏那一层收着时画竖条、不画那一列；左栏不画，它交的清单画成一颗颗「图标 + 一个字」，当前那一颗高亮，分组前一道细线，点了把那一条交回 `pick`；
 * - 开 / 收那一下页面不重挂（同一层、同一格）；
 * - 不是列表栏的主人、没交清单、卸掉了：竖条里一条都没有；
 * - 键盘：只有当前那一颗进 Tab，↑ / ↓ 换；
 * - 每打一个字（清单还是那一份 / 换了一份但每条都没变）一行都不重画，当前那一条换了只画换了的那两行；
 * - 接在工作台上：「展开侧栏」在竖条最上面，不在标签栏头、不在左组最小化那一条里。
 */

const renderStrip = (list: StripList | null): ReactNode => <ListStripView list={list} />;

const ITEMS: readonly StripItem[] = [
  { key: "c1", glyph: "railWrite", mark: "1", title: "第1章 入司" },
  { key: "c3", glyph: "railWrite", mark: "3", title: "第3章 青绫纸", current: true },
  { key: "c7", glyph: "railWrite", mark: "7", title: "第7章 旧档重启", breakBefore: true },
  { key: "l1", dot: "#c33", mark: "主", title: "主线", breakBefore: true },
];

function Page({ list, onMount }: { list: StripList | undefined; onMount: () => void }) {
  const inStrip = useRailInStrip();
  useEffect(onMount, [onMount]);
  return (
    <>
      <LeftRail aria-label="假页" strip={inStrip ? list : undefined}>
        <div data-testid="rail-body">左栏</div>
      </LeftRail>
      <main>页面</main>
    </>
  );
}

function Shell({ collapsed, owner = true, list, onMount, page = true }: { collapsed: boolean; owner?: boolean; list?: StripList; onMount: () => void; page?: boolean }) {
  return (
    <ListColumn head={<div>书名</div>} collapsed={collapsed} renderStrip={renderStrip}>
      <ListColumnGate on={owner}>{page && <Page list={list} onMount={onMount} />}</ListColumnGate>
    </ListColumn>
  );
}

const strip = () => document.querySelector<HTMLElement>("[data-list-strip]");
const stripItems = () => [...document.querySelectorAll<HTMLButtonElement>("[data-strip-item]")];
const listOf = (items: readonly StripItem[], pick = vi.fn()): StripList => ({ label: "卷与章", items, pick });

afterEach(() => probeStripRows(null));

describe("列表栏那一层：收着时画竖条", () => {
  it("展开着：左栏在列表栏里、没有竖条；收着：没有那一列，竖条里一颗颗「图标 + 一个字」、悬停 / 读屏是全名、当前那一颗 aria-current、分组前一道线；点了交回那一条", () => {
    const pick = vi.fn();
    const list = listOf(ITEMS, pick);
    const onMount = vi.fn();
    const view = render(<Shell collapsed={false} list={list} onMount={onMount} />);
    expect(document.querySelector("[data-list-column]")).not.toBeNull();
    expect(screen.getByTestId("rail-body")).toBeInTheDocument();
    expect(strip()).toBeNull();

    view.rerender(<Shell collapsed list={list} onMount={onMount} />);
    expect(document.querySelector("[data-list-column]")).toBeNull();
    expect(screen.queryByTestId("rail-body")).toBeNull();
    expect(strip()).not.toBeNull();
    expect(strip()!.getAttribute("role")).toBe("group");
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：卷与章");
    expect(stripItems().map((one) => one.textContent)).toEqual(["1", "3", "7", "主"]);
    expect(stripItems().map((one) => one.getAttribute("title"))).toEqual(["第1章 入司", "第3章 青绫纸", "第7章 旧档重启", "主线"]);
    expect(screen.getByRole("button", { name: "第3章 青绫纸" })).toHaveAttribute("aria-current", "true");
    expect(stripItems().filter((one) => one.getAttribute("aria-current") === "true")).toHaveLength(1);
    // 细线：在第 7 章、主线前面（第一条前面就算标了也不画）。
    const order = [...strip()!.querySelectorAll("[data-strip-item], [data-strip-break]")].map((one) => (one.hasAttribute("data-strip-break") ? "—" : one.textContent));
    expect(order).toEqual(["1", "3", "—", "7", "—", "主"]);
    // 有图标的画图标、没有的画圆点（线色）。
    expect(stripItems()[3].querySelector<HTMLElement>("[data-strip-dot]")?.style.backgroundColor).toBe("rgb(204, 51, 51)");
    expect(stripItems()[0].querySelector("[data-strip-dot]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "第7章 旧档重启" }));
    expect(pick).toHaveBeenCalledWith("c7");
  });

  it("开 / 收那一下页面不重挂（同一层、同一格；~~收着时外面不套列表栏那一层~~）", () => {
    const onMount = vi.fn();
    const list = listOf(ITEMS);
    const view = render(<Shell collapsed={false} list={list} onMount={onMount} />);
    expect(onMount).toHaveBeenCalledTimes(1);
    view.rerender(<Shell collapsed list={list} onMount={onMount} />);
    view.rerender(<Shell collapsed={false} list={list} onMount={onMount} />);
    view.rerender(<Shell collapsed list={list} onMount={onMount} />);
    expect(onMount).toHaveBeenCalledTimes(1);
    expect(stripItems()).toHaveLength(4);
  });

  it("不是列表栏的主人 / 没交清单 / 那一页卸掉了 / 展开了再收：竖条里一条都没有，或者只有现在这一份", () => {
    const onMount = vi.fn();
    const list = listOf(ITEMS);
    const view = render(<Shell collapsed owner={false} list={list} onMount={onMount} />);
    expect(strip()).not.toBeNull();
    expect(stripItems()).toHaveLength(0);
    view.rerender(<Shell collapsed list={undefined} onMount={onMount} />);
    expect(stripItems()).toHaveLength(0);
    view.rerender(<Shell collapsed list={list} onMount={onMount} />);
    expect(stripItems()).toHaveLength(4);
    view.rerender(<Shell collapsed list={list} onMount={onMount} page={false} />);
    expect(stripItems()).toHaveLength(0);
    view.rerender(<Shell collapsed list={list} onMount={onMount} />);
    expect(stripItems()).toHaveLength(4);
    // 展开再收：展开那一下清掉，收回来那一页再报一次（不留展开前那一份）。
    const other = listOf(ITEMS.slice(0, 2));
    view.rerender(<Shell collapsed={false} list={other} onMount={onMount} />);
    view.rerender(<Shell collapsed list={other} onMount={onMount} />);
    expect(stripItems().map((one) => one.textContent)).toEqual(["1", "3"]);
  });

  it("disabled：每一颗都按不下去", () => {
    const pick = vi.fn();
    render(<Shell collapsed list={{ ...listOf(ITEMS, pick), disabled: true }} onMount={vi.fn()} />);
    expect(stripItems().every((one) => one.disabled)).toBe(true);
    fireEvent.click(stripItems()[0]);
    expect(pick).not.toHaveBeenCalled();
  });

  it("键盘：只有当前那一颗进 Tab（没有当前就第一颗），↑ / ↓ 换焦点", () => {
    const view = render(<Shell collapsed list={listOf(ITEMS)} onMount={vi.fn()} />);
    expect(stripItems().map((one) => one.tabIndex)).toEqual([-1, 0, -1, -1]);
    stripItems()[1].focus();
    fireEvent.keyDown(stripItems()[1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(stripItems()[2]);
    fireEvent.keyDown(stripItems()[2], { key: "ArrowUp" });
    fireEvent.keyDown(stripItems()[1], { key: "ArrowUp" });
    expect(document.activeElement).toBe(stripItems()[0]);
    fireEvent.keyDown(stripItems()[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(stripItems()[0]);
    view.rerender(<Shell collapsed list={listOf(ITEMS.map((one) => ({ ...one, current: false })))} onMount={vi.fn()} />);
    expect(stripItems().map((one) => one.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it("每打一个字不重画：清单还是那一份 0 行；换了一份、每条都没变 0 行；当前那一条换了只画换了的那两行", () => {
    const rendered: string[] = [];
    const list = listOf(ITEMS);
    const onMount = vi.fn();
    const view = render(<Shell collapsed list={list} onMount={onMount} />);
    probeStripRows((id) => rendered.push(id));
    view.rerender(<Shell collapsed list={list} onMount={onMount} />);
    expect(rendered).toEqual([]);
    // 页面每画一次新算一份（同样的几条、新的对象、新的 `pick`）：竖条那一层重画，行一行都不画。
    view.rerender(<Shell collapsed list={listOf(ITEMS.map((one) => ({ ...one })))} onMount={onMount} />);
    expect(rendered).toEqual([]);
    view.rerender(<Shell collapsed list={listOf(ITEMS.map((one) => ({ ...one, current: one.key === "c7" })))} onMount={onMount} />);
    expect(rendered.sort()).toEqual(["c3", "c7"]);
  });

  it("点了走最新那一份 `pick`（页面换了一份 `pick`、行没重画）", () => {
    const first = vi.fn();
    const second = vi.fn();
    const onMount = vi.fn();
    const view = render(<Shell collapsed list={listOf(ITEMS, first)} onMount={onMount} />);
    view.rerender(<Shell collapsed list={listOf(ITEMS.map((one) => ({ ...one })), second)} onMount={onMount} />);
    fireEvent.click(stripItems()[0]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("c1");
  });
});

describe("接在工作台上（第 1 步：各页还没交清单，竖条里只有「展开侧栏」）", () => {
  function open() {
    return render(
      <SessionProvider work={work}>
        <VariantA />
      </SessionProvider>,
    );
  }

  it("收起：列表栏那一列没了、竖条在；「展开侧栏」在竖条最上面，标签栏头没有；左组最小化那一条里也没有；点了展开回到书名左边", () => {
    window.localStorage.clear();
    open();
    expect(strip()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(document.querySelector("[data-list-column]")).toBeNull();
    expect(strip()).not.toBeNull();
    const expand = within(strip()!).getByRole("button", { name: "展开侧栏" });
    expect(strip()!.firstElementChild).toBe(expand);
    expect(document.querySelector('[data-tab-bar="left"] [data-sidebar-toggle]')).toBeNull();
    expect(screen.getAllByRole("button", { name: "展开侧栏" })).toHaveLength(1);
    // 收着时焦点跟到竖条里那一颗（`SidebarToggle` 的交接）。
    expect(document.activeElement).toBe(expand);

    fireEvent.click(screen.getByRole("button", { name: "最小化左边标签栏" }));
    const minimized = document.querySelector<HTMLElement>('[data-tab-group="left"][data-tab-minimized]')!;
    expect(minimized).not.toBeNull();
    expect(minimized.querySelector("[data-sidebar-toggle]")).toBeNull();
    expect(within(strip()!).getByRole("button", { name: "展开侧栏" })).toBeInTheDocument();
    // DOM 里竖条在两组前面（摆在最左）。
    expect(strip()!.compareDocumentPosition(minimized) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(minimized).getByRole("button", { name: "还原左边标签栏" }));

    act(() => {
      fireEvent.click(within(strip()!).getByRole("button", { name: "展开侧栏" }));
    });
    expect(strip()).toBeNull();
    expect(document.querySelector("[data-list-column]")).not.toBeNull();
    expect(within(document.querySelector<HTMLElement>("[data-book-title-row]")!).getByRole("button", { name: "收起侧栏" })).toBeInTheDocument();
  });
});
