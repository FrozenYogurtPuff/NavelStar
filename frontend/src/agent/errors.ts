/**
 * `/agent/chat` 的失败分流。
 *
 * 这条路上有四种失败长得像但要说完全不同的话，而且**说错话的代价不对称**：
 *
 * - `503 model_not_configured` —— 作者没配模型。对话面停用并说明；写作、历史
 *   版本、导入导出照常（后端实测五个写入端点 200），所以这一条**只停对话面**。
 * - `409` —— 这条脉络已经钉在另一个焦点上。作者能做的事：换回原来的焦点，或者
 *   在新焦点上开一条新脉络。
 * - `422 协作历史无法读取` —— 作品包里的协作记录这一版读不动。这一条**不许**
 *   提示作者「换个焦点」（换了也读不动，只会让他以为是自己钉错了），**不许**
 *   清作品包，那句话原样显示。
 * - 连不上 —— 后端没起。
 *
 * 409 与 422 都出现在「流开始之前」，长得最像；把 422 当成 409 处理，作者会去
 * 换焦点、换不好就去动作品包，而正确的做法是保留作品包联系支持人员。所以这里
 * 按**状态码加那句话本身**分，不按「反正都是流没开起来」合并。
 */

export type ChatFailureKind =
  | "model_not_configured"
  | "focus_conflict"
  | "history_unreadable"
  | "unreachable"
  | "other";

export type ChatFailure = {
  readonly kind: ChatFailureKind;
  /** 给作者看的那句话。服务端给了自己的措辞时，**原样**用它的。 */
  readonly message: string;
  /**
   * 作者接下来能做的事；`null` 表示没有作者自己能做的事。
   *
   * `history_unreadable` 永远是 `null`：这一条唯一正确的下一步在 `message`
   * 那句话里（保留作品包、联系支持人员），我们再补一句就是在猜。
   */
  readonly remedy: string | null;
  /** 这一类失败要不要把整个对话面停用（而不只是这一轮失败）。 */
  readonly disablesChat: boolean;
};

/** 协作历史读不动时服务端那句话的开头。整句由服务端给，这里只用来认出它。 */
const HISTORY_UNREADABLE_PREFIX = "协作历史无法读取";

type ErrorBody = { error?: unknown; detail?: unknown };

function detailOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const detail = (body as ErrorBody).detail;
  return typeof detail === "string" && detail !== "" ? detail : null;
}

function errorCodeOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const code = (body as ErrorBody).error;
  return typeof code === "string" && code !== "" ? code : null;
}

/**
 * @param status HTTP 状态码；`null` 表示请求根本没发出去 / 没有响应。
 * @param body   已经解析好的响应体，解析不了就传 `null`。
 */
export function classifyChatFailure(status: number | null, body: unknown): ChatFailure {
  if (status === null) {
    return {
      kind: "unreachable",
      message: "连不上本机后端。",
      remedy: "启动后端后再试一次。",
      disablesChat: false,
    };
  }

  if (status === 503 && errorCodeOf(body) === "model_not_configured") {
    return {
      kind: "model_not_configured",
      message: detailOf(body) ?? "未配置模型。",
      remedy: null,
      disablesChat: true,
    };
  }

  if (status === 409) {
    return {
      kind: "focus_conflict",
      message: detailOf(body) ?? "这条协作脉络已钉在另一个焦点上。",
      remedy: "回到原来的焦点接着说，或在这个焦点上开一条新的脉络。",
      disablesChat: false,
    };
  }

  const detail = detailOf(body);
  if (status === 422 && detail !== null && detail.startsWith(HISTORY_UNREADABLE_PREFIX)) {
    return {
      kind: "history_unreadable",
      message: detail,
      remedy: null,
      disablesChat: true,
    };
  }

  return {
    kind: "other",
    message: detail ?? errorCodeOf(body) ?? `服务返回了 ${status}。`,
    remedy: null,
    disablesChat: false,
  };
}
