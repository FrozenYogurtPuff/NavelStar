import type { ShownHit } from "./search";

/**
 * 全书搜索点一条以后落到那一格（单子 FINDWRITE 第 2 节，作者 12-22 清单 14：「节拍、章纲、卡、笔记、时间点里的命中也滚到那一格。写作守则的命中落到那一条，现在只落到那一页」）。
 *
 * `jumpToHit`（`search.ts`）把作者送到那一页、选中那一张；这里等那一页画出来，找到命中的那一格，滚到看得见、亮一下（`data-search-flash`，样式在
 * `index.css`），是输入框就把光标放在中的那几个字后面。正文命中不走这里：正文那一格自己会找字、滚、亮、放光标（`WritingTarget.find`，`PlainTextManuscript`）。
 *
 * **这一格找哪个元素，按页面上已有的标记认**（`FIELD_TARGETS`）：那几页一次只画选中的那一张（设定卡、资料、节点详情、时间轴详情），按读屏名字认就不会认错；
 * 列表里一次画好几条的（章纲、守则、笔记、字段值）按带 id 的那一层认。浮窗里的同名格子不算（笔记只在浮窗里，只认浮窗里的）。
 * 找不到（那一格没挂：折着、卡此刻没登场、正在看 AI 的改动）就不动，作者停在那一张上，同原来。最多等 `LAND_FRAMES` 帧。
 */
export const LAND_FRAMES = 120;
/** 亮多久（毫秒）。同段落链接闪那一下的长短（`ParagraphFlash`）。 */
export const FLASH_MS = 1600;

type Finder = (hit: ShownHit) => string | null;

/** 时间轴那一页的详情栏（`TimelineWorkbench` 的 `data-pane-fit`）。它的「描述」和设定卡的「描述」同名，标签页左右两组能同时画着。 */
const TIMELINE_PANE = `[data-pane-fit="时间轴"]`;

const esc = (value: string) => CSS.escape(value);

/** 每一类、每一格去哪找。`null` = 那一格页面上没有单独的一格（卷名、线名、关系的抬头）：选中那一张就是落点，不另找。 */
const FIELD_TARGETS: Record<ShownHit["kind"], Record<string, Finder>> = {
  chapter: { outline: (hit) => `[data-outline-row="${esc(hit.id)}"] textarea` },
  volume: {
    outline: (hit) => `textarea[aria-label="${esc(`卷纲 · ${hit.title}`)}"]`,
    title: (hit) => `[data-volume-heading="${esc(hit.id)}"]`,
  },
  planNode: {
    title: () => `aside[aria-label="节点详情"] input[aria-label="节点标题"]`,
    body: () => `aside[aria-label="节点详情"] textarea[aria-label="摘要"]`,
    fieldValue: (hit) => (hit.fieldId ? `[data-node-field="${esc(hit.fieldId)}"]` : null),
  },
  concept: {
    title: () => `textarea[aria-label="设定标题"]`,
    aliases: () => `input[aria-label^="别名 "]`,
    description: () => `textarea[aria-label="描述"], [data-md-field][aria-label="描述"]`,
    snapshot: () => `textarea[aria-label="描述"], [data-md-field][aria-label="描述"]`,
    fieldValue: (hit) => (hit.fieldId ? `[data-card-field="${esc(hit.fieldId)}"]` : null),
  },
  relation: {
    value: () => `[data-relation-value]`,
    aliases: () => `input[aria-label^="别名 "]`,
    description: () => `textarea[aria-label="描述"], [data-md-field][aria-label="描述"]`,
    snapshot: () => `textarea[aria-label="描述"], [data-md-field][aria-label="描述"]`,
    fieldValue: (hit) => (hit.fieldId ? `[data-card-field="${esc(hit.fieldId)}"]` : null),
  },
  material: {
    title: () => `textarea[aria-label="参考资料标题"]`,
    useWhen: (hit) => `#${esc(`material-use-when-${hit.id}`)}`,
    body: (hit) => `[data-material-body="${esc(hit.id)}"] textarea, [data-material-body="${esc(hit.id)}"] [data-md-field]`,
  },
  line: {},
  timeNode: {
    title: () => `input[aria-label="时间点名称"], input[aria-label="文件夹名称"]`,
    description: () => `${TIMELINE_PANE} textarea[aria-label="描述"]`,
  },
  writingRule: { text: (hit) => `[data-rule-row="${esc(hit.id)}"] textarea` },
  note: {
    body: (hit) =>
      `article[data-card="${esc(`note:${hit.id}`)}"] [data-field="body"] textarea, article[data-card="${esc(`note:${hit.id}`)}"] [data-field="body"] [data-md-field]`,
  },
};

/** 这一条该落到哪一格的选择器；正文命中、没有单独一格的是 `null`。 */
export function fieldSelector(hit: ShownHit): string | null {
  if (hit.kind === "chapter" && hit.field !== "outline") return null;
  return FIELD_TARGETS[hit.kind][hit.field]?.(hit) ?? null;
}

const visible = (element: Element) => element.getClientRects().length > 0;

/** 去掉空白比（同后端名字那几格的比法：别名「小 枫」中的是「小枫」也对得上）。 */
const squeeze = (text: string) => text.replace(/\s+/g, "");

function pick(hit: ShownHit, selector: string): HTMLElement | null {
  const inFloat = hit.kind === "note";
  const all = [...document.querySelectorAll<HTMLElement>(selector)].filter(
    (element) =>
      visible(element) &&
      (element.closest("[data-float-window]") !== null) === inFloat &&
      (hit.kind === "timeNode" || element.closest(TIMELINE_PANE) === null),
  );
  if (hit.field === "aliases") {
    // 别名一格一个：落到中的那一个。
    return all.find((element) => element instanceof HTMLInputElement && squeeze(element.value).includes(squeeze(hit.match))) ?? all[0] ?? null;
  }
  return all[0] ?? null;
}

/** 亮一下、滚到看得见、能打字的就把光标放在中的那几个字后面（找不到那几个字放末尾）。 */
function land(element: HTMLElement, hit: ShownHit): void {
  element.scrollIntoView?.({ block: "center" });
  element.dataset.searchFlash = "";
  window.setTimeout(() => {
    delete element.dataset.searchFlash;
  }, FLASH_MS);
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    if (element.readOnly || element.disabled) return;
    element.focus({ preventScroll: true });
    const at = element.value.indexOf(hit.match);
    const end = at >= 0 ? at + hit.match.length : element.value.length;
    try {
      element.setSelectionRange(end, end);
    } catch {
      // 有的 input 类型不收选区：焦点给了就行。
    }
    return;
  }
  // 一格字段值（单选、多选、选项列表）、渲染好的 Markdown：焦点给里面第一个能操作的，没有就只亮。
  const inner = element.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea, button");
  inner?.focus({ preventScroll: true });
}

/**
 * 等那一页画出来、落到那一格。交回停下来的办法（测试、连点两条时用；不调也会自己停）。
 */
export function landOnHit(hit: ShownHit): () => void {
  const selector = fieldSelector(hit);
  if (selector === null) return () => {};
  let frames = 0;
  let handle = 0;
  let stopped = false;
  const attempt = () => {
    if (stopped) return;
    const element = pick(hit, selector);
    if (element !== null) {
      land(element, hit);
      return;
    }
    frames += 1;
    if (frames < LAND_FRAMES) handle = window.requestAnimationFrame(attempt);
  };
  handle = window.requestAnimationFrame(attempt);
  return () => {
    stopped = true;
    window.cancelAnimationFrame(handle);
  };
}
