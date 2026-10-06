import { manuscriptParagraphRanges } from "./manuscript";

/**
 * 改正文的提议自带的那一份草稿检查（P4，合同 `contracts/text-proposal-draft-issues.json`）。
 *
 * 后端每提一条改正文的提议，顺手跑一遍 `check_draft`：此刻还没登场 / 已经退场的人物
 * （~~称谓用错~~：作者 10-06 删了称谓，这一项检查一起去掉）。结果和提议存在**同一条**记录里（`item.payload.draftIssues`），所以卡上不必
 * 再调一次检查，AI 也不必把草稿写两遍（一次检查、一次提议）——那正是 P4 要治的毛病。
 *
 * ## 这一层只做两件事
 *
 * 读出来（形状不对就当没有），和**把偏移换算成段号**。判定一个字都不重做：哪一个人物
 * 此刻在不在场，是后端按时间投影算的，这边再算一遍就是第二份会漂的说法。
 *
 * ## 段号这一格为什么不简单
 *
 * 两处换算，少一处都会让屏幕上那个数字是错的：
 *
 * 1. **偏移的单位不一样。** 合同写的是「Python character offset」——Python 数的是
 *    **码点**，JS 的 `string.length` / `slice` 数的是 **UTF-16 码元**。BMP 之外的字
 *    （网文里的生僻字、异体字，以及表情）在 JS 里占两格、在 Python 里占一格，从那个字
 *    往后每一处偏移都要差。所以先把码点下标换成 UTF-16 下标再去切。
 * 2. **「第几段」得和作者屏幕上数的一样。** 用的是 `manuscriptParagraphRanges`——正文
 *    编辑器（`PlainTextManuscript`）自己排版用的那一刀，一个回车就是新的一段。
 *    `manuscript.ts` 里另有一个 `paragraphIndexAt`（空行分段），那是「光标落在第几段」
 *    报给上下文清单用的，拿它数的话，一段续写在编辑器里是五段、卡上却说「第 1 段」。
 */

/**
 * 后端 `check_draft` 报的两类（合同 `kinds`）。~~称谓那一类 `address_mismatch`~~：作者 10-06 删了称谓字段，后端这一项检查一起去掉；
 * 协作库里删称谓之前记下的那几条读到时当认不出的那种，不画（同别的认不出的）。
 */
export type DraftIssueKind = "not_yet_present" | "already_gone";

/**
 * 一条问题。
 *
 * `evidence` 上**只列这一层真的要用的三格**。读的时候不许按「键恰好这些」验型：
 * 后端哪一类多带几格（~~称谓那一类曾经多带 `speaker` / `addressee` / `expected` /
 * `source_card_id`~~），那一整类会被整类丢掉，而屏幕上只是少了几行，没有一处会报错。
 */
export type DraftIssue = {
  kind: DraftIssueKind;
  target: { id: string; name: string };
  message: string;
  evidence: { text: string; start: number; end: number };
};

const KINDS: readonly string[] = ["not_yet_present", "already_gone"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isDraftIssue(value: unknown): value is DraftIssue {
  if (!isRecord(value)) return false;
  const target = value["target"];
  const evidence = value["evidence"];
  return (
    typeof value["kind"] === "string" &&
    KINDS.includes(value["kind"]) &&
    typeof value["message"] === "string" &&
    isRecord(target) &&
    typeof target["id"] === "string" &&
    typeof target["name"] === "string" &&
    isRecord(evidence) &&
    typeof evidence["text"] === "string" &&
    typeof evidence["start"] === "number" &&
    typeof evidence["end"] === "number"
  );
}

/**
 * 这一条提议身上的问题清单。
 *
 * 没有这一格、不是数组、或者整条形状不对 → **空数组**，卡上什么都不显示。合同写的是
 * 「无问题时保留空数组」，所以「空」是一种正常答案，不是一种异常；认不出来的单条跳过，
 * 认得出的照旧显示——一条坏数据不该把同一批里好的几条一起吞掉。
 */
export function draftIssuesOf(payload: unknown): DraftIssue[] {
  if (!isRecord(payload)) return [];
  const listed = payload["draftIssues"];
  if (!Array.isArray(listed)) return [];
  return listed.filter(isDraftIssue);
}

/**
 * 码点下标 → UTF-16 下标。
 *
 * 后端那一侧是 Python，`start` 数的是码点；这一侧要拿它去 `slice` 一个 JS 字符串，
 * 数的是 UTF-16 码元。只有 BMP 之外的字符才分得开两者——中文常用字都在 BMP 里，所以
 * 漏掉这一步的话，**绝大多数情形下屏幕上是对的**，只有作者用了生僻字那几章才错，
 * 而且错得没有任何提示。
 */
export function utf16IndexOfCodePoint(text: string, codePointIndex: number): number {
  if (codePointIndex <= 0) return 0;
  const points = [...text];
  if (codePointIndex >= points.length) return text.length;
  return points.slice(0, codePointIndex).join("").length;
}

/**
 * 这一处证据落在第几段（**从 1 数**，屏幕上就这么写）。
 *
 * `text` 是这一条提议的新文字（`payload.text`），偏移是**它里面的**位置，不是整章里的。
 *
 * 落在任何一段范围里 → 那一段。落在段与段之间的分隔符上（真实数据里不会——证据是新文字
 * 里的一截真字）→ 算**前一段**，因为分隔符是前一段的结尾。整段清单是空的（新文字全是
 * 空白）→ 第 1 段：屏幕上得有个数，而「第 0 段」是句读不通的话。
 */
export function draftIssueParagraph(text: string, start: number): number {
  const at = utf16IndexOfCodePoint(text, start);
  const ranges = manuscriptParagraphRanges(text);
  if (ranges.length === 0) return 1;
  const hit = ranges.findIndex((range) => at >= range.from && at < range.to);
  if (hit >= 0) return hit + 1;
  // 落在分隔符或末尾之后：取最后一段起点不晚于它的那一段。
  let last = 0;
  ranges.forEach((range, index) => {
    if (range.from <= at) last = index;
  });
  return last + 1;
}

/**
 * 卡上那一行字：`第 N 段：<人物名><那句话>`。
 *
 * 那句话按合同的 `displaySentence` 拼——`target.name + message`，**两截都要**。后端的
 * `message` 自己不带主语（「此刻尚未登场」「此刻已经退场」），丢了名字，一条提醒就
 * 成了一句没有主语的话；同一段里两个人物各有一条时，作者分不出说的是谁。
 */
export function draftIssueLine(issue: DraftIssue, text: string): string {
  return `第 ${draftIssueParagraph(text, issue.evidence.start)} 段：${issue.target.name}${issue.message}`;
}
