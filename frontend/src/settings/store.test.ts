import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
// 后端钉住的那一份回包（同 `AgentPicker.golden.test.tsx`），只换 `model` 那一格认出是哪一次读。
import goldenRaw from "../../../contracts/model-settings-golden.json?raw";
import {
  agentWriteFinished,
  agentWriteStarted,
  chosenAgent,
  pickAgent,
  refreshModelSettings,
  reloadModelSettings,
  useModelSettings,
} from "./store";

/**
 * 两次重读同时在路上（`reloadModelSettings`）：**只认后发的那一次**。
 *
 * 同一类毛病（读回来晚到、把新的盖成旧的）在这个仓里已经出过两处真毛病：协议下拉被读回盖掉编辑态（be 3d5442d）、
 * 分类拖拽（fe 0cee151）。这里先发的那一次读回来晚过后发的那一次时，屏幕上的设置会翻回先发那一刻的样子——比如作者
 * 刚启用一档、紧接着又改了名，两次保存各自重读一次，后回来的那份是改名之前的。
 *
 * 读回来的先后由这里决定：`GET /settings/model` 桩成一张单子，每发一次读就记一条、等测试来放。
 */
const RESPONSE = (JSON.parse(goldenRaw) as { response: Record<string, unknown> }).response;
const answers: Array<(model: string) => void> = [];

beforeEach(() => {
  answers.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.endsWith("/settings/model")) throw new Error(`没有预料到的请求：${url}`);
      return new Promise<Response>((resolve) => {
        answers.push((model) =>
          resolve(
            new Response(JSON.stringify({ ...RESPONSE, model }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          ),
        );
      });
    }),
  );
});

/** 等读回来的那一串（`response.json()` → 解析 → emit）走完。 */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function shown(result: { current: ReturnType<typeof useModelSettings> }): string | null {
  const now = result.current;
  return now.state === "ready" ? now.settings.model : now.state;
}

describe("reloadModelSettings：两次重读同时在路上", () => {
  it("先发的那一次读回来晚过后发的那一次：屏幕上留后发那一次的（号不是最新的就扔掉）", async () => {
    const { result } = renderHook(() => useModelSettings());
    // 挂上去那一下 `ensureModelSettings` 已经发了第一次读；先让它回来，屏幕上是一份「旧」的。
    expect(answers).toHaveLength(1);
    await act(async () => {
      answers[0]("旧");
      await settle();
    });
    expect(shown(result)).toBe("旧");

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = reloadModelSettings();
      second = reloadModelSettings();
    });
    expect(answers).toHaveLength(3);
    // 后发的那一次先回来。
    await act(async () => {
      answers[2]("后发");
      await second;
    });
    expect(shown(result)).toBe("后发");
    // 先发的那一次这时才回来：它是后发那一次之前问的，不许把屏幕盖回去。
    await act(async () => {
      answers[1]("先发");
      await first;
    });
    expect(shown(result)).toBe("后发");
  });

  it("先发的那一次先回来：后发的那一次还在路上，打开面板不再多发一次读（「在路上」不是一个布尔值）", async () => {
    renderHook(() => useModelSettings());
    await act(async () => {
      answers[0]("旧");
      await settle();
    });

    let first!: Promise<void>;
    act(() => {
      first = reloadModelSettings();
      void reloadModelSettings();
    });
    expect(answers).toHaveLength(3);
    // 先发的那一次先回来（照先后），后发的还没回来。
    await act(async () => {
      answers[1]("先发");
      await settle();
    });
    // 这时打开设置面板：后发的那一次还在路上，等它就行。~~`inFlight` 是布尔值~~：先回来的那一次把它清成 false，
    // 这里就又发了一次。
    act(() => refreshModelSettings());
    expect(answers).toHaveLength(3);
    answers[2]("后发");
    await act(async () => {
      await first;
    });
  });

  it("被后发那一次顶掉的那一次，await 要等到后发那一次落定才回来（`ModelPanel` 保存后「读回来之后才锁」）", async () => {
    const { result } = renderHook(() => useModelSettings());
    await act(async () => {
      answers[0]("旧");
      await settle();
    });

    let first!: Promise<void>;
    let firstDone = false;
    act(() => {
      first = reloadModelSettings().then(() => {
        firstDone = true;
      });
      void reloadModelSettings();
    });
    // 先发的那一次先回来：它的结果扔掉了，可它的调用者接着要看「读回来之后」的设置——这时还不能放它走。
    await act(async () => {
      answers[1]("先发");
      await settle();
    });
    expect(firstDone).toBe(false);
    expect(shown(result)).toBe("旧");
    await act(async () => {
      answers[2]("后发");
      await first;
    });
    expect(firstDone).toBe(true);
    expect(shown(result)).toBe("后发");
  });
});

/**
 * 作者此刻选的（作者 2026-10-15：「偶现切换模型不生效，或看似生效实则还在用之前模型」）：选择器显示的、这一轮发出去的，都是
 * `chosenAgent()`——作者刚选、写设置那一笔还没落地的也算。
 */
describe("chosenAgent：这一轮发出去用哪一个", () => {
  it("设置还没读回来、作者没选过：null（这一轮不带，后端照旧读设置）；读回来了：设置里那一个；作者一选：当场就是选的那一个", async () => {
    renderHook(() => useModelSettings());
    expect(chosenAgent()).toBeNull();
    await act(async () => {
      answers[0]("p1:model-a");
      await settle();
    });
    expect(chosenAgent()?.model).toBe("p1:model-a");
    // 选择器点下去那一下：写设置那一笔还在路上，这一轮发出去的已经是它。
    act(() => {
      pickAgent({ model: "p1:model-b", reasoningEffort: "high" });
      agentWriteStarted();
    });
    // 变异点：`chosenAgent` 只看共用那份快照（不看作者刚选的），这里还是 model-a——就是修之前那一下。
    expect(chosenAgent()).toEqual({ model: "p1:model-b", reasoningEffort: "high" });
  });

  it("写设置那一笔还在路上时，一份新读回来的设置不把作者刚选的冲掉（那一份里还是上一个）；没有写在路上了，读回来的才算数", async () => {
    renderHook(() => useModelSettings());
    await act(async () => {
      answers[0]("p1:model-a");
      await settle();
    });
    act(() => {
      pickAgent({ model: "p1:model-b", reasoningEffort: "medium" });
      agentWriteStarted();
    });
    // 别处触发了一次重读（比如打开设置面板），读回来的是写之前那一份。
    let read!: Promise<void>;
    act(() => {
      read = reloadModelSettings();
    });
    await act(async () => {
      answers[1]("p1:model-a");
      await read;
    });
    // 变异点：读回来就清掉作者刚选的（从前 `AgentPicker` 里那个 effect 的样子），这里退回 model-a。
    expect(chosenAgent()?.model).toBe("p1:model-b");
    // 那一笔写成了；再读一次（这期间没起过写）：后端那份就是作者选的，跟它走。
    act(() => agentWriteFinished({ model: "p1:model-b", reasoningEffort: "medium" }, false));
    act(() => {
      read = reloadModelSettings();
    });
    await act(async () => {
      answers[2]("p1:model-b");
      await read;
    });
    expect(chosenAgent()?.model).toBe("p1:model-b");
  });

  it("那一笔没写成、又是最后选的那一笔：退回后端最后确认过的那一个（屏幕和下一轮一起退）", async () => {
    renderHook(() => useModelSettings());
    await act(async () => {
      answers[0]("p1:model-a");
      await settle();
    });
    act(() => {
      pickAgent({ model: "p1:model-b", reasoningEffort: "medium" });
      agentWriteStarted();
      agentWriteFinished({ model: "p1:model-b", reasoningEffort: "medium" }, false);
      pickAgent({ model: "p1:model-c", reasoningEffort: "medium" });
      agentWriteStarted();
      agentWriteFinished(null, true);
    });
    expect(chosenAgent()?.model).toBe("p1:model-b");
  });

  it("思考深度是认不出的值（手改坏的设置）：带 null，不原样带过去（后端会整轮 422）", () => {
    pickAgent({ model: "p1:model-a", reasoningEffort: "turbo" });
    expect(chosenAgent()).toEqual({ model: "p1:model-a", reasoningEffort: null });
    pickAgent({ model: "p1:model-a", reasoningEffort: "none" });
    expect(chosenAgent()?.reasoningEffort).toBe("none");
  });
});
