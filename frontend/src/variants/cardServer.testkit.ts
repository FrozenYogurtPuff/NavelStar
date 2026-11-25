import { vi } from "vitest";
import { carriedFieldValues, droppedFieldValues, fold, isEmptyValue, normalizeValue, valueProblem } from "../fieldTemplates";
import type { CardCategory, Concept, FieldDef, FieldValue, Relation, Work } from "../types";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 设定卡分类那一单（作者 10-06，`spec-card-categories.md`）的假后端：照 spec 的规矩在内存里管设定卡、关系卡和分类清单，会话发出去的
 * 每一笔写入都落到这一份上。be 的 `be-card-categories` 合进来之前前端靠它测；合进来之后真后端 e2e 补同一批判据。
 *
 * **只照 spec 写，不多一格**：
 * - 卡上的分类存名字（`type`，可空 = 未分类）；关系另有 `value`（线上的字）。
 * - **自动跟着卡走**（spec 文末）：建卡 / 换分类换成清单里没有的名字 → 自动加（模板空，排在同一类最后）；删卡 / 换分类让某个分类在同一类
 *   里再没有卡、且模板空 → 自动删。有模板的留着。手动建的分类（没卡没模板）照常留着——自动删只在「删卡 / 换分类」那一刻判。
 * - `POST /card-categories {kind, name, template?}` → `{revision, id}`：名字空 422、同一类同名 409。
 * - `PATCH /card-categories/{id} {name?, template?}` → `{revision}`：改名时同一类、`type == 旧名` 的卡一起改；撞名 409。
 * - `DELETE /card-categories/{id}` → `{revision, cleared}`：用它的卡改成空串。
 * - `PUT /card-categories/order {kind, ids}` → `{revision}`：整份 id，不全 422。
 * - `GET /work` 回书里此刻的样子，带 `cardCategories`；`GET /card-categories` 只回那一份清单（`{cardCategories}`，CONTROL 10-07 加的
 *   轻接口：写完之后前端只读这一条）。
 *
 * 套模板**不在这里**：spec 说作者在界面上新建 / 换分类时前端套好、写入照常发（后端只在记 AI 提议时套）。所以这里存的正文就是前端发来的
 * 那一份——测「前端套没套」问的正是它。
 *
 * 别的写入一律回 `{revision}`；别的 GET 只认登场区间预检（回 0），其余 404。
 *
 * **C2（作者 10-10）加的那几条**，照后端 `field_templates` / `card_categories` / `cards` 的规矩（spec-c2-field-templates）：
 * - 分类的 `description`、`fields`（POST / PATCH 收；PATCH 的 `fields` 整份换）。删掉的字段 / 选项在卡上有非空值（连各时间点）而没带
 *   `dropValues: true` → 409 `field_values_would_drop`（带 `impact`）；带了就清（`droppedFieldValues`）。同 id 换类型 422。
 * - `POST /card-categories/{id}/fields-impact {fields}` → `{cards, fields, options}`：只算不写。
 * - `POST /concepts` / `/relations` 的 `fieldValues`（最初那一份）、`PUT /cards/{kind}/{id}/field-values {timePointId, values, unset?}`：
 *   按卡现在分类的字段表校验，不合 422；最初那一份写空值 = 删那一格，某一刻写空值留一格（从这一刻起清掉）。
 * - 换分类（PATCH 的 `type` 变了）：同名同类型的值搬过去、其余留着（`carriedFieldValues`）。
 *
 * **删概念卡的墓碑（EXP-BATCH4 单 20 · B7）**，照后端 `tombstone.py` 的 `conceptRemove`：
 * - `DELETE /concepts/{id}?tombstone=1` 照常删，回包多一格 `tombstoneId`；墓碑记下那张卡、连带删掉的关系卡、删之前那一份分类清单。
 * - `POST /tombstones/{id}/restore` → `{revision}`：卡和那几张关系卡原样放回，删卡时跟着没了的分类放回（同后端「卡、连带的关系卡、各自的描述版本、
 *   字段值、分类」）。墓碑不在 404；复原过 409 `already_restored`；卡的 id 又被占了 / 关系卡另一头的卡没了 409 `already_modified`（`detail` 是后端那句人话）。
 */
export type Sent = { method: string; path: string; body: unknown };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function stubCardServer(work: Work) {
  let concepts: Concept[] = clone(work.concepts);
  let relations: Relation[] = clone(work.relations);
  let categories: CardCategory[] = clone(work.cardCategories);
  const log: Sent[] = [];
  let revision = work.revision;
  let made = 0;
  let failing: { match: (sent: Sent) => boolean; status: number } | null = null;
  const tombstones = new Map<string, { concept: Concept; relations: Relation[]; categories: CardCategory[]; spent: boolean }>();

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const ok = (extra: Record<string, unknown> = {}) => json(200, { revision: ++revision, ...extra });

  const cardsOf = (kind: "concept" | "relation"): readonly { type: string }[] => (kind === "concept" ? concepts : relations);
  const fieldsOfType = (kind: "concept" | "relation", name: string): FieldDef[] =>
    name === "" ? [] : categories.find((one) => one.kind === kind && one.name === name)?.fields ?? [];
  /** 按字段表校验一组值：字段不在表里、值不合，回一句；合回 null。 */
  const valuesProblem = (fields: FieldDef[], values: Record<string, FieldValue>): string | null => {
    for (const [fieldId, value] of Object.entries(values)) {
      const field = fields.find((one) => one.id === fieldId);
      if (field === undefined) return "value names a field that is not in this template";
      const problem = valueProblem(field, value);
      if (problem !== null) return problem;
    }
    return null;
  };
  const writeValues = <T extends Concept | Relation>(
    kind: "concept" | "relation",
    card: T,
    at: string,
    values: Record<string, FieldValue>,
    unset: string[],
  ): T => {
    const fields = fieldsOfType(kind, card.type);
    const next: Record<string, Record<string, FieldValue>> = { ...card.fieldValues };
    for (const fieldId of unset) {
      const history = { ...(next[fieldId] ?? {}) };
      delete history[at];
      if (Object.keys(history).length === 0) delete next[fieldId];
      else next[fieldId] = history;
    }
    for (const [fieldId, raw] of Object.entries(values)) {
      const field = fields.find((one) => one.id === fieldId)!;
      const value = normalizeValue(field, raw);
      const history = { ...(next[fieldId] ?? {}) };
      if (at === "" && isEmptyValue(value)) delete history[at];
      else history[at] = value;
      if (Object.keys(history).length === 0) delete next[fieldId];
      else next[fieldId] = history;
    }
    return { ...card, fieldValues: next };
  };
  /** 字段表换成 `after` 会清掉哪些值（同后端 `_fields_impact`）：有非空值的卡，按字段 / 选项各列一行。 */
  const fieldsImpact = (before: FieldDef[], after: FieldDef[]) => {
    const every = new Set<string>();
    const all = [...concepts.map((card) => ["concept", card] as const), ...relations.map((card) => ["relation", card] as const)];
    const holders = (fieldId: string, optionId?: string) => {
      const keys = new Set<string>();
      for (const [kind, card] of all) {
        const hit = Object.values(card.fieldValues[fieldId] ?? {}).some((value) =>
          optionId === undefined ? !isEmptyValue(value) : value === optionId || (Array.isArray(value) && value.includes(optionId)),
        );
        if (hit) keys.add(`${kind}:${card.id}`);
      }
      return keys;
    };
    const fields = [];
    const options = [];
    for (const field of before) {
      const kept = after.find((one) => one.id === field.id);
      if (kept === undefined) {
        const keys = holders(field.id);
        keys.forEach((key) => every.add(key));
        if (keys.size > 0) fields.push({ id: field.id, name: field.name, cards: keys.size });
        continue;
      }
      for (const option of field.options) {
        if (kept.options.some((one) => one.id === option.id)) continue;
        const keys = holders(field.id, option.id);
        keys.forEach((key) => every.add(key));
        if (keys.size > 0) options.push({ fieldId: field.id, fieldName: field.name, optionId: option.id, label: option.label, cards: keys.size });
      }
    }
    return { cards: every.size, fields, options };
  };
  const ofKind = (kind: string) => categories.filter((one) => one.kind === kind).sort((a, b) => a.position - b.position);

  /** 自动加：名字非空、同一类清单里没有 → 加在最后，模板空。 */
  const autoAdd = (kind: "concept" | "relation", name: string) => {
    if (name === "" || categories.some((one) => one.kind === kind && one.name === name)) return;
    const last = ofKind(kind).at(-1);
    categories.push({ id: `cat-auto-${++made}`, kind, name, template: "", position: last === undefined ? 0 : last.position + 1, description: "", fields: [] });
  };
  /** 自动删：同一类里再没有卡用它、且模板空。 */
  const autoRemove = (kind: "concept" | "relation", name: string) => {
    if (name === "") return;
    if (cardsOf(kind).some((card) => card.type === name)) return;
    categories = categories.filter(
      (one) => !(one.kind === kind && one.name === name && one.template === "" && one.description === "" && one.fields.length === 0),
    );
  };

  const handle = (sent: Sent, query: URLSearchParams = new URLSearchParams()): Response => {
    if (failing !== null && failing.match(sent)) return json(failing.status, { error: "boom", detail: "服务那边写不进去" });
    const { method, path } = sent;
    const body = (sent.body ?? {}) as Record<string, unknown>;
    let hit: RegExpExecArray | null;

    /* ---- 概念卡 ---- */
    if (method === "POST" && path === "/concepts") {
      const card: Concept = {
        id: String(body.id),
        title: String(body.title ?? ""),
        type: String(body.type ?? ""),
        aliases: [],
        fieldValues: {},
        description: String(body.description ?? ""),
        snapshots: {},
        existsFrom: null,
        existsUntil: null,
      };
      const initial = (body.fieldValues ?? {}) as Record<string, FieldValue>;
      autoAdd("concept", card.type);
      const problem = valuesProblem(fieldsOfType("concept", card.type), initial);
      if (problem !== null) return json(422, { error: "constraint_violated", detail: problem });
      concepts.push(writeValues("concept", card, "", initial, []));
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/concepts\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = concepts.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "concept not found" });
      const carry = (card: Concept): Concept =>
        typeof body.type === "string" && body.type !== was.type
          ? { ...card, fieldValues: carriedFieldValues(card.fieldValues, fieldsOfType("concept", was.type), fieldsOfType("concept", body.type)) }
          : card;
      concepts = concepts.map((card) => (card.id === id ? carry({ ...card, ...(body as Partial<Concept>) }) : card));
      if (typeof body.type === "string" && body.type !== was.type) {
        autoAdd("concept", body.type);
        autoRemove("concept", was.type);
      }
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/concepts\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = concepts.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "concept not found" });
      const gone = relations.filter((card) => card.aId === id || card.bId === id);
      const before = clone(categories);
      concepts = concepts.filter((card) => card.id !== id);
      relations = relations.filter((card) => !gone.includes(card));
      autoRemove("concept", was.type);
      for (const relation of gone) autoRemove("relation", relation.type);
      if (query.get("tombstone") !== "1") return ok({ deleted: [id, ...gone.map((card) => card.id)] });
      const tombstoneId = `tomb-${++made}`;
      tombstones.set(tombstoneId, { concept: clone(was), relations: clone(gone), categories: before, spent: false });
      return ok({ deleted: [id, ...gone.map((card) => card.id)], tombstoneId });
    }
    if (method === "POST" && (hit = /^\/tombstones\/([^/]+)\/restore$/.exec(path)) !== null) {
      const held = tombstones.get(decodeURIComponent(hit[1]));
      if (held === undefined) return json(404, { detail: "这条删除记录不存在。" });
      if (held.spent) return json(409, { error: "already_restored", detail: "这一份已经复原过了" });
      if (concepts.some((card) => card.id === held.concept.id)) {
        return json(409, { error: "already_modified", detail: "这张设定卡的 id 已被其他设定卡占用。" });
      }
      const ends = new Set([held.concept.id, ...concepts.map((card) => card.id)]);
      if (held.relations.some((card) => !ends.has(card.aId) || !ends.has(card.bId))) {
        return json(409, { error: "already_modified", detail: "一并删除的关系卡另一端的设定卡已被删除。" });
      }
      held.spent = true;
      concepts = [...concepts, clone(held.concept)];
      relations = [...relations, ...clone(held.relations)];
      const named: ["concept" | "relation", string][] = [
        ["concept", held.concept.type],
        ...held.relations.map((card): ["concept" | "relation", string] => ["relation", card.type]),
      ];
      for (const [kind, name] of named) {
        if (name === "" || categories.some((one) => one.kind === kind && one.name === name)) continue;
        const was = held.categories.find((one) => one.kind === kind && one.name === name);
        if (was !== undefined) categories.push(clone(was));
        else autoAdd(kind, name);
      }
      return ok();
    }

    /* ---- 关系卡 ---- */
    if (method === "POST" && path === "/relations") {
      const card: Relation = {
        id: String(body.id),
        aId: String(body.aId),
        bId: String(body.bId),
        type: String(body.type ?? ""),
        value: String(body.value ?? ""),
        directed: body.directed !== false,
        aliases: [],
        fieldValues: {},
        description: String(body.description ?? ""),
        snapshots: {},
        existsFrom: null,
        existsUntil: null,
      };
      const initial = (body.fieldValues ?? {}) as Record<string, FieldValue>;
      autoAdd("relation", card.type);
      const problem = valuesProblem(fieldsOfType("relation", card.type), initial);
      if (problem !== null) return json(422, { error: "constraint_violated", detail: problem });
      relations.push(writeValues("relation", card, "", initial, []));
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/relations\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = relations.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "relation not found" });
      const carry = (card: Relation): Relation =>
        typeof body.type === "string" && body.type !== was.type
          ? { ...card, fieldValues: carriedFieldValues(card.fieldValues, fieldsOfType("relation", was.type), fieldsOfType("relation", body.type)) }
          : card;
      relations = relations.map((card) => (card.id === id ? carry({ ...card, ...(body as Partial<Relation>) }) : card));
      if (typeof body.type === "string" && body.type !== was.type) {
        autoAdd("relation", body.type);
        autoRemove("relation", was.type);
      }
      return ok();
    }
    if (method === "DELETE" && (hit = /^\/relations\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = relations.find((card) => card.id === id);
      if (was === undefined) return json(404, { detail: "relation not found" });
      relations = relations.filter((card) => card.id !== id);
      autoRemove("relation", was.type);
      return ok({ deleted: [id] });
    }

    /* ---- 卡上那一份正文（初始那一份 / 某一刻那一份） ---- */
    if (method === "PUT" && (hit = /^\/cards\/(concept|relation)\/([^/]+)\/text$/.exec(path)) !== null) {
      const kind = hit[1];
      const id = decodeURIComponent(hit[2]);
      const at = (body.timePointId as string | null) ?? null;
      const text = String(body.text ?? "");
      const write = <T extends Concept | Relation>(card: T): T =>
        card.id !== id ? card : at === null ? { ...card, description: text } : { ...card, snapshots: { ...card.snapshots, [at]: text } };
      if (kind === "concept") concepts = concepts.map(write);
      else relations = relations.map(write);
      return ok();
    }

    /* ---- 卡上的字段值（C2） ---- */
    if (method === "PUT" && (hit = /^\/cards\/(concept|relation)\/([^/]+)\/field-values$/.exec(path)) !== null) {
      const kind = hit[1] as "concept" | "relation";
      const id = decodeURIComponent(hit[2]);
      const card = (kind === "concept" ? concepts : relations).find((one) => one.id === id);
      if (card === undefined) return json(404, { detail: "no such card" });
      const values = (body.values ?? {}) as Record<string, FieldValue>;
      const unset = (body.unset ?? []) as string[];
      const problem = valuesProblem(fieldsOfType(kind, card.type), values);
      if (problem !== null) return json(422, { error: "constraint_violated", detail: problem });
      const at = (body.timePointId as string | null) ?? "";
      if (kind === "concept") concepts = concepts.map((one) => (one.id === id ? writeValues(kind, one, at, values, unset) : one));
      else relations = relations.map((one) => (one.id === id ? writeValues(kind, one, at, values, unset) : one));
      return ok();
    }

    /* ---- 分类清单 ---- */
    if (method === "POST" && path === "/card-categories") {
      const kind = String(body.kind) as "concept" | "relation";
      const name = String(body.name ?? "");
      if (name.trim() === "") return json(422, { detail: "name must not be empty" });
      if (categories.some((one) => one.kind === kind && one.name === name)) return json(409, { detail: "duplicate category" });
      const last = ofKind(kind).at(-1);
      const id = `cat-new-${++made}`;
      categories.push({
        id,
        kind,
        name,
        template: String(body.template ?? ""),
        position: last === undefined ? 0 : last.position + 1,
        description: String(body.description ?? ""),
        fields: (body.fields ?? []) as FieldDef[],
      });
      return ok({ id });
    }
    if (method === "PUT" && path === "/card-categories/order") {
      const kind = String(body.kind);
      const ids = body.ids as string[];
      const group = ofKind(kind);
      if (ids.length !== group.length || group.some((one) => !ids.includes(one.id))) return json(422, { detail: "order incomplete" });
      categories = categories.map((one) => (one.kind === kind ? { ...one, position: ids.indexOf(one.id) } : one));
      return ok();
    }
    if (method === "PATCH" && (hit = /^\/card-categories\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = categories.find((one) => one.id === id);
      if (was === undefined) return json(404, { detail: "category not found" });
      if (typeof body.name === "string" && body.name !== was.name) {
        const name = body.name;
        if (name.trim() === "") return json(422, { detail: "name must not be empty" });
        if (categories.some((one) => one.kind === was.kind && one.name === name)) return json(409, { detail: "duplicate category" });
        if (was.kind === "concept") concepts = concepts.map((card) => (card.type === was.name ? { ...card, type: name } : card));
        else relations = relations.map((card) => (card.type === was.name ? { ...card, type: name } : card));
      }
      if (Array.isArray(body.fields)) {
        const after = body.fields as FieldDef[];
        const names = after.map((field) => fold(field.name));
        if (names.some((name) => name === "") || new Set(names).size !== names.length) return json(422, { detail: "bad field names" });
        if (after.some((field) => was.fields.some((old) => old.id === field.id && old.type !== field.type))) {
          return json(422, { detail: "a field's type cannot change" });
        }
        const impact = fieldsImpact(was.fields, after);
        if (impact.cards > 0 && body.dropValues !== true) {
          return json(409, { error: "field_values_would_drop", detail: "confirm with dropValues", impact });
        }
        concepts = concepts.map((card) => ({ ...card, fieldValues: droppedFieldValues(card.fieldValues, was.fields, after) }));
        relations = relations.map((card) => ({ ...card, fieldValues: droppedFieldValues(card.fieldValues, was.fields, after) }));
      }
      categories = categories.map((one) =>
        one.id === id
          ? {
              ...one,
              ...(typeof body.name === "string" ? { name: body.name } : {}),
              ...(typeof body.template === "string" ? { template: body.template } : {}),
              ...(typeof body.description === "string" ? { description: body.description } : {}),
              ...(Array.isArray(body.fields) ? { fields: body.fields as FieldDef[] } : {}),
            }
          : one,
      );
      return ok();
    }
    if (method === "POST" && (hit = /^\/card-categories\/([^/]+)\/fields-impact$/.exec(path)) !== null) {
      const was = categories.find((one) => one.id === decodeURIComponent(hit![1]));
      if (was === undefined) return json(404, { detail: "category not found" });
      return json(200, fieldsImpact(was.fields, (body.fields ?? []) as FieldDef[]));
    }
    // 删分类预检（EXP-BATCH3 单 11 · T9，合同 `contracts/field-drop.json` 的 `categoryDelete.impact`）：只数现在用着这个分类的卡；一张卡一个字段算一格；逐个列有值的字段。
    if (method === "GET" && (hit = /^\/card-categories\/([^/]+)\/delete-impact$/.exec(path)) !== null) {
      const was = categories.find((one) => one.id === decodeURIComponent(hit![1]));
      if (was === undefined) return json(404, { detail: "category not found" });
      const using = (was.kind === "concept" ? concepts : relations).filter((card) => card.type === was.name);
      const filled = (card: (typeof using)[number], fieldId: string) =>
        Object.values(card.fieldValues[fieldId] ?? {}).some((value) => !isEmptyValue(value));
      const fields = was.fields
        .map((field) => ({ id: field.id, name: field.name, cards: using.filter((card) => filled(card, field.id)).length }))
        .filter((one) => one.cards > 0);
      const valueCards = using.filter((card) => was.fields.some((field) => filled(card, field.id))).length;
      const valueCells = fields.reduce((sum, one) => sum + one.cards, 0);
      return json(200, { cards: using.length, valueCards, valueCells, fields });
    }
    if (method === "DELETE" && (hit = /^\/card-categories\/([^/]+)$/.exec(path)) !== null) {
      const id = decodeURIComponent(hit[1]);
      const was = categories.find((one) => one.id === id);
      if (was === undefined) return json(404, { detail: "category not found" });
      let cleared = 0;
      const clear = <T extends { type: string }>(card: T): T => {
        if (card.type !== was.name) return card;
        cleared += 1;
        return { ...card, type: "" };
      };
      if (was.kind === "concept") concepts = concepts.map(clear);
      else relations = relations.map(clear);
      categories = categories.filter((one) => one.id !== id);
      return ok({ cleared });
    }

    if (method === "GET" && path === "/work") {
      return json(200, { ...clone(work), revision, concepts, relations, cardCategories: categories });
    }
    if (method === "GET" && path === "/card-categories") return json(200, { cardCategories: categories });
    if (method === "GET" && path.endsWith("/existence-impact")) return json(200, { snapshotsOutsideRange: 0 });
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
    /** 书里此刻一类分类的名字，按清单的先后。 */
    names: (kind: "concept" | "relation") => ofKind(kind).map((one) => one.name),
    category: (kind: "concept" | "relation", name: string) => categories.find((one) => one.kind === kind && one.name === name),
    concept: (id: string) => concepts.find((card) => card.id === id),
    relation: (id: string) => relations.find((card) => card.id === id),
    fail: (match: (sent: Sent) => boolean, status = 500) => {
      failing = { match, status };
    },
    heal: () => {
      failing = null;
    },
  };
}
