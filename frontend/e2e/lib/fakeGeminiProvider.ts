import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 本地假 Gemini Developer API 服务商（`/v1beta/models`、流式 `/v1beta/models/{model}:streamGenerateContent`、
 * 非流式 `/v1beta/models/{model}:generateContent`），照 `fakeChatProvider.ts` 的规矩起。
 *
 * 只跑本机回环、不连真服务、只接假 key；记下每一次请求里的 `x-goog-api-key`、网址有没有夹带 `?key=`、
 * `systemInstruction`、`tools`（连参数 schema）、`generationConfig.thinkingConfig` 和工具回包 `functionResponse`。
 */

export type GeminiToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type GeminiUsageMetadata = {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  totalTokenCount?: number;
};

export type GeminiModelListSeen = {
  url: string;
  apiKeyHeader: string | null;
  hasKeyQuery: boolean;
};

export type GeminiSeen = {
  model: string;
  stream: boolean;
  url: string;
  apiKeyHeader: string | null;
  hasKeyQuery: boolean;
  systemInstruction: string[];
  tools: string[];
  toolSchemas: Record<string, unknown>;
  thinkingConfig: Record<string, unknown> | null;
  functionResponses: { id: string | null; name: string; response: unknown }[];
  contents: unknown[];
  at: number;
};

export type GeminiTitleSeen = {
  model: string;
  text: string;
  at: number;
};

export type FakeGeminiProvider = {
  readonly baseUrl: string;
  /** 每一次 `GET /v1beta/models`。 */
  readonly modelListRequests: GeminiModelListSeen[];
  /** 每一次对话生成请求（不含后台起标题）。 */
  readonly seen: GeminiSeen[];
  /** 后台起标题那几次请求。 */
  readonly titleSeen: GeminiTitleSeen[];
  /** 每一轮头一次被问（最后一条用户文本之后还没有 `functionResponse`）时调这个工具；`null` 还原。 */
  toolCall(call: GeminiToolCall | null): void;
  /** 回复的正文（`null` 还原成「收到（模型名）。」）。 */
  say(text: string | null): void;
  /** 思考文字（作为 `{ text, thought: true }` 块流出来；`null` 不吐思考块）。 */
  thought(text: string | null): void;
  /** 收尾那一块带的 `usageMetadata`；`null` 不带。 */
  usage(value: GeminiUsageMetadata | null): void;
  close(): Promise<void>;
};

type RawPart = {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name?: string; response?: unknown };
};

type RawContent = {
  role?: string;
  parts?: RawPart[];
};

type RawTool = {
  functionDeclarations?: {
    name?: string;
    description?: string;
    parameters?: unknown;
    parametersJsonSchema?: unknown;
    parameters_json_schema?: unknown;
  }[];
};

type RawGenerateBody = {
  systemInstruction?: { role?: string; parts?: RawPart[] };
  contents?: RawContent[];
  tools?: RawTool[];
  toolConfig?: unknown;
  generationConfig?: {
    thinkingConfig?: Record<string, unknown>;
    [key: string]: unknown;
  };
};

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (part: Buffer) => chunks.push(part));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function headerValue(request: IncomingMessage, name: string): string | null {
  const raw = request.headers[name.toLowerCase()];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw.join(", ");
  return null;
}

function hasTextPart(content: RawContent): boolean {
  return (content.parts ?? []).some((part) => typeof part.text === "string");
}

function hasFunctionResponse(content: RawContent): boolean {
  return (content.parts ?? []).some((part) => part.functionResponse !== undefined);
}

function allTextIn(contents: readonly RawContent[]): string {
  return contents
    .flatMap((content) => (content.parts ?? []).map((part) => (typeof part.text === "string" ? part.text : "")))
    .join("\n");
}

function sse(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export async function startFakeGeminiProvider(
  models: readonly string[],
  options?: { excludedModels?: readonly string[] },
): Promise<FakeGeminiProvider> {
  const excluded = options?.excludedModels ?? ["text-embedding-004"];
  const modelListRequests: GeminiModelListSeen[] = [];
  const seen: GeminiSeen[] = [];
  const titleSeen: GeminiTitleSeen[] = [];

  let configuredTool: GeminiToolCall | null = null;
  let saying: string | null = null;
  let thinking: string | null = "先看一眼这一章和设定卡。";
  let usageMeta: GeminiUsageMetadata | null = {
    promptTokenCount: 1200,
    candidatesTokenCount: 60,
    thoughtsTokenCount: 20,
    cachedContentTokenCount: 800,
    totalTokenCount: 1280,
  };

  const handleGenerate = (
    request: IncomingMessage,
    response: ServerResponse,
    rawUrl: string,
    model: string,
    stream: boolean,
    raw: string,
  ) => {
    const parsedUrl = new URL(rawUrl, "http://127.0.0.1");
    const body = JSON.parse(raw) as RawGenerateBody;
    const contents = body.contents ?? [];
    const declarations = (body.tools ?? []).flatMap((tool) => tool.functionDeclarations ?? []);
    const tools = declarations.map((decl) => decl.name).filter((name): name is string => typeof name === "string");
    const toolSchemas: Record<string, unknown> = {};
    for (const decl of declarations) {
      if (typeof decl.name === "string") {
        toolSchemas[decl.name] = decl.parametersJsonSchema ?? decl.parameters_json_schema ?? decl.parameters ?? null;
      }
    }
    const systemInstruction = (body.systemInstruction?.parts ?? [])
      .map((part) => part.text)
      .filter((text): text is string => typeof text === "string");
    const functionResponses: { id: string | null; name: string; response: unknown }[] = [];
    for (const content of contents) {
      for (const part of content.parts ?? []) {
        if (part.functionResponse !== undefined) {
          functionResponses.push({
            id: part.functionResponse.id ?? null,
            name: part.functionResponse.name ?? "",
            response: part.functionResponse.response ?? null,
          });
        }
      }
    }

    const joinedText = allTextIn(contents);
    // 后台起标题（`backend/thread_title.py`）：不带工具、正文里有「【现在的标题】」「【AI 这一轮的回答】」，照假 OpenAI 服务回保持原样。
    if (tools.length === 0 && joinedText.includes("【现在的标题】") && joinedText.includes("【AI 这一轮的回答】")) {
      titleSeen.push({ model, text: joinedText, at: Date.now() });
      const payload = {
        candidates: [
          {
            content: { role: "model", parts: [{ text: JSON.stringify({ keep: true, title: "" }) }] },
            finishReason: "STOP",
          },
        ],
        modelVersion: model,
      };
      if (stream) {
        response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
        response.end(sse(payload));
      } else {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(payload));
      }
      return;
    }

    seen.push({
      model,
      stream,
      url: rawUrl,
      apiKeyHeader: headerValue(request, "x-goog-api-key"),
      hasKeyQuery: parsedUrl.searchParams.has("key"),
      systemInstruction,
      tools,
      toolSchemas,
      thinkingConfig: body.generationConfig?.thinkingConfig ?? null,
      functionResponses,
      contents,
      at: Date.now(),
    });

    // 找最后一条用户文本所在位置：之后还没收到 `functionResponse` 就是这一轮第一次问，先调工具。
    let lastUserTextIndex = -1;
    contents.forEach((content, index) => {
      if ((content.role ?? "user") === "user" && hasTextPart(content)) lastUserTextIndex = index;
    });
    const answeredTool = contents.slice(lastUserTextIndex + 1).some((content) => hasFunctionResponse(content));

    if (configuredTool !== null && tools.length > 0 && !answeredTool) {
      const parts: Record<string, unknown>[] = [];
      if (thinking !== null) parts.push({ text: thinking, thought: true });
      parts.push({
        functionCall: {
          id: configuredTool.id,
          name: configuredTool.name,
          args: configuredTool.args,
        },
      });
      const payload: Record<string, unknown> = {
        candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }],
        modelVersion: model,
        ...(usageMeta === null ? {} : { usageMetadata: usageMeta }),
      };
      if (stream) {
        response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
        response.end(sse(payload));
      } else {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(payload));
      }
      return;
    }

    const answerText = saying ?? `收到（${model}）。`;
    if (stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      if (thinking !== null) {
        response.write(
          sse({
            candidates: [{ content: { role: "model", parts: [{ text: thinking, thought: true }] } }],
            modelVersion: model,
          }),
        );
      }
      response.end(
        sse({
          candidates: [{ content: { role: "model", parts: [{ text: answerText }] }, finishReason: "STOP" }],
          modelVersion: model,
          ...(usageMeta === null ? {} : { usageMetadata: usageMeta }),
        }),
      );
      return;
    }

    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        candidates: [{ content: { role: "model", parts: [{ text: answerText }] }, finishReason: "STOP" }],
        modelVersion: model,
        ...(usageMeta === null ? {} : { usageMetadata: usageMeta }),
      }),
    );
  };

  const server: Server = createServer((request, response) => {
    const rawUrl = request.url ?? "/";
    const parsed = new URL(rawUrl, "http://127.0.0.1");

    if (request.method === "GET" && /^\/v1(?:beta)?\/models$/.test(parsed.pathname)) {
      modelListRequests.push({
        url: rawUrl,
        apiKeyHeader: headerValue(request, "x-goog-api-key"),
        hasKeyQuery: parsed.searchParams.has("key"),
      });
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          models: [
            ...models.map((name) => ({
              name: `models/${name}`,
              displayName: name,
              supportedGenerationMethods: ["generateContent", "countTokens"],
            })),
            ...excluded.map((name) => ({
              name: `models/${name}`,
              displayName: name,
              supportedGenerationMethods: ["embedContent"],
            })),
          ],
        }),
      );
      return;
    }

    const match = /^\/v1(?:beta)?\/models\/([^:/]+):(streamGenerateContent|generateContent)$/.exec(parsed.pathname);
    if (request.method === "POST" && match !== null) {
      const model = decodeURIComponent(match[1]);
      const stream = match[2] === "streamGenerateContent";
      void readBody(request).then(
        (raw) => handleGenerate(request, response, rawUrl, model, stream, raw),
        () => {
          if (!response.headersSent) response.writeHead(400);
          response.end();
        },
      );
      return;
    }

    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { code: 404, message: `unknown route ${request.method} ${parsed.pathname}` } }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    modelListRequests,
    seen,
    titleSeen,
    toolCall(call) {
      configuredTool = call;
    },
    say(text) {
      saying = text;
    },
    thought(text) {
      thinking = text;
    },
    usage(value) {
      usageMeta = value;
    },
    close() {
      return new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}
