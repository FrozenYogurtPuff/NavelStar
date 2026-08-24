import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SessionProvider } from "../session";
import { work } from "../fixture";
import type { PlanNode } from "../types";
import { VariantA } from "./VariantA";

function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

/** The badge names the time; the panel behind it explains where it came from. */
function openBadge() {
  const badge = screen.getByRole("button", { name: /^当前故事时间：/ });
  fireEvent.click(badge);
  return badge;
}

/** The badge no longer lists moments inline; it opens the timeline picker. */
function overrideWith(title: string) {
  const panel = screen.getByRole("dialog", { name: "选择当前故事时间" });
  fireEvent.click(within(panel).getByRole("button", { name: /改用别的时间点/ }));
  const dialog = screen.getByRole("dialog", { name: "本轮改用哪个时间点" });
  fireEvent.click(within(dialog).getByRole("button", { name: `选择 ${title}` }));
}

describe("current story time badge", () => {
  it("names the time for the chapter the author is in", () => {
    openWrite();
    // 会话默认停在第三章，该章由计划节点标为「青绫抵司」。
    expect(
      screen.getByRole("button", { name: "当前故事时间：青绫抵司" }),
    ).toBeInTheDocument();
  });

  it("explains which tier the answer came from", () => {
    openWrite();
    openBadge();

    const panel = screen.getByRole("dialog", { name: "选择当前故事时间" });
    expect(within(panel).getByText(/来自计划节点/)).toBeInTheDocument();
  });

  it("switches to the flashback's own time when a beat is selected", () => {
    openWrite();
    // 「未拆的信」这一节拍被北衙旧案标为三年前，比整章的青绫抵司更早。
    fireEvent.click(
      screen.getByRole("button", { name: /节拍「未拆的信」字数/ }),
    );

    expect(
      screen.getByRole("button", { name: "当前故事时间：三年前" }),
    ).toBeInTheDocument();
  });

  it("marks an override as this round only", () => {
    openWrite();
    openBadge();

    overrideWith("入司夜");

    expect(
      screen.getByRole("button", { name: /当前故事时间：入司夜/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("本轮")).toBeInTheDocument();
  });

  it("resets an override back to the derived answer", () => {
    openWrite();
    openBadge();
    overrideWith("入司夜");

    fireEvent.click(screen.getByRole("button", { name: "重置为默认时点" }));

    expect(
      screen.getByRole("button", { name: "当前故事时间：青绫抵司" }),
    ).toBeInTheDocument();
  });

  it("no longer uses the retired wording anywhere on the surface", () => {
    openWrite();
    openBadge();

    expect(document.body.textContent).not.toContain("有效时点");
    expect(document.body.textContent).not.toContain("基线");
  });
});

describe("current story time badge · conflict", () => {
  /**
   * 第三章同时被两条线的整章标注覆盖，且两者时间不同。这是作者的计划自相
   * 矛盾，不是回忆段落那种正常的 beat/章分歧。
   */
  const clashing: PlanNode[] = [
    {
      id: "main",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "主线冲突源",
      body: "",
      timePointId: null,
      textRefs: [
        {
          id: "r-main",
          position: 0,
          from: { chapterId: "c3", beatId: null },
          to: { chapterId: "c3", beatId: null },
          timePointId: "t2",
        },
      ],
    },
    {
      id: "side",
      lineId: "l2",
      parentId: null,
      position: 0,
      title: "支线冲突源",
      body: "",
      timePointId: null,
      textRefs: [
        {
          id: "r-side",
          position: 0,
          from: { chapterId: "c3", beatId: null },
          to: { chapterId: "c3", beatId: null },
          timePointId: "t4",
        },
      ],
    },
  ];

  function openClashing() {
    render(
      <SessionProvider work={work} initialSurface="write" initialNodes={clashing}>
        <VariantA />
      </SessionProvider>,
    );
  }

  it("shows how many marks disagree instead of picking one", () => {
    openClashing();
    expect(screen.getByText("2 处冲突")).toBeInTheDocument();
  });

  it("names each competing mark and the node it came from", () => {
    openClashing();
    openBadge();

    const block = screen.getByRole("group", { name: "互相矛盾的时间标注" });
    expect(within(block).getByText("名册被点")).toBeInTheDocument();
    expect(within(block).getByText("南市火后")).toBeInTheDocument();
    expect(within(block).getByText(/主线冲突源/)).toBeInTheDocument();
    expect(within(block).getByText(/支线冲突源/)).toBeInTheDocument();
  });

  it("says a chosen mark only applies to this round", () => {
    openClashing();
    openBadge();

    const panel = screen.getByRole("dialog", { name: "选择当前故事时间" });
    expect(
      within(panel).getByText(/只对本轮生效，不会改动计划/),
    ).toBeInTheDocument();
  });

  it("keeps the conflict after settling it for one round", () => {
    openClashing();
    openBadge();

    const block = screen.getByRole("group", { name: "互相矛盾的时间标注" });
    fireEvent.click(within(block).getByText("南市火后").closest("button")!);

    expect(
      screen.getByRole("button", { name: /当前故事时间：南市火后/ }),
    ).toBeInTheDocument();
    // 选定只是本轮覆盖，计划数据没被改写，所以冲突提示仍在。
    expect(screen.getByText("2 处冲突")).toBeInTheDocument();
  });

  it("offers a way back to the plan page to fix the source", () => {
    openClashing();
    openBadge();

    expect(
      screen.getByRole("button", { name: /去计划页查看这 2 处/ }),
    ).toBeInTheDocument();
  });

  it("does not flag the fixture, whose marks are consistent", () => {
    render(
      <SessionProvider work={work} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    expect(screen.queryByText(/处冲突/)).not.toBeInTheDocument();
    expect(work.nodes.length).toBeGreaterThan(0);
  });
});
