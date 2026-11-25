import { vi } from "vitest";
import { droppedNodeValues, mergeNodeValues, normalizeValue, valueProblem } from "../fieldTemplates";
import { insertNodeAt, planSiblings, relocatePlanNode, removeNodeSubtree, withSiblingOrder } from "../model";
import type { FieldDef, FieldValue, PlanNode, StoryLine, Work } from "../types";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 大纲测试用的假后端：照后端的规矩在内存里管一份计划节点（`backend/plan.py`、`backend/tombstone.py`），会话发出去的每一笔写入都落到
 * 这一份上。测试问的是「书里变成了什么」（`server.nodes()`）和「发了哪几笔」（`server.log`），不只是屏幕上画了什么——乐观更新
 * 让屏幕先变，书没变的那种对不上，只有问书才看得出来。
 *
 * 管的路由：
 * - `POST /plan-nodes`、`PATCH /plan-nodes/{id}`、`DELETE /plan-nodes/{id}[?tombstone=1]`（回 `deleted` = 整棵子树 + 它们的对应
 *   正文；要了墓碑回 `tombstoneId`）；
 * - `PUT /story-lines/{line}/node-order`；
 * - `POST /plan-nodes/{id}/move`（`{ lineId, parentId, afterId }`；节点 / 线不存在 404，挪不了 422，同 `backend/plan.py` 的
 *   `move_plan_node`）；
 * - `POST /tombstones/{id}/restore`（成功回 revision；不存在 404；复原过 409 `already_restored`；id 被占 / 上级没了 409
 *   `already_modified`，同 `backend/tombstone.py`）；
 * - 故事线（C2 B 步）：`POST /story-lines`；`PATCH /story-lines/{id}`（`title` / `color` / `description` / `fields` / `dropValues`：
 *   换模板删掉有值的字段 / 选项没带 `dropValues` 回 409 `field_values_would_drop` 带影响数，带了就一起清掉，同 `backend/plan.py` 的
 *   `update_story_line`；同一个 id 换类型 422）；`POST /story-lines/{id}/fields-impact`（只算不写）。`PATCH /plan-nodes/{id}` 的
 *   `fieldValues` 只改给了的几格、空值清掉，按线的模板校验（不在模板里 / 选项外 422）；
 * - `GET /work` 回书里此刻的样子（整本重读用）；别的写入一律回 `{ revision }`，别的 GET 一律 404。
 *
 * `fail(match)` 让匹配的那一笔回 500（或给的状态码）：测「写失败界面回到写之前」。
 */
export type Sent = { method: string; path: string; body: unknown };

/** 换模板会清掉哪几处的值（同后端 `field_templates.values_impact`，数的单位是节点）。 */
function valuesImpact(before: FieldDef[], after: FieldDef[], nodes: readonly PlanNode[]) {
  const kept = new Map(after.map((field) => [field.id, field]));
  const every = new Set<string>();
  const fields: { id: string; name: string; nodes: number }[] = [];
  const options: { fieldId: string; fieldName: string; optionId: string; label: string; nodes: number }[] = [];
  for (const field of before) {
    const now = kept.get(field.id);
    if (now === undefined) {
      const hit = nodes.filter((node) => node.fieldValues[field.id] !== undefined).map((node) => node.id);
      hit.forEach((id) => every.add(id));
      if (hit.length > 0) fields.push({ id: field.id, name: field.name, nodes: hit.length });
      continue;
    }
    for (const option of field.options) {
      if (now.options.some((one) => one.id === option.id)) continue;
      const hit = nodes
        .filter((node) => {
          const value = node.fieldValues[field.id];
          return value === option.id || (Array.isArray(value) && value.includes(option.id));
        })
        .map((node) => node.id);
      hit.forEach((id) => every.add(id));
      if (hit.length > 0) options.push({ fieldId: field.id, fieldName: field.name, optionId: option.id, label: option.label, nodes: hit.length });
    }
  }
  return { nodes: every.size, fields, options };
}

export function stubPlanServer(work: Work) {
  let nodes: PlanNode[] = work.nodes.map((node) => ({ ...node, textRefs: node.textRefs.map((ref) => ({ ...ref })) }));
  let lines: StoryLine[] = work.lines.map((line) => ({ ...line, fields: line.fields.map((field) => ({ ...field })) }));
  const tombstones = new Map<string, { removed: PlanNode[]; restored: boolean }>();
  /** 多选删的一批（`POST /deletions`，BATCHDELETE 第 4 步 4c）：批号 → 删掉的那几棵子树（删之前的样子）。 */
  const batches = new Map<string, { removed: PlanNode[]; restored: boolean }>();
  let batchCount = 0;
  const log: Sent[] = [];
  let revision = 0;
  let failing: { match: (sent: Sent) => boolean; status: number } | null = null;
  let tombstoneCount = 0;

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const ok = () => json(200, { revision: ++revision });

  const subtree = (id: string): PlanNode[] => {
    const ids = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of nodes) {
        if (node.parentId !== null && ids.has(node.parentId) && !ids.has(node.id)) {
          ids.add(node.id);
          grew = true;
        }
      }
    }
    return nodes.filter((node) => ids.has(node.id));
  };

  const handle = (sent: Sent, query: URLSearchParams): Response => {
    if (failing !== null && failing.match(sent)) return json(failing.status, { error: "boom", detail: "服务那边写不进去" });
    const { method, path } = sent;
    const body = (sent.body ?? {}) as Record<string, unknown>;
    let hit: RegExpExecArray | null;

    if (method === "POST" && path === "/plan-nodes") {
      const node: PlanNode = {
        id: String(body.id),
        lineId: String(body.lineId),
        parentId: (body.parentId as string | null) ?? null,
        position: Number(body.position),
        title: String(body.title ?? ""),
        body: String(body.body ?? ""),
        textRefs: [],
        timePointId: (body.timePointId as string | null) ?? null,
        fieldValues: (body.fieldValues as PlanNode["fieldValues"] | undefined) ?? {},
      };
      nodes = insertNodeAt(nodes, node, node.position);
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/plan-nodes\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const held = nodes.find((node) => node.id === id);
      if (held === undefined) return json(404, { detail: "plan node not found" });
      const { fieldValues, ...rest } = body as { fieldValues?: Record<string, FieldValue> } & Record<string, unknown>;
      let values = held.fieldValues;
      if (fieldValues !== undefined && fieldValues !== null) {
        const template = lines.find((line) => line.id === held.lineId)?.fields ?? [];
        const checked: Record<string, FieldValue> = {};
        for (const [fieldId, value] of Object.entries(fieldValues)) {
          const field = template.find((one) => one.id === fieldId);
          if (field === undefined || valueProblem(field, value) !== null) {
            return json(422, { error: "constraint_violated", detail: "value names a field that is not in this template" });
          }
          checked[fieldId] = normalizeValue(field, value);
        }
        values = mergeNodeValues(held.fieldValues, checked);
      }
      nodes = nodes.map((node) => (node.id === id ? { ...node, ...rest, fieldValues: values } : node));
      return ok();
    }
    if (method === "POST" && path === "/story-lines") {
      const line = body as unknown as StoryLine;
      lines = [...lines, { ...line, description: line.description ?? "", fields: line.fields ?? [] }];
      return ok();
    }
    if (method === "POST" && (hit = /^\/story-lines\/([^/]+)\/fields-impact$/.exec(path)) !== null) {
      const line = lines.find((one) => one.id === decodeURIComponent(hit![1]));
      if (line === undefined) return json(404, { detail: "story line not found" });
      return json(200, valuesImpact(line.fields, body.fields as FieldDef[], nodes));
    }
    if (method === "PATCH" && (hit = /^\/story-lines\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const line = lines.find((one) => one.id === id);
      if (line === undefined) return json(404, { detail: "story line not found" });
      const { fields, dropValues, ...rest } = body as { fields?: FieldDef[]; dropValues?: boolean } & Record<string, unknown>;
      if (fields !== undefined) {
        if (fields.some((field) => line.fields.some((old) => old.id === field.id && old.type !== field.type))) {
          return json(422, { error: "constraint_violated", detail: "a field's type cannot change; delete it and add a new one" });
        }
        const impact = valuesImpact(line.fields, fields, nodes);
        if (impact.nodes > 0 && dropValues !== true) {
          return json(409, { error: "field_values_would_drop", detail: "removing these fields or options would clear values", impact });
        }
        nodes = nodes.map((node) => ({ ...node, fieldValues: droppedNodeValues(node.fieldValues, line.fields, fields) }));
      }
      lines = lines.map((one) => (one.id === id ? { ...one, ...rest, ...(fields !== undefined ? { fields } : {}) } : one));
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/plan-nodes\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      if (!nodes.some((node) => node.id === id)) return json(404, { detail: "plan node not found" });
      const removed = subtree(id).map((node) => ({ ...node, textRefs: node.textRefs.map((ref) => ({ ...ref })) }));
      nodes = removeNodeSubtree(nodes, id).nodes;
      const deleted = [...removed.map((node) => node.id), ...removed.flatMap((node) => node.textRefs.map((ref) => ref.id))];
      revision += 1;
      if (query.get("tombstone") === "1") {
        const tombstoneId = `tomb-${++tombstoneCount}`;
        tombstones.set(tombstoneId, { removed, restored: false });
        return json(200, { revision, deleted, tombstoneId });
      }
      return json(200, { revision, deleted });
    }
    if (method === "POST" && (hit = /^\/tombstones\/([^/]+)\/restore$/.exec(path)) !== null) {
      const held = tombstones.get(decodeURIComponent(hit[1]));
      if (held === undefined) return json(404, { error: "not_found", detail: "这条删除记录不存在。" });
      if (held.restored) return json(409, { error: "already_restored", detail: "这一份已经复原过了" });
      const ids = new Set(held.removed.map((node) => node.id));
      const root = held.removed.find((node) => node.parentId === null || !ids.has(node.parentId))!;
      if (nodes.some((node) => ids.has(node.id))) {
        return json(409, { error: "already_modified", detail: "这些计划节点的 id 已被其他节点占用。" });
      }
      if (root.parentId !== null && !nodes.some((node) => node.id === root.parentId)) {
        return json(409, { error: "already_modified", detail: "原来的上级节点已被删除。" });
      }
      held.restored = true;
      nodes = [...insertNodeAt(nodes, { ...root }, root.position), ...held.removed.filter((node) => node.id !== root.id)];
      return ok();
    }
    /*
      批量删除那三条（BATCHDELETE 第 4 步 4c；后端 `batch_delete.py`，dc8e90d）：只认计划节点。影响面「计划节点」那一段：`children` 是勾了的那几个底下一起删掉的
      （子树并集、勾了的本身不算），`textRefs` 是这几棵子树里的对应正文；不在的列进 `missing`。删：子树并集一个事务删掉。拿回：整批放回原位（倒着逐块，同后端）。
    */
    if (method === "POST" && (path === "/deletions/impact" || path === "/deletions")) {
      const items = ((body.items ?? []) as { kind: string; id: string }[]).filter((item) => item.kind === "planNode");
      const missing = items.filter((item) => !nodes.some((node) => node.id === item.id));
      if (path === "/deletions" && missing.length > 0) {
        return json(409, { error: "changed", detail: `要删除的内容里有 ${missing.length} 项已经不在了。`, missing });
      }
      const picked = new Set(items.map((item) => item.id));
      const union = new Map<string, PlanNode>();
      for (const item of items) for (const node of subtree(item.id)) union.set(node.id, node);
      const removed = [...union.values()];
      if (path === "/deletions/impact") {
        const impact = { children: removed.filter((node) => !picked.has(node.id)).length, textRefs: removed.reduce((sum, node) => sum + node.textRefs.length, 0) };
        return json(200, { sections: items.length === missing.length ? [] : [{ kind: "planNode", count: items.length - missing.length, impact }], missing });
      }
      const ids = new Set(removed.map((node) => node.id));
      nodes = nodes.filter((node) => !ids.has(node.id));
      const batchId = `batch-${++batchCount}`;
      batches.set(batchId, { removed: removed.map((node) => ({ ...node, textRefs: node.textRefs.map((ref) => ({ ...ref })) })), restored: false });
      revision += 1;
      return json(200, { revision, batchId, deleted: { planNode: [...ids] }, cleared: { textRefs: removed.flatMap((node) => node.textRefs.map((ref) => ref.id)) }, skipped: [] });
    }
    if (method === "POST" && (hit = /^\/deletions\/([^/]+)\/restore$/.exec(path)) !== null) {
      const batchId = decodeURIComponent(hit[1]);
      const held = batches.get(batchId);
      if (held === undefined) return json(404, { error: "not_found", detail: "这一批删除不存在。" });
      if (held.restored) return json(409, { error: "already_restored", detail: "这一批删除已撤回。" });
      const ids = new Set(held.removed.map((node) => node.id));
      if (nodes.some((node) => ids.has(node.id))) return json(409, { error: "already_modified", detail: "这些计划节点的 id 已被其他节点占用。", item: { kind: "planNode", id: "", title: "" } });
      held.restored = true;
      // 根（上级不在这一批里的）照原位一个个插回去（同一组里按原来的先后），下面的整棵跟回来。
      const roots = held.removed.filter((node) => node.parentId === null || !ids.has(node.parentId)).sort((left, right) => left.position - right.position);
      for (const root of roots) nodes = insertNodeAt(nodes, { ...root }, root.position);
      nodes = [...nodes, ...held.removed.filter((node) => !roots.includes(node))];
      revision += 1;
      return json(200, { revision, batchId, restored: [...roots].reverse().map((node) => ({ kind: "planNodeRemove", id: node.id })) });
    }
    if (method === "POST" && (hit = /^\/plan-nodes\/([^/]+)\/move$/.exec(path)) !== null) {
      if (!nodes.some((node) => node.id === decodeURIComponent(hit![1]))) return json(404, { error: "not_found", detail: "没有这个节点" });
      const moved = relocatePlanNode(nodes, decodeURIComponent(hit[1]), {
        lineId: String(body.lineId),
        parentId: (body.parentId as string | null) ?? null,
        afterId: (body.afterId as string | null) ?? null,
      });
      if (moved === null) return json(422, { error: "constraint_violated", detail: "上级节点不在这条故事线上" });
      nodes = moved;
      return ok();
    }
    if (method === "PUT" && (hit = /^\/story-lines\/([^/]+)\/node-order$/.exec(path)) !== null) {
      const lineId = decodeURIComponent(hit[1]);
      const parentId = (body.parentId as string | null) ?? null;
      const order = (body.nodeIds as string[]).map((id) => nodes.find((node) => node.id === id)!);
      const group = planSiblings(nodes, lineId, parentId);
      if (order.length !== group.length || order.some((node) => node === undefined)) return json(422, { detail: "顺序不完整" });
      nodes = withSiblingOrder(nodes, lineId, parentId, order);
      return ok();
    }
    // 整本重读（`reloadWork`）：书里此刻的样子。
    if (method === "GET" && path === "/work") return json(200, { ...work, revision, nodes, lines });
    if (method === "GET") return json(404, { detail: "not stubbed" });
    return ok();
  };

  const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/api/, "");
    const body = init?.body === undefined || init.body === null ? undefined : withoutBase(JSON.parse(String(init.body)));
    const sent: Sent = { method, path, body };
    if (method !== "GET") log.push(sent);
    return handle(sent, url.searchParams);
  });
  vi.stubGlobal("fetch", fetchStub);

  return {
    log,
    /** 书里此刻的计划节点（按线、上级、位置排好，方便比）。 */
    nodes: () => [...nodes].sort((a, b) => (a.lineId + (a.parentId ?? "") + a.position).localeCompare(b.lineId + (b.parentId ?? "") + b.position)),
    node: (id: string) => nodes.find((node) => node.id === id),
    /** 书里此刻的故事线（C2 B 步：作用描述、节点模板跟着写入走）。 */
    lines: () => lines,
    line: (id: string) => lines.find((line) => line.id === id),
    /** 一条线在书里排出来的样子：「编号 标题」，从上到下。 */
    outline: (lineId: string) => {
      const out: string[] = [];
      const walk = (parentId: string | null, prefix: string) =>
        planSiblings(nodes, lineId, parentId).forEach((node, index) => {
          const number = prefix === "" ? String(index + 1) : `${prefix}.${index + 1}`;
          out.push(`${number}:${node.title}`);
          walk(node.id, number);
        });
      walk(null, "");
      return out;
    },
    fail: (match: (sent: Sent) => boolean, status = 500) => {
      failing = { match, status };
    },
    heal: () => {
      failing = null;
    },
  };
}
