import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderProtocol } from "../api/providerProtocol";
import { indexStatus } from "./indexStatus.fixture";
import { ModelPanel } from "./ModelPanel";
import { baseUrlPlaceholder, OTHER_PROVIDER_KEY_NOTE, PROTOCOL_HINT } from "./panel";

/**
 * 服务商档案的「协议」（作者 2026-10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个 endpoint 格式选项，
 * 可以选择是哪种类型的协议」）。
 *
 * **后端那一半还没合进来，这里全是夹具。** 夹具照接口约定一字不差地写，不多一格：
 * - 档案多一格 `protocol: "openai" | "anthropic"`，`GET /settings/model` 的 `profiles[]` 每一档都带；
 * - `PUT /settings/provider` 请求体多一格**可选**的 `protocol`：不给保留原值，新建默认 `"openai"`；
 * - `POST /settings/provider/models` 请求体多一格**可选**的 `protocol`：编辑里没存的草稿按它拉。
 *
 * 另有一份「老后端」：档案不带 `protocol`，请求体照今天的 StrictRequest，多一格 `protocol` 就 422。旧档案那一条判据
 * 和「别把老后端打成 422」都在它上面问。
 *
 * 每一条上面写着它要红的那条变异。
 */

const RELAY = "中转站";
const OFFICIAL = "OpenAI 正式";
const RELAY_URL = "https://relay.example.com";
const OFFICIAL_URL = "https://api.openai.com/v1";

type Profile = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: { configured: boolean; hint: string | null };
  enabledModels: string[];
  availableModels: string[];
  keyless: boolean;
  enabled: boolean;
  protocol?: ProviderProtocol;
};

type Sent = { method: string; url: string; body: Record<string, unknown> };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function relay(): Profile {
  return {
    id: "profile-relay",
    name: RELAY,
    baseUrl: RELAY_URL,
    apiKey: { configured: true, hint: "…9z9z" },
    enabledModels: ["claude-opus-4-8"],
    availableModels: ["claude-opus-4-8", "claude-sonnet-4-5"],
    keyless: false,
    enabled: true,
    protocol: "anthropic",
  };
}

function official(): Profile {
  return {
    id: "profile-official",
    name: OFFICIAL,
    baseUrl: OFFICIAL_URL,
    apiKey: { configured: true, hint: "…1234" },
    enabledModels: ["gpt-4o"],
    availableModels: ["gpt-4o", "gpt-4.1"],
    keyless: false,
    enabled: true,
    protocol: "openai",
  };
}

/** 照接口约定那几格；老后端的请求体少 `protocol` 那一格。多一格就是 StrictRequest 的 422。 */
const PROVIDER_FIELDS = ["profileId", "name", "baseUrl", "apiKey", "enabledModels", "keyless", "protocol"];
const OLD_PROVIDER_FIELDS = PROVIDER_FIELDS.filter((field) => field !== "protocol");

/** 「获取模型列表」按哪种协议去问，回哪一套：看列表就知道问的是哪一种。 */
const LISTED: Record<ProviderProtocol, string[]> = {
  openai: ["gpt-4o", "gpt-4.1", "gpt-5.1"],
  anthropic: ["claude-opus-4-8", "claude-sonnet-4-5", "claude-haiku-4-5"],
};

/**
 * 一个有记忆的后端。`old: true` 是后端那一半合进来之前的样子：档案不带 `protocol`，请求体不认 `protocol`。
 *
 * 写的那一半照接口约定：`protocol` 不给就**保留原值**，新建那一档默认 `"openai"`；不是这两种就 422。
 */
function backend({ profiles, old = false }: { profiles: Profile[]; old?: boolean }) {
  const state = { profiles: profiles.map((one) => (old ? withoutProtocol(one) : one)) };
  const sent: Sent[] = [];
  const allowed = old ? OLD_PROVIDER_FIELDS : PROVIDER_FIELDS;
  const view = () => ({
    models: state.profiles
      .filter((one) => one.enabled)
      .flatMap((one) =>
        one.enabledModels.map((model) => ({ qualified: `${one.id}:${model}`, profileId: one.id, providerName: one.name, model })),
      ),
    model: null,
    modelStatus: { usable: false, reason: "这本书还没有选择模型" },
    embeddingModel: null,
    embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
    reasoningEffort: "medium",
    configPath: "/Users/an/.config/navelstar/settings.json",
    profiles: state.profiles,
  });
  const strict = (body: Record<string, unknown>) => {
    const extra = Object.keys(body).filter((field) => !allowed.includes(field));
    if (extra.length > 0) return json(422, { detail: `Extra inputs are not permitted: ${extra.join(", ")}` });
    if (body.protocol !== undefined && body.protocol !== "openai" && body.protocol !== "anthropic") {
      return json(422, { detail: "protocol 只能是 openai 或 anthropic" });
    }
    return null;
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>);
      if (method !== "GET") sent.push({ method, url, body });

      if (url.endsWith("/settings/model")) return json(200, view());
      if (url.endsWith("/search/index")) return json(200, indexStatus());

      if (url.endsWith("/settings/provider") && method === "PUT") {
        const refused = strict(body);
        if (refused !== null) return refused;
        let target = state.profiles.find((one) => one.id === body.profileId);
        if (target === undefined) {
          target = {
            id: String(body.profileId),
            name: typeof body.name === "string" ? body.name : "新档案",
            baseUrl: "",
            apiKey: { configured: false, hint: null },
            enabledModels: [],
            availableModels: [],
            keyless: false,
            enabled: true,
            ...(old ? {} : { protocol: "openai" as const }),
          };
          state.profiles.push(target);
        }
        if (typeof body.name === "string") target.name = body.name;
        target.baseUrl = String(body.baseUrl);
        target.enabledModels = body.enabledModels as string[];
        target.keyless = body.keyless === true;
        if (typeof body.apiKey === "string") {
          target.apiKey = body.apiKey === "" ? { configured: false, hint: null } : { configured: true, hint: `…${body.apiKey.slice(-4)}` };
        }
        // 不给就保留原值。
        if (body.protocol !== undefined) target.protocol = body.protocol as ProviderProtocol;
        return json(200, { saved: true });
      }

      if (url.endsWith("/settings/provider/models") && method === "POST") {
        const refused = strict(body);
        if (refused !== null) return refused;
        const target = state.profiles.find((one) => one.id === body.profileId);
        if (target === undefined) return json(200, { models: [], error: "model_list_failed", reason: "找不到这个服务商档案" });
        // 没给就按存着的那一种问；老后端只会说 OpenAI 那一种。
        const via = (body.protocol as ProviderProtocol | undefined) ?? target.protocol ?? "openai";
        return json(200, { models: LISTED[via] });
      }

      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return { state, sent };
}

function withoutProtocol(profile: Profile): Profile {
  const { protocol: _dropped, ...rest } = profile;
  return rest;
}

const protocolRadio = (label: "OpenAI 兼容" | "Anthropic") =>
  within(screen.getByRole("radiogroup", { name: "协议" })).getByRole("radio", { name: label });
const baseUrlInput = () => screen.getByLabelText("Base URL");
const keyInput = () => screen.getByLabelText("API key");
const saveButton = () => screen.getByRole("button", { name: "保存" });
const providerWrites = (sent: Sent[]) => sent.filter((one) => one.url.endsWith("/settings/provider"));
const pulls = (sent: Sent[]) => sent.filter((one) => one.url.endsWith("/settings/provider/models"));

/** 档案列表里那一行，按档案名认（名字是作者屏幕上那几个字，不是下标）。 */
async function rowOf(name: string): Promise<HTMLElement> {
  const row = (await screen.findByRole("radio", { name })).closest("li");
  if (row === null) throw new Error(`「${name}」不在列表的一行里`);
  return row;
}

/** 这一块里那个协议图标（`ProtocolIcon` 画的那一个）。 */
function markIn(scope: HTMLElement): SVGElement {
  const mark = scope.querySelector<SVGElement>("svg[data-mark]");
  if (mark === null) throw new Error("这里没有协议图标");
  return mark;
}

async function look(name: string, url: string) {
  render(<ModelPanel />);
  fireEvent.click(await screen.findByRole("radio", { name }));
  await waitFor(() => expect(baseUrlInput()).toHaveValue(url));
}

async function startEditing() {
  fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
  await waitFor(() => expect(baseUrlInput()).toBeEnabled());
}

async function saved() {
  await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
}

describe("协议：「看」锁着，「编辑」里能改", () => {
  it("「看」：两颗都锁着，停在存着的那一种，没有那句提示；「编辑档案」之后能点，提示出来", async () => {
    /*
      证伪：「看状态下协议没锁」（两颗的 `disabled` 拿掉）——红在第一句 `toBeDisabled()`。
    */
    backend({ profiles: [official(), relay()] });
    await look(RELAY, RELAY_URL);

    expect(protocolRadio("Anthropic")).toBeChecked();
    expect(protocolRadio("OpenAI 兼容")).not.toBeChecked();
    expect(protocolRadio("Anthropic")).toBeDisabled();
    expect(protocolRadio("OpenAI 兼容")).toBeDisabled();
    // 和地址、key 同一道锁。
    expect(baseUrlInput()).toBeDisabled();
    expect(screen.queryByText(PROTOCOL_HINT)).toBeNull();

    await startEditing();

    expect(protocolRadio("Anthropic")).toBeEnabled();
    expect(protocolRadio("OpenAI 兼容")).toBeEnabled();
    expect(screen.getByText(PROTOCOL_HINT)).toBeInTheDocument();
  });

  it("「编辑」里切成 Anthropic 保存：PUT 带 `protocol: \"anthropic\"`，读回来停在 Anthropic、回到「看」锁上", async () => {
    /*
      证伪：「保存不带 protocol」（`save()` 里那一格拿掉）——红在请求体逐字比那一句；后端那一档也还是 openai。
    */
    const { sent, state } = backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();

    fireEvent.click(protocolRadio("Anthropic"));
    expect(protocolRadio("Anthropic")).toBeChecked();
    fireEvent.click(saveButton());
    await saved();

    expect(providerWrites(sent).map((one) => one.body)).toEqual([
      {
        profileId: "profile-official",
        baseUrl: OFFICIAL_URL,
        apiKey: null,
        enabledModels: ["gpt-4o"],
        keyless: false,
        protocol: "anthropic",
      },
    ]);
    expect(state.profiles.find((one) => one.id === "profile-official")?.protocol).toBe("anthropic");
    await waitFor(() => expect(protocolRadio("Anthropic")).toBeDisabled());
    expect(protocolRadio("Anthropic")).toBeChecked();
  });

  it("「看」里勾一个模型保存：`protocol` 发存着的原值；「编辑」里切走再「取消」，草稿丢掉，发的还是原值", async () => {
    /*
      「看」的「保存」只存模型那一部分，同地址那一条：锁着只管得住手，管不住发出去的东西。

      证伪：
      - 「保存不带 protocol」——红在第一次逐字比；
      - 「取消不丢协议草稿」（`cancelEdit` 里不重设协议）——红在再进「编辑」时 Anthropic 那一颗没勾上；
      - 「看状态下发草稿」（发出去的不问 `editable`、一律用草稿）配上前一条——红在第二次逐字比。
    */
    const { sent } = backend({ profiles: [official(), relay()] });
    await look(RELAY, RELAY_URL);

    fireEvent.click(screen.getByRole("checkbox", { name: "claude-sonnet-4-5" }));
    fireEvent.click(saveButton());
    await saved();
    expect(providerWrites(sent).map((one) => one.body)).toEqual([
      {
        profileId: "profile-relay",
        baseUrl: RELAY_URL,
        apiKey: null,
        enabledModels: ["claude-opus-4-8", "claude-sonnet-4-5"],
        keyless: false,
        protocol: "anthropic",
      },
    ]);

    await startEditing();
    fireEvent.click(protocolRadio("OpenAI 兼容"));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(protocolRadio("Anthropic")).toBeChecked();
    await startEditing();
    expect(protocolRadio("Anthropic")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getByRole("checkbox", { name: "claude-sonnet-4-5" }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(providerWrites(sent)).toHaveLength(2));
    expect(providerWrites(sent)[1].body).toEqual({
      profileId: "profile-relay",
      baseUrl: RELAY_URL,
      apiKey: null,
      enabledModels: ["claude-opus-4-8"],
      keyless: false,
      protocol: "anthropic",
    });
  });
});

describe("协议：「获取模型列表」按哪一种去问", () => {
  it("「编辑」里切成 Anthropic 再拉：请求带 `protocol: \"anthropic\"`，回来的是那一套", async () => {
    /*
      证伪：「拉列表不带草稿协议」（拉取发存着的那一种）——红在请求体那一句，列表里也出不来 Claude 那一套。
    */
    const { sent } = backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();

    fireEvent.click(protocolRadio("Anthropic"));
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));

    await waitFor(() => expect(pulls(sent)).toHaveLength(1));
    expect(pulls(sent)[0].body).toMatchObject({ profileId: "profile-official", baseUrl: OFFICIAL_URL, protocol: "anthropic" });
    expect(await screen.findByRole("checkbox", { name: "claude-haiku-4-5" })).toBeInTheDocument();
  });

  it("「看」里拉：按存着的那一种问", async () => {
    const { sent } = backend({ profiles: [official(), relay()] });
    await look(RELAY, RELAY_URL);

    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));

    await waitFor(() => expect(pulls(sent)).toHaveLength(1));
    expect(pulls(sent)[0].body).toMatchObject({ profileId: "profile-relay", baseUrl: RELAY_URL, protocol: "anthropic" });
    expect(await screen.findByRole("checkbox", { name: "claude-haiku-4-5" })).toBeInTheDocument();
  });

  it("「编辑」里按草稿协议拉回来的那张列表，「取消」之后「看」里不认", async () => {
    /*
      同一个地址、换了一种协议探回来的列表，说的是一个已经丢掉的配置——留在「看」里，作者会照着它勾模型存进这一档。
    */
    backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();
    fireEvent.click(protocolRadio("Anthropic"));
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    expect(await screen.findByRole("checkbox", { name: "claude-haiku-4-5" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("checkbox", { name: "claude-haiku-4-5" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "gpt-4.1" })).toBeInTheDocument();
  });
});

describe("协议：旧档案和老后端", () => {
  it("旧档案（后端没回 `protocol`）显示「OpenAI 兼容」；「看」里保存整格不发，老后端照存", async () => {
    /*
      老后端的请求体是 StrictRequest：多一格 `protocol` 就 422，作者连勾一个模型都存不进去。

      证伪：「后端没说也发 openai」（`protocolPart` 缺了也补 `"openai"`）——红在「已保存。」那一句（落成「没能保存：…」），
      请求体里也多出那一格。
    */
    const { sent } = backend({ profiles: [official(), relay()], old: true });
    await look(OFFICIAL, OFFICIAL_URL);

    expect(protocolRadio("OpenAI 兼容")).toBeChecked();
    expect(protocolRadio("Anthropic")).not.toBeChecked();

    fireEvent.click(screen.getByRole("checkbox", { name: "gpt-4.1" }));
    fireEvent.click(saveButton());
    await saved();
    expect(providerWrites(sent)[0].body).not.toHaveProperty("protocol");

    // 「看」里拉列表也不带。
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(pulls(sent)).toHaveLength(1));
    expect(pulls(sent)[0].body).not.toHaveProperty("protocol");
  });

  it("旧档案进「编辑」：也停在「OpenAI 兼容」，作者没点就照旧不发", async () => {
    const { sent } = backend({ profiles: [official(), relay()], old: true });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();

    expect(protocolRadio("OpenAI 兼容")).toBeChecked();
    fireEvent.click(saveButton());
    await saved();
    expect(providerWrites(sent)[0].body).not.toHaveProperty("protocol");
  });
});

describe("协议：换协议不算换服务商", () => {
  it("只换协议、不换地址：key 照旧（发 `null`），也不出「Base URL 变了」那句", async () => {
    /*
      同一家中转常常两种协议都给，地址和 key 都是同一份。把换协议也当成换了一家，作者切了一下协议，存着的那把 key
      就被清掉了。
    */
    const { sent, state } = backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();

    fireEvent.click(protocolRadio("Anthropic"));
    expect(screen.queryByText(OTHER_PROVIDER_KEY_NOTE)).toBeNull();
    fireEvent.click(saveButton());
    await saved();

    expect(providerWrites(sent)[0].body).toMatchObject({ apiKey: null, protocol: "anthropic" });
    expect(state.profiles.find((one) => one.id === "profile-official")?.apiKey).toEqual({ configured: true, hint: "…1234" });
  });

  it("地址和协议一起换：key 照旧由地址那一条清（发空串），那句提示照常挂着", async () => {
    const { sent } = backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();

    fireEvent.click(protocolRadio("Anthropic"));
    fireEvent.change(baseUrlInput(), { target: { value: "https://api.anthropic.com" } });
    expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument();
    fireEvent.click(saveButton());
    await saved();

    expect(providerWrites(sent)[0].body).toMatchObject({ apiKey: "", protocol: "anthropic", baseUrl: "https://api.anthropic.com" });
  });
});

describe("协议：列表上的小标、地址的空态示例、新建", () => {
  it("两种都挂图标小标：Anthropic 那一档是 Claude 的星芒，OpenAI 兼容那一档是 OpenAI 那朵花；名字在小标上，不并进单选钮", async () => {
    /*
      ~~说 Anthropic 的那一档挂个写着字的小标，OpenAI 兼容的不挂~~——作者 2026-10-05 看了截图：「带一个小标 claude 的那个
      * 号，OPENAI 兼容是 GPT 那个 icon」，两种都挂、换成图标。

      认图标按图形自己身上的 `data-mark`（`ProtocolIcon.tsx`），再比一次两行画出来的 SVG 不一样：只看外层的话，两种挂成
      同一个图形它也认不出来。

      证伪：「两种挂同一个图标」（`ProtocolIcon` 一律画星芒）——红在 OpenAI 那一行的 `data-mark` 上。
    */
    backend({ profiles: [official(), relay()] });
    render(<ModelPanel />);

    const relayRow = await rowOf(RELAY);
    const officialRow = await rowOf(OFFICIAL);
    expect(markIn(relayRow).getAttribute("data-mark")).toBe("claude");
    expect(markIn(officialRow).getAttribute("data-mark")).toBe("openai");
    expect(markIn(relayRow).innerHTML).not.toBe(markIn(officialRow).innerHTML);
    // 读屏听到的名字：`sr-only` 那几个字；鼠标停上去看到的是 `title`。图标本身不出声。
    expect(within(relayRow).getByText("Anthropic")).toBeInTheDocument();
    expect(within(officialRow).getByText("OpenAI 兼容")).toBeInTheDocument();
    expect(markIn(relayRow).closest("[title]")).toHaveAttribute("title", "Anthropic");
    expect(markIn(officialRow).closest("[title]")).toHaveAttribute("title", "OpenAI 兼容");
    expect(markIn(relayRow)).toHaveAttribute("aria-hidden", "true");
    expect(markIn(relayRow).querySelector("title")).toBeNull();
    // 小标在 `<label>` 外面：单选钮的名字一个字都没多。
    expect(screen.getByRole("radio", { name: RELAY })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: OFFICIAL })).toBeInTheDocument();
  });

  it("老后端没回协议的那一档：按「OpenAI 兼容」挂那朵花", async () => {
    backend({ profiles: [official(), relay()], old: true });
    render(<ModelPanel />);

    expect(markIn(await rowOf(RELAY)).getAttribute("data-mark")).toBe("openai");
    expect(within(await rowOf(RELAY)).getByText("OpenAI 兼容")).toBeInTheDocument();
  });

  it("详情里那两颗切换：字前面带同一个图标，单选钮的名字照旧只有那几个字", async () => {
    /*
      证伪：「两种挂同一个图标」——红在「OpenAI 兼容」那一颗的 `data-mark` 上。
    */
    backend({ profiles: [official(), relay()] });
    await look(RELAY, RELAY_URL);

    const openaiPill = protocolRadio("OpenAI 兼容").closest("label");
    const anthropicPill = protocolRadio("Anthropic").closest("label");
    if (openaiPill === null || anthropicPill === null) throw new Error("切换按钮不在 <label> 里");
    expect(markIn(anthropicPill).getAttribute("data-mark")).toBe("claude");
    expect(markIn(openaiPill).getAttribute("data-mark")).toBe("openai");
    // 名字逐字（`protocolRadio` 按名字精确认的，能认出来就是没多字）；图标在名字前面。
    expect(anthropicPill.textContent).toBe("Anthropic");
    expect(openaiPill.textContent).toBe("OpenAI 兼容");
    expect(markIn(anthropicPill).nextSibling?.textContent).toBe("Anthropic");
    expect(markIn(openaiPill).nextSibling?.textContent).toBe("OpenAI 兼容");
  });

  it("新建一档：落在「编辑」，默认「OpenAI 兼容」；切成 Anthropic，地址那一格的空态示例跟着换，保存带上它", async () => {
    const { sent, state } = backend({ profiles: [official()] });
    render(<ModelPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /新建档案/ }));
    await waitFor(() => expect(baseUrlInput()).toBeEnabled());

    // 新建那一下不带协议：后端给新档案的就是 openai。
    expect(providerWrites(sent)[0].body).not.toHaveProperty("protocol");
    await waitFor(() => expect(protocolRadio("OpenAI 兼容")).toBeChecked());
    expect(baseUrlInput()).toHaveAttribute("placeholder", baseUrlPlaceholder("openai"));

    fireEvent.click(protocolRadio("Anthropic"));
    expect(baseUrlInput()).toHaveAttribute("placeholder", "https://api.anthropic.com");
    fireEvent.change(baseUrlInput(), { target: { value: RELAY_URL } });
    fireEvent.change(keyInput(), { target: { value: "sk-ant-0000" } });
    fireEvent.click(saveButton());
    await saved();

    expect(providerWrites(sent)[1].body).toMatchObject({ baseUrl: RELAY_URL, apiKey: "sk-ant-0000", protocol: "anthropic" });
    expect(state.profiles[1].protocol).toBe("anthropic");
  });
});
