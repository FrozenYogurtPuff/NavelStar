import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AUTO_RUNNING_TITLE, setAutoRunning } from "./autoMode";
import { markRoundRunning, roundRunningTitle, useAskBlocked } from "./roundRunning";
import { ThreadScope } from "./threadScope";

/**
 * 「全自动在跑」「有一轮还在回答」按对话认（不同对话同时回答，作者 11-16，单子 order-dual-run；`threadScope.ts`）：~~协作栏只挂一份、有一处在跑就全灰~~——
 * A 在答 / 在跑全自动时，B 那一份的「继续抽卡」、方向块、「再抽一次」照常按得下去，A 自己那一份照旧灰；外面没递是哪条对话的（页面那一层动整本书的替换、撤回删除、恢复）
 * 照旧哪一条在答都灰。
 */
function Probe({ name }: { name: string }) {
  const blocked = useAskBlocked("继续抽卡");
  return <span data-testid={name}>{blocked ?? "可以"}</span>;
}

function three() {
  render(
    <>
      <ThreadScope.Provider value="th-a">
        <Probe name="a" />
      </ThreadScope.Provider>
      <ThreadScope.Provider value="th-b">
        <Probe name="b" />
      </ThreadScope.Provider>
      <Probe name="page" />
    </>,
  );
}

const owner = {};
afterEach(() => {
  act(() => {
    markRoundRunning(owner, false);
    setAutoRunning(false, "th-a");
    setAutoRunning(false);
  });
});

describe("这一片是哪条对话（ThreadScope）", () => {
  it("A 有一轮在回答：A 那一片灰、B 那一片按得下去、没递的那一片（整本书那几样）灰", () => {
    three();
    act(() => markRoundRunning(owner, true, "th-a"));
    expect(screen.getByTestId("a")).toHaveTextContent(roundRunningTitle("继续抽卡"));
    expect(screen.getByTestId("b")).toHaveTextContent("可以");
    expect(screen.getByTestId("page")).toHaveTextContent(roundRunningTitle("继续抽卡"));
    act(() => markRoundRunning(owner, false));
    for (const name of ["a", "b", "page"]) expect(screen.getByTestId(name)).toHaveTextContent("可以");
  });

  it("A 在跑全自动：A 那一片说全自动那一句、B 那一片按得下去、没递的那一片灰", () => {
    three();
    act(() => setAutoRunning(true, "th-a"));
    expect(screen.getByTestId("a")).toHaveTextContent(AUTO_RUNNING_TITLE);
    expect(screen.getByTestId("b")).toHaveTextContent("可以");
    expect(screen.getByTestId("page")).toHaveTextContent(AUTO_RUNNING_TITLE);
  });

  it("开跑时没说是哪一条（测试里直接拨的那一种）：每一片都灰", () => {
    three();
    act(() => setAutoRunning(true));
    for (const name of ["a", "b", "page"]) expect(screen.getByTestId(name)).toHaveTextContent(AUTO_RUNNING_TITLE);
  });
});
