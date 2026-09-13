import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { TimeNode, Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * **时间轴在 200 个以上时间点时仍然管得住**：折叠、按引用数筛选、页内筛选、顺序唯一。
 *
 * 普查（110-BE，2026-09-11）：`backend/storage.py` 的 `stress_seed()`（`python3 -m backend.seed
 * <path> --stress`）造 240 个点；前端现有的测试只用样例书那几个点的小 fixture。小 fixture 上
 * 对的东西，不等于两百多行时还对——比如「点数一多就不筛了」这一类，七八个点上永远看不出来。
 *
 * 所以这里照 `stress_seed()` 的**形状**在前端造一份，不读真包：6 卷 × 4 段 × 10 个点 = 240 个
 * 点、30 个文件夹；章、计划节点、对应正文的对应时间照它那三个取模公式挪到这 240 个点上（章
 * `index * 30`、节点 `60 + index * 20`、对应正文 `120 + 第几处 * 5`）。样例书的卡片快照还挂在
 * 旧的时间点上，在这份作品里一处都不落在这 240 个点上——和后端那份一样。
 */

const VOLUMES = 6;
const ARCS = 4;
const MOMENTS = 10;
const POINTS = VOLUMES * ARCS * MOMENTS;
const FOLDERS = VOLUMES + VOLUMES * ARCS;

function stressWork(): { work: Work; pointIds: string[]; referenced: Set<string> } {
  const timeNodes: TimeNode[] = [];
  for (let volume = 0; volume < VOLUMES; volume += 1) {
    const volumeId = `sv${volume}`;
    timeNodes.push({
      id: volumeId,
      parentId: null,
      position: volume,
      kind: "folder",
      title: `卷${volume + 1}`,
      description: `第 ${volume + 1} 卷的全部时刻。`,
    });
    for (let arc = 0; arc < ARCS; arc += 1) {
      const arcId = `${volumeId}-a${arc}`;
      timeNodes.push({
        id: arcId,
        parentId: volumeId,
        position: arc,
        kind: "folder",
        title: `卷${volume + 1} · 第${arc + 1}段`,
        description: "",
      });
      for (let moment = 0; moment < MOMENTS; moment += 1) {
        timeNodes.push({
          id: `${arcId}-t${moment}`,
          parentId: arcId,
          position: moment,
          kind: "point",
          title: `${volume + 1}-${arc + 1}-${moment + 1} 时刻`,
          description: moment % 3 === 0 ? "世界在这里换了一次样子。" : "",
        });
      }
    }
  }
  // 生成的次序就是先序，也就是故事顺序：卷 → 段 → 点。
  const pointIds = timeNodes.filter((node) => node.kind === "point").map((node) => node.id);
  const at = (index: number) => pointIds[index % pointIds.length];
  let place = 0;
  const stressed: Work = {
    ...work,
    title: "压力测试",
    timeNodes,
    chapters: work.chapters.map((chapter, index) => ({ ...chapter, timePointId: at(index * 30) })),
    nodes: work.nodes.map((node, index) => ({
      ...node,
      timePointId: at(60 + index * 20),
      textRefs: node.textRefs.map((ref) => {
        const moved = { ...ref, timePointId: at(120 + place * 5) };
        place += 1;
        return moved;
      }),
    })),
  };
  const referenced = new Set(
    [
      ...stressed.chapters.map((chapter) => chapter.timePointId),
      ...stressed.nodes.map((node) => node.timePointId),
      ...stressed.nodes.flatMap((node) => node.textRefs.map((ref) => ref.timePointId)),
    ].filter((id): id is string => typeof id === "string"),
  );
  return { work: stressed, pointIds, referenced };
}

function openTimeline(stressed: Work) {
  render(
    <SessionProvider work={stressed} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "时间轴" }));
}

const listPanel = () => screen.getByLabelText("筛选时间点").closest("aside")!;

/** 列表上此刻画着的每一行（文件夹和时间点都算），自上而下，给的是 id。 */
const rowIds = () =>
  Array.from(listPanel().querySelectorAll("[data-row-id]")).map(
    (row) => row.getAttribute("data-row-id") ?? "",
  );

/*
 * 「顺序唯一」这一半**这里不补**：142-FE 量过，把名次改成按兄弟序号排（240 个点里并出一堆同名次），
 * 现有测试当场红 57 条，头一条就是 `model.test.ts`「has exactly one ordering — no stored rank to
 * fall out of sync」——小 fixture 上的名次并列一样看得出来，那道守卫早就在。下面第一条只是这份
 * fixture 自己的前提：240 个点真的都画出来了、次序就是先序，后面三条筛选 / 折叠才问得出东西。
 */
describe("时间轴 · 240 个时间点", () => {
  it("一个不少地画出来，自上而下就是故事顺序", () => {
    const { work: stressed, pointIds } = stressWork();
    // 前提：这份 fixture 真的在 200 个以上。
    expect(pointIds).toHaveLength(POINTS);
    expect(POINTS).toBeGreaterThan(200);

    openTimeline(stressed);
    const ids = rowIds();
    expect(ids).toHaveLength(POINTS + FOLDERS);
    expect(ids.filter((id) => pointIds.includes(id))).toEqual(pointIds);
  });

  it("页内筛选：240 个点里只留命中的那一个，外加它上面那两层文件夹", () => {
    const { work: stressed } = stressWork();
    openTimeline(stressed);

    fireEvent.change(screen.getByLabelText("筛选时间点"), { target: { value: "6-4-10" } });

    expect(rowIds()).toEqual(["sv5", "sv5-a3", "sv5-a3-t9"]);
  });

  it("按引用数筛选：「有节点」只留被引用的那些，「无引用」数出来的是剩下的全部", () => {
    const { work: stressed, pointIds, referenced } = stressWork();
    // 前提：两边都不空，筛选才筛得出东西来。
    expect(referenced.size).toBeGreaterThan(0);
    expect(referenced.size).toBeLessThan(POINTS);
    openTimeline(stressed);

    fireEvent.click(screen.getByRole("button", { name: "有节点" }));
    expect(rowIds().filter((id) => pointIds.includes(id))).toEqual(
      pointIds.filter((id) => referenced.has(id)),
    );

    fireEvent.click(screen.getByRole("button", { name: "无引用" }));
    expect(rowIds().filter((id) => pointIds.includes(id))).toEqual(
      pointIds.filter((id) => !referenced.has(id)),
    );
    expect(
      screen.getByText(`${POINTS - referenced.size} 个时间点没有任何引用`),
    ).toBeInTheDocument();
  });

  it("折叠：收起一卷，它底下 4 段 40 个点一起收起来，别的卷一行不少", () => {
    const { work: stressed } = stressWork();
    openTimeline(stressed);

    fireEvent.click(screen.getByRole("button", { name: "卷1" }));

    const ids = rowIds();
    expect(ids).toContain("sv0");
    expect(ids.filter((id) => id.startsWith("sv0-"))).toEqual([]);
    expect(ids).toHaveLength(POINTS + FOLDERS - ARCS - ARCS * MOMENTS);
  });
});
