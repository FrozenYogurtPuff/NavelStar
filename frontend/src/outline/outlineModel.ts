import { relocatePlanNode } from "../model";
import type { NarrativeSpan, PlanNode, StoryLine, TextRef } from "../types";

/**
 * 故事线大纲（作者 10-06：「变成纵向的……多层次缩进列表」）的纯数据那一半：一棵按线分组的节点树，和作者在大纲上按的那几下——
 * 回车新建同级、Tab 缩进、Shift+Tab 提级、上下挪、退格删空节点。
 *
 * **只认 `lines` / `nodes` 两样**：大纲上动的只有它们。每个操作收一份、交回新的一份（不改传进来的那一份），所以撤回就是留着旧的
 * 那一份（`outlineHistory.ts`）。原型里这一份只活在页面内存里；正式版把每一步换成会话那一层的写入时，这里的「改成什么样」照旧是
 * 判据——后端落定之后的树要和这里算出来的一样。
 *
 * 同一组兄弟（同一条线、同一个父节点）里的 `position` 每一步之后都重排成 0..n-1：大纲按它排序、按它编号，中间留洞的话「排第几」
 * 和「编号是几」就会是两个数。
 */
export type OutlineDraft = { lines: StoryLine[]; nodes: PlanNode[] };

/** 这一步没做、为什么。界面拿它说一句话（`refusalText`），不改树。 */
export type OutlineRefusal =
  | "no-previous-sibling"
  | "at-root"
  | "at-top"
  | "at-bottom"
  | "has-children"
  | "has-refs"
  | "has-summary"
  | "not-empty"
  | "into-own-subtree"
  | "missing";

export type OutlineStep = { draft: OutlineDraft } | { refused: OutlineRefusal };

/** 作者看得懂的那一句。用屏幕上的词：「摘要」「对应正文」「子节点」。 */
export function refusalText(reason: OutlineRefusal): string {
  switch (reason) {
    case "no-previous-sibling":
      return "上面没有同级节点，缩进不了。";
    case "at-root":
      return "已经在最外层，不能再提级。";
    case "at-top":
      return "已经在这一层的最上面。";
    case "at-bottom":
      return "已经在这一层的最下面。";
    case "has-children":
      return "这个节点下面还有子节点，退格不删。要删去右边详情栏点「删除」。";
    case "has-refs":
      return "这个节点挂着对应正文，退格不删。要删去右边详情栏点「删除」。";
    case "has-summary":
      return "这个节点写着摘要，退格不删。要删去右边详情栏点「删除」。";
    case "not-empty":
      return "标题还有字，退格不删节点。";
    case "into-own-subtree":
      return "不能拖进它自己下面。";
    case "missing":
      return "这个节点已经不在了。";
  }
}

const byPosition = (a: PlanNode, b: PlanNode) => a.position - b.position;

/**
 * 一份 `nodes` 的索引（EXP-BATCH4 单 20 · B3）：按 id、按（线, 父）分好、每组按位置排好的兄弟，按父节点认的孩子（不分线，`subtreeIds` 用）。**每一份 `nodes`
 * 只建一次**（按数组认，`WeakMap`）：大纲每一步都交回新的一份、旧的那一份不改（文件头那条规矩），所以同一份数组的索引不会过期。
 *
 * ~~`findNode` 线性扫、`siblingGroup` 每问一次就把全体过滤 + 排序一遍~~：`outlineRows` 每个节点问一次自己那一组和孩子那一组，`depthOf` 每一层问一次
 * `findNode`——1.5k 个节点时一次渲染光模型就 100 ms 以上（exp `h/p4/outline-cost.out`），每打一个字都要来一遍。
 */
type OutlineIndex = {
  byId: Map<string, PlanNode>;
  groups: Map<string, PlanNode[]>;
  byParent: Map<string, PlanNode[]>;
};

const indexes = new WeakMap<readonly PlanNode[], OutlineIndex>();

const groupKey = (lineId: string, parentId: string | null) => `${lineId}\u0000${parentId ?? ""}`;

function indexOf(draft: OutlineDraft): OutlineIndex {
  const known = indexes.get(draft.nodes);
  if (known !== undefined) return known;
  const byId = new Map<string, PlanNode>();
  const groups = new Map<string, PlanNode[]>();
  const byParent = new Map<string, PlanNode[]>();
  for (const node of draft.nodes) {
    // 同一个 id 出现两次（不该有）时认头一个，同 `Array.find`。
    if (!byId.has(node.id)) byId.set(node.id, node);
    const key = groupKey(node.lineId, node.parentId);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [node]);
    else group.push(node);
    if (node.parentId !== null) {
      const kids = byParent.get(node.parentId);
      if (kids === undefined) byParent.set(node.parentId, [node]);
      else kids.push(node);
    }
  }
  // 每组按位置排（`sort` 稳定：位置一样的照数组里的先后，同原来那一句 `filter(...).sort(byPosition)`）。
  for (const group of groups.values()) group.sort(byPosition);
  const index = { byId, groups, byParent };
  indexes.set(draft.nodes, index);
  return index;
}

const NO_NODES: readonly PlanNode[] = [];

/** 那一组兄弟（索引里那一份，不许改）。 */
function groupOf(draft: OutlineDraft, lineId: string, parentId: string | null): readonly PlanNode[] {
  return indexOf(draft).groups.get(groupKey(lineId, parentId)) ?? NO_NODES;
}

export function findNode(draft: OutlineDraft, id: string): PlanNode | undefined {
  return indexOf(draft).byId.get(id);
}

/** 同一组兄弟，按位置排好。`parentId` 为 `null` 就是这条线的最外层。交回一份新数组（调用方可以随便改）。 */
export function siblingGroup(draft: OutlineDraft, lineId: string, parentId: string | null): PlanNode[] {
  return [...groupOf(draft, lineId, parentId)];
}

export function childrenIn(draft: OutlineDraft, node: PlanNode): PlanNode[] {
  return siblingGroup(draft, node.lineId, node.id);
}

/**
 * 换掉几组兄弟的排法：每组按给的顺序把 `position` 重写成 0..n-1，节点身上别的字段照旧（`patch` 里另给的除外）。
 * 一次只算一遍 `nodes`，几组一起交进来——挪一个节点往往同时动两组（离开的那一组、落进去的那一组）。
 */
function regroup(
  draft: OutlineDraft,
  groups: PlanNode[][],
  patch: Record<string, Partial<PlanNode>> = {},
): OutlineDraft {
  const placed = new Map<string, PlanNode>();
  for (const group of groups) {
    group.forEach((node, position) => {
      placed.set(node.id, { ...node, ...patch[node.id], position });
    });
  }
  return { ...draft, nodes: draft.nodes.map((node) => placed.get(node.id) ?? node) };
}

/** 一个新节点该有的样子：标题空着、没摘要、没对应正文、没对应时间。 */
export function blankNode(id: string, lineId: string, parentId: string | null, position: number): PlanNode {
  return { id, lineId, parentId, position, title: "", body: "", textRefs: [], timePointId: null, fieldValues: {} };
}

/**
 * 回车：在 `afterId` **下面**新建一个同级节点（排在它整棵子树后面，同一个父节点下）。
 *
 * 在标题中间回车也是新建、不拆字（作者 10-06 定的）——拆字是正文的手感，节点标题不是一段话。
 */
export function insertSiblingAfter(draft: OutlineDraft, afterId: string, id: string): OutlineStep {
  const anchor = findNode(draft, afterId);
  if (anchor === undefined) return { refused: "missing" };
  const group = siblingGroup(draft, anchor.lineId, anchor.parentId);
  const at = group.findIndex((node) => node.id === anchor.id) + 1;
  const fresh = blankNode(id, anchor.lineId, anchor.parentId, at);
  const next = { ...draft, nodes: [...draft.nodes, fresh] };
  return { draft: regroup(next, [[...group.slice(0, at), fresh, ...group.slice(at)]]) };
}

/** 一条线最外层的末尾添一个（空线上的第一个、工具栏「＋节点」在没选中节点时）。 */
export function appendRoot(draft: OutlineDraft, lineId: string, id: string): OutlineStep {
  const group = siblingGroup(draft, lineId, null);
  const fresh = blankNode(id, lineId, null, group.length);
  return { draft: { ...draft, nodes: [...draft.nodes, fresh] } };
}

/**
 * Tab：变成**上一个同级节点的最后一个子节点**（Workflowy 的规矩）。整棵子树跟着走——子节点认的是 `parentId`，父节点挪了它们
 * 不用动。上面没有同级节点（这一层的第一个）就不动。
 */
export function indent(draft: OutlineDraft, id: string): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  const group = siblingGroup(draft, node.lineId, node.parentId);
  const at = group.findIndex((one) => one.id === id);
  if (at <= 0) return { refused: "no-previous-sibling" };
  const newParent = group[at - 1];
  const adopted = childrenIn(draft, newParent);
  return {
    draft: regroup(
      draft,
      [group.filter((one) => one.id !== id), [...adopted, node]],
      { [id]: { parentId: newParent.id } },
    ),
  };
}

/**
 * Shift+Tab：提一级，**排到原父节点后面**（Workflowy 的规矩）。原来排在它后面的兄弟留在原父节点底下，不跟着走、也不被它收养
 * ——作者只按了这一个节点。已经在最外层就不动（线不是节点，不能提到线外面去）。
 */
export function outdent(draft: OutlineDraft, id: string): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  if (node.parentId === null) return { refused: "at-root" };
  const parent = findNode(draft, node.parentId);
  if (parent === undefined) return { refused: "missing" };
  const left = siblingGroup(draft, node.lineId, node.parentId).filter((one) => one.id !== id);
  const outer = siblingGroup(draft, parent.lineId, parent.parentId);
  const at = outer.findIndex((one) => one.id === parent.id) + 1;
  return {
    draft: regroup(
      draft,
      [left, [...outer.slice(0, at), node, ...outer.slice(at)]],
      { [id]: { parentId: parent.parentId } },
    ),
  };
}

/** Alt/Option + ↑↓、工具栏上移 / 下移：和同一层相邻那一个换位置。到头了就不动（不跨到别的父节点底下去）。 */
export function moveWithinSiblings(draft: OutlineDraft, id: string, direction: -1 | 1): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  const group = siblingGroup(draft, node.lineId, node.parentId);
  const at = group.findIndex((one) => one.id === id);
  const to = at + direction;
  if (to < 0) return { refused: "at-top" };
  if (to >= group.length) return { refused: "at-bottom" };
  const order = [...group];
  [order[at], order[to]] = [order[to], order[at]];
  return { draft: regroup(draft, [order]) };
}

/**
 * 退格能不能删掉这个节点：标题空、没有子节点、没挂对应正文——作者 10-06 定的三条。
 *
 * **多问了一条「摘要也空」**（单子上没写，fe 加的）：摘要是作者写下的字，按一下退格把它一起吞掉，和「有子节点不删」是同一个道理。
 * 判的顺序就是提示的顺序：先说最要紧的那一条。
 */
export function backspaceRefusal(draft: OutlineDraft, id: string): OutlineRefusal | null {
  const node = findNode(draft, id);
  if (node === undefined) return "missing";
  if (node.title !== "") return "not-empty";
  if (childrenIn(draft, node).length > 0) return "has-children";
  if (node.textRefs.length > 0) return "has-refs";
  if (node.body.trim() !== "") return "has-summary";
  return null;
}

/** 删掉这个节点**连同整棵子树**（详情栏那颗「删除」走这一条；退格只在 `backspaceRefusal` 为空时才来，那时子树就是它自己）。 */
export function removeSubtree(draft: OutlineDraft, id: string): OutlineStep {
  const node = findNode(draft, id);
  if (node === undefined) return { refused: "missing" };
  const doomed = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const one of draft.nodes) {
      if (one.parentId !== null && doomed.has(one.parentId) && !doomed.has(one.id)) {
        doomed.add(one.id);
        grew = true;
      }
    }
  }
  const kept = { ...draft, nodes: draft.nodes.filter((one) => !doomed.has(one.id)) };
  return { draft: regroup(kept, [siblingGroup(kept, node.lineId, node.parentId)]) };
}

/** 退格删节点：判过 `backspaceRefusal` 才删。 */
export function removeByBackspace(draft: OutlineDraft, id: string): OutlineStep {
  const refusal = backspaceRefusal(draft, id);
  if (refusal !== null) return { refused: refusal };
  return removeSubtree(draft, id);
}

/** 改一个节点身上的字段（标题、摘要、对应时间）。 */
export function patchNode(
  draft: OutlineDraft,
  id: string,
  patch: Partial<Pick<PlanNode, "title" | "body" | "timePointId">>,
): OutlineDraft {
  return { ...draft, nodes: draft.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)) };
}

/** 详情栏那几处对应正文：加一段（排最后）、改一段、删一段。 */
export function addTextRef(draft: OutlineDraft, nodeId: string, span: NarrativeSpan, id: string): OutlineDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? { ...node, textRefs: [...node.textRefs, { ...span, id, position: node.textRefs.length, timePointId: null }] }
        : node,
    ),
  };
}

export function updateTextRef(
  draft: OutlineDraft,
  nodeId: string,
  refId: string,
  patch: Partial<Pick<TextRef, "from" | "to" | "timePointId">>,
): OutlineDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? { ...node, textRefs: node.textRefs.map((ref) => (ref.id === refId ? { ...ref, ...patch } : ref)) }
        : node,
    ),
  };
}

export function removeTextRef(draft: OutlineDraft, nodeId: string, refId: string): OutlineDraft {
  return {
    ...draft,
    nodes: draft.nodes.map((node) =>
      node.id === nodeId
        ? {
            ...node,
            textRefs: node.textRefs
              .filter((ref) => ref.id !== refId)
              .map((ref, position) => ({ ...ref, position })),
          }
        : node,
    ),
  };
}

/** 新建一条线，排在最后。颜色照会话那边新建线的缺省色。 */
export function addLine(draft: OutlineDraft, id: string, title: string, color: string): OutlineDraft {
  return { ...draft, lines: [...draft.lines, { id, title, color, position: draft.lines.length, description: "", fields: [] }] };
}

/** 删一条线连它底下全部节点。 */
export function removeLine(draft: OutlineDraft, lineId: string): OutlineDraft {
  return {
    lines: draft.lines.filter((line) => line.id !== lineId).map((line, position) => ({ ...line, position })),
    nodes: draft.nodes.filter((node) => node.lineId !== lineId),
  };
}

export function linesInOrder(draft: OutlineDraft): StoryLine[] {
  return [...draft.lines].sort((a, b) => a.position - b.position);
}

/**
 * 大纲上排出来的一行。`number` 按兄弟里的真实位置编（1 / 1.1 / 1.1.1），搜索筛掉的兄弟照样占号——筛一下编号就变，作者就没法拿
 * 编号说话了。
 */
export type OutlineRow = {
  node: PlanNode;
  depth: number;
  number: string;
  hasChildren: boolean;
  /** 收着（有子节点、没摊开）。搜索时不算：搜的时候命中的那条路一律摊开。 */
  collapsed: boolean;
  /** 搜索时：这一行自己命中了（`false` 是为了把命中的子孙连上才摆出来的祖先）。不搜时一律 `true`。 */
  matched: boolean;
  children: OutlineRow[];
};

export function matchesQuery(node: PlanNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return node.title.toLowerCase().includes(q) || node.body.toLowerCase().includes(q);
}

/**
 * 一条线排成的那棵树（只含要摆出来的行）。
 *
 * - 不搜：收着的节点不往下摆；
 * - 搜（按标题和摘要）：留下命中的行和它们的**祖先链**，祖先标成 `matched: false`（界面上压淡），收没收着都摊开。命中行底下没命中的
 *   子孙不摆——那是 Workflowy 的规矩，作者要看就清掉搜索词。
 * - `keep`：搜着的时候新建的节点（标题还空着，搜不中）照样摆出来，否则回车新建的那一行当场被筛掉，光标没处落。
 */
export function outlineRows(
  draft: OutlineDraft,
  lineId: string,
  options: { collapsed: ReadonlySet<string>; query: string; keep?: ReadonlySet<string> },
): OutlineRow[] {
  const searching = options.query.trim() !== "";
  const kept = (node: PlanNode) => options.keep?.has(node.id) === true;
  const walk = (parentId: string | null, depth: number, prefix: string): OutlineRow[] => {
    const rows: OutlineRow[] = [];
    groupOf(draft, lineId, parentId).forEach((node, index) => {
      const number = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
      const hasChildren = groupOf(draft, lineId, node.id).length > 0;
      if (searching) {
        const below = walk(node.id, depth + 1, number);
        const matched = matchesQuery(node, options.query) || kept(node);
        if (matched || below.length > 0) {
          rows.push(shared({ node, depth, number, hasChildren, collapsed: false, matched, children: below }));
        }
        return;
      }
      const collapsed = hasChildren && options.collapsed.has(node.id);
      rows.push(
        shared({
          node,
          depth,
          number,
          hasChildren,
          collapsed,
          matched: true,
          children: collapsed ? NO_ROWS : walk(node.id, depth + 1, number),
        }),
      );
    });
    return rows;
  };
  return walk(null, 0, "");
}

const NO_ROWS: OutlineRow[] = [];

/**
 * 上一次排出来、和这一次一模一样的那一行原样交回（EXP-BATCH4 单 20 · B3）：同一个节点（大纲每一步只换动过的那几个节点，别的节点对象原样）、同样的深度 /
 * 编号 / 收没收 / 命不命中，孩子那几行也都是同一批对象——那就是同一行。界面那一行照它 `memo`（`OutlineWorkbench` 的 `OutlineRowView`）：打一个字只有那一行
 * 和它的祖先换了新的一行对象，别的行不重画。~~每次都排一整棵新的~~：1.5k 行每打一个字全部重画。**行对象不许改**（排出来以后谁都不改它，一直如此）。
 */
const rowCache = new WeakMap<PlanNode, OutlineRow>();

function shared(row: OutlineRow): OutlineRow {
  const was = rowCache.get(row.node);
  if (
    was !== undefined &&
    was.depth === row.depth &&
    was.number === row.number &&
    was.hasChildren === row.hasChildren &&
    was.collapsed === row.collapsed &&
    was.matched === row.matched &&
    was.children.length === row.children.length &&
    was.children.every((one, at) => one === row.children[at])
  ) {
    return was;
  }
  rowCache.set(row.node, row);
  return row;
}

/** 把摆出来的树摊平成上下顺序（键盘 ↑↓、退格后光标落到上一个，都按这个顺序走）。 */
export function flattenRows(rows: readonly OutlineRow[]): OutlineRow[] {
  return rows.flatMap((row) => [row, ...flattenRows(row.children)]);
}

/** 这个节点连同它全部子孙的 id。 */
export function subtreeIds(draft: OutlineDraft, id: string): Set<string> {
  const ids = new Set<string>([id]);
  const byParent = indexOf(draft).byParent;
  // 按父节点认的孩子往下走（不分线，同原来那一圈 `parentId` 认法）；走过的不再走（数据里有环也停得下来）。
  const queue = [id];
  for (let at = 0; at < queue.length; at += 1) {
    for (const kid of byParent.get(queue[at]) ?? NO_NODES) {
      if (ids.has(kid.id)) continue;
      ids.add(kid.id);
      queue.push(kid.id);
    }
  }
  return ids;
}

/** 挪到哪：哪条线、哪个父节点底下（`null` 是线的最外层）、在那一组兄弟里排第几（不算它自己）。 */
export type Placement = { lineId: string; parentId: string | null; position: number };

/** 它现在在哪（`position` 同样不算它自己——就是它在兄弟里的序号）。 */
export function placementOf(draft: OutlineDraft, id: string): Placement | null {
  const node = findNode(draft, id);
  if (node === undefined) return null;
  const position = siblingGroup(draft, node.lineId, node.parentId).findIndex((one) => one.id === id);
  return { lineId: node.lineId, parentId: node.parentId, position };
}

export function samePlacement(a: Placement, b: Placement): boolean {
  return a.lineId === b.lineId && a.parentId === b.parentId && a.position === b.position;
}

/**
 * `target` 那个位置（那一组兄弟里排第几，不算它自己）换成挪节点接口要的说法：排在哪个兄弟后面（`null` = 排第一个）。
 */
export function afterIdFor(draft: OutlineDraft, id: string, target: Placement): string | null {
  const base = siblingGroup(draft, target.lineId, target.parentId).filter((one) => one.id !== id);
  const at = Math.max(0, Math.min(target.position, base.length));
  return at === 0 ? null : base[at - 1].id;
}

/**
 * 拖完落下：整棵子树挪到 `target`。换了线（「全部」视图里跨线拖）子孙的 `lineId` 跟着换——子节点认的是 `parentId`，线是整棵树一起的。
 * 不许落进自己的子孙里（那是一个环）。挪的说法只有一份（`model.ts` 的 `relocatePlanNode`，会话的乐观更新也用它）。
 */
export function moveTo(draft: OutlineDraft, id: string, target: Placement): OutlineStep {
  if (findNode(draft, id) === undefined) return { refused: "missing" };
  if (target.parentId !== null && subtreeIds(draft, id).has(target.parentId)) return { refused: "into-own-subtree" };
  const nodes = relocatePlanNode(draft.nodes, id, {
    lineId: target.lineId,
    parentId: target.parentId,
    afterId: afterIdFor(draft, id, target),
  });
  if (nodes === null) return { refused: "missing" };
  return { draft: { ...draft, nodes } };
}

/** 拖动时落点那一刻会变成什么：给插入线画在哪、写哪句话，和松手时挪到哪。 */
export type DropPlan = Placement & {
  depth: number;
  minDepth: number;
  maxDepth: number;
  /** 插入线画在这一行的下沿；`null` 是这条线的最上面。 */
  afterRowId: string | null;
  relation:
    | { kind: "sibling"; of: PlanNode }
    | { kind: "child"; of: PlanNode }
    | { kind: "first-root" };
};

/**
 * 拖到 `gap`（落在第 gap 行之前；0 是最上面、`rows.length` 是最下面）、指针想要的深度是 `wantDepth`（按横向偏移算，见界面那一半）
 * 时，落点是哪。规矩同 Workflowy / Notion 的树拖动：
 *
 * - 能到的深度在「下一行的深度」到「上一行的深度 + 1」之间：比上一行深一层就是挂到上一行下面，再深就不成树了；比下一行浅，下一行就
 *   没了爹。最上面那一个缝只能是最外层。
 * - 父节点是往上找的第一个「深一层减一」的行；排在它那一组里哪个兄弟后面，是往上找的第一个同深度的行（找到父节点还没找到，就是第一个
 *   子节点）。上一行收着、挂到它下面时，排在它（藏着的）子节点的最前面。
 *
 * `rows` 是这一条线摆出来的行、**已经去掉了被拖的那棵子树**（`rowsWithout`）——拖进自己的子孙在这里就到不了。`dragId` 用来在算序号时
 * 把它自己从兄弟里扣掉。
 */
export function planDrop(
  draft: OutlineDraft,
  lineId: string,
  rows: readonly OutlineRow[],
  gap: number,
  wantDepth: number,
  dragId: string,
): DropPlan {
  const at = Math.max(0, Math.min(gap, rows.length));
  const prev = rows[at - 1];
  const next = rows[at];
  const maxDepth = prev === undefined ? 0 : prev.depth + 1;
  const minDepth = Math.min(next === undefined ? 0 : next.depth, maxDepth);
  const depth = Math.max(minDepth, Math.min(Math.round(wantDepth), maxDepth));
  let parent: PlanNode | null = null;
  let after: PlanNode | null = null;
  for (let index = at - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row.depth === depth && after === null) after = row.node;
    if (row.depth === depth - 1) {
      parent = row.node;
      break;
    }
    if (row.depth < depth - 1) break;
  }
  const parentId = depth === 0 ? null : parent?.id ?? null;
  const siblings = siblingGroup(draft, lineId, parentId).filter((one) => one.id !== dragId);
  const position = after === null ? 0 : siblings.findIndex((one) => one.id === after!.id) + 1;
  const relation: DropPlan["relation"] =
    after !== null ? { kind: "sibling", of: after } : parent !== null && depth > 0 ? { kind: "child", of: parent } : { kind: "first-root" };
  return { lineId, parentId, position, depth, minDepth, maxDepth, afterRowId: prev?.node.id ?? null, relation };
}

/** 摆出来的行去掉被拖的那一棵（它自己和紧跟在后面、比它深的那几行）。 */
export function rowsWithout(rows: readonly OutlineRow[], dragId: string): OutlineRow[] {
  const out: OutlineRow[] = [];
  let skipDeeperThan: number | null = null;
  for (const row of rows) {
    if (skipDeeperThan !== null) {
      if (row.depth > skipDeeperThan) continue;
      skipDeeperThan = null;
    }
    if (row.node.id === dragId) {
      skipDeeperThan = row.depth;
      continue;
    }
    out.push(row);
  }
  return out;
}

/** 插入线旁边那一句：会变成什么。用屏幕上的词。 */
export function dropLabel(plan: DropPlan, lineTitle: string): string {
  const name = (node: PlanNode) => `「${node.title || "未命名节点"}」`;
  switch (plan.relation.kind) {
    case "sibling":
      return `和${name(plan.relation.of)}同级，排在它后面`;
    case "child":
      return `挂到${name(plan.relation.of)}下面，排第一个`;
    case "first-root":
      return `放到「${lineTitle}」的最上面`;
  }
}

/**
 * 收起 / 展开的状态：收着的节点、收着的线（「全部」视图里每条线是一个分组）。
 *
 * 「层」怎么数（工具栏那四颗用）：**「全部」视图里线的分组是最外面那一层**，节点从它里面一层算起；只看一条线时没有线那一层，节点的
 * 最外层就是第一层。所以「全部」视图里「收起全部」= 只剩线名；「展开一层」从那里起先摊开线，再一层一层摊节点。
 */
export type FoldState = { nodes: ReadonlySet<string>; lines: ReadonlySet<string> };

function parentIds(draft: OutlineDraft, lineIds: readonly string[]): Set<string> {
  const lines = new Set(lineIds);
  return new Set(
    draft.nodes.filter((node) => node.parentId !== null && lines.has(node.lineId)).map((node) => node.parentId as string),
  );
}

function depthOf(draft: OutlineDraft, node: PlanNode): number {
  let depth = 0;
  let current = node;
  const seen = new Set<string>([node.id]);
  while (current.parentId !== null) {
    const parent = findNode(draft, current.parentId);
    if (parent === undefined || seen.has(parent.id)) break;
    seen.add(parent.id);
    current = parent;
    depth += 1;
  }
  return depth;
}

/** 某一深度上所有带子节点的节点。 */
function parentsAtDepth(draft: OutlineDraft, lineIds: readonly string[], test: (depth: number) => boolean): string[] {
  return [...parentIds(draft, lineIds)].filter((id) => {
    const node = findNode(draft, id);
    return node !== undefined && test(depthOf(draft, node));
  });
}

/** 屏幕上看得见的带子节点的行（摊开的、收着的都算），按线。分组收着的线不算。 */
function visibleParentRows(draft: OutlineDraft, lineIds: readonly string[], fold: FoldState, grouped: boolean): OutlineRow[] {
  return lineIds
    .filter((lineId) => !(grouped && fold.lines.has(lineId)))
    .flatMap((lineId) => flattenRows(outlineRows(draft, lineId, { collapsed: fold.nodes, query: "" })))
    .filter((row) => row.hasChildren);
}

/** 收起全部：眼前这几条线里带子节点的全收；「全部」视图里线也收（只剩线名）。别的线（单线视图时没摆出来的）不动。 */
export function foldAll(draft: OutlineDraft, lineIds: readonly string[], grouped: boolean, fold: FoldState): FoldState {
  return {
    nodes: new Set([...fold.nodes, ...parentIds(draft, lineIds)]),
    lines: grouped ? new Set([...fold.lines, ...lineIds]) : fold.lines,
  };
}

/** 展开全部：眼前这几条线全摊开。 */
export function unfoldAll(draft: OutlineDraft, lineIds: readonly string[], grouped: boolean, fold: FoldState): FoldState {
  const mine = parentIds(draft, lineIds);
  return {
    nodes: new Set([...fold.nodes].filter((id) => !mine.has(id))),
    lines: grouped ? new Set([...fold.lines].filter((id) => !lineIds.includes(id))) : fold.lines,
  };
}

/** 收起一层：把看得见的、摊开着的最深那一层收起来（更深的、藏着的摊开节点一并收）；节点都收完了，「全部」视图里再收线。没得收是 `null`。 */
export function foldOneLevel(draft: OutlineDraft, lineIds: readonly string[], grouped: boolean, fold: FoldState): FoldState | null {
  const open = visibleParentRows(draft, lineIds, fold, grouped).filter((row) => !row.collapsed);
  if (open.length > 0) {
    const deepest = Math.max(...open.map((row) => row.depth));
    const nodes = new Set(fold.nodes);
    for (const id of parentsAtDepth(draft, lineIds, (depth) => depth >= deepest)) nodes.add(id);
    return { nodes, lines: fold.lines };
  }
  if (grouped && lineIds.some((lineId) => !fold.lines.has(lineId))) return { nodes: fold.nodes, lines: new Set(lineIds) };
  return null;
}

/** 展开一层：把收着的最浅那一层摊开——「全部」视图里先摊线，再摊看得见的、收着的最浅那一层节点。没得摊是 `null`。 */
export function unfoldOneLevel(draft: OutlineDraft, lineIds: readonly string[], grouped: boolean, fold: FoldState): FoldState | null {
  if (grouped && lineIds.some((lineId) => fold.lines.has(lineId))) return { nodes: fold.nodes, lines: new Set() };
  const shut = visibleParentRows(draft, lineIds, fold, grouped).filter((row) => row.collapsed);
  if (shut.length === 0) return null;
  const shallowest = Math.min(...shut.map((row) => row.depth));
  const nodes = new Set(fold.nodes);
  for (const id of parentsAtDepth(draft, lineIds, (depth) => depth === shallowest)) nodes.delete(id);
  return { nodes, lines: fold.lines };
}

/** 大纲画一次要的那一份：每条线摆出来的树、从上到下摊平的那一串（收起的线不算）、「收起一层」「展开一层」此刻能做成什么（`null` = 那两颗按不下去）。 */
export type OutlineView = {
  trees: Map<string, OutlineRow[]>;
  flat: OutlineRow[];
  foldOne: FoldState | null;
  unfoldOne: FoldState | null;
};

/**
 * 大纲每画一次算的那一份（EXP-BATCH4 单 20 · B3）：`OutlineWorkbench` 照 `present` + 折叠 + 搜索 `useMemo` 它，别的东西变了（选中、提示、拖动……）不重算。
 * 打一个字 `present` 换了一份，这一份照样要重算——所以里面每一样都不许是 O(N²)：兄弟、孩子、找节点都走索引（`indexOf`），行对象能复用就复用（`shared`）。
 * 单测量的就是这一个函数（`outlineCost.test.ts`，exp 那个 1,476 个节点的大纲，< 10 ms）。
 */
export function outlineView(
  draft: OutlineDraft,
  lineIds: readonly string[],
  options: {
    collapsed: ReadonlySet<string>;
    query: string;
    keep?: ReadonlySet<string>;
    grouped: boolean;
    fold: FoldState;
    collapsedLines: ReadonlySet<string>;
  },
): OutlineView {
  const searching = options.query.trim() !== "";
  const trees = new Map(
    lineIds.map((lineId) => [lineId, outlineRows(draft, lineId, { collapsed: options.collapsed, query: options.query, keep: options.keep })]),
  );
  // 屏幕上从上到下的顺序：↑↓ 走行、退格删完光标落到上一个，都按这个走。收起的线不算。
  const flat = lineIds.flatMap((lineId) =>
    options.grouped && options.collapsedLines.has(lineId) && !searching ? [] : flattenRows(trees.get(lineId) ?? []),
  );
  return {
    trees,
    flat,
    foldOne: foldOneLevel(draft, lineIds, options.grouped, options.fold),
    unfoldOne: unfoldOneLevel(draft, lineIds, options.grouped, options.fold),
  };
}

/**
 * 删节点之前要不要问（作者 10-06）：**非空才问**。「非空」= 标题、摘要、子节点、对应正文、对应时间，有任何一样。空节点直接删。
 *
 * 问的那一句只说「连同 N 个子节点」（作者 10-06 追加）：不提对应正文、时间点——删节点不删正文，提了听起来像要删正文。N 是它底下全部
 * 子孙的数（孙节点也跟着删）。
 */
export function deleteImpact(draft: OutlineDraft, id: string): { nonEmpty: boolean; descendants: number } | null {
  const node = findNode(draft, id);
  if (node === undefined) return null;
  const descendants = subtreeIds(draft, id).size - 1;
  const nonEmpty =
    node.title.trim() !== "" ||
    node.body.trim() !== "" ||
    descendants > 0 ||
    node.textRefs.length > 0 ||
    node.timePointId !== null;
  return { nonEmpty, descendants };
}

export function deletePrompt(node: PlanNode, descendants: number): string {
  const name = `「${node.title.trim() || "未命名节点"}」`;
  return descendants > 0 ? `删除${name}，连同 ${descendants} 个子节点？` : `删除${name}？`;
}
