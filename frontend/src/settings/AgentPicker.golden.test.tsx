import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `test_model_select_restart.py` 新起一个进程问出来的回包
// 必须整份等于它。`?raw` 照 `contextList.golden.test.ts` 的既有做法（tsconfig 没开 resolveJsonModule）。
import goldenRaw from "../../../contracts/model-settings-golden.json?raw";
import { AgentPicker } from "./AgentPicker";

/**
 * 作者 10-02：「每次重启的时候，模型选项都会掉错，丢失provider名，导致无法选择回正确模型，需要手工重新点选更正」。
 *
 * 这个下拉一直是按 `model === models[].qualified` 认选中项的；错在后端回的 `model` 是裸名，而这一侧的夹具
 * （`AgentPicker.test.tsx` 的 `STORED`）写的是限定名——夹具替产品圆了谎，测试全绿、作者每次重启都掉。
 * 所以这里不自己编回包：拿后端钉住的那一份**原样**当 `/settings/model` 的回包，一格不多、一格不少。
 */
type Golden = {
  response: {
    model: string;
    models: { qualified: string; providerName: string; model: string }[];
  };
};

const GOLDEN = JSON.parse(goldenRaw) as Golden;
const RESPONSE: unknown = (JSON.parse(goldenRaw) as { response: unknown }).response;

type Call = { url: string; init: RequestInit | undefined };

function stubBackend(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      const body = url.endsWith("/settings/model")
        ? RESPONSE
        : url.endsWith("/settings/agent")
          ? { saved: true }
          : null;
      if (body === null) throw new Error(`没有预料到的请求：${url}`);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return calls;
}

async function renderPicker(): Promise<Call[]> {
  const calls = stubBackend();
  render(<AgentPicker variant="inline" />);
  await waitFor(() => expect(screen.getByLabelText("这本书用哪个模型")).toBeInTheDocument());
  return calls;
}

function modelSelect(): HTMLSelectElement {
  return screen.getByLabelText("这本书用哪个模型") as HTMLSelectElement;
}

describe("重启后读回来的那一份（后端真回包形状）", () => {
  it("下拉停在选过的那一项，显示「档案名 · 模型名」，没有孤儿项", async () => {
    await renderPicker();

    const select = modelSelect();
    expect(select.value).toBe(GOLDEN.response.model);
    expect(select.selectedOptions[0]?.textContent).toBe("cpa · gemini-3.8-flash-high");
    // 每一项都是后端那张表里的；多出来的那一项就是作者看见的不带档案名的孤儿。
    expect([...select.options].map((option) => option.value)).toEqual([
      "",
      ...GOLDEN.response.models.map((one) => one.qualified),
    ]);
  });

  it("换思考深度时发回去的模型还是那个限定名", async () => {
    // 两个字段一起发（`write_agent` 整段重写）。发回去的要是裸名，后端得拿它去各档里认——几档都有同名模型时直接拒掉。
    const calls = await renderPicker();

    // 五档滑动条（10-05）：底栏那一格写着 golden 里那一档（xhigh），点开、滑到最左那一格（low）松手。
    fireEvent.click(screen.getByRole("button", { name: "思考深度：xhigh" }));
    fireEvent.change(screen.getByRole("slider", { name: "思考深度" }), { target: { value: "0" } });

    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/settings/agent"))).toBe(true));
    const put = calls.find((call) => call.url.endsWith("/settings/agent"));
    expect(JSON.parse(String(put?.init?.body))).toEqual({
      model: GOLDEN.response.model,
      reasoningEffort: "low",
    });
  });
});
