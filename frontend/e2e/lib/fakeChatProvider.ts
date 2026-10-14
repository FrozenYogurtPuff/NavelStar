import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 一个本地的 OpenAI 兼容服务商（`/v1/models`、流式 `/v1/chat/completions`），**记下每一次对话请求里的 `model` 和 `reasoning_effort`**。
 *
 * 用它问「这一轮真用的是哪个模型」：浏览器 → vite → uvicorn 一条都不拦，uvicorn 往外那一跳敲的是这里的真端口，收到什么由这里记。和
 * `profile-view-edit.spec.ts` 的那个假服务商同一个意思：不起真模型、不出本机。
 *
 * 回话带的 `model` 就是请求里的那个（真服务商回包里的 model 名就是它用的那一个）；`served` 给了就换成它，问「回包里的名字和请求的不一样」。
 * `hold` 打开时回话先吐一句、再停在闸上，`release()` 才说完——拿来做「生成中」。
 */
export type ChatSeen = { model: string; effort: string | null; at: number; closed: boolean };

export type FakeChatProvider = {
  readonly baseUrl: string;
  /** 每一次 `POST /v1/chat/completions`，按到达先后。 */
  readonly seen: ChatSeen[];
  /** 之后到的对话请求先停在闸上（吐完头一句之后）。 */
  hold(): void;
  /** 放闸：停着的都说完，之后的也不再停。 */
  release(): void;
  /** 回包里的 model 名换成这个（`null` 还原成照请求回）。 */
  serve(name: string | null): void;
  close(): Promise<void>;
};

const chunk = (model: string, delta: Record<string, unknown> | null, finish: string | null = null) =>
  `data: ${JSON.stringify({
    id: "fake",
    object: "chat.completion.chunk",
    created: 0,
    model,
    choices: delta === null ? [] : [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

export async function startFakeChatProvider(models: readonly string[]): Promise<FakeChatProvider> {
  const seen: ChatSeen[] = [];
  let holding = false;
  let served: string | null = null;
  const waiting: (() => void)[] = [];

  const answer = async (request: IncomingMessage, response: ServerResponse, raw: string) => {
    const body = JSON.parse(raw) as { model: string; reasoning_effort?: string };
    const one: ChatSeen = { model: body.model, effort: body.reasoning_effort ?? null, at: Date.now(), closed: false };
    seen.push(one);
    request.on("close", () => {
      if (!response.writableEnded) one.closed = true;
    });
    const name = served ?? body.model;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(chunk(name, { role: "assistant", content: `收到（${name}）` }));
    if (holding) await new Promise<void>((done) => waiting.push(done));
    if (response.destroyed) return;
    response.write(chunk(name, { content: "。" }));
    response.write(chunk(name, {}, "stop"));
    response.end("data: [DONE]\n\n");
  };

  const server: Server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: models.map((id) => ({ id, object: "model", created: 0, owned_by: "e2e" })) }));
      return;
    }
    if (request.method === "POST" && request.url === "/v1/chat/completions") {
      let raw = "";
      request.on("data", (part) => (raw += part));
      request.on("end", () => void answer(request, response, raw));
      return;
    }
    response.writeHead(404, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "not here" } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      for (const done of waiting.splice(0)) done();
    },
    serve: (name) => {
      served = name;
    },
    close: () =>
      new Promise<void>((done) => {
        for (const go of waiting.splice(0)) go();
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
