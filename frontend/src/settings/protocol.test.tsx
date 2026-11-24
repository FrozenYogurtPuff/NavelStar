import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ProviderProtocol } from "../api/providerProtocol";
import { organizerStatus } from "./organizerStatus.fixture";
import { ModelPanel } from "./ModelPanel";
import { baseUrlPlaceholder, OTHER_PROVIDER_KEY_NOTE } from "./panel";

/**
 * 服务商档案的「协议」（作者 2026-10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个 endpoint 格式选项，
 * 可以选择是哪种类型的协议」）。
 *
 * 夹具照真后端（`acf5efa` 合进来的那一半）的形状写，不多一格：
 * - `GET /settings/model` 的 `profiles[]` 每一档都带 `protocol: "openai" | "anthropic" | "gemini"`；
 * - `PUT /settings/provider` 请求体的 `protocol` 可选：不给保留原值，新建默认 `"openai"`；
 * - `POST /settings/provider/models` 请求体的 `protocol` 可选：编辑里没存的草稿按它拉。
 *
 * 真后端那一头（存下去、刷新读回来、拉列表发出去的请求体）在 `e2e/protocol-select.spec.ts`。
 *
 * ~~另有一份「老后端」：档案不带 `protocol`，请求体多一格 `protocol` 就 422~~ —— 后端合进来之后拆了：前后端一起出包，
 * 不会有「新前端配老后端」，「后端没回就整格不发」那一层连同它的两条测试一起删了。
 *
 * 每一条上面写着它要红的那条变异。
 */

const RELAY = "中转站";
const OFFICIAL = "OpenAI 正式";
const GEMINI = "Gemini 正式";
const RELAY_URL = "https://relay.example.com";
const OFFICIAL_URL = "https://api.openai.com/v1";
const GEMINI_URL = "https://generativelanguage.googleapis.com";

type Profile = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: { configured: boolean; hint: string | null };
  enabledModels: string[];
  availableModels: string[];
  keyless: boolean;
  enabled: boolean;
  protocol: ProviderProtocol;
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

function geminiProfile(): Profile {
  return {
    id: "profile-gemini",
    name: GEMINI,
    baseUrl: GEMINI_URL,
    apiKey: { configured: true, hint: "…7a7a" },
    enabledModels: ["gemini-2.5-flash"],
    availableModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
    keyless: false,
    enabled: true,
    protocol: "gemini",
  };
}

/** 请求体认的那几格（后端 `ProviderSettingsBody`）。多一格就是 StrictRequest 的 422。 */
const PROVIDER_FIELDS = ["profileId", "name", "baseUrl", "apiKey", "enabledModels", "keyless", "protocol"];

/** 「获取模型列表」按哪种协议去问，回哪一套：看列表就知道问的是哪一种。 */
const LISTED: Record<ProviderProtocol, string[]> = {
  openai: ["gpt-4o", "gpt-4.1", "gpt-5.1"],
  anthropic: ["claude-opus-4-8", "claude-sonnet-4-5", "claude-haiku-4-5"],
  gemini: ["gemini-2.5-pro", "gemini-2.5-flash"],
};

/**
 * 一个有记忆的后端。写的那一半照真后端：`protocol` 不给就**保留原值**，新建那一档默认 `"openai"`；不是这两种就 422。
 */
function backend({ profiles }: { profiles: Profile[] }) {
  const state = { profiles };
  const sent: Sent[] = [];
  const allowed = PROVIDER_FIELDS;
  const view = () => ({
    models: state.profiles
      .filter((one) => one.enabled)
      .flatMap((one) =>
        one.enabledModels.map((model) => ({ qualified: `${one.id}:${model}`, profileId: one.id, providerName: one.name, model })),
      ),
    model: null,
    modelStatus: { usable: false, reason: "这本书还没有选择模型" },
    organizerModel: null,
    organizerReasoningEffort: null,
    organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
    writerModel: null,
    writerReasoningEffort: null,
    writerModelStatus: { usable: true, reason: null },
    reasoningEffort: "medium",
    configPath: "/Users/an/.config/navelstar/settings.json",
    profiles: state.profiles,
  });
  const strict = (body: Record<string, unknown>) => {
    const extra = Object.keys(body).filter((field) => !allowed.includes(field));
    if (extra.length > 0) return json(422, { detail: `Extra inputs are not permitted: ${extra.join(", ")}` });
    if (body.protocol !== undefined && body.protocol !== "openai" && body.protocol !== "anthropic" && body.protocol !== "gemini") {
      return json(422, { detail: "protocol 只能是 openai、anthropic 或 gemini" });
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
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());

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
            protocol: "openai",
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
        // 没给就按存着的那一种问。
        const via = (body.protocol as ProviderProtocol | undefined) ?? target.protocol;
        return json(200, { models: LISTED[via] });
      }

      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return { state, sent };
}

const protocolRadio = (label: "OpenAI 兼容" | "Anthropic" | "Gemini") =>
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

/*
  作者 2026-10-05 删掉的那一句：「Anthropic 填 https://api.anthropic.com 或中转站给的地址；OpenAI 兼容的地址一般以 /v1 结尾。」
  断「不在」只取句子中间认得出的几段，不带首尾标点（整句去比的话，哪天标点一改，这条就恒绿）。
*/
const DROPPED_HINT = ["Anthropic 填", "中转站给的地址", "一般以 /v1 结尾"];

function expectNoHint() {
  const shown = document.body.textContent ?? "";
  for (const piece of DROPPED_HINT) expect(shown).not.toContain(piece);
}

describe("协议：「看」锁着，「编辑」里能改", () => {
  it("「看」：两颗都锁着，停在存着的那一种；「编辑档案」之后能点。两种状态下都没有那句地址提示", async () => {
    /*
      证伪：
      - 「看状态下协议没锁」（两颗的 `disabled` 拿掉）——红在第一句 `toBeDisabled()`；
      - 「提示还在」（「编辑」里那一句放回去）——红在最后那句 `expectNoHint()`。

      ~~「编辑档案」之后提示出来~~ —— 作者 2026-10-05：「删去 Anthropic 填 https://api.anthropic.com 或中转站给的地址；
      OpenAI 兼容的地址一般以 /v1 结尾。」两种状态下都不许有它。
    */
    backend({ profiles: [official(), relay()] });
    await look(RELAY, RELAY_URL);

    expect(protocolRadio("Anthropic")).toBeChecked();
    expect(protocolRadio("OpenAI 兼容")).not.toBeChecked();
    expect(protocolRadio("Gemini")).not.toBeChecked();
    expect(protocolRadio("Anthropic")).toBeDisabled();
    expect(protocolRadio("OpenAI 兼容")).toBeDisabled();
    expect(protocolRadio("Gemini")).toBeDisabled();
    // 和地址、key 同一道锁。
    expect(baseUrlInput()).toBeDisabled();
    expectNoHint();

    await startEditing();

    expect(protocolRadio("Anthropic")).toBeEnabled();
    expect(protocolRadio("OpenAI 兼容")).toBeEnabled();
    expect(protocolRadio("Gemini")).toBeEnabled();
    expectNoHint();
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

describe("协议：「OpenAI 兼容」那一档也一律带上", () => {
  /*
    ~~「协议：旧档案和老后端」那两条（后端没回 `protocol` 就显示「OpenAI 兼容」、保存和拉列表整格不发）~~ —— 后端合进来
    之后删了：前后端一起出包，不会有「新前端配老后端」；回包缺 `protocol` 现在是坏回包，整份拒绝
    （`api/settings.test.ts`「`protocol` 缺席就拒绝」）。换成下面这一条：拆掉那一层之后，存着的是 openai 也照样发。
  */
  it("「看」里勾一个模型保存、拉列表：都带 `protocol: \"openai\"`", async () => {
    /*
      证伪：「保存不带 protocol」——红在请求体逐字比那一句。
    */
    const { sent } = backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    expect(protocolRadio("OpenAI 兼容")).toBeChecked();

    fireEvent.click(screen.getByRole("checkbox", { name: "gpt-4.1" }));
    fireEvent.click(saveButton());
    await saved();
    expect(providerWrites(sent).map((one) => one.body)).toEqual([
      {
        profileId: "profile-official",
        baseUrl: OFFICIAL_URL,
        apiKey: null,
        enabledModels: ["gpt-4o", "gpt-4.1"],
        keyless: false,
        protocol: "openai",
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(pulls(sent)).toHaveLength(1));
    expect(pulls(sent)[0].body).toMatchObject({ protocol: "openai" });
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
  it("三种都挂图标小标：Anthropic 是星芒、OpenAI 兼容是那朵花、Gemini 是四角星；名字在小标上，不并进单选钮", async () => {
    /*
      ~~说 Anthropic 的那一档挂个写着字的小标，OpenAI 兼容的不挂~~——作者 2026-10-05 看了截图：「带一个小标 claude 的那个
      * 号，OPENAI 兼容是 GPT 那个 icon」，两种都挂、换成图标。作者 11-24 加第三种 Gemini，同规矩挂四角星。

      认图标按图形自己身上的 `data-mark`（`ProtocolIcon.tsx`），再比一次三行画出来的 SVG 互不一样：只看外层的话，挂成
      同一个图形它也认不出来。

      证伪：「挂同一个图标」（`ProtocolIcon` 一律画星芒）——红在 OpenAI / Gemini 那一行的 `data-mark` 上。
    */
    backend({ profiles: [official(), relay(), geminiProfile()] });
    render(<ModelPanel />);

    const relayRow = await rowOf(RELAY);
    const officialRow = await rowOf(OFFICIAL);
    const geminiRow = await rowOf(GEMINI);
    expect(markIn(relayRow).getAttribute("data-mark")).toBe("claude");
    expect(markIn(officialRow).getAttribute("data-mark")).toBe("openai");
    expect(markIn(geminiRow).getAttribute("data-mark")).toBe("gemini");
    expect(markIn(relayRow).innerHTML).not.toBe(markIn(officialRow).innerHTML);
    expect(markIn(geminiRow).innerHTML).not.toBe(markIn(relayRow).innerHTML);
    expect(markIn(geminiRow).innerHTML).not.toBe(markIn(officialRow).innerHTML);
    // 读屏听到的名字：`sr-only` 那几个字；鼠标停上去看到的是 `title`。图标本身不出声。
    expect(within(relayRow).getByText("Anthropic")).toBeInTheDocument();
    expect(within(officialRow).getByText("OpenAI 兼容")).toBeInTheDocument();
    expect(within(geminiRow).getByText("Gemini")).toBeInTheDocument();
    expect(markIn(relayRow).closest("[title]")).toHaveAttribute("title", "Anthropic");
    expect(markIn(officialRow).closest("[title]")).toHaveAttribute("title", "OpenAI 兼容");
    expect(markIn(geminiRow).closest("[title]")).toHaveAttribute("title", "Gemini");
    expect(markIn(relayRow)).toHaveAttribute("aria-hidden", "true");
    expect(markIn(geminiRow)).toHaveAttribute("aria-hidden", "true");
    expect(markIn(relayRow).querySelector("title")).toBeNull();
    expect(markIn(geminiRow).querySelector("title")).toBeNull();
    // 小标在 `<label>` 外面：单选钮的名字一个字都没多。
    expect(screen.getByRole("radio", { name: RELAY })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: OFFICIAL })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: GEMINI })).toBeInTheDocument();
  });

  /*
    ~~「老后端没回协议的那一档：按「OpenAI 兼容」挂那朵花」~~ —— 后端合进来之后删了：生成的类型里 `protocol` 是必有的，
    每一档都带着它，小标照它挂；回包缺这一格是坏回包，整份拒绝，那一行根本画不出来（`api/settings.test.ts`）。
  */

  it("详情里那三颗切换：字前面带同一个图标，单选钮的名字照旧只有那几个字", async () => {
    /*
      证伪：「挂同一个图标」——红在「OpenAI 兼容」「Gemini」那一颗的 `data-mark` 上。
    */
    backend({ profiles: [official(), relay(), geminiProfile()] });
    await look(RELAY, RELAY_URL);

    const openaiPill = protocolRadio("OpenAI 兼容").closest("label");
    const anthropicPill = protocolRadio("Anthropic").closest("label");
    const geminiPill = protocolRadio("Gemini").closest("label");
    if (openaiPill === null || anthropicPill === null || geminiPill === null) throw new Error("切换按钮不在 <label> 里");
    expect(markIn(anthropicPill).getAttribute("data-mark")).toBe("claude");
    expect(markIn(openaiPill).getAttribute("data-mark")).toBe("openai");
    expect(markIn(geminiPill).getAttribute("data-mark")).toBe("gemini");
    // 名字逐字（`protocolRadio` 按名字精确认的，能认出来就是没多字）；图标在名字前面。
    expect(anthropicPill.textContent).toBe("Anthropic");
    expect(openaiPill.textContent).toBe("OpenAI 兼容");
    expect(geminiPill.textContent).toBe("Gemini");
    expect(markIn(anthropicPill).nextSibling?.textContent).toBe("Anthropic");
    expect(markIn(openaiPill).nextSibling?.textContent).toBe("OpenAI 兼容");
    expect(markIn(geminiPill).nextSibling?.textContent).toBe("Gemini");
  });

  it("第三种协议 Gemini（作者 11-24）：切成 Gemini 后空态示例也是 https://api.example.com（不写官方域名）、拉列表带 gemini、保存读回来停在 Gemini 并锁上", async () => {
    /*
      证伪：
      - 「Gemini 空态示例写成官方地址」——红在写死的 `https://api.example.com` 这一句（CONTROL 11-24 照作者 10-05 更正）；
      - 「拉列表或保存不带 gemini」——红在请求体逐字比。
    */
    const { sent, state } = backend({ profiles: [official(), relay()] });
    await look(OFFICIAL, OFFICIAL_URL);
    await startEditing();

    fireEvent.click(protocolRadio("Gemini"));
    expect(protocolRadio("Gemini")).toBeChecked();
    expect(baseUrlInput()).toHaveAttribute("placeholder", "https://api.example.com");
    // 只换协议不换地址：key 照旧，不出「Base URL 变了」。
    expect(screen.queryByText(OTHER_PROVIDER_KEY_NOTE)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(pulls(sent)).toHaveLength(1));
    expect(pulls(sent)[0].body).toMatchObject({ profileId: "profile-official", baseUrl: OFFICIAL_URL, protocol: "gemini" });
    expect(await screen.findByRole("checkbox", { name: "gemini-2.5-pro" })).toBeInTheDocument();

    fireEvent.click(saveButton());
    await saved();
    expect(providerWrites(sent)[0].body).toEqual({
      profileId: "profile-official",
      baseUrl: OFFICIAL_URL,
      apiKey: null,
      enabledModels: ["gpt-4o"],
      keyless: false,
      protocol: "gemini",
    });
    expect(state.profiles.find((one) => one.id === "profile-official")?.protocol).toBe("gemini");
    await waitFor(() => expect(protocolRadio("Gemini")).toBeDisabled());
    expect(protocolRadio("Gemini")).toBeChecked();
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
    /*
      ~~Anthropic 时空态示例是 `https://api.anthropic.com`~~ —— 作者 2026-10-05：「Anthropic 的时候，placeholder 的域名依旧是
      api.example.com」。填到根、不带 `/v1`。写死这一串去比，不用 `baseUrlPlaceholder()` 算：拿同一个函数去比，示例改回去也不红。

      证伪：「Anthropic 空态还是 api.anthropic.com」——红在这一句。
    */
    expect(baseUrlInput()).toHaveAttribute("placeholder", "https://api.example.com");
    fireEvent.change(baseUrlInput(), { target: { value: RELAY_URL } });
    fireEvent.change(keyInput(), { target: { value: "sk-ant-0000" } });
    fireEvent.click(saveButton());
    await saved();

    expect(providerWrites(sent)[1].body).toMatchObject({ baseUrl: RELAY_URL, apiKey: "sk-ant-0000", protocol: "anthropic" });
    expect(state.profiles[1].protocol).toBe("anthropic");
  });
});

describe("协议：存完那一下读回来晚到，不许盖掉作者刚做的事", () => {
  /*
    10-07 门槛里 `e2e/protocol-select.spec.ts` 满负载偶发红（等满 180 秒，卡在点「OpenAI 兼容」：单选锁着）。根因在产品：
    「保存」先回 PUT、亮「已保存。」，**再**去读回设置（`GET /settings/model`），读回来之后一律把这一档放回「看」、草稿按读回来的
    重来一遍。作者在「已保存。」刚出来那一下点「编辑档案」、切协议——晚到的读回来把「编辑」盖回「看」，切好的协议冲回存着的那一种。

    这里把那一下读回来扣住，作者在扣着的时候进「编辑」、切协议，放开之后：还在「编辑」，切好的那一种还在，再存发的是它。

    变异：存完放回「看」不看作者动没动过（`current === startedFrom` 那一句）→ 红在「还在编辑」；读回来时作者在「编辑」也照样
    重来草稿（`savingFromEdit` 那一句）→ 红在「切好的那一种还在」。
  */
  it("「看」里存完、「已保存。」刚出来就点「编辑档案」切成 OpenAI 兼容：读回来之后还在「编辑」、还是 OpenAI 兼容，再存发的就是它", async () => {
    const { sent } = backend({ profiles: [relay(), official()] });
    const answer = globalThis.fetch;
    let hold: Promise<void> | null = null;
    let release = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if ((init?.method ?? "GET").toUpperCase() === "GET" && url.endsWith("/settings/model") && hold !== null) await hold;
        return answer(input, init);
      }),
    );
    await look(RELAY, RELAY_URL);
    expect(protocolRadio("Anthropic")).toBeChecked();

    // 「看」里按「保存」（只存模型那一部分）；PUT 回来、「已保存。」亮了，读回来扣在路上。
    hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(saveButton());
    await saved();
    expect(providerWrites(sent)).toHaveLength(1);

    // 作者这时候点「编辑档案」、切成 OpenAI 兼容。
    await startEditing();
    fireEvent.click(protocolRadio("OpenAI 兼容"));
    expect(protocolRadio("OpenAI 兼容")).toBeChecked();

    // 读回来到了：还在「编辑」，切好的那一种还在。
    release();
    hold = null;
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await act(async () => {
      for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText("编辑中")).toBeInTheDocument();
    expect(baseUrlInput()).toBeEnabled();
    expect(protocolRadio("OpenAI 兼容")).toBeChecked();
    expect(protocolRadio("Anthropic")).not.toBeChecked();

    // 再存：发的是切好的那一种，存完回到「看」。
    fireEvent.click(saveButton());
    await waitFor(() => expect(providerWrites(sent)).toHaveLength(2));
    expect(providerWrites(sent)[1].body).toMatchObject({ profileId: "profile-relay", protocol: "openai" });
    await waitFor(() => expect(baseUrlInput()).toBeDisabled());
    expect(protocolRadio("OpenAI 兼容")).toBeChecked();
  });
});
