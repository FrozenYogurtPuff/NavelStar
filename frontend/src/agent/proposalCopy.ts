import type { ChangeItemView } from "../api/writes";
import { CASCADE_RELATIONS, CASCADE_WAS, type Fields, parseApplication, paragraphTarget, REMOVED, TIME_REMOVE_LABEL } from "../changeList";
import { NO_VALUE, type CardView } from "./proposalFaces";

/**
 * 提议卡卡头那颗「复制」复制什么（单子 order-fe-copy-everywhere 第 1 条）：**这张卡改完以后的内容**——作者 10-28：「如A改为B的正文，目前版本为C，点击A改B
 * 卡片显示的是A和B的diff，此时复制得到的是B」。和书里现在是什么无关，和卡上那一块「前→后」的右边那一份一致；待处理、已采纳、已拒绝、作废的一个口径。
 *
 * - **正文那一族**（改正文、加正文、改节点正文、改卡面描述）：给它提的那段字（`payload` 里那一格），原样换行。卡上画的「后」带着上下文（锚点所在那一段、
 *   整章接上新的那一截），那不是这张卡写的字。
 *   - **删的**（提的那段是空的）：给要删掉的那一段——已采纳的照采纳记录里删掉的那一截（书里已经没有了），别的照卡上「前」那一侧（段号那一路切出来的
 *     那几段），老写法按锚点删的就是锚点。
 * - **别的类**：第一行标题（卡上第二行那个名字），下面「格子：值」一格一行，照卡上那几格（只摆变了的那几格），值是改完以后那一侧。删掉一整条的那一格
 *   （「整条：删除」）给删掉的是什么。**空的格子不出**（新建一条时没填的「登场时间：（无）」那几行，CONTROL 10-29），「改成了空」的照出（见 `fieldLines`）。
 *   拆 / 合给「改完之后」那一栏一行一个；改在场区间给两头改完以后的样子；删概念卡给删的是哪一张、连带删掉的那几张。
 * - 卡上什么都画不出来（认不出）：只有标题。
 */
const TEXT_PAYLOAD_KEY: Readonly<Record<string, string>> = {
  "text.replace": "text",
  "text.insert": "text",
  "plan.node.body": "description",
  "card.description": "description",
};

const str = (source: unknown, key: string): string | null => {
  if (typeof source !== "object" || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
};

export function proposalCopyText(item: ChangeItemView, view: CardView | null, subject: string): string {
  const textKey = TEXT_PAYLOAD_KEY[item.kind];
  if (textKey !== undefined) {
    const proposed = str(item.payload, textKey);
    if (proposed !== null && proposed !== "") return proposed;
    return deletedText(item, view) ?? proposed ?? "";
  }
  return [subject, ...rowLines(view)].filter((line) => line !== "").join("\n");
}

/** 删正文那一条删掉的是哪一段（两头连着吃掉的换行不算：作者要的是那几段字）。说不出来是 `null`。 */
function deletedText(item: ChangeItemView, view: CardView | null): string | null {
  const application = item.status === "adopted" ? parseApplication(item.application) : null;
  const deleted =
    application !== null && application.kind === "chapter" && application.before !== ""
      ? application.before
      : view?.of === "faces" && view.faces.of === "text" && paragraphTarget(item.target as Record<string, unknown>) !== null
        ? view.faces.before
        : str(item.target, "anchor");
  const trimmed = deleted?.replace(/^\n+|\n+$/g, "") ?? "";
  return trimmed === "" ? null : trimmed;
}

/** 卡上那几格改完以后的样子，一格一行。 */
function rowLines(view: CardView | null): string[] {
  if (view === null) return [];
  if (view.of === "missing") {
    const detail = view.detail;
    if (detail.of === "text") return [detail.proposed];
    if (detail.of === "structure") return detail.after.map(structureLine);
    return fieldLines(null, detail.after);
  }
  const faces = view.faces;
  switch (faces.of) {
    case "text":
      return [faces.after];
    case "structural":
      return fieldLines(faces.before, faces.after);
    case "structure":
      return faces.after.map(structureLine);
    case "existence":
      return faces.ends.map((end) => `${end.label}：${end.after}`);
    case "conceptRemove":
      return [
        `概念卡：${faces.face.shown}`,
        ...(faces.face.relations.length === 0
          ? []
          : [
              `${CASCADE_RELATIONS(faces.face.relations.length)}${faces.face.proposedRelations === undefined ? "" : CASCADE_WAS(faces.face.proposedRelations)}：`,
              ...faces.face.relations.map((relation) => `· ${relation.line}`),
            ]),
      ];
    // 删时间点 / 连内容删文件夹（EXP-BATCH4 P1）：同卡上那几行——删的是哪一个、文件夹里一起删掉的、会受影响的那几样。
    case "timeRemove":
      return [
        `${TIME_REMOVE_LABEL[faces.face.kind]}：${faces.face.shown}`,
        ...(faces.face.members === null ? [] : [faces.face.members]),
        ...faces.face.effects.map((effect) => effect.text),
      ];
  }
}

/**
 * 一格一行「格子：值」。**空的格子不出**（CONTROL 10-29，单子 order-fe-copy-everywhere-fix1 第 1 条，同交接单「空格子不出」）：卡上画成「（无）」、空字、
 * 空的那几格——新建一条记录时没填的那几格（「登场时间：（无）」），原来就没有、现在也没有的。**「改成了空」的照出**：卡上画成「旧值 → （无）」（旧的划掉）的那
 * 一格是一次改动，复制里说「格子：（无）」；删掉一整条（「整条：删除」）照旧给删掉的是什么。分法看这一格原来有没有值（卡上「→」左边那一侧），不看画出来的字。
 * 卡上照旧画「（无）」，只改复制。
 */
function fieldLines(before: Fields | null, after: Fields): string[] {
  return Object.entries(after).flatMap(([key, field]) => {
    // 删掉一整条（「整条：删除」那一格）：给删掉的是什么，同正文那一族「删的给要删掉的那一段」。
    const removed = field.value === REMOVED ? before?.[key]?.value ?? null : null;
    if (removed !== null) return [`${field.label}：${removed}`];
    if (!isEmpty(field.value)) return [`${field.label}：${field.value}`];
    return isEmpty(before?.[key]?.value ?? null) ? [] : [`${field.label}：${NO_VALUE}`];
  });
}

/** 卡上画成「（无）」或什么都不画的那种值。 */
const isEmpty = (value: string | null): boolean => value === null || value.trim() === "" || value === NO_VALUE;

function structureLine(line: { name: string; note: string }): string {
  return line.note === "" ? line.name : `${line.name} · ${line.note}`;
}
