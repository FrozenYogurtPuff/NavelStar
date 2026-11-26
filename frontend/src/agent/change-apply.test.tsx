import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { adoptsOnBackend, textHash } from "../adoptRemote";
import type { AdoptSeen, ChangeItemView } from "../api/writes";
import { assess, type TimePointNow, type WorkText } from "../changeList";
import { work } from "../fixture";
import { afterIdOf, positionAfter } from "../model";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { FieldDef, Work } from "../types";
import { VariantA } from "../variants/VariantA";
import {
  beatOfRow,
  beatStructureNow,
  chapterStructureNow,
  landChapters,
  landTextRefs,
  type BeatStructure,
  type ChapterStructure,
  type Structure,
} from "../manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  SA_TEXT,
  splitBook,
} from "../structureSplit.testkit";
import { RESPONSE_SHAPE, textBackend, type TextBackend } from "../test-fixtures/textBackend";
import { withoutBaseText } from "../test-fixtures/withoutBase";

/**
 * 采纳一条**结构族**提议之后，作品上到底发生了什么。
 *
 * `changeList.test.ts` 问的是判定层交出来的那个 `apply` 长什么样，
 * `ChangeListPanel.test.tsx` 问的是面板把它交给了谁——两处喂的都是自己写的口子，
 * **`VariantAWrite` 的 `applyToWork` 里那五条新路由接错了、或者压根没接，两边一条都
 * 不会红**。这一份从 `VariantA` 这一头进来，跑的是真的 `SessionProvider`，断的是
 * **真的发出去的那条 HTTP**。
 *
 * 为什么断到线上而不是数「`session.relocateTimeNode` 被调了几次」：它的第三个实参是
 * **槽号**，而槽号是这一层用 `positionAfter` 从「排在谁后面」换算出来的。参数调换、
 * 换算漏掉、整条路由删成 `return`——三种都没有类型错误，只会让作品上被改的是别的东西，
 * 或者什么都不发生。那条 `PUT /time-nodes/{id}/location` 里的 `orderedSiblingIds` 是
 * 唯一说得清「它到底落在第几个」的东西。
 *
 * 顺带钉住「一条都不许绕过 `session.*` 直接调 `writes.ts`」（规格 §6.7）：那串
 * `orderedSiblingIds` 是 `session.relocateTimeNode` 从本地那棵树算出来的，绕过去的话
 * 这一层根本拿不到它。
 */

type Wire = { url: string; method: string; body: string | null };

/** 「同一处」那一行里、接在前一步后面那张卡上的按钮（`adopt-together.test.tsx` 同一个字）。 */
const TOGETHER = "连同它依赖的那几条一起采纳";

/** `GET /chapters/{id}/delete-impact` 回的四个数。 */
const CHAPTER_IMPACT = { textRefs: 2, planNodes: 1, beats: 0, threads: 4 };

/**
 * 删一条时刻，服务端会回哪一份级联账。
 *
 * **不能回一份空的**：`deleteTimeNode` 拿它和自己数出来的那一份逐组对（`cascadeMismatch`），
 * 对不上就整笔回滚、屏幕上多一条和这几条测试无关的横条。所以这里照服务端的规则数一遍
 * ——夹具里每一条时刻都被计划节点或对应正文引用着，挑一条「没人引用的」来删是挑不出来的。
 */
function cascadeFor(rootId: string): Record<string, unknown> {
  const doomed = new Set<string>();
  const gather = (id: string) => {
    doomed.add(id);
    work.timeNodes.filter((node) => node.parentId === id).forEach((node) => gather(node.id));
  };
  gather(rootId);
  const hit = (at: string | null): boolean => at !== null && doomed.has(at);
  const touched = (card: {
    snapshots: Record<string, string>;
    existsFrom: string | null;
    existsUntil: string | null;
  }): boolean =>
    Object.keys(card.snapshots).some((at) => doomed.has(at)) ||
    hit(card.existsFrom) ||
    hit(card.existsUntil);
  return {
    revision: 1,
    deleted: [...doomed],
    cleared: {
      planNodes: work.nodes.filter((node) => hit(node.timePointId)).map((node) => node.id),
      textRefs: work.nodes.flatMap((node) =>
        node.textRefs.filter((ref) => hit(ref.timePointId)).map((ref) => ref.id),
      ),
      chapters: work.chapters.filter((one) => hit(one.timePointId)).map((one) => one.id),
      // 服务端把两张卡表并成一列，键是 `kind:id`。
      cards: [
        ...work.concepts.filter(touched).map((card) => `concept:${card.id}`),
        ...work.relations.filter(touched).map((card) => `relation:${card.id}`),
      ],
    },
  };
}

/**
 * 删一条计划节点，服务端会回哪一份账：整棵子树的节点 id **加上**这些节点身上每一处
 * 对应正文的 id（`backend/plan.py` 的 `delete_plan_node`）。`deletePlanNode` 拿它和
 * 自己数出来的那一份逐条对，少一处多一处都是一次回滚。
 */
function planCascadeFor(rootId: string): string[] {
  const doomed = new Set<string>();
  const gather = (id: string) => {
    doomed.add(id);
    work.nodes.filter((node) => node.parentId === id).forEach((node) => gather(node.id));
  };
  gather(rootId);
  return [
    ...doomed,
    ...work.nodes
      .filter((node) => doomed.has(node.id))
      .flatMap((node) => node.textRefs.map((ref) => ref.id)),
  ];
}

/**
 * 清单面板要的四条（照 `margin-panel.test.tsx` 的形状），外加**每一条请求都记进
 * `wire`**——五条结构路由发出去的那几笔就在里头。
 *
 * 这四条原来是右栏「变更清单」那一格发的；那一格 2026-09-09 整格撤了（作者：「现在
 * 三个页面上共享页边协作的内容，协作清单都撤掉」），面板跟着提议卡长在「协作」身体
 * 里，请求一条没变。
 */
function stubChangeList(
  items: ChangeItemView[],
  extra: {
    /** 墓碑 id → `GET /tombstones/{id}` 的回包（撤回删除类要先读它）。不在表里的是 404。 */
    tombstones?: Record<string, unknown>;
    /** `POST …/restore-removed` 回包里的 `restored` 填哪几组；没给的组是空的。 */
    restored?: Record<string, unknown>;
    /** `POST /chapters/{id}/split` / `POST /beats/{id}/split` 的回包（提议卡 S7）。 */
    split?: unknown;
    /** 给了就压住拆分那一条的回包，直到测试放行（「请求在路上」那一段）。合并、复原结构那两条同样压。 */
    gate?: Promise<void>;
    /** `POST …/restore-structure` 回包里的 `restored`。 */
    restoredStructure?: Structure;
    /** `POST /chapters/merge` / `POST /beats/merge` 的回包（提议卡 S8）。 */
    merge?: unknown;
    /**
     * 写（GET 以外）那几趟什么时候回话。缺省 `"next-turn"`：隔一轮，见下面桩里那段。`"same-turn"`：同轮就回——回包抢在
     * React 下一次渲染之前落地，「写入回包早于下一帧渲染」那一组用它。
     */
    replies?: "next-turn" | "same-turn";
    /** 给了、而且对这一趟回真，这一趟就回 500（写入失败那一档）。 */
    failWrite?: (method: string, url: string) => boolean;
    /**
     * 给了就压住打历史点那一趟（`POST /history`，采纳前的「应用变更前」、撤回前的「撤回变更前」）的回包，直到测试放行
     * （fe-frozen：判定之后、写之前那段空档，竞态那几行在这里把目标删掉）。
     */
    historyGate?: Promise<void>;
    /** 给了就压住这一条记账那一趟（`PATCH /change-items/{itemId}/status`）的回包，直到测试放行（fe-frozen2 A1）。 */
    statusGate?: { itemId: string; gate: Promise<void> };
    /**
     * 对话里那几轮（`GET /agent/threads/{id}`）。缺省每条各占一轮、快照只有 id（`storedThreadWithProposals`）；「同一处」那一行
     * 要同一轮、带整条快照（`CollabRound` 按快照的段流算），fe-frozen2 A1 给这一格。
     */
    thread?: unknown;
    /**
     * 拆 / 合那几条（`POST …/split`、`…/merge`）按网址各回各的、各压各的（fe-frozen2 B：同一章两次拆 / 合重叠）。交回
     * `undefined` 就照上面 `split` / `merge` / `gate` 那一套。
     */
    structureReply?: (url: string) => { gate?: Promise<void>; body: unknown } | undefined;
    /** `GET /api/work` 回哪一本（`session.reloadWork()`——换世界那几条路——要读它，fe-frozen2 C）。 */
    reloaded?: Work;
    /** 写（GET 以外）按方法 + 网址压住，直到测试放行（fe-frozen2 C）。交回 `undefined` 就照常回。 */
    writeGate?: (method: string, url: string) => Promise<void> | undefined;
    /** 写（GET 以外）按方法 + 网址 + 请求体自定回包——照真后端的校验回 422 那种（fe-stale）。交回 `undefined` 就照常回。 */
    replyWrite?: (method: string, url: string, body: unknown) => { status: number; body: unknown } | undefined;
    /**
     * 采纳搬到后端（第 1、2 批）：名单里的类卡上「应用」「撤回」调 `POST /change-items/adopt` / `…/undo`，判、打点、写书、记账在后端一趟做完。桩照后端
     * 那样把那一条记成已采纳（带 `application`）/ 回到待处理，之后 `GET /api/work` 回后端写过之后的那一份（`book`，页面拿它接书）。
     */
    remote?: {
      book?: Work;
      application?: Record<string, unknown>;
      onAdopt?: (itemId: string) => { book?: Work; application?: Record<string, unknown> };
    };
    /**
     * `GET /api/card-categories` 回书里那一刻的分类清单（分类那一路写失败都靠这一读回滚，`refreshCardCategories`）。交回的要是真后端那时候的样子
     * ——测试自己跟着写入改它，不许写死成「回滚之后该是的样子」。不给照旧：这一读读不懂，页面上的清单不换。
     */
    cardCategories?: () => unknown[];
  } = {},
  /** 开页那一本（正文两类的后端替身从它起步）。 */
  book: Work = work,
): Wire[] {
  const wire: Wire[] = [];
  /** 后端写过之后的那一本（`remote.book`）：采纳 / 撤回落地以后 `GET /api/work` 回它。 */
  let remoteBook: Work | undefined;
  /*
    正文两类（`text.replace` / `text.insert`，采纳搬到后端第 4 批，单子 order-adopt-b4）的采纳、撤回、撤回前那一问归后端替身答（`textBackend`：判、写、记照合同钉住
    的那几份，回包形状照 `contracts/adopt-response-shape.json`）。替身那一本跟着这一份桩走——真后端判的是此刻盘上那一份，替身不许停在开页那一刻：作者存的正文
    （`PUT /chapters/{id}/text`）照存进去，拆 / 合回包的 `after` 照落一遍（`landOnBackend`），revision 不比桩回过的小（页面接书时比这个数，见 `textBackend`）。
    替身写过一次以后 `GET /api/work` 回它那一本。
  */
  const backend = textBackend(items, book);
  textBackendNow = backend;
  let textLanded = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const body = raw === null ? null : withoutBaseText(raw);
      wire.push({ url, method, body });
      // **隔一轮再回话**，同真的服务端：它不会在发请求的那一个微任务里就把话说完。
      //
      // ~~面板的收口压在这个差上~~（从前它要先看见保存状态转到「保存中」、再看见它回到「已保存」，桩同轮就回，React 把
      // 两次状态并成一次渲染，面板**永远停在等**）——现在它等的是写入链自己交回来的落定（`settleWork`），不再看保存状态的
      // 中间帧。同轮回话那一档由「写入回包早于下一帧渲染」那一组专门守（`replies: "same-turn"`）。
      if (extra.replies !== "same-turn" || method === "GET") await new Promise((done) => setTimeout(done, 0));
      const json = (value: unknown) => {
        // 桩回过的 revision 替身跟上（真后端只有一个计数）：不然替身那一本读回来比写入链见过的旧，接书照 F3 那一道当没读回来。
        const revision = (value as { revision?: unknown } | null)?.revision;
        if (typeof revision === "number") while (backend.revision < revision) backend.bump();
        return new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };
      if (method === "GET" && new URL(url, "http://x").pathname === "/api/work" && textLanded) {
        const served = await backend.answer(url, method, null);
        if (served !== null) return served;
      }
      if (method === "GET" && new URL(url, "http://x").pathname === "/api/work" && remoteBook !== undefined) {
        return json(remoteBook);
      }
      if (method === "GET" && new URL(url, "http://x").pathname === "/api/work" && extra.reloaded !== undefined) {
        return json(extra.reloaded);
      }
      if (method === "GET" && new URL(url, "http://x").pathname === "/api/card-categories" && extra.cardCategories !== undefined) {
        return json({ cardCategories: extra.cardCategories() });
      }
      if (method !== "GET") {
        const held = extra.writeGate?.(method, url);
        if (held !== undefined) await held;
      }
      if (method !== "GET") {
        const own = extra.replyWrite?.(method, url, body === null ? null : JSON.parse(body));
        if (own !== undefined) {
          return new Response(JSON.stringify(own.body), {
            status: own.status,
            headers: { "Content-Type": "application/json" },
          });
        }
      }
      if (extra.failWrite?.(method, url) === true) {
        return new Response(JSON.stringify({ error: "internal", detail: "写不进去" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      const at = new URL(url, "http://x").pathname;
      if (method === "POST" && at === "/api/change-items/adopt") {
        const ids = (JSON.parse(raw ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        if (ids.some((id) => TEXT_KINDS.has(items.find((one) => one.id === id)?.kind ?? ""))) {
          textLanded = true;
          return (await backend.answer(url, method, raw)) as Response;
        }
      }
      if (/^\/api\/change-items\/[^/]+\/(undo|undo-check)$/.test(at)) {
        const answered = await backend.answer(url, method, raw);
        if (answered !== null) {
          if (method === "POST") textLanded = true;
          return answered;
        }
      }
      // 作者存的正文进替身那一本（同真后端 `save_chapter_text`：正文 + 带来的那几格节拍范围）。
      const savedText = /^\/api\/chapters\/([^/]+)\/text$/.exec(at);
      if (method === "PUT" && savedText !== null) {
        const sent = JSON.parse(raw ?? "{}") as { text: string; beatRanges?: { beatId: string; range?: { start: number; end: number } | null }[] | null };
        const chapter = backend.book.chapters.find((one) => one.id === decodeURIComponent(savedText[1]));
        if (chapter !== undefined) {
          chapter.text = sent.text;
          for (const entry of sent.beatRanges ?? []) {
            const beat = chapter.beats.find((one) => one.id === entry.beatId);
            if (beat !== undefined) beat.range = entry.range ?? null;
          }
        }
      }
      // 清单面板只从「协作」里 `propose_*` 底下那张卡长出来，所以这条脉络上得真有
      // 那么一轮。见 `storedThreadWithProposals`。
      if (url.includes("/agent/threads/")) {
        return json(extra.thread ?? storedThreadWithProposals(items.map((item) => item.id)));
      }
      // 收窄登场区间那道门在 PATCH 之前先问一次（`ExistenceHost`）。回 0 = 没有
      // 版本会落到区间外 = 不弹框直接写，这几条测试问的还是「哪条路由发出去了」。
      // 那道门自己的行为（弹框、取消、算不出来）在 `card-existence-gate.test.tsx`。
      if (url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
      // 挪时间点那道门先问一次会不会让卡的在场区间颠倒（`TimeMoveHost`，EXP-BATCH3 单 10 · T6）。回「一张都不会」= 不弹框直接挪；那道门自己的行为在
      // `variants/time-move-gate.test.tsx`。
      if (url.includes("/location-impact")) return json({ invertedCards: [] });
      // 删章那道确认框之前的预检（`fetchChapterDeleteImpact`）。四个数故意各不相同，框上那几行认得出是它们。
      if (url.includes("/delete-impact")) return json(CHAPTER_IMPACT);
      if (url.includes("/history")) {
        if (method === "POST" && extra.historyGate !== undefined) await extra.historyGate;
        // 撤回前那一份是 `before-revert`（「撤回变更前」）；回包照请求里的 source 回。
        const source = JSON.parse(body ?? "{}")["source"] ?? "before-apply";
        return json({
          id: "h1",
          createdAt: "2026-09-06T00:00:00Z",
          label: source === "before-revert" ? "撤回变更前" : "应用变更前",
          packageTitle: "某本书",
          source,
        });
      }
      if (url.includes("/tombstones/")) {
        const found = Object.entries(extra.tombstones ?? {}).find(([key]) => url.endsWith(`/tombstones/${key}`));
        if (found === undefined) {
          return new Response(JSON.stringify({ error: "not_found", detail: "没有这张墓碑" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        return json(found[1]);
      }
      // 采纳搬到后端：后端那一趟做完以后的样子（见 `remote`）。
      const pathOnly = new URL(url, "http://x").pathname;
      if (method === "POST" && pathOnly === "/api/change-items/adopt") {
        const [itemId] = (JSON.parse(body ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        const step = itemId !== undefined ? extra.remote?.onAdopt?.(itemId) : undefined;
        const target = items.find((entry) => entry.id === itemId);
        if (target !== undefined) {
          target.status = "adopted";
          target.application = step?.application ?? extra.remote?.application ?? null;
        }
        remoteBook = step?.book ?? extra.remote?.book;
        return json({
          results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }],
          stoppedAt: null,
          revision: 2,
          historyVersionId: "h1",
        });
      }
      // 卡认自己在哪一批（BATCHDELETE 第 3 步，`GET …/undo-check`，只问不写）：这几条都是单点「应用」的，不在哪一批。~~落到下面那一支~~——那一支把每个
      // `/change-items/` 请求都当成改状态的 PATCH，一个 GET 就把卡的状态改成了 undefined。
      if (method === "GET" && /^\/api\/change-items\/[^/]+\/undo-check$/.test(pathOnly)) {
        return json({ canUndo: true, code: null, why: null, reasons: [], plain: null, batchId: null, batchSize: 0 });
      }
      if (method === "POST" && /^\/api\/change-items\/[^/]+\/undo$/.test(pathOnly)) {
        const target = items.find((entry) => pathOnly.includes(`/change-items/${entry.id}/`));
        if (target !== undefined) {
          target.status = "pending";
          target.application = null;
        }
        remoteBook = extra.remote?.book;
        return json({ outcome: "reverted", code: null, why: null, item: target ?? null, revision: 3, historyVersionId: "h2" });
      }
      if (url.includes("/change-items/")) {
        if (
          method === "PATCH" &&
          extra.statusGate !== undefined &&
          url.includes(`/change-items/${extra.statusGate.itemId}/status`)
        ) {
          await extra.statusGate.gate;
        }
        const target = items.find((entry) => url.includes(entry.id));
        if (url.endsWith("/restore-removed")) {
          // 复原放回了什么由后端说。~~九~~十组一组都不许缺（`isRestoreRemovedResponse`；E 单补了 `concepts`）；没点名的组空着。
          return json({
            revision: 1,
            restored: {
              timeNodes: [],
              planNodes: [],
              concepts: [],
              relations: [],
              chapters: [],
              beats: [],
              textRefs: [],
              snapshots: [],
              timeLinks: [],
              existence: [],
              ...extra.restored,
            },
          });
        }
        if (url.endsWith("/restore-structure")) {
          // 撤回拆 / 合在路上那一段（fe-frozen2 A2）：给了 `gate` 同样压住。
          if (extra.gate !== undefined) await extra.gate;
          landOnBackend(backend.book, extra.restoredStructure);
          return json({ revision: 1, restored: extra.restoredStructure });
        }
        if (url.endsWith("/revert")) {
          // 真后端（`revert_status`）：回到待处理、采纳记录清掉。
          if (target !== undefined) {
            target.status = "pending";
            target.application = null;
          }
          return json(target);
        }
        if (target !== undefined) {
          const patch = JSON.parse(body ?? "{}");
          target.status = patch["status"];
          // 采纳记录后端原样存、原样带回（§4.4.2）。
          if (patch["application"] !== undefined) target.application = patch["application"];
        }
        return json(target);
      }
      if (url.includes("/items")) return json(items);
      if (url.includes("/change-sets")) {
        const asked = new URL(url, "http://x").searchParams.get("threadId") ?? "";
        return json([
          {
            id: "s1",
            threadId: asked,
            roundId: "r1",
            createdAt: "2026-09-06T00:00:00Z",
            status: "pending",
          },
        ]);
      }
      if (method === "POST" && (url.endsWith("/split") || url.endsWith("/merge"))) {
        const own = extra.structureReply?.(url);
        if (own !== undefined) {
          if (own.gate !== undefined) await own.gate;
          landOnBackend(backend.book, (own.body as { after?: unknown } | null)?.after);
          return json(own.body);
        }
      }
      if (method === "POST" && url.endsWith("/split")) {
        if (extra.gate !== undefined) await extra.gate;
        landOnBackend(backend.book, (extra.split as { after?: unknown } | undefined)?.after);
        return json(extra.split);
      }
      if (method === "POST" && url.endsWith("/merge")) {
        if (extra.gate !== undefined) await extra.gate;
        landOnBackend(backend.book, (extra.merge as { after?: unknown } | undefined)?.after);
        return json(extra.merge);
      }
      if (method === "DELETE") {
        // 三条删除路由**各回各的那一份账**。`deletePlanNode` 与 `deleteRelation` 也逐条
        // 对账（`cascadeMismatch`），拿时刻那一份去回它们，对不上就是整笔回滚外加一条
        // 和这几条测试无关的横条。
        //
        // id 只从路径上取：采纳的删除带 `?tombstone=1`（BU-F，D54），带了就照后端回一个墓碑 id。
        const parsed = new URL(url, "http://x");
        const path = parsed.pathname;
        const stone = (which: string) =>
          parsed.searchParams.get("tombstone") === "1" ? { tombstoneId: `stone-${which}` } : {};
        if (path.includes("/chapters/")) {
          // 删一章的回包：`deleted` 只有它自己（卷不动，同卷别的章只是重新编号），`cleared`
          // 是跟着一起没了的两组行。撤回「新添一章」时两组必然都是空的——判定那一层要求级联
          // 为空才给得出「撤回」那颗按钮。
          const which = path.split("/chapters/")[1] ?? "";
          return json({
            revision: 1,
            deleted: [which],
            cleared: { textRefs: [], beats: [] },
            ...stone(which),
          });
        }
        if (path.includes("/materials/")) {
          // 资料卡没有从属物，`deleted` 恒是调用方已经删掉的那一条。
          const which = path.split("/materials/")[1] ?? "";
          return json({ revision: 1, deleted: [which], ...stone(which) });
        }
        if (path.includes("/beats/")) {
          // 节拍同样：`delete_beat` 不动引用，`deleted` 只有它自己。
          const which = path.split("/beats/")[1] ?? "";
          return json({ revision: 1, deleted: [which], ...stone(which) });
        }
        if (path.includes("/plan-nodes/")) {
          const which = path.split("/plan-nodes/")[1] ?? "";
          return json({ revision: 1, deleted: planCascadeFor(which), ...stone(which) });
        }
        if (path.includes("/relations/")) {
          // 关系没有级联，`deleted` 里就它自己一条——服务端也是这么回的。
          const which = path.split("/relations/")[1] ?? "";
          return json({ revision: 1, deleted: [which], ...stone(which) });
        }
        if (path.includes("/story-lines/")) {
          // 删线（提议卡 fe-newkinds）：`deleted` 是线 + 线下的节点 + 节点上的对应正文（`delete_story_line`）。这几条用例只删
          // 空线，所以就它自己——照真规则算、不写死，理由同下面设定卡那一支。
          const which = path.split("/story-lines/")[1] ?? "";
          const nodes = work.nodes.filter((one) => one.lineId === which);
          return json({
            revision: 1,
            deleted: [which, ...nodes.map((one) => one.id), ...nodes.flatMap((one) => one.textRefs.map((ref) => ref.id))],
          });
        }
        // 删卷（提议卡 fe-newkinds）：只删空卷，回包只有 `{revision}`（`delete_volume`）。
        if (path.includes("/volumes/")) return json({ revision: 1 });
        if (path.includes("/concepts/")) {
          /*
            设定卡：`deleted` 是它自己 **加上两端里有它的每一条关系卡**——`delete_concept`
            在一个事务里一起清，`session.deleteConcept` 拿它逐条对账（规格 5B），对不上
            就是 `cascade_mismatch`、整笔回滚。

            撤回「新建设定卡」那一条走到这里时级联必然是空的（判定那一层要求级联为空才
            给得出「撤回」那颗按钮），所以这里照样按真规则算，不写死成「只有它自己」
            ——写死的话，哪天那道级联判定被拆了，这条桩会替它圆谎。
          */
          const which = path.split("/concepts/")[1] ?? "";
          const ties = work.relations
            .filter((one) => one.aId === which || one.bId === which)
            .map((one) => one.id);
          return json({ revision: 1, deleted: [which, ...ties], ...stone(which) });
        }
        const which = path.split("/time-nodes/")[1] ?? "";
        return json({ ...cascadeFor(which), ...stone(which) });
      }
      return json({ revision: 1 });
    }),
  );
  return wire;
}

/** 正文两类：采纳 / 撤回归后端替身答的那两类（`contracts/adopt-on-backend.json` 第 4 批）。 */
const TEXT_KINDS: ReadonlySet<string> = new Set(["text.replace", "text.insert"]);

/** 最近一次 `stubChangeList` 起的那个后端替身：测试拿它看后端那一本、或者替别处（AI 那一路、另一个窗口）在后端改一笔。 */
let textBackendNow: TextBackend | null = null;
function backendNow(): TextBackend {
  if (textBackendNow === null) throw new Error("还没起桩");
  return textBackendNow;
}
function backendText(chapterId: string): string | undefined {
  return backendNow().book.chapters.find((one) => one.id === chapterId)?.text;
}

/**
 * 拆 / 合回包的 `after` 照落进替身那一本（真后端拆 / 合是在它那一本里做的，之后采纳正文判的是拆完的那一章）。照回包逐格手抄，**不调前端的落地函数**
 * （`landChapters` / `landBeatGroups`）——拿被测的那一份去造后端那一本，落地错了替身也跟着错。章那一种：`after.chapters` 逐章盖上（新章添进来），同卷里
 * 不在 `siblings` 的章删掉（合掉的那几章），`siblings` 重排位置；两种都把 `after.beats` 按章换上、`after.textRefs` 逐条盖上。认不出的形状不动。
 */
function landOnBackend(book: Work, after: unknown): void {
  if (after === null || typeof after !== "object") return;
  const shape = after as Partial<ChapterStructure> & Partial<BeatStructure>;
  if (!Array.isArray(shape.beats) || !Array.isArray(shape.textRefs)) return;
  const holders = new Set<string>(shape.beats.map((beat) => beat.chapterId));
  if (Array.isArray(shape.siblings) && Array.isArray(shape.chapters)) {
    const siblings = shape.siblings;
    book.chapters = book.chapters.filter((one) => one.volumeId !== shape.volumeId || siblings.includes(one.id));
    for (const row of shape.chapters) {
      holders.add(row.id);
      const found = book.chapters.find((one) => one.id === row.id);
      const fields = { volumeId: row.volumeId, position: row.position, title: row.title, text: row.text, outline: row.outline, timePointId: row.timePointId };
      if (found !== undefined) Object.assign(found, fields);
      else book.chapters.push({ id: row.id, ...fields, wordCount: 0, version: 1, beats: [] });
    }
    siblings.forEach((id, position) => {
      const found = book.chapters.find((one) => one.id === id);
      if (found !== undefined) found.position = position;
    });
  } else if (typeof shape.chapterId === "string") holders.add(shape.chapterId);
  else return;
  for (const chapter of book.chapters) {
    if (!holders.has(chapter.id)) continue;
    chapter.beats = shape.beats
      .filter((beat) => beat.chapterId === chapter.id)
      .sort((a, b) => a.position - b.position)
      .map((beat) => ({
        id: beat.id,
        position: beat.position,
        title: beat.title,
        range: beat.rangeStart === null || beat.rangeEnd === null ? null : { start: beat.rangeStart, end: beat.rangeEnd },
        color: beat.color,
        tailFollowing: beat.tailFollowing,
      }));
  }
  for (const row of shape.textRefs) {
    for (const node of book.nodes) {
      const ref = node.textRefs.find((one) => one.id === row.id);
      if (ref === undefined) continue;
      ref.from = { chapterId: row.fromChapterId, beatId: row.fromBeatId };
      ref.to = { chapterId: row.toChapterId, beatId: row.toBeatId };
      ref.position = row.position;
      ref.timePointId = row.timePointId;
    }
  }
}

/**
 * 章那一行。认的是章名**那一个节点**：松筛整行的可访问名会连纲目预览（一段纲目里
 * 可以出现别的章的名字）和右边那颗「去故事计划改…的章纲」的箭头一起捞到。
 */
function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

/**
 * 清单里的某一条**自己那一行**。
 *
 * 一条采纳过的提议，它那一行上的按钮不会跟着消失（收口之后不再算判定，见
 * `ChangeListPanel` 里那段注释）。所以两条摆在一起时，`getByRole("button", …)` 会一次
 * 捞到两个——认行是靠那句「为什么这么改」，那是每一条自己的话。
 */
function rowOf(rationale: string): HTMLElement {
  const row = screen.getByText(rationale).closest("li");
  if (row === null) throw new Error(`「${rationale}」那一条不在一行里`);
  return row;
}

/**
 * 等这一条**真的收口**。
 *
 * 采纳是异步的：`ChangeListPanel` 的 `adopt` 把改动交给 `applyToWork` 之后只记下「在等
 * 这一条」，要等写入链交回「落定了」（`settleWork`），才把它 PATCH 成 `adopted`
 * 并把面板放开。中间面板是 busy 的——第二条的「应用」点下去**一声不响，什么都不发**。
 *
 * 所以链式那两条只能等在这一句上，不能等一个 `setTimeout(0)`：光是新节点的标题与正文
 * 那一笔就压着 300ms 的防抖，`0` 那一下停在半途，看着像「第二条没接上」，其实是第一条
 * 还没走完。
 */
async function adopted(wire: Wire[], itemId: string): Promise<void> {
  await waitFor(
    () =>
      expect(
        wire.some(
          (one) => one.method === "PATCH" && one.url.includes(`/change-items/${itemId}`),
        ),
        `「${itemId}」那一条没有收口`,
      ).toBe(true),
  );
}

/** 那几趟 `POST /change-items/adopt` 各交了哪几条（按发出去的先后）。 */
function adoptPosts(wire: Wire[]): string[][] {
  return wire
    .filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))
    .map((one) => (JSON.parse(String(one.body)) as { itemIds?: string[] }).itemIds ?? []);
}

/**
 * 正文两类（采纳搬到后端第 4 批，单子 order-adopt-b4）的收口：这一条交给了后端（`POST /change-items/adopt`），页面接回了后端写过之后的那一本
 * （`GET /api/work`）。~~等 `PATCH …/status`~~——这两类页面不再自己记账，记账在后端那一趟里。
 */
async function adoptedOnTextBackend(wire: Wire[], itemId: string): Promise<void> {
  await waitFor(() => expect(adoptPosts(wire).some((ids) => ids.includes(itemId)), `「${itemId}」那一条没有交给后端`).toBe(true));
  const posted = wire.map((one, index) => ({ one, index })).filter(
    ({ one }) => one.method === "POST" && one.url.endsWith("/change-items/adopt") && String(one.body).includes(`"${itemId}"`),
  );
  const last = posted[posted.length - 1]?.index ?? -1;
  await waitFor(() =>
    expect(
      wire.slice(last + 1).some((one) => one.method === "GET" && new URL(one.url, "http://x").pathname === "/api/work"),
      `「${itemId}」交给后端之后页面没有接书`,
    ).toBe(true),
  );
}

/** 此刻屏幕上那一章的正文（草稿优先）。 */
function textOnScreen(chapterId: string): string | undefined {
  return session().drafts[chapterId] ?? session().planWork.chapters.find((one) => one.id === chapterId)?.text;
}

/**
 * 挂起来，站到第三章。「协作」那一段一进来就是摊开的，清单面板跟着那一轮
 * `propose_*` 底下的卡一起长出来，一个点击都不用。
 *
 * 这里从前点过两次，两次都不用了：先是点「变更清单」把那一格切出来——侧边栏改成
 * 折叠段落之后段落默认全摊开，那一下变成**收起**；再是那一格 2026-09-09 整个撤了，
 * 连收起的对象都没有了。见 `storedThreadWithProposals`。
 */
function openChangeList(
  items: ChangeItemView[],
  extra: Parameters<typeof stubChangeList>[1] = {},
  book: Work = work,
  /** 站到哪一章（侧栏上的章名）。 */
  at = "青绫纸",
): Wire[] {
  const wire = stubChangeList(items, extra, book);
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
      <SessionProbe />
    </SessionProvider>,
  );
  goToChapter(at);
  // ⑤-3c 起开页停在目录，提议卡跟着藏在正在说的那一条里：先进去（理由见 `test-setup`）。
  enterLiveThread();
  return wire;
}

/**
 * 挂着的那一个会话，最近一次渲染的样子。
 *
 * 线上那一笔只说得清**服务端**收到了什么；本地那一列排成什么样（资料页那一列、节拍栏那一组）
 * 线上看不见——`insertMaterial` 把本地那一列写成「追加到末尾」而请求体里的 `position` 照旧
 * 对，线上的断言一条都不会红（S3 核的时候实跑过：596/596 全绿）。所以采纳之后读它。
 */
let seenSession: Session | null = null;
function SessionProbe() {
  seenSession = useSession();
  return null;
}
function session(): Session {
  if (seenSession === null) throw new Error("session missing");
  return seenSession;
}

/** 挂起来、点「应用」、让写入链跑起来。回的是这一路上真的发出去的每一条请求。 */
async function adoptOne(
  item: ChangeItemView,
  book: Work = work,
  extra: Parameters<typeof stubChangeList>[1] = {},
): Promise<Wire[]> {
  const wire = openChangeList([item], extra, book);
  // 这一步等的是 `openChangeList` 里那份 stub 的变更清单渲染到屏幕上。满负载跑全量的
  // 时候它会超过 testing-library 缺省的 1000 毫秒，于是这个文件里走这条路的那 11 条
  // 会零星地红。上面 `adopted` 等 PATCH 收口给的就是 3000——同一个文件里同一类等待，
  // 一个 3000 一个缺省 1000，是不一致，不是有意的区别。
  fireEvent.click(
    await screen.findByRole("button", { name: "应用" }),
  );
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
  return wire;
}

/** 一条结构族提议。五条路由各自只改它承重的那几个键。 */
function structuralItem(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "time.point.rename",
    target: {},
    payload: {},
    rationale: "第三章末尾这一处该动一下。",
    base: { exists: true },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 那一条请求的 body，解析好。发都没发出去就抛——「没发」和「发了但不对」要分得开。 */
/**
 * 名单里的类（采纳搬到后端第 1 批，`adoptRemote.ts`）卡上「应用」走的那一路：发了一趟 `POST /change-items/adopt`（带按下那一刻卡上那一种、这一趟剩下
 * 的几条），页面自己一笔删除、一笔记账、一笔「应用变更前」的点都没发——判、打点、写书、记账都在后端。等的是那一趟出门。
 */
async function adoptedOnBackend(wire: Wire[], itemId = "i1"): Promise<void> {
  const isAdopt = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/adopt");
  await waitFor(() => expect(wire.some(isAdopt), "POST /change-items/adopt 没有发出去").toBe(true));
  expect(wire.filter(isAdopt).map((one) => JSON.parse(String(one.body)))).toEqual([
    { itemIds: [itemId], seen: { [itemId]: { outcome: "ready" } }, batch: [itemId] },
  ]);
  expect(wire.filter((one) => one.method === "DELETE").map((one) => one.url)).toEqual([]);
  expect(
    wire
      .filter((one) => one.method === "POST" && !one.url.endsWith("/change-items/adopt") && !one.url.includes("/agent/"))
      .map((one) => one.url),
  ).toEqual([]);
  expect(wire.filter((one) => one.method === "PATCH" && one.url.includes("/change-items/")).map((one) => one.url)).toEqual([]);
  expect(wire.filter((one) => one.method === "POST" && one.url.includes("/history")).map((one) => one.url)).toEqual([]);
}

/** 撤回名单里的那一条：后端一趟做完（`POST …/undo`），页面不调复原 / 删除接口、不记账、不打「撤回变更前」的点。 */
async function undoneOnBackend(wire: Wire[], itemId = "i1"): Promise<void> {
  const isUndo = (one: Wire) => one.method === "POST" && one.url.endsWith(`/change-items/${itemId}/undo`);
  await waitFor(() => expect(wire.some(isUndo), "POST …/undo 没有发出去").toBe(true));
  expect(wire.filter(isUndo)).toHaveLength(1);
  expect(wire.filter((one) => one.method === "DELETE").map((one) => one.url)).toEqual([]);
  expect(
    wire.filter((one) => one.url.endsWith("/restore-removed") || one.url.endsWith("/revert") || one.url.includes("/history")).map((one) => one.url),
  ).toEqual([]);
}

async function sentBody(
  wire: Wire[],
  method: string,
  path: string,
): Promise<Record<string, unknown>> {
  await waitFor(() =>
    expect(
      wire.some((one) => one.method === method && one.url.includes(path)),
      `${method} ${path} 没有发出去`,
    ).toBe(true),
  );
  const hit = wire.find((one) => one.method === method && one.url.includes(path));
  if (hit === undefined || hit.body === null) throw new Error(`${method} ${path} 没有 body`);
  return JSON.parse(hit.body) as Record<string, unknown>;
}

/** 打到这一条路径（只认路径本身，不认它下面的子路径）的每一笔写，请求体解析好、按发出去的先后。 */
function bodiesTo(wire: Wire[], method: string, path: string): Record<string, unknown>[] {
  return wire
    .filter((one) => one.method === method && new URL(one.url, "http://x").pathname === `/api${path}`)
    .map((one) => JSON.parse(one.body ?? "{}") as Record<string, unknown>);
}

/**
 * 改字段表会清掉值的那两条，照真后端回（EXP-BATCH4 P2，合同 `contracts/field-drop.json` 的 `settingsImpact` / 采纳 409）：问
 * `{path}/fields-impact` 回 `impact`（卡上那一句按它现算）；PATCH `{path}` 换字段表没带 `dropValues: true`，回 409
 * `field_values_would_drop` 带同一份 `impact`、书一个字不动；带了照常回。别的写交给 `also`。
 */
function fieldDropReplies(
  path: string,
  impact: Record<string, unknown>,
  also?: (method: string, url: string, body: unknown) => { status: number; body: unknown } | undefined,
) {
  return {
    replyWrite: (method: string, url: string, body: unknown) => {
      const at = new URL(url, "http://x").pathname;
      if (method === "POST" && at === `/api${path}/fields-impact`) return { status: 200, body: impact };
      const sent = (body ?? {}) as { fields?: unknown; dropValues?: boolean };
      if (method === "PATCH" && at === `/api${path}` && sent.fields !== undefined && sent.dropValues !== true) {
        return { status: 409, body: { error: "field_values_would_drop", detail: "confirm with dropValues", impact } };
      }
      return also?.(method, url, body);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  seenSession = null;
});

describe("采纳 · 结构族五条路由各自落到哪条 session.* 上", () => {
  /*
    ~~「hands a rename to session.updateTimeNode —— PATCH 那一条只带标题」~~：改时间点名搬到了后端（采纳搬到后端第 3 批，单子 order-adopt-b3），卡上「应用」
    调 `POST /change-items/adopt`，只写给了的那一格是后端那一笔的事（`backend/tests/test_adopt_b3.py`），页面接书。
  */
  it("改时间点名（名单里的类）：卡上「应用」交给后端（POST /change-items/adopt），页面一笔 /time-nodes 都不发；接书之后本地是新名字", async () => {
    // `t1` 现在叫「入司夜」，`base` 照着它给，所以这一条是 `ready` 而不是「已经变过」。
    const after: Work = { ...work, timeNodes: work.timeNodes.map((one) => (one.id === "t1" ? { ...one, title: "初雪那夜" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.rename",
        target: { id: "t1" },
        payload: { title: "初雪那夜" },
        base: { exists: true, id: "t1", title: "入司夜" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/time-nodes"))).toBe(false);
    await waitFor(() => expect(session().planWork.timeNodes.find((one) => one.id === "t1")?.title).toBe("初雪那夜"));
  });

  it("hands a move to session.relocateTimeNode —— 新的兄弟顺序说出它落在第几个", async () => {
    // `t3` 现在在 `sf3` 的最前（`after_id` 是 `null`）。提议把它挪到 `sf2` 底下、
    // 排在 `t2` 后面：`sf2` 原本是 [t1, t2, sf3]，`t2` 之后是 2 号槽。
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.move",
        target: { id: "t3" },
        payload: { parent_id: "sf2", after_id: "t2" },
        base: { exists: true, id: "t3", parent_id: "sf3", after_id: null },
      }),
    );

    const sent = await sentBody(wire, "PUT", "/time-nodes/t3/location");
    expect(sent["parentId"]).toBe("sf2");
    // 这一行就是判据：把 `positionAfter` 算出来的槽号和 `apply.parentId` 调个个儿、
    // 或者把换算整个漏掉，`t3` 就不会出现在 `t2` 和 `sf3` 之间。
    expect(sent["orderedSiblingIds"]).toEqual(["t1", "t2", "t3", "sf3"]);
  });

  /*
    ~~「hands a removal to session.deleteTimeNode —— DELETE 到那一条自己身上」（带 `?tombstone=1`）~~：删时刻搬到了后端（采纳搬到后端第 1 批），
    卡上「应用」调 `POST /change-items/adopt`，书写完以后页面接回来。
  */
  it("删时刻（名单里的类）：卡上「应用」交给后端（POST /change-items/adopt），页面一笔 DELETE 都不发；接书之后本地没了它", async () => {
    // 采纳前那一个框（EXP-BATCH4 P1，同作者自己删时那一个）点确定；框里说什么、取消了怎样在文件末尾「删时间点 / 连内容删文件夹」那一组。
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    onTestFinished(() => confirm.mockRestore());
    const after: Work = { ...work, timeNodes: work.timeNodes.filter((one) => one.id !== "t4") };
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.remove",
        target: { id: "t4" },
        payload: {},
        base: { exists: true, id: "t4", title: "南市火后" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.timeNodes.some((one) => one.id === "t4")).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /*
    ~~「hands a card's 在场区间 to session.setCardExistence —— PATCH 到 existence 那条路上」~~：改在场区间搬到了后端（第 3 批），写那一笔、只带给了的那一头
    是后端的事。前端留着的是那道门：调后端之前先问 `existence-impact`（`remote.gate` → `useExistenceAsk`，只问不写）；回 0 就不弹框。门自己弹框、取消
    那几种在 `card-existence-gate.test.tsx`。
  */
  it("改在场区间（名单里的类）：先问那道门（existence-impact），再交给后端（POST /change-items/adopt）；页面不发 PATCH …/existence；接书之后本地是新区间", async () => {
    // `k1` 现在两头都不设限，提议只收「起于」那一头。
    const after: Work = { ...work, concepts: work.concepts.map((one) => (one.id === "k1" ? { ...one, existsFrom: "t3" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.existence",
        target: { kind: "concept", id: "k1" },
        payload: { exists_from: "t3" },
        base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    const asked = wire.findIndex((one) => one.method === "GET" && one.url.includes("/cards/concept/k1/existence-impact"));
    expect(asked, "调后端之前没问那道门").toBeGreaterThan(-1);
    expect(asked).toBeLessThan(wire.findIndex((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt")));
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/existence"))).toBe(false);
    expect(wire.some((one) => one.url.includes("/cards/concept/k1/text"))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k1")?.existsFrom).toBe("t3"));
  });

  // ~~「hands an add to session.insertTimeNode」~~：新增时刻搬到了后端（第 2 批），卡上「应用」调 `POST /change-items/adopt`，页面接书。
  it("新增时刻（名单里的类）：卡上「应用」交给后端（POST /change-items/adopt），页面不发 POST/PATCH /time-nodes；接书之后本地多出它", async () => {
    const minted = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const after: Work = {
      ...work,
      timeNodes: [...work.timeNodes, { id: minted, parentId: "sf4", position: 0, kind: "point", title: "卷二第一刻", description: "卷二从这里起头。" }],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.add",
        target: { parent_id: "sf4", after_id: null },
        payload: { title: "卷二第一刻", description: "卷二从这里起头。" },
        base: { exists: true, siblings: [] },
      }),
      work,
      {
        remote: {
          book: after,
          application: { kind: "timePointAdd", timeNodeId: minted, parentId: "sf4", afterId: null, title: "卷二第一刻", description: "卷二从这里起头。" },
        },
      },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/time-nodes"))).toBe(false);
    await waitFor(() => expect(session().planWork.timeNodes.find((one) => one.id === minted)).toMatchObject({ title: "卷二第一刻", parentId: "sf4" }));
  });

  it("新增时刻带铸好 id（名单里的类）：交给后端（POST /change-items/adopt），接书后落成提议铸好的那个 id", async () => {
    const minted = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    const after: Work = {
      ...work,
      timeNodes: [...work.timeNodes, { id: minted, parentId: "sf4", position: 0, kind: "point", title: "卷二第一刻", description: "" }],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "time.point.add",
        target: { parent_id: "sf4", after_id: null },
        payload: { id: minted, title: "卷二第一刻" },
        base: { exists: true, siblings: [] },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/time-nodes"))).toBe(false);
    await waitFor(() => expect(session().planWork.timeNodes.some((one) => one.id === minted)).toBe(true));
  });
});

/**
 * BU-F：撤回那一笔从 `VariantAWrite` 的 `applyToWork` 落到哪条 `session.*` 上。和上面采纳那几组同一个道理——
 * `ChangeListPanel.test.tsx` 喂的是自己写的口子，这里跑真的 `SessionProvider`，断真的发出去的那条 HTTP。
 */
describe("撤回 · 撤回那一笔落到哪条 session.* 上", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 挂起来、点「撤回」、确认框上点「确定」。回的是这一路上真的发出去的每一条请求。 */
  async function undoOne(item: ChangeItemView, extra: Parameters<typeof stubChangeList>[1] = {}): Promise<Wire[]> {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList([item], extra);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    return wire;
  }

  const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");

  /** 等到记账那一条出门：第 4 步那一笔落定了，面板才会发它。 */
  async function reverted(wire: Wire[]): Promise<void> {
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
  }

  /*
    ~~「卡片描述写的那一刻原来没有自己的版本：删掉那一份快照，不是把初始那一份写进去（D44）」——页面先 DELETE 快照再 POST …/revert~~：撤回卡片描述
    搬到了后端（第 3 批），删那一刻那一版（不是写初始那一份）是后端那一笔的事（`adopt_undo` 的 `cardSnapshotRemove`、`backend/tests/test_adopt_b3.py`），
    页面接书。
  */
  it("卡片描述写的那一刻原来没有自己的版本 · 撤回（名单里的类）：交给后端（POST …/undo）；页面不发 DELETE / 写描述 / …/revert；接书之后那一刻那一版没了", async () => {
    const own = work.concepts.find((card) => card.id === "k1")?.snapshots["t3"];
    const { t3: _gone, ...rest } = work.concepts.find((card) => card.id === "k1")?.snapshots ?? {};
    const after: Work = { ...work, concepts: work.concepts.map((one) => (one.id === "k1" ? { ...one, snapshots: rest } : one)) };
    const wire = await undoOne(
      structuralItem({
        kind: "card.description",
        status: "adopted",
        application: {
          kind: "card",
          cardKind: "concept",
          cardId: "k1",
          at: "t3",
          hadOwnVersion: false,
          before: null,
          after: own,
        },
      }),
      { remote: { book: after } },
    );

    await undoneOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/cards/concept/k1/text") || one.url.includes("/snapshots/"))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k1")?.snapshots["t3"]).toBeUndefined());
  });

  /*
    ~~「删除类交给复原接口：POST …/restore-removed，落定之后才记账；前端不自己去建那条关系」~~：删关系搬到了后端，撤回调 `POST …/undo`
    （判、打点、复原、回到待处理一趟做完），页面接书。
  */
  it("删关系 · 撤回（名单里的类）：先问、再交给后端（POST …/undo）；不调复原接口、不记账；接书之后那条关系回到本地", async () => {
    const back = { ...work.relations[1], id: "rX", aId: "k1", bId: "k2", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} };
    const wire = await undoOne(
      structuralItem({
        kind: "relation.remove",
        status: "adopted",
        application: { kind: "relationRemove", targetId: "rX", tombstoneId: "stone-x" },
      }),
      {
        tombstones: {
          "stone-x": {
            id: "stone-x",
            kind: "relationRemove",
            targetId: "rX",
            createdAt: "2026-09-15T00:00:00Z",
            payload: {
              relation: { id: "rX", a_id: "k1", b_id: "k2", exists_from: null, exists_until: null },
              snapshots: [],
            },
          },
        },
        remote: { book: { ...work, relations: [...work.relations, back] } },
      },
    );

    await undoneOnBackend(wire);
    expect(wire.some((one) => one.method === "POST" && one.url.includes("/relations"))).toBe(false);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === "rX")).toMatchObject({ aId: "k1", bId: "k2" }));
  });

  // ~~「删概念卡 · 撤回（E 单）：走复原接口整套放回」~~：搬到了后端（同上一条），整套放回是后端的事，页面接书。
  it("删概念卡 · 撤回（名单里的类）：交给后端（POST …/undo）；卡和连带的关系卡随接书回到本地作品里；前端不自己建卡、不自己建关系", async () => {
    // 书里没有 kX（删掉了），也没有连到它的 rX；另一端 k2 还在。
    const card = { ...work.concepts[1], id: "kX", title: "旧署", aliases: ["旧衙"], snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} };
    const tie = { ...work.relations[1], id: "rX", aId: "kX", bId: "k2", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} };
    const wire = await undoOne(
      structuralItem({
        kind: "card.remove",
        status: "adopted",
        target: { kind: "concept", id: "kX" },
        base: { exists: true, id: "kX", title: "旧署", type: card.type, relations: [], mentions: 0 },
        application: { kind: "conceptRemove", targetId: "kX", tombstoneId: "stone-kx" },
      }),
      {
        tombstones: {
          "stone-kx": {
            id: "stone-kx",
            kind: "conceptRemove",
            targetId: "kX",
            createdAt: "2026-10-15T00:00:00Z",
            payload: {
              concept: { id: "kX", title: "旧署", type: card.type, description: "", exists_from: null, exists_until: null },
              snapshots: [],
              fieldValues: [],
              relations: [
                {
                  relation: { id: "rX", a_id: "kX", b_id: "k2", exists_from: null, exists_until: null },
                  snapshots: [],
                  fieldValues: [],
                },
              ],
            },
          },
        },
        remote: { book: { ...work, concepts: [...work.concepts, card], relations: [...work.relations, tie] } },
      },
    );

    await undoneOnBackend(wire);
    expect(wire.some((one) => one.method === "POST" && (one.url.includes("/concepts") || one.url.includes("/relations")))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "kX")).toMatchObject({ title: "旧署", aliases: ["旧衙"] }));
    expect(session().planWork.relations.find((one) => one.id === "rX")).toMatchObject({ aId: "kX", bId: "k2" });
  });

  // ~~撤回新增 5 类走前端 DELETE + POST /revert~~：15 类新增搬到了后端（第 2 批），撤回调 `POST …/undo`，页面接书。
  it("新增关系 · 撤回（名单里的类）：交给后端（POST …/undo），页面不发 DELETE；接书之后本地没了它", async () => {
    const like = work.relations.find((card) => card.id === "rel2");
    if (like === undefined) throw new Error("fixture broken: 没有 rel2");
    const fresh = { ...like, id: "rNew", snapshots: {}, existsFrom: null, existsUntil: null };
    const item = structuralItem({
      kind: "relation.add",
      status: "adopted",
      application: {
        kind: "relationAdd",
        relationId: "rNew",
        aId: fresh.aId,
        bId: fresh.bId,
        type: fresh.type,
        value: fresh.value,
        directed: fresh.directed,
        description: fresh.description,
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = stubChangeList([item], { remote: { book: work } });
    render(
      <SessionProvider work={{ ...work, relations: [...work.relations, fresh] }} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    goToChapter("青绫纸");
    enterLiveThread();
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));

    await undoneOnBackend(wire);
    expect(vi.mocked(window.confirm).mock.calls).toHaveLength(1);
  });

  it("新添一章 · 撤回（名单里的类）：只问一次，交给后端（POST …/undo）；接书之后本地没了它", async () => {
    const withoutC5: Work = { ...work, chapters: work.chapters.filter((one) => one.id !== "c5") };
    const wire = await undoOne(
      structuralItem({
        kind: "chapter.add",
        status: "adopted",
        application: {
          kind: "chapterAdd",
          chapterId: "c5",
          volumeId: "v1",
          afterId: "c4",
          title: "火班",
          text: "",
          outline: "",
        },
      }),
      { remote: { book: withoutC5 } },
    );

    await undoneOnBackend(wire);
    await waitFor(() => expect(session().planWork.chapters.some((one) => one.id === "c5")).toBe(false));
    expect(vi.mocked(window.confirm).mock.calls).toHaveLength(1);
  });

  it("新资料卡 · 撤回（名单里的类）：交给后端（POST …/undo）；接书之后本地没了它", async () => {
    const withoutM2: Work = { ...work, materials: work.materials.filter((one) => one.id !== "m2") };
    const wire = await undoOne(
      structuralItem({
        kind: "material.add",
        status: "adopted",
        application: {
          kind: "materialAdd",
          materialId: "m2",
          afterId: "m1",
          title: "青绫与笺纸笔记",
          useWhen: "写纸色、封缄、辨伪",
          body: "青绫纸多用于内库档册与密笺。浆色偏青灰，潮后更显。市面仿纸偏白，易辨。",
        },
      }),
      { remote: { book: withoutM2 } },
    );

    await undoneOnBackend(wire);
    await waitFor(() => expect(session().planWork.materials.some((one) => one.id === "m2")).toBe(false));
  });

  it("新建设定卡 · 撤回（名单里的类）：只问一次，交给后端（POST …/undo）；接书之后本地没了它", async () => {
    const k4 = work.concepts.find((one) => one.id === "k4");
    expect(k4, "夹具里没有 k4，这条测试的前提不成立").toBeDefined();
    const withoutK4: Work = { ...work, concepts: work.concepts.filter((one) => one.id !== "k4") };
    const wire = await undoOne(
      structuralItem({
        kind: "card.add",
        status: "adopted",
        application: {
          kind: "cardAdd",
          cardKind: "concept",
          cardId: "k4",
          cardType: k4?.type ?? "",
          title: k4?.title ?? "",
          description: k4?.description ?? "",
          existsFrom: k4?.existsFrom ?? null,
          existsUntil: k4?.existsUntil ?? null,
          afterId: null,
        },
      }),
      { remote: { book: withoutK4 } },
    );

    await undoneOnBackend(wire);
    await waitFor(() => expect(session().planWork.concepts.some((one) => one.id === "k4")).toBe(false));
    expect(vi.mocked(window.confirm).mock.calls).toHaveLength(1);
  });

  it("新添节拍 · 撤回（名单里的类）：交给后端（POST …/undo）；接书之后本地没了它，后面两个压实", async () => {
    const b4 = fixtureBeat("c3", "b4");
    const withoutB4: Work = {
      ...work,
      chapters: work.chapters.map((one) =>
        one.id !== "c3" ? one : { ...one, beats: one.beats.filter((beat) => beat.id !== "b4").map((beat, position) => ({ ...beat, position })) },
      ),
    };
    const wire = await undoOne(
      structuralItem({
        kind: "beat.add",
        status: "adopted",
        application: {
          kind: "beatAdd",
          beatId: "b4",
          chapterId: "c3",
          afterId: null,
          title: b4.title,
          rangeStart: b4.range?.start ?? null,
          rangeEnd: b4.range?.end ?? null,
          color: b4.color,
          tailFollowing: b4.tailFollowing,
        },
      }),
      { remote: { book: withoutB4 } },
    );

    await undoneOnBackend(wire);
    await waitFor(() =>
      expect(
        session()
          .planWork.chapters.find((one) => one.id === "c3")
          ?.beats.map((beat) => [beat.id, beat.position]),
      ).toEqual([
        ["b5", 0],
        ["b6", 1],
      ]),
    );
  });

  it("改节拍范围 · 撤回：写回旧范围，走 PATCH /beats/{id}", async () => {
    // 夹具里 `b6`「南市火光」现在压着 [105,303]（第三段到末尾）。记录说这一笔是从 [105,293]
    // 拉长来的——撤回就把最后一段还出去。
    const wire = await undoOne(
      structuralItem({
        kind: "beat.range",
        status: "adopted",
        application: {
          kind: "beatRange",
          beatId: "b6",
          before: { rangeStart: 105, rangeEnd: 293 },
          after: { rangeStart: 105, rangeEnd: 303 },
        },
      }),
    );

    await reverted(wire);
    const sent = await sentBody(wire, "PATCH", "/beats/b6");
    expect(sent).toEqual({ range: { start: 105, end: 293 } });
    // 单个节拍那一条写，不是整章那一组。
    expect(wire.some((one) => one.url.includes("/beat-ranges"))).toBe(false);
  });

  it("挪章 · 撤回：写回原来的顺序，走 PUT /chapters/{id}/location", async () => {
    // 5174 上：「旧档重启」原来是卷一最后一章、被挪到了卷二最前；「撤回」一按，它回到卷一末尾。
    //
    // 夹具现状正好是「挪完之后」：卷一 [c1…c6]、卷二 [c7, c8]。
    const wire = await undoOne(
      structuralItem({
        kind: "chapter.move",
        status: "adopted",
        application: {
          kind: "chapterMove",
          chapterId: "c7",
          before: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6", "c7"] },
          after: { volumeId: "v2", siblings: ["c7", "c8"] },
        },
      }),
    );

    await reverted(wire);
    const sent = await sentBody(wire, "PUT", "/chapters/c7/location");
    // 写回去的就是 `before` 那一组，**整组**。
    expect(sent).toEqual({
      volumeId: "v1",
      orderedSiblingIds: ["c1", "c2", "c3", "c4", "c5", "c6", "c7"],
    });
    const inVolume = (volumeId: string) =>
      session()
        .planWork.chapters.filter((one) => one.volumeId === volumeId)
        .map((one) => [one.id, one.position]);
    expect(inVolume("v2")).toEqual([["c8", 0]]);
    expect(inVolume("v1").at(-1)).toEqual(["c7", 6]);
  });

  it("挪节拍 · 撤回：写回原来的顺序，走 PUT /chapters/{id}/beats/order", async () => {
    // 5174 上：「雨停」被挪到了「未拆的信」前面；「撤回」一按，节拍栏回到「未拆的信 / 雨停 / 南市火光」。
    //
    // 夹具现状正好是「挪完之后」：「青绫纸」[b4, b5, b6]。
    const wire = await undoOne(
      structuralItem({
        kind: "beat.move",
        status: "adopted",
        application: {
          kind: "beatMove",
          beatId: "b4",
          chapterId: "c3",
          before: { siblings: ["b5", "b4", "b6"] },
          after: { siblings: ["b4", "b5", "b6"] },
        },
      }),
    );

    await reverted(wire);
    const sent = await sentBody(wire, "PUT", "/chapters/c3/beats/order");
    expect(sent).toEqual({ beatIds: ["b5", "b4", "b6"] });
    expect(
      session()
        .planWork.chapters.find((one) => one.id === "c3")
        ?.beats.map((beat) => [beat.id, beat.position]),
    ).toEqual([
      ["b5", 0],
      ["b4", 1],
      ["b6", 2],
    ]);
  });
});

/** 夹具里某一章的某个节拍，**载入之后**的样子（范围按段对齐过、跟随的旗已经插好）。 */
function fixtureBeat(chapterId: string, beatId: string) {
  const beat = work.chapters
    .find((one) => one.id === chapterId)
    ?.beats.find((one) => one.id === beatId);
  if (beat === undefined) throw new Error(`fixture broken: 没有 ${chapterId}/${beatId}`);
  return beat;
}

describe("采纳 · 稿子那一族：改章名", () => {
  /** 把夹具里的 `c3`「青绫纸」改名叫「夜巡」。 */
  const renameItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "chapter.rename",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3", title: "夜巡" },
      base: { title: "青绫纸" },
      ...overrides,
    });

  const RENAMED: Work = { ...work, chapters: work.chapters.map((one) => (one.id === "c3" ? { ...one, title: "夜巡" } : one)) };
  const RENAME_APP = { kind: "chapterRename", chapterId: "c3", before: { title: "青绫纸" }, after: { title: "夜巡" } };

  /*
    ~~「改章名 · 采纳：走 PATCH /chapters/{id}，请求体逐字段对」~~：改章名搬到了后端（采纳搬到后端第 3 批，单子 order-adopt-b3）。只写章名那一格、id 用 payload
    里那个、不走成挪章，是后端那一笔的事（`backend/tests/test_adopt_b3.py`）；页面接书。
  */
  it("改章名 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），页面一笔 /chapters/c3 都不发；接书之后本地是新章名", async () => {
    const wire = await adoptOne(renameItem(), work, { remote: { book: RENAMED, application: RENAME_APP } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/chapters/c3"))).toBe(false);
    await waitFor(() => expect(session().planWork.chapters.find((one) => one.id === "c3")?.title).toBe("夜巡"));
  });

  // ~~「改章名 · 采纳后卡上有「撤回」」——采纳记录由页面 PATCH …/status 带上~~：记录在后端拼（同上），卡照后端记下的那一份摆「撤回」。
  it("改章名 · 采纳后（名单里的类）卡上有「撤回」：照后端记下的那一份采纳记录", async () => {
    const wire = await adoptOne(renameItem(), work, { remote: { book: RENAMED, application: RENAME_APP } });
    await adoptedOnBackend(wire);
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  it("章名修改 · 卡首行「待处理 / 大纲 / 修改」，标题行「青绫纸 → 夜巡」，没有判定句", async () => {
    openChangeList([renameItem()]);

    /*
      作者 2026-09-23 那一版卡：~~抬头「类名：标题名」、判定那句退到下面一行~~——类名由首行后两个 badge 说（大纲 / 修改），标题行只写
      「这一条在动什么」（章名修改的标题名是「旧名 → 新名」）；判定句「太啰嗦抽象，直接删除」。
    */
    const title = await screen.findByText("青绫纸 → 夜巡");
    const card = title.closest("li") as HTMLElement;
    const badges = [...(card.querySelector("[data-card-badges]")?.children ?? [])].map((one) => one.textContent);
    expect(badges.slice(0, 3)).toEqual(["待处理", "☰大纲", "修改"]);
    expect(screen.queryByText("这一条可以照原样应用")).toBeNull();
  });
});

describe("采纳 · 稿子那一族：改资料卡", () => {
  /** 把夹具里的 `m1`「唐代巡夜职掌摘录」的**使用提示**改一句；正文那一格一个字不提。 */
  const editItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView => {
    const before = {
      body: "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。文官私第，非诏不得入。",
      useWhen: "写值夜程序、报火旧例",
    };
    return structuralItem({
      kind: "material.edit",
      target: { materialId: "m1", fields: ["useWhen"] },
      payload: { materialId: "m1", before, after: { useWhen: "写值夜程序、报火、金吾旧例" } },
      base: { materialId: "m1", before },
      ...overrides,
    });
  };

  const EDITED: Work = {
    ...work,
    materials: work.materials.map((one) => (one.id === "m1" ? { ...one, useWhen: "写值夜程序、报火、金吾旧例" } : one)),
  };
  const EDIT_APP = {
    kind: "materialEdit",
    materialId: "m1",
    before: { useWhen: "写值夜程序、报火旧例" },
    after: { useWhen: "写值夜程序、报火、金吾旧例" },
  };

  /*
    ~~「改资料卡 · 采纳：走 PATCH /materials/{id}，请求体逐字段对」~~：改资料卡搬到了后端（第 3 批）。只写这一条提到的那一格（不补全成两个键）、不走成新建，
    是后端那一笔的事（`backend/tests/test_adopt_b3.py`）；页面接书。
  */
  it("改资料卡 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），页面一笔 /materials 都不发；接书之后本地是改过的那一格、正文没动", async () => {
    const wire = await adoptOne(editItem(), work, { remote: { book: EDITED, application: EDIT_APP } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/materials"))).toBe(false);
    const original = work.materials.find((one) => one.id === "m1");
    await waitFor(() => expect(session().planWork.materials.find((one) => one.id === "m1")?.useWhen).toBe("写值夜程序、报火、金吾旧例"));
    expect(session().planWork.materials.find((one) => one.id === "m1")?.body).toBe(original?.body);
  });

  // ~~「改资料卡 · 采纳后卡上有「撤回」，记录逐字段对」——页面 PATCH …/status 带记录~~：记录在后端拼（合同 `contracts/adopt-cases.json` 逐字对拍），卡照它摆「撤回」。
  it("改资料卡 · 采纳后（名单里的类）卡上有「撤回」：照后端记下的那一份采纳记录", async () => {
    const wire = await adoptOne(editItem(), work, { remote: { book: EDITED, application: EDIT_APP } });
    await adoptedOnBackend(wire);
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });
});

describe("采纳 · 稿子那一族：加进写作守则", () => {
  const RULE = "别写回忆杀，交代过的事不再重述。";
  const RULE_APP = { kind: "writingRuleAdd", ruleId: "rule-7", text: RULE, scope: [] };
  const withRule: Work = {
    ...work,
    writingRules: [
      ...(work.writingRules ?? []),
      { id: "rule-7", text: RULE, enabled: true, createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:00Z", sourceChangeItemId: "i1", scope: [] },
    ],
  };

  const addItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "writing.rule.add",
      target: { ruleId: "rule-7", text: RULE },
      payload: { ruleId: "rule-7", text: RULE },
      base: { exists: false, ruleId: "rule-7" },
      ...overrides,
    });

  it("加进写作守则 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），接书后本地多出它、卡上有「撤回」", async () => {
    const wire = await adoptOne(addItem(), work, { remote: { book: withRule, application: RULE_APP } });
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.writingRules?.some((one) => one.id === "rule-7")).toBe(true));
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });
});

describe("采纳 · 稿子那一族：新添一章", () => {
  /** 在**卷二**的 `c7`「旧档重启」后面新添一章。 */
  const addItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "chapter.add",
      target: { volumeId: "v2", afterId: "c7" },
      payload: {
        chapterId: "c9",
        volumeId: "v2",
        afterId: "c7",
        title: "过渡",
        text: "夜里没有人说话。",
        outline: "把南市那条线收一收。",
      },
      base: {},
      ...overrides,
    });

  const CHAPTER_APP = {
    kind: "chapterAdd",
    chapterId: "c9",
    volumeId: "v2",
    afterId: "c7",
    title: "过渡",
    text: "夜里没有人说话。",
    outline: "把南市那条线收一收。",
  };

  const withC9: Work = {
    ...work,
    chapters: [
      ...work.chapters.map((one) => (one.id === "c8" ? { ...one, position: 2 } : one)),
      { id: "c9", volumeId: "v2", position: 1, title: "过渡", text: "夜里没有人说话。", wordCount: 8, version: 1, outline: "把南市那条线收一收。", beats: [], timePointId: null },
    ],
  };

  it("新添一章 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），接书后本地多出它、卡上有「撤回」、光标没跳过去", async () => {
    const wire = await adoptOne(addItem(), work, { remote: { book: withC9, application: CHAPTER_APP } });
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.chapters.find((one) => one.id === "c9")).toMatchObject({ title: "过渡", volumeId: "v2", position: 1 }));
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
    // §9.1 第 1 条：采纳之后光标不跳到新那一章。
    expect(screen.getByRole("heading", { name: "青绫纸" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "过渡" })).not.toBeInTheDocument();
  });

  it("新添一章 · 落点在别卷 → 目标已经找不到，一个 POST 都不发", async () => {
    // `c1` 在卷一，这一条要落进卷二。那一章**确实还在**，所以「只查这一章在不在」那种写法
    // 会把它判成可以应用，而槽号是按卷二算的——新章于是落到卷二的另一个位置上。
    const wire = openChangeList([
      addItem({
        target: { volumeId: "v2", afterId: "c1" },
        payload: {
          chapterId: "c9",
          volumeId: "v2",
          afterId: "c1",
          title: "过渡",
          text: "",
          outline: "",
        },
      }),
    ]);

    expect(
      await screen.findByText("失败"),
    ).toBeInTheDocument();
    // `missing` 那一档一颗「应用」都没有，所以线上不该有这一笔。
    expect(screen.queryByRole("button", { name: "应用" })).not.toBeInTheDocument();
    expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/chapters"))).toBe(false);
  });
});

describe("采纳 · 稿子那一族：新资料卡", () => {
  /** 排在夹具里 `m1` 后面新建一张。 */
  const addItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "material.add",
      target: { materialId: "m9" },
      payload: {
        materialId: "m9",
        title: "南市火情备忘",
        body: "夜禁三刻落锁。",
        useWhen: "写火情",
        afterId: "m1",
      },
      base: { exists: false, materialId: "m9" },
      ...overrides,
    });

  const MATERIAL_APP = {
    kind: "materialAdd",
    materialId: "m9",
    afterId: "m1",
    title: "南市火情备忘",
    body: "夜禁三刻落锁。",
    useWhen: "写火情",
  };

  const withM9: Work = {
    ...work,
    materials: [
      work.materials[0],
      { id: "m9", position: 1, title: "南市火情备忘", body: "夜禁三刻落锁。", useWhen: "写火情" },
      { ...work.materials[1], position: 2 },
    ],
  };

  it("新资料卡 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），接书后本地按后端顺序落位、卡上有「撤回」", async () => {
    const wire = await adoptOne(addItem(), work, { remote: { book: withM9, application: MATERIAL_APP } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/materials/"))).toBe(false);
    await waitFor(() =>
      expect(session().planWork.materials.map((one) => [one.id, one.position])).toEqual([
        ["m1", 0],
        ["m9", 1],
        ["m2", 2],
      ]),
    );
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });
});

describe("采纳 · 稿子那一族：新建设定卡", () => {
  const addItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "card.add",
      target: { kind: "concept", id: "k9" },
      payload: {
        id: "k9",
        title: "程录事",
        type: "人物",
        description: "巡夜司的录事，管名册。",
        exists_from: null,
        exists_until: null,
      },
      base: {},
      ...overrides,
    });

  const CARD_APP = {
    kind: "cardAdd",
    cardKind: "concept",
    cardId: "k9",
    cardType: "人物",
    title: "程录事",
    description: "巡夜司的录事，管名册。",
    existsFrom: null,
    existsUntil: null,
    afterId: null,
  };

  const withK9 = (existsFrom: string | null = null, existsUntil: string | null = null): Work => ({
    ...work,
    concepts: [
      ...work.concepts,
      { id: "k9", title: "程录事", type: "人物", description: "巡夜司的录事，管名册。", aliases: [], snapshots: {}, existsFrom, existsUntil, fieldValues: {} },
    ],
  });

  it("新建设定卡 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），接书后卡进作品、卡上有「撤回」", async () => {
    const wire = await adoptOne(addItem(), work, { remote: { book: withK9(), application: CARD_APP } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/existence"))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k9")).toMatchObject({ title: "程录事", type: "人物", description: "巡夜司的录事，管名册。" }));
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  it("新建设定卡带在场区间 · 采纳（名单里的类）：后端一趟写完，不走 existenceGate 确认框", async () => {
    const wire = await adoptOne(
      addItem({ payload: { ...addItem().payload, exists_from: "t1", exists_until: "t4" } }),
      work,
      { remote: { book: withK9("t1", "t4"), application: { ...CARD_APP, existsFrom: "t1", existsUntil: "t4" } } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/existence"))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k9")).toMatchObject({ existsFrom: "t1", existsUntil: "t4" }));
  });
});

describe("采纳 · 稿子那一族：新添节拍", () => {
  /**
   * 「青绫纸」这一章，但 `b5`「未拆的信」**还没定范围**——第二段 [39,103] 于是空着，一个新节拍
   * 落得进去。夹具原样的话三个节拍把整章铺满了，任何一段范围都和现有的重叠。
   */
  const freed: Work = {
    ...work,
    chapters: work.chapters.map((chapter) =>
      chapter.id === "c3"
        ? {
            ...chapter,
            beats: chapter.beats.map((beat) => (beat.id === "b5" ? { ...beat, range: null } : beat)),
          }
        : chapter,
    ),
  };

  /** 在 `b4`「雨停」后面新添「旧纸」，压着第二段，打着「跟着正文长」的旗。 */
  const addItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "beat.add",
      target: { chapterId: "c3", afterId: "b4" },
      payload: {
        beatId: "b9",
        chapterId: "c3",
        afterId: "b4",
        title: "旧纸",
        rangeStart: 39,
        rangeEnd: 103,
        color: "#b45309",
        tailFollowing: true,
      },
      base: {},
      ...overrides,
    });

  const BEAT_APP = {
    kind: "beatAdd",
    beatId: "b9",
    chapterId: "c3",
    afterId: "b4",
    title: "旧纸",
    rangeStart: 39,
    rangeEnd: 103,
    color: "#b45309",
    tailFollowing: true,
  };

  const withB9: Work = {
    ...freed,
    chapters: freed.chapters.map((chapter) =>
      chapter.id !== "c3"
        ? chapter
        : {
            ...chapter,
            beats: [
              chapter.beats[0],
              { id: "b9", position: 1, title: "旧纸", range: { start: 39, end: 103 }, color: "#b45309", tailFollowing: true },
              { ...chapter.beats[1], position: 2 },
              { ...chapter.beats[2], position: 3 },
            ],
          },
    ),
  };

  it("新添节拍 · 采纳（名单里的类）：交给后端（POST /change-items/adopt），接书后本地按后端顺序落位、卡上有「撤回」、光标没跳走", async () => {
    const wire = await adoptOne(addItem(), freed, { remote: { book: withB9, application: BEAT_APP } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/"))).toBe(false);
    await waitFor(() =>
      expect(
        session()
          .planWork.chapters.find((one) => one.id === "c3")
          ?.beats.map((beat) => [beat.id, beat.position, beat.tailFollowing]),
      ).toEqual([
        ["b4", 0, false],
        ["b9", 1, true],
        ["b5", 2, false],
        ["b6", 3, true],
      ]),
    );
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "青绫纸" })).toBeInTheDocument();
  });

  it("新添节拍 · 范围和现有节拍重叠 → 原文已变，按下去之前一个 POST 都没发", async () => {
    // 夹具原样：`b5` 压着第二段。卡上是「原文已变」，按钮是「覆盖应用」而不是「应用」。
    const wire = openChangeList([addItem()]);

    expect(await screen.findByText("原文已变")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).not.toBeInTheDocument();
    expect(wire.some((one) => one.method === "POST" && one.url.includes("/beats"))).toBe(false);
  });
});

describe("采纳 · 稿子那一族：改节拍范围", () => {
  /** 把 `b6`「南市火光」从 [105,303] 缩到 [105,293]：最后一段「可火光已经亮了。」不要了。 */
  const rangeItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "beat.range",
      target: { beatId: "b6" },
      payload: { beatId: "b6", rangeStart: 105, rangeEnd: 293 },
      base: { chapterId: "c3", rangeStart: 105, rangeEnd: 303 },
      ...overrides,
    });

  it("改节拍范围 · 采纳：走 PATCH /beats/{id}，请求体逐字段对", async () => {
    // 5174 上：「南市火光」的标记不再盖住最后一段。
    const wire = await adoptOne(rangeItem());

    const sent = await sentBody(wire, "PATCH", "/beats/b6");
    // **只有 `range` 一格，而且是一个对象。**
    expect(sent).toEqual({ range: { start: 105, end: 293 } });
    // 单个节拍那一条写（`design.md §6.1.8` 第 1 条），不是带齐整章节拍的那一组。
    await adopted(wire, "i1");
    expect(wire.some((one) => one.url.includes("/beat-ranges"))).toBe(false);

    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    // 记录没有 `chapterId`；「前」是按下那一刻的范围。
    expect(status["application"]).toEqual({
      kind: "beatRange",
      beatId: "b6",
      before: { rangeStart: 105, rangeEnd: 303 },
      after: { rangeStart: 105, rangeEnd: 293 },
    });
    expect(
      await screen.findByRole("button", { name: "撤回" }),
    ).toBeInTheDocument();
  });

  it("改节拍范围 · 采纳：清掉范围，请求体是 range: null", async () => {
    // `b4`「雨停」现在压着第一段 [0,37]。清掉之后它还在节拍栏里，只是正文里没有标记。
    const b4 = fixtureBeat("c3", "b4");
    const wire = await adoptOne(
      rangeItem({
        target: { beatId: "b4" },
        payload: { beatId: "b4", rangeStart: null, rangeEnd: null },
        base: {
          chapterId: "c3",
          rangeStart: b4.range?.start ?? null,
          rangeEnd: b4.range?.end ?? null,
        },
      }),
    );

    const sent = await sentBody(wire, "PATCH", "/beats/b4");
    // `null` 要**明着发**：服务端按 `exclude_unset` 读，不发这一格就是「不改范围」。
    expect(sent).toEqual({ range: null });
  });
});

describe("采纳 · 稿子那一族：挪章", () => {
  /** 把卷一的 `c3`「青绫纸」挪到**卷二**、排在 `c7`「旧档重启」后面。 */
  const moveItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "chapter.move",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
      base: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
      ...overrides,
    });

  /** 某一卷里的章，按**数组先后**读（全书先后和侧栏按数组先后画），连同号。 */
  const inVolume = (volumeId: string) =>
    session()
      .planWork.chapters.filter((one) => one.volumeId === volumeId)
      .map((one) => [one.id, one.position]);

  it("挪章 · 采纳：走 PUT /chapters/{id}/location，请求体逐字段对", async () => {
    // 5174 上：侧栏里「青绫纸」从卷一挪到卷二，排在「旧档重启」下面、「认纸」上面；卷一剩五章，号往前挪。
    const wire = await adoptOne(moveItem());

    const sent = await sentBody(wire, "PUT", "/chapters/c3/location");
    expect(sent).toEqual({
      volumeId: "v2",
      // **目标组完整的新顺序**，含它自己。只发 `["c3"]` 过不了服务端「完整的一组」那道校验。
      orderedSiblingIds: ["c7", "c3", "c8"],
    });
    await adopted(wire, "i1");
    expect(inVolume("v2")).toEqual([
      ["c7", 0],
      ["c3", 1],
      ["c8", 2],
    ]);
    // 原来那一组压实。
    expect(inVolume("v1")).toEqual([
      ["c1", 0],
      ["c2", 1],
      ["c4", 2],
      ["c5", 3],
      ["c6", 4],
    ]);
  });

  it("挪章 · 落点不在 → 目标已经找不到，一个 PUT 都不发", async () => {
    // `c1` 在卷一，这一条要落进卷二。那一章**确实还在**，只查「在不在」会判成可以应用。
    const wire = openChangeList([
      moveItem({ payload: { chapterId: "c3", volumeId: "v2", afterId: "c1" } }),
    ]);

    expect(await screen.findByText("失败")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).not.toBeInTheDocument();
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/location"))).toBe(false);
  });

  it("挪章 · 采纳后卡上有「撤回」、记录逐字段对；光标没跳走", async () => {
    const wire = await adoptOne(moveItem());
    await adopted(wire, "i1");

    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    // 两侧都是**完整**的一组：「前」是按下那一刻它所在的卷一，「后」是写完之后的卷二。
    expect(status["application"]).toEqual({
      kind: "chapterMove",
      chapterId: "c3",
      before: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
      after: { volumeId: "v2", siblings: ["c7", "c3", "c8"] },
    });
    expect(
      await screen.findByRole("button", { name: "撤回" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "青绫纸" })).toBeInTheDocument();
  });
});

describe("采纳 · 稿子那一族：挪节拍", () => {
  /**
   * 把「青绫纸」的 `b4`「雨停」挪到 `b5`「未拆的信」后面。`base.siblings` 故意是**提议那一刻**
   * 的样子——那时还没有 `b6`：判定不比 base，请求体得从当前作品现拼，照 base 抄就少一个节拍。
   */
  const moveItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "beat.move",
      target: { beatId: "b4" },
      payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
      base: { chapterId: "c3", siblings: ["b4", "b5"] },
      ...overrides,
    });

  it("挪节拍 · 采纳：走 PUT /chapters/{id}/beats/order，请求体逐字段对", async () => {
    // 5174 上：「青绫纸」节拍栏变成「未拆的信 / 雨停 / 南市火光」。
    const wire = await adoptOne(moveItem());

    const sent = await sentBody(wire, "PUT", "/chapters/c3/beats/order");
    // **本章全部节拍**，含提议之后才有的 `b6`。
    expect(sent).toEqual({ beatIds: ["b5", "b4", "b6"] });
    await adopted(wire, "i1");
    expect(
      session()
        .planWork.chapters.find((one) => one.id === "c3")
        ?.beats.map((beat) => [beat.id, beat.position]),
    ).toEqual([
      ["b5", 0],
      ["b4", 1],
      ["b6", 2],
    ]);
  });

  it("挪节拍 · 落点不在 → 目标已经找不到，一个 PUT 都不发", async () => {
    // `b1` 在「入司」那一章，不在「青绫纸」。
    const wire = openChangeList([
      moveItem({ payload: { beatId: "b4", chapterId: "c3", afterId: "b1" } }),
    ]);

    expect(await screen.findByText("失败")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).not.toBeInTheDocument();
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/beats/order"))).toBe(false);
  });

  it("挪节拍 · 采纳后卡上有「撤回」、记录逐字段对", async () => {
    const wire = await adoptOne(moveItem());
    await adopted(wire, "i1");

    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "beatMove",
      beatId: "b4",
      chapterId: "c3",
      before: { siblings: ["b4", "b5", "b6"] },
      after: { siblings: ["b5", "b4", "b6"] },
    });
    expect(
      await screen.findByRole("button", { name: "撤回" }),
    ).toBeInTheDocument();
  });
});

/** 某一卷里的章，按**数组先后**读（全书先后和侧栏按数组先后画），连同号。 */
function chaptersInVolume(volumeId: string) {
  return session()
    .planWork.chapters.filter((one) => one.volumeId === volumeId)
    .map((one) => [one.id, one.position]);
}

/**
 * 卷一 `c5`「火班」删掉时后端记下的墓碑（`capture_chapter`）：没有节拍、没有引用、没钉时刻，卷一剩下的那一组是
 * [c1, c2, c3, c4, c6]。
 */
const C5_STONE = {
  id: "stone-c5",
  kind: "chapterRemove",
  targetId: "c5",
  createdAt: "2026-09-17T00:00:00Z",
  payload: {
    chapter: { id: "c5", volumeId: "v1", position: 4, title: "火班", text: "", outline: "", timePointId: null },
    beats: [],
    textRefs: [],
    siblingsAfter: ["c1", "c2", "c3", "c4", "c6"],
  },
};

/** 「青绫纸」的 `b5`「未拆的信」删掉时的墓碑（`capture_beat`）：本章剩 [b4, b6]。 */
function b5Stone() {
  const b5 = fixtureBeat("c3", "b5");
  return {
    id: "stone-b5",
    kind: "beatRemove",
    targetId: "b5",
    createdAt: "2026-09-17T00:00:00Z",
    payload: {
      beat: {
        id: "b5",
        chapterId: "c3",
        position: 1,
        title: b5.title,
        rangeStart: b5.range?.start ?? null,
        rangeEnd: b5.range?.end ?? null,
        color: b5.color,
        tailFollowing: b5.tailFollowing,
      },
      siblingsAfter: ["b4", "b6"],
    },
  };
}

describe("采纳 · 稿子那一族：删章", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 删卷一的 `c5`「火班」。base 是合同那两格——卡上那一行的章名取自它。 */
  const removeItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "chapter.remove",
      target: { chapterId: "c5" },
      payload: { chapterId: "c5" },
      base: { title: "火班", volumeId: "v1" },
      ...overrides,
    });

  /** 后端删掉 c5 之后那一本：同卷后面那一章往前挪一个号（`_set_order`）。 */
  const withoutC5: Work = {
    ...work,
    chapters: work.chapters.filter((one) => one.id !== "c5").map((one) => (one.id === "c6" ? { ...one, position: 4 } : one)),
  };

  it("删章 · 采纳：先弹删章影响框（挪到调后端之前）；按取消什么都不发（不调后端、不打点）；按确定才交给后端，页面一笔 DELETE 都不发", async () => {
    /*
     * 5174 上：卡上「章节删除：火班」（提议那一刻的章名，采纳前后不跳），点「应用」先弹那个「删除「第5章 火班」？会受影响：……」的框——和在侧栏那一章上
     * 点删除是同一个框、同一句话。按取消：卡上照旧是「应用」，作品一个字没动；再点「应用」、按确定，这一章才删掉。
     *
     * 采纳搬到后端（第 1 批）以后框在调后端之前问（`remote.gate`）：按取消之前出门的只有删章预检那一趟读——~~「应用变更前」那个历史点（`ensurePoint`
     * 抬头写明的那个洞）~~ 也不打了，点由后端判过了才打。
     */
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const wire = openChangeList([removeItem()], { remote: { book: withoutC5 } });
    // 标题行只写名字（~~「章节删除：火班」~~，类名由首行 badge 说）：提议那一刻的章名，采纳前后不跳。
    expect(await screen.findByText("火班", { selector: "[data-card-title]" })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const asked = String(confirm.mock.calls[0][0]);
    // 作者自己删章那条路的 `confirmDeleteChapter`：抬头、四个数（删章预检现算的那四个）、收尾那句。
    expect(asked.split("\n")).toEqual([
      "删除「第5章 火班」？",
      "",
      "会受影响：",
      `  ${CHAPTER_IMPACT.textRefs} 处对应正文会消失`,
      `  ${CHAPTER_IMPACT.planNodes} 条计划安排会少掉它们的对应处`,
      `  ${CHAPTER_IMPACT.beats} 个节拍会跟着删掉`,
      `  ${CHAPTER_IMPACT.threads} 条协作脉络会失去它钉着的这一章`,
      "",
      "这一章的正文会一起删掉。协作脉络本身不删，还能读。",
    ]);

    // 取消：面板放开，条目仍是待处理；一趟写都没出门。
    await waitFor(() => expect(screen.getByRole("button", { name: "应用" })).toBeEnabled());
    // 对话那一格自己那几趟（`/agent/…`，开场清单、摘要）不算：问的是采纳这一路。
    expect(wire.filter((one) => one.method !== "GET" && !one.url.includes("/agent/")).map((one) => `${one.method} ${one.url}`)).toEqual([]);
    expect(session().planWork.chapters.some((one) => one.id === "c5")).toBe(true);

    // 再点一次、按确定：这一次才交给后端。
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire);
    expect(confirm).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(session().planWork.chapters.some((one) => one.id === "c5")).toBe(false));
  });

  // ~~「删章 · 采纳后拿得到墓碑 id（记录逐字段对）」~~：记录由后端拼（拼法冻在 `contracts/adopt-cases.json` 的 `records`，后端照它对拍），这一头不发记账。
  it("删章 · 采纳后：书照后端那一份接进来（同卷后面那一章往前挪一个号），卡上有「撤回」", async () => {
    // 5174 上：按确定之后侧栏里「火班」没了，卡上「已采纳」旁边有「撤回」。
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList([removeItem()], {
      tombstones: { "stone-c5": C5_STONE },
      remote: { book: withoutC5, application: { kind: "chapterRemove", targetId: "c5", tombstoneId: "stone-c5" } },
    });
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire);

    await waitFor(() =>
      expect(chaptersInVolume("v1")).toEqual([
        ["c1", 0],
        ["c2", 1],
        ["c3", 2],
        ["c4", 3],
        ["c6", 4],
      ]),
    );
    // 墓碑读得回、卷一那一组正是墓碑里记的那一组：撤得回。
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  // ~~「删章 · 撤回：走 POST …/restore-removed」~~：撤回搬到了后端（`POST …/undo`），页面接书。
  it("删章 · 撤回：交给后端（POST …/undo）；整章随接书回到原卷原来那个位置；前端不自己建那一章", async () => {
    // 5174 上：「撤回」一按，「火班」回到卷一「南市」和「对质」中间。
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList(
      [
        removeItem({
          status: "adopted",
          application: { kind: "chapterRemove", targetId: "c5", tombstoneId: "stone-c5" },
        }),
      ],
      { tombstones: { "stone-c5": C5_STONE }, remote: { book: work } },
      withoutC5,
    );
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));

    await undoneOnBackend(wire);
    // 前端不自己去建那一章：复原是后端在一个事务里做的。
    expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/chapters"))).toBe(false);
    await waitFor(() =>
      expect(chaptersInVolume("v1")).toEqual([
        ["c1", 0],
        ["c2", 1],
        ["c3", 2],
        ["c4", 3],
        ["c5", 4],
        ["c6", 5],
      ]),
    );
  });
});

describe("采纳 · 稿子那一族：删节拍", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 删「青绫纸」的 `b5`「未拆的信」。 */
  const removeItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "beat.remove",
      target: { beatId: "b5" },
      payload: { beatId: "b5" },
      base: { chapterId: "c3", title: "未拆的信" },
      ...overrides,
    });

  const beatsOfC3 = () =>
    session()
      .planWork.chapters.find((one) => one.id === "c3")
      ?.beats.map((beat) => [beat.id, beat.position, beat.range]);

  /** 后端删掉 b5 之后那一本：同一章后面那一拍往前挪一个号。 */
  const withoutB5: Work = {
    ...work,
    chapters: work.chapters.map((one) =>
      one.id !== "c3" ? one : { ...one, beats: one.beats.filter((beat) => beat.id !== "b5").map((beat, position) => ({ ...beat, position })) },
    ),
  };

  // ~~「删节拍 · 采纳：走 DELETE /beats/{id}?tombstone=1，没有确认框；记录逐字段对」~~：搬到了后端（记录由后端拼）。
  it("删节拍 · 采纳：没有确认框，交给后端（POST /change-items/adopt）；接书之后节拍栏里没了它，卡上有「撤回」", async () => {
    // 5174 上：点「应用」不弹框，「青绫纸」节拍栏里「未拆的信」没了，卡上「已采纳」旁边有「撤回」。
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList([removeItem()], {
      tombstones: { "stone-b5": b5Stone() },
      remote: { book: withoutB5, application: { kind: "beatRemove", targetId: "b5", tombstoneId: "stone-b5" } },
    });
    expect(await screen.findByText("未拆的信", { selector: "[data-card-title]" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire);

    // 删节拍不连带删任何东西（引用照旧不动），没有那道框。
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(beatsOfC3()?.map(([id, position]) => [id, position])).toEqual([
        ["b4", 0],
        ["b6", 1],
      ]),
    );
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  // ~~「删节拍 · 撤回：放回原位置与范围」（复原接口）~~：搬到了后端（`POST …/undo`），页面接书。
  it("删节拍 · 撤回：交给后端（POST …/undo）；随接书放回原位置与范围", async () => {
    // 5174 上：「撤回」一按，节拍栏回到「雨停 / 未拆的信 / 南市火光」，「未拆的信」照旧压着第二段。
    const before = work.chapters.find((one) => one.id === "c3")?.beats.map((beat) => [beat.id, beat.position, beat.range]);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList(
      [
        removeItem({
          status: "adopted",
          application: { kind: "beatRemove", targetId: "b5", tombstoneId: "stone-b5" },
        }),
      ],
      { tombstones: { "stone-b5": b5Stone() }, remote: { book: work } },
      withoutB5,
    );
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));

    await undoneOnBackend(wire);
    await waitFor(() => expect(beatsOfC3()).toEqual(before));
  });
});

describe("采纳 · 落点已经不在了的那一支", () => {
  /**
   * `ChangeListTab` 那个 `useMemo` 里 `timePoint` 的同一份查法：不按 kind 挑（文件夹
   * 也是一条时刻），`afterId` 由 `model.ts` 的 `afterIdOf` 换算。
   *
   * 这里重写一遍是为了拿一个纯的 `WorkText` 去问判定层；**接线本身有没有接对不靠它
   * 说话**，那是上面五条从 `VariantA` 进来的测试的事。
   */
  function timePointNow(id: string): TimePointNow | undefined {
    const node = work.timeNodes.find((item) => item.id === id);
    if (node === undefined) return undefined;
    return {
      id: node.id,
      kind: node.kind,
      title: node.title,
      description: node.description,
      parentId: node.parentId,
      afterId: afterIdOf(work.timeNodes, node.id),
    };
  }

  const workText: WorkText = {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: timePointNow,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };

  function addAt(parentId: string | null, afterId: string | null): ChangeItemView {
    return structuralItem({
      kind: "time.point.add",
      target: { parent_id: parentId, after_id: afterId },
      payload: { title: "新的一刻" },
      base: { exists: true, siblings: [] },
    });
  }

  /** 落点的九种样子：三种落得下，六种落不下。 */
  const LANDINGS: [string | null, string | null][] = [
    [null, null],
    ["sf4", null],
    ["sf2", "t2"],
    [null, "t404"],
    ["sf404", null],
    ["sf404", "t1"],
    ["sf2", "t404"],
    ["sf2", "t3"],
    ["sf3", "t1"],
  ];

  it("判定说 ready，这一层就一定算得出槽号", () => {
    // **这条不变量就是那个静默失败被堵上的地方。** 落点不在了要怎么办，两条路里选的是
    // 「这一条压根就不该是 `ready`」（见 `VariantAWrite` 的 `slotFor` 那段注释），
    // 而那条路成不成立全压在这一条上：判定那一层的 `landingExists` 和采纳那一层的
    // `positionAfter` 问的必须是同一个谓词。一旦不是，采纳按钮就会在一个算不出槽号的
    // 落点上亮起来——作者点下去，屏幕上一个字都不变。
    //
    // 把 `landingExists` 那道门从 `assessTimePointAdd` 里删掉，这一条就红。
    const placeable: string[] = [];
    for (const [parentId, afterId] of LANDINGS) {
      const verdict = assess(addAt(parentId, afterId), workText);
      const slot = positionAfter(work.timeNodes, parentId, afterId);
      const where = `上级 ${parentId ?? "顶层"}、排在 ${afterId ?? "最前"} 后面`;
      if (verdict.outcome === "ready") {
        expect(slot, `${where}：判成 ready 却算不出槽号`).not.toBeNull();
        placeable.push(where);
      } else {
        expect(verdict.outcome, `${where}：落点不在，只该判「目标已经找不到」`).toBe("missing");
      }
    }
    // 防这一条退化成永远成立：两边都得真的有人。九种全判成 missing 时它也会绿。
    expect(placeable).toHaveLength(3);
    expect(LANDINGS.length - placeable.length).toBe(6);
  });

  it("says 目标已经找不到 and lights no 应用 button when 它要排在后面的那一刻已经不在", async () => {
    // 「让 `after_id` 指一个已经不在的时刻，点采纳」的那一支。作者该看见的是一句话，
    // 不是一个按下去什么都不发生的按钮。
    const wire = openChangeList([addAt(null, "t404")]);

    // ~~「目标已经找不到」~~ → 卡上写「失败」（作者 2026-09-23）。
    expect(await screen.findByText("失败")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "覆盖应用" })).toBeNull();
    /*
      ~~「放弃」还在——这一条仍然是作者处理得掉的~~：用不上的那几条卡上写「失败」、不摆应用 / 放弃（CONTROL 2026-09-23 读作者那句「这种
      无法被利用的情况，应该直接让卡片变色……状态改为失败」）；它也不算待处理，不进红点和 live 队列，放着不碍事。
    */
    expect(screen.queryByRole("button", { name: "放弃" })).toBeNull();

    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wire.some((one) => one.method === "POST" && one.url.includes("/time-nodes"))).toBe(
      false,
    );
  });

  it("says the same for a move whose 落点 时刻 sits in another layer", async () => {
    // `t1` 在 `sf2` 底下，不在 `sf3` 底下。「排在 `t1` 后面」根本不是 `sf3` 这一层的
    // 一个位置——`positionAfter` 也正是在这一种上回 `null`。
    const wire = openChangeList([
      structuralItem({
        kind: "time.point.move",
        target: { id: "t5" },
        payload: { parent_id: "sf3", after_id: "t1" },
        base: { exists: true, id: "t5", parent_id: "sf3", after_id: "t4" },
      }),
    ]);

    // ~~「目标已经找不到」~~ → 卡上写「失败」（作者 2026-09-23）。
    expect(await screen.findByText("失败")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wire.some((one) => one.url.includes("/location"))).toBe(false);
  });
});

/**
 * 后端在提议那一刻就把新节点 / 新关系的 ULID 铸好了，`payload.id` 里带着的就是它。
 * 这几条测试里的字面量正是「提议那一侧说的那个 id」——采纳之后作品里该出现的是**它**，
 * 不是这一侧现铸的另一个。
 */
const MINTED_NODE = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const MINTED_RELATION = "01ARZ3NDEKTSV4RRFFQ69G5FBW";

describe("采纳 · 计划树与关系那五条路由各自落到哪条 session.* 上", () => {
  // ~~「hands a plan-node add to session.insertPlanNode」~~：新增计划节点搬到了后端（第 2 批）。
  it("新增计划节点（名单里的类）：交给后端（POST /change-items/adopt），接书之后本地多出它", async () => {
    const after: Work = {
      ...work,
      nodes: [
        ...work.nodes,
        { id: MINTED_NODE, lineId: "l1", parentId: null, position: 1, title: "北衙抄档旧事", body: "从名册第三十七行起头。", textRefs: [], timePointId: null, fieldValues: {} },
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: null, after_id: "n1" },
        payload: { id: MINTED_NODE, title: "北衙抄档旧事", body: "从名册第三十七行起头。" },
        base: { exists: true, siblings: [{ id: "n1", title: "沈砚入巡夜司" }] },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/plan-nodes"))).toBe(false);
    await waitFor(() => expect(session().planWork.nodes.find((one) => one.id === MINTED_NODE)).toMatchObject({ title: "北衙抄档旧事", body: "从名册第三十七行起头。" }));
  });

  // ~~「hands a plan-node removal to session.deletePlanNode —— DELETE 到那一条自己身上」~~：删计划节点搬到了后端。
  it("删计划节点（名单里的类）：交给后端（POST /change-items/adopt），页面一笔 DELETE 都不发；接书之后本地没了它", async () => {
    const doomed = new Set(planCascadeFor("n6"));
    const after: Work = { ...work, nodes: work.nodes.filter((one) => !doomed.has(one.id)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.remove",
        target: { id: "n6" },
        payload: {},
        base: { exists: true, id: "n6", title: "当众揭穿" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.nodes.some((one) => one.id === "n6")).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("老提议（只有 after_id，同一层里换先后）：走 movePlanNode —— POST /plan-nodes/{id}/move 带它现在那条线、那个上级", async () => {
    // `l1` 顶层是 [n1, n3, n6]，提议把 `n1` 挪到 `n3` 后面。~~走 `reorderPlanNode`、发整组新次序~~：作者 10-07 起挪节点一律走
    // 「挪」接口（spec「采纳」），老提议那一种判定层把它现在的线和上级填进来。
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.move",
        target: { id: "n1" },
        payload: { after_id: "n3" },
        base: { exists: true, id: "n1", parent_id: null, after_id: null },
      }),
    );

    expect(await sentBody(wire, "POST", "/plan-nodes/n1/move")).toEqual({ lineId: "l1", parentId: null, afterId: "n3" });
    expect(wire.some((one) => one.url.includes("/node-order"))).toBe(false);
    await adopted(wire, "i1");
    // 记的是新形状：前后各一个位置。
    expect((await sentBody(wire, "PATCH", "/change-items/i1/status"))["application"]).toEqual({
      kind: "planNodeMove",
      planNodeId: "n1",
      before: { lineId: "l1", parentId: null, afterId: null },
      after: { lineId: "l1", parentId: null, afterId: "n3" },
    });
  });

  /**
   * 证伪（单子变异「跨线挪动判成 ready 但采纳时没带 lineId」）：接线那一半红在这一句——发成它现在那条线，服务端照样成功，`n6` 只在主线
   * 上换个位置，屏幕上看着像采纳了。
   */
  it("跨线挪动（新形状）：POST /plan-nodes/{id}/move 三格照 payload，线是目标那一条；记录前后各一个位置", async () => {
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.move",
        target: { id: "n6" },
        payload: { line_id: "l2", parent_id: null, after_id: "n5" },
        base: { exists: true, line_id: "l1", parent_id: null, after_id: "n3" },
      }),
    );
    expect(await sentBody(wire, "POST", "/plan-nodes/n6/move")).toEqual({ lineId: "l2", parentId: null, afterId: "n5" });
    await adopted(wire, "i1");
    expect((await sentBody(wire, "PATCH", "/change-items/i1/status"))["application"]).toEqual({
      kind: "planNodeMove",
      planNodeId: "n6",
      before: { lineId: "l1", parentId: null, afterId: "n3" },
      after: { lineId: "l2", parentId: null, afterId: "n5" },
    });
  });

  it("跨层挪动（缩进到 n3 底下、排在 n4 后面）：上级照 payload 发", async () => {
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.move",
        target: { id: "n6" },
        payload: { line_id: "l1", parent_id: "n3", after_id: "n4" },
        base: { exists: true, line_id: "l1", parent_id: null, after_id: "n3" },
      }),
    );
    expect(await sentBody(wire, "POST", "/plan-nodes/n6/move")).toEqual({ lineId: "l1", parentId: "n3", afterId: "n4" });
  });

  /*
    ~~「改计划节点的标题（plan.node.fields）：PATCH /plan-nodes/{id} 只带标题；记录两侧同一组键」~~：改节点几格搬到了后端（采纳搬到后端第 3 批，单子
    order-adopt-b3）。只写给了的那一格、记录两侧同一组键是后端那一笔的事（`backend/tests/test_adopt_b3.py`、合同 records）；页面接书。
  */
  it("改计划节点的标题（plan.node.fields，名单里的类）：交给后端（POST /change-items/adopt），页面一笔 /plan-nodes 都不发；接书之后本地是新标题、时间没动", async () => {
    const after: Work = { ...work, nodes: work.nodes.map((one) => (one.id === "n6" ? { ...one, title: "当众拆穿" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.fields",
        target: { id: "n6" },
        payload: { title: "当众拆穿" },
        base: { exists: true, title: "当众揭穿", timePointId: "t5" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/plan-nodes"))).toBe(false);
    await waitFor(() => expect(session().planWork.nodes.find((one) => one.id === "n6")).toMatchObject({ title: "当众拆穿", timePointId: "t5" }));
  });

  // ~~「改 / 清计划节点的对应时间（plan.node.fields）：PATCH 只带 timePointId（清掉就是 null）」~~：搬到了后端（同上一条）。
  it("清计划节点的对应时间（plan.node.fields，名单里的类）：交给后端（POST /change-items/adopt）；接书之后本地那个节点没有对应时间了", async () => {
    const after: Work = { ...work, nodes: work.nodes.map((one) => (one.id === "n6" ? { ...one, timePointId: null } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.fields",
        target: { id: "n6" },
        payload: { timePointId: null },
        base: { exists: true, title: "当众揭穿", timePointId: "t5" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/plan-nodes"))).toBe(false);
    await waitFor(() => expect(session().planWork.nodes.find((one) => one.id === "n6")?.timePointId).toBeNull());
  });

  // ~~「hands a relation add to session.insertRelation」~~：新建关系搬到了后端（第 2 批）。
  it("新建关系（名单里的类）：交给后端（POST /change-items/adopt），接书之后本地多出它", async () => {
    const after: Work = {
      ...work,
      relations: [
        ...work.relations,
        {
          id: MINTED_RELATION,
          aId: "k1",
          bId: "k3",
          type: "物证",
          value: "凭证",
          directed: true,
          aliases: [],
          description: "青绫纸是沈砚手里唯一拿得出的东西。",
          snapshots: {},
          existsFrom: null,
          existsUntil: null,
          fieldValues: {},
        },
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "relation.add",
        target: { a_id: "k1", b_id: "k3" },
        payload: {
          id: MINTED_RELATION,
          type: "物证",
          value: "凭证",
          description: "青绫纸是沈砚手里唯一拿得出的东西。",
          directed: true,
        },
        base: { exists: true, a_id: "k1", b_id: "k3" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/relations") || one.url.includes("/cards/relation/"))).toBe(false);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === MINTED_RELATION)).toMatchObject({ type: "物证", value: "凭证", directed: true }));
  });

  it("迁移之前记下的老提议（relation.add 无 value，名单里的类）：交给后端（POST /change-items/adopt），接书之后本地多出它", async () => {
    const after: Work = {
      ...work,
      relations: [
        ...work.relations,
        { id: MINTED_RELATION, aId: "k1", bId: "k3", type: "", value: "凭证", directed: true, aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} },
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "relation.add",
        target: { a_id: "k1", b_id: "k3" },
        payload: { id: MINTED_RELATION, type: "凭证", description: "", directed: true },
        base: { exists: true, a_id: "k1", b_id: "k3" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === MINTED_RELATION)).toMatchObject({ type: "", value: "凭证" }));
  });

  /*
    ~~「改设定卡的几格（card.fields）……分类走 PATCH、正文写「最初那一份」；改名 / 别名 / 两端 / 方向各走作者界面那一条；记录两侧同一组键」~~：改设定卡的几格
    搬到了后端（第 3 批）。几格和描述一个事务、照提议原样写不再套模板、旧名不进别名、只写给了的那几格，是后端那一笔的事（`adopt_cells._card_fields` /
    `cards.update_card_cells`、`backend/tests/test_adopt_b3.py`）；页面接书。下面这几条各留一种，核的是落地以后本地那张卡的样子。
  */
  it("改设定卡的几格 · 换分类连同模板正文（名单里的类）：交给后端（POST /change-items/adopt），页面不发 PATCH /concepts、不写描述；接书之后本地那张卡换了分类、正文是提议里那一份", async () => {
    const k4 = work.concepts.find((card) => card.id === "k4");
    if (k4 === undefined) throw new Error("fixture broken: 没有 k4");
    const after: Work = { ...work, concepts: work.concepts.map((one) => (one.id === "k4" ? { ...one, type: "势力", description: "宗旨：\n人手：" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.fields",
        target: { kind: "concept", id: "k4" },
        payload: { cardType: "势力", description: "宗旨：\n人手：" },
        base: { exists: true, kind: "concept", id: "k4", cardType: k4.type, description: k4.description },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && (one.url.includes("/concepts") || one.url.includes("/cards/")))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k4")).toMatchObject({ type: "势力", description: "宗旨：\n人手：" }));
  });

  it("改设定卡的几格 · 改关系线上的字（名单里的类）：交给后端（POST /change-items/adopt）；接书之后本地那张关系卡是新的字、正文和分类没动", async () => {
    const after: Work = { ...work, relations: work.relations.map((one) => (one.id === "rel1" ? { ...one, value: "猜忌" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.fields",
        target: { kind: "relation", id: "rel1" },
        payload: { value: "猜忌" },
        base: { exists: true, kind: "relation", id: "rel1", cardType: "", value: "怀疑", description: "" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && (one.url.includes("/concepts") || one.url.includes("/relations") || one.url.includes("/cards/")))).toBe(false);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === "rel1")).toMatchObject({ value: "猜忌", type: work.relations.find((one) => one.id === "rel1")?.type, description: work.relations.find((one) => one.id === "rel1")?.description }));
  });

  /*
   * E 单（作者 10-15「建议做的全做」）：~~改名 / 别名 / 两端 / 方向走作者界面改那一格走的那一条；记录两侧同一组键、`after` 原样是 payload~~——第 3 批搬到了后端（见上）。
   */
  it("改设定卡的几格 · 改名（名单里的类）：交给后端（POST /change-items/adopt）；接书之后本地那张卡是新名字、旧名没进别名", async () => {
    const after: Work = { ...work, concepts: work.concepts.map((one) => (one.id === "k4" ? { ...one, title: "北衙旧署" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.fields",
        target: { kind: "concept", id: "k4" },
        payload: { title: "北衙旧署" },
        base: { exists: true, kind: "concept", id: "k4", cardType: "地点", description: "", title: "北衙", aliases: [] },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && (one.url.includes("/concepts") || one.url.includes("/relations") || one.url.includes("/cards/")))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k4")).toMatchObject({ title: "北衙旧署", aliases: [] }));
  });

  it("改设定卡的几格 · 改别名（名单里的类）：交给后端（POST /change-items/adopt）；接书之后本地那张卡是整份新别名", async () => {
    const after: Work = { ...work, concepts: work.concepts.map((one) => (one.id === "k4" ? { ...one, aliases: ["北衙门", "文档房"] } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.fields",
        target: { kind: "concept", id: "k4" },
        payload: { aliases: ["北衙门", "文档房"] },
        base: { exists: true, kind: "concept", id: "k4", cardType: "地点", description: "", title: "北衙", aliases: [] },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && (one.url.includes("/concepts") || one.url.includes("/relations") || one.url.includes("/cards/")))).toBe(false);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k4")).toMatchObject({ aliases: ["北衙门", "文档房"] }));
  });

  it("改设定卡的几格 · 改两端（名单里的类）：交给后端（POST /change-items/adopt）；接书之后本地那张关系卡两端换了", async () => {
    const after: Work = { ...work, relations: work.relations.map((one) => (one.id === "rel2" ? { ...one, bId: "k4" } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.fields",
        target: { kind: "relation", id: "rel2" },
        payload: { aId: "k1", bId: "k4" },
        base: { exists: true, kind: "relation", id: "rel2", cardType: "", value: "隶属", description: "沈砚是巡夜司夜官，受其旧例约束。", aId: "k1", bId: "k2", directed: true, aliases: [] },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && (one.url.includes("/concepts") || one.url.includes("/relations") || one.url.includes("/cards/")))).toBe(false);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === "rel2")).toMatchObject({ aId: "k1", bId: "k4" }));
  });

  it("改设定卡的几格 · 改方向、起点换到另一端（名单里的类）：交给后端（POST /change-items/adopt）；接书之后本地那张关系卡两端对调、仍是有向", async () => {
    const after: Work = { ...work, relations: work.relations.map((one) => (one.id === "rel2" ? { ...one, aId: "k2", bId: "k1", directed: true } : one)) };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.fields",
        target: { kind: "relation", id: "rel2" },
        payload: { directed: true, aId: "k2", bId: "k1" },
        base: { exists: true, kind: "relation", id: "rel2", cardType: "", value: "隶属", description: "沈砚是巡夜司夜官，受其旧例约束。", aId: "k1", bId: "k2", directed: true, aliases: [] },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && (one.url.includes("/concepts") || one.url.includes("/relations") || one.url.includes("/cards/")))).toBe(false);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === "rel2")).toMatchObject({ aId: "k2", bId: "k1", directed: true }));
  });

  // ~~「删概念卡（E 单）：DELETE /concepts/{id}?tombstone=1……记录 `conceptRemove` + 墓碑 id」~~：搬到了后端（记录由后端拼）。
  it("删概念卡（名单里的类）：不弹确认框，交给后端（POST /change-items/adopt）；接书之后卡和连带的关系卡本地一起没了", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const after: Work = {
      ...work,
      concepts: work.concepts.filter((card) => card.id !== "k1"),
      relations: work.relations.filter((card) => card.aId !== "k1" && card.bId !== "k1"),
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.remove",
        target: { kind: "concept", id: "k1" },
        payload: {},
        base: {
          exists: true,
          id: "k1",
          title: "沈砚",
          type: "人物",
          relations: [
            { id: "rel1", aId: "k1", bId: "k5", aTitle: "沈砚", bTitle: "程录事", value: "怀疑", type: "" },
            { id: "rel2", aId: "k1", bId: "k2", aTitle: "沈砚", bTitle: "巡夜司", value: "隶属", type: "" },
          ],
          mentions: 2,
        },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    // 不另弹确认框：卡面上已经写清连带删几张、正文里还有几处出场（同「关系删除」的采纳）。
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(session().planWork.concepts.some((card) => card.id === "k1")).toBe(false));
    expect(session().planWork.relations.filter((card) => card.aId === "k1" || card.bId === "k1")).toEqual([]);
    confirm.mockRestore();
  });

  // ~~「hands a relation removal to session.deleteRelation —— DELETE 到那张卡自己身上」~~：删关系搬到了后端。
  it("删关系（名单里的类）：交给后端（POST /change-items/adopt），页面一笔 DELETE 都不发；接书之后本地没了它", async () => {
    const after: Work = { ...work, relations: work.relations.filter((card) => card.id !== "rel1") };
    const wire = await adoptOne(
      structuralItem({
        kind: "relation.remove",
        target: { id: "rel1" },
        payload: {},
        // 样例书里 rel1 未分类、线上的字是「怀疑」（作者 10-06 把两样分开）。~~`type: "怀疑"`~~。
        base: { exists: true, id: "rel1", type: "", value: "怀疑" },
      }),
      work,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.relations.some((card) => card.id === "rel1")).toBe(false));
  });
});

/**
 * 字段值（C2）那一本：样例书的「人物」分类加上单选「阵营」（正派 / 反派）和任意值「境界」；沈砚（k1）境界最初「练气」、从「t3」起
 * 「筑基」，阵营最初「正派」（t3 没有自己的一行，接着用最初那一份）。
 */
const FIELD_BOOK: Work = {
  ...work,
  cardCategories: work.cardCategories.map((one) =>
    one.name !== "人物"
      ? one
      : {
          ...one,
          fields: [
            { id: "f-side", name: "阵营", type: "single", options: [{ id: "o-good", label: "正派" }, { id: "o-bad", label: "反派" }] },
            { id: "f-rank", name: "境界", type: "text", options: [] },
          ],
        },
  ),
  concepts: work.concepts.map((card) =>
    card.id !== "k1" ? card : { ...card, fieldValues: { "f-rank": { "": "练气", t3: "筑基" }, "f-side": { "": "o-good" } } },
  ),
};

describe("采纳 / 撤回 · 改设定卡的字段值（card.field_values，C2）与带字段值的新建设定卡", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 从 t3 起：境界「筑基」→「金丹」（t3 有自己的一行）、阵营「正派」→「反派」（t3 原来接着用最初那一份）。 */
  const fieldItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "card.field_values",
      target: { kind: "concept", id: "k1" },
      payload: { at: "t3", values: { "f-rank": "金丹", "f-side": "o-bad" } },
      base: {
        exists: true,
        kind: "concept",
        id: "k1",
        at: "t3",
        values: { "f-rank": "筑基", "f-side": "o-good" },
        own: { "f-rank": true, "f-side": false },
      },
      ...overrides,
    });

  it("卡上：标题是「卡名 · 从那一刻起」，收着的那两行逐格「字段名：旧 → 新」（选项文字，不是 id），给「应用」", async () => {
    openChangeList([fieldItem()], {}, FIELD_BOOK);
    await screen.findByRole("button", { name: "应用" });
    const row = rowOf(fieldItem().rationale);
    expect(within(row).getByText("沈砚 · 从青绫抵司起")).toBeInTheDocument();
    const peek = row.querySelector("[data-card-peek]");
    expect(peek?.textContent).toBe("阵营：正派 反派 · 境界：筑基 金丹");
    expect(row.textContent).not.toContain("o-bad");
  });

  /*
    ~~「采纳：发的是那一刻那几格的 PUT field-values（照 payload 原样）……记录分得清有自己一行的和接着用前面的」~~：改设定卡的字段值搬到了后端（采纳搬到后端
    第 3 批，单子 order-adopt-b3）。写提议说的那一刻、记录里的 `hadOwnValues` 是后端那一笔的事（`backend/tests/test_adopt_b3.py`、合同 records）；页面接书。
  */
  it("采纳（名单里的类）：交给后端（POST /change-items/adopt），页面不发 PUT field-values；接书之后本地那张卡那一刻是新值，最初那一份没动", async () => {
    const after: Work = {
      ...FIELD_BOOK,
      concepts: FIELD_BOOK.concepts.map((card) =>
        card.id !== "k1" ? card : { ...card, fieldValues: { "f-rank": { "": "练气", t3: "金丹" }, "f-side": { "": "o-good", t3: "o-bad" } } },
      ),
    };
    const wire = await adoptOne(fieldItem(), FIELD_BOOK, { remote: { book: after } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/field-values"))).toBe(false);
    await waitFor(() =>
      expect(session().planWork.concepts.find((one) => one.id === "k1")?.fieldValues).toEqual({
        "f-rank": { "": "练气", t3: "金丹" },
        "f-side": { "": "o-good", t3: "o-bad" },
      }),
    );
  });

  /*
    ~~「撤回：有自己一行的那一格写回原值、原来接着用前面的那一格撤掉这一笔立的那一行，两笔都在记账之前」~~：撤回改字段值搬到了后端（第 3 批），那一笔
    （`values` + `unset` 一笔写完）是后端的事（`adopt_cells._card_field_values_restore`）；页面接书。
  */
  it("撤回（名单里的类）：交给后端（POST …/undo），页面不发 PUT field-values、不记账；接书之后本地那一刻写回原值、原来接着用前面的那一格没了自己那一行", async () => {
    const adoptedBook: Work = {
      ...FIELD_BOOK,
      concepts: FIELD_BOOK.concepts.map((card) =>
        card.id !== "k1" ? card : { ...card, fieldValues: { "f-rank": { "": "练气", t3: "金丹" }, "f-side": { "": "o-good", t3: "o-bad" } } },
      ),
    };
    const item = fieldItem({
      status: "adopted",
      application: {
        kind: "cardFieldValues",
        cardKind: "concept",
        cardId: "k1",
        at: "t3",
        hadOwnValues: { "f-rank": true, "f-side": false },
        before: { "f-rank": "筑基", "f-side": "o-good" },
        after: { "f-rank": "金丹", "f-side": "o-bad" },
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList([item], { remote: { book: FIELD_BOOK } }, adoptedBook);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await undoneOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/field-values"))).toBe(false);
    await waitFor(() =>
      expect(session().planWork.concepts.find((one) => one.id === "k1")?.fieldValues).toEqual({
        "f-rank": { "": "练气", t3: "筑基" },
        "f-side": { "": "o-good" },
      }),
    );
  });

  it("新建设定卡带字段值（名单里的类）：交给后端（POST /change-items/adopt），接书后那张卡带着字段值", async () => {
    const after: Work = {
      ...FIELD_BOOK,
      concepts: [
        ...FIELD_BOOK.concepts,
        { id: "k9", title: "林照", type: "人物", description: "", aliases: [], snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: { "f-side": { "": "o-bad" } } },
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "card.add",
        target: { kind: "concept", id: "k9" },
        payload: {
          id: "k9",
          title: "林照",
          type: "人物",
          description: "",
          exists_from: null,
          exists_until: null,
          values: { "f-side": "o-bad", "f-rank": "" },
        },
        base: {},
      }),
      FIELD_BOOK,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.concepts.find((one) => one.id === "k9")?.fieldValues).toEqual({ "f-side": { "": "o-bad" } }));
  });
});

/**
 * 线 / 节点字段值（C2 B 步）那一本：主线 l1 套着单选「阶段」（埋 / 兑现），n1「沈砚入巡夜司」阶段「兑现」、n3 阶段「埋」；关系那一侧加一个
 * 分类「师徒」，带单选「信任」（高 / 低）。
 */
const STAGE_FIELD: FieldDef = {
  id: "f-stage",
  name: "阶段",
  type: "single",
  options: [
    { id: "o-bury", label: "埋" },
    { id: "o-pay", label: "兑现" },
  ],
};
/** 新模板：「阶段」去掉「兑现」那个选项。 */
const STAGE_BURY_ONLY: FieldDef = { ...STAGE_FIELD, options: [STAGE_FIELD.options[0]] };
const LINE_BOOK: Work = {
  ...work,
  lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [STAGE_FIELD] } : line)),
  nodes: work.nodes.map((node) =>
    node.id === "n1" ? { ...node, fieldValues: { "f-stage": "o-pay" } } : node.id === "n3" ? { ...node, fieldValues: { "f-stage": "o-bury" } } : node,
  ),
  cardCategories: [
    ...work.cardCategories,
    {
      id: "cat-tie",
      kind: "relation",
      name: "师徒",
      template: "",
      position: 0,
      description: "",
      fields: [{ id: "f-trust", name: "信任", type: "single", options: [{ id: "o-hi", label: "高" }, { id: "o-lo", label: "低" }] }],
    },
  ],
};

describe("采纳 / 撤回 · 故事线的设置、计划节点的字段值、带字段值的新节点 / 新关系（C2 B 步）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
  const nodeIn = (id: string) => session().planWork.nodes.find((one) => one.id === id);
  const lineIn = (id: string) => session().planWork.lines.find((one) => one.id === id);

  /** 给主线换模板：「阶段」去掉「兑现」——n1 那一格要清掉（`base.impact` 是提议那一刻冻住的 1 个节点；卡上那一句现在照 `fields-impact` 现算，见「换模板会清掉值」）。 */
  const templateItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "story_line.settings",
      target: { id: "l1" },
      payload: { fields: [STAGE_BURY_ONLY] },
      base: {
        exists: true,
        title: "主线",
        description: "",
        fields: [STAGE_FIELD],
        impact: { nodes: 1, fields: [], options: [{ fieldId: "f-stage", fieldName: "阶段", optionId: "o-pay", label: "兑现", nodes: 1 }] },
      },
      ...overrides,
    });

  /** 照现在这一本书（LINE_BOOK）真会清掉的：n1 那一格「兑现」。 */
  const LINE_DROP = { nodes: 1, fields: [], options: [{ fieldId: "f-stage", fieldName: "阶段", optionId: "o-pay", label: "兑现", nodes: 1 }] };

  /*
    ~~采纳带 dropValues 发（作者点采纳就是确认）~~（EXP-BATCH4 P2 推翻）：提议那一刻冻住的数会过时，作者按「应用」时看到的可能已经不是要清的那几格。
    现在卡上那一句按现在的书现算（问 `fields-impact`），点「应用」不带 `dropValues` 发、后端 409 就照回包的数再问一次。`base.impact` 故意写成
    过时的两个节点：卡上要说的是现算的一个。
  */
  it("换模板会清掉值：卡上照现在的书说清会清掉几处；点「应用」先不带 dropValues 发，409 就照回包问，点「删掉」才带 dropValues 重发，本地那一格跟着清；记录逐格对（droppedValues 记原来的值）", async () => {
    const stale = templateItem({
      base: {
        exists: true,
        title: "主线",
        description: "",
        fields: [STAGE_FIELD],
        impact: { nodes: 2, fields: [], options: [{ fieldId: "f-stage", fieldName: "阶段", optionId: "o-pay", label: "兑现", nodes: 2 }] },
      },
    });
    const wire = openChangeList([stale], fieldDropReplies("/story-lines/l1", LINE_DROP), LINE_BOOK);
    await screen.findByRole("button", { name: "应用" });
    await waitFor(() => expect(rowOf(stale.rationale).textContent).toContain("会清掉 1 个节点上的值：「阶段」的选项「兑现」1 个节点"));
    expect(rowOf(stale.rationale).textContent).not.toContain("2 个节点");
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    const dialog = await screen.findByRole("alertdialog", { name: "删掉有值的字段" });
    expect(dialog).toHaveTextContent("1 个节点上有这一格的值，删掉会一起清掉：「阶段」的选项「兑现」1 个节点。");
    // 问的时候：只发过不带 dropValues 的那一笔（回了 409），本地那一格还在、没有记账。
    expect(bodiesTo(wire, "PATCH", "/story-lines/l1")).toEqual([{ fields: [STAGE_BURY_ONLY] }]);
    expect(nodeIn("n1")?.fieldValues).toEqual({ "f-stage": "o-pay" });
    expect(wire.some((one) => one.url.includes("/change-items/i1/status"))).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "删掉" }));
    await adopted(wire, "i1");
    expect(bodiesTo(wire, "PATCH", "/story-lines/l1")).toEqual([{ fields: [STAGE_BURY_ONLY] }, { fields: [STAGE_BURY_ONLY], dropValues: true }]);
    expect(lineIn("l1")?.fields).toEqual([STAGE_BURY_ONLY]);
    expect(nodeIn("n1")?.fieldValues).toEqual({});
    expect(nodeIn("n3")?.fieldValues).toEqual({ "f-stage": "o-bury" });
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "storyLineSettings",
      lineId: "l1",
      before: { fields: [STAGE_FIELD] },
      after: { fields: [STAGE_BURY_ONLY] },
      droppedValues: { n1: { "f-stage": "o-pay" } },
    });
  });

  it("换模板不清掉任何值：不带 dropValues，只发字段表；droppedValues 是 {}", async () => {
    const extra: FieldDef = { id: "f-note", name: "备注", type: "text", options: [] };
    const wire = await adoptOne(
      templateItem({ payload: { fields: [STAGE_FIELD, extra] }, base: { exists: true, title: "主线", description: "", fields: [STAGE_FIELD] } }),
      LINE_BOOK,
    );
    await adopted(wire, "i1");
    expect(await sentBody(wire, "PATCH", "/story-lines/l1")).toEqual({ fields: [STAGE_FIELD, extra] });
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toMatchObject({ droppedValues: {} });
  });

  it("撤回换模板：先写回原来的模板，再把清掉的那一格写回去，都在 …/revert 之前；本地那一格回来了", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const after: Work = {
      ...LINE_BOOK,
      lines: LINE_BOOK.lines.map((line) => (line.id === "l1" ? { ...line, fields: [STAGE_BURY_ONLY] } : line)),
      nodes: LINE_BOOK.nodes.map((node) => (node.id === "n1" ? { ...node, fieldValues: {} } : node)),
    };
    const application = {
      kind: "storyLineSettings",
      lineId: "l1",
      before: { fields: [STAGE_FIELD] },
      after: { fields: [STAGE_BURY_ONLY] },
      droppedValues: { n1: { "f-stage": "o-pay" } },
    };
    const wire = openChangeList([{ ...templateItem(), status: "adopted", application }], {}, after);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const line = wire.findIndex((one) => one.method === "PATCH" && one.url.endsWith("/story-lines/l1"));
    const cell = wire.findIndex((one) => one.method === "PATCH" && one.url.endsWith("/plan-nodes/n1"));
    expect(line, "模板没有写回").toBeGreaterThan(-1);
    expect(JSON.parse(wire[line].body ?? "{}")).toEqual({ fields: [STAGE_FIELD] });
    expect(cell, "清掉的那一格没有写回").toBeGreaterThan(line);
    expect(JSON.parse(wire[cell].body ?? "{}")).toEqual({ fieldValues: { "f-stage": "o-pay" } });
    expect(cell).toBeLessThan(wire.findIndex(isRevert));
    expect(nodeIn("n1")?.fieldValues).toEqual({ "f-stage": "o-pay" });
  });

  /** n3「青绫私信」阶段 埋 → 兑现。 */
  const valuesItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "plan.node.fields",
      target: { id: "n3" },
      payload: { values: { "f-stage": "o-pay" } },
      base: { exists: true, title: "青绫私信", timePointId: null, values: { "f-stage": "o-bury" } },
      ...overrides,
    });

  // ~~「改节点字段值：走 setNodeFieldValues（PATCH 只带那几格）……记录 before / after 是那几格的值」~~：改节点几格搬到了后端（第 3 批），页面接书。
  it("改节点字段值（名单里的类）：交给后端（POST /change-items/adopt），页面不发 PATCH /plan-nodes；接书之后本地那一格是新值", async () => {
    const after: Work = { ...LINE_BOOK, nodes: LINE_BOOK.nodes.map((node) => (node.id === "n3" ? { ...node, fieldValues: { "f-stage": "o-pay" } } : node)) };
    const wire = await adoptOne(valuesItem(), LINE_BOOK, { remote: { book: after } });
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/plan-nodes"))).toBe(false);
    await waitFor(() => expect(nodeIn("n3")?.fieldValues).toEqual({ "f-stage": "o-pay" }));
  });

  // ~~「撤回改节点字段值：那一格写回原来的值，在 …/revert 之前」~~：搬到了后端（同上一条），页面接书。
  it("撤回改节点字段值（名单里的类）：交给后端（POST …/undo），页面不发 PATCH /plan-nodes、不记账；接书之后那一格回到原来的值", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const after: Work = { ...LINE_BOOK, nodes: LINE_BOOK.nodes.map((node) => (node.id === "n3" ? { ...node, fieldValues: { "f-stage": "o-pay" } } : node)) };
    const application = { kind: "planNodeFields", planNodeId: "n3", before: { values: { "f-stage": "o-bury" } }, after: { values: { "f-stage": "o-pay" } } };
    const wire = openChangeList([{ ...valuesItem(), status: "adopted", application }], { remote: { book: LINE_BOOK } }, after);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await undoneOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/plan-nodes"))).toBe(false);
    await waitFor(() => expect(nodeIn("n3")?.fieldValues).toEqual({ "f-stage": "o-bury" }));
  });

  it("新添计划节点带字段值（名单里的类）：交给后端（POST /change-items/adopt），接书后那个节点带着字段值", async () => {
    const after: Work = {
      ...LINE_BOOK,
      nodes: [
        ...LINE_BOOK.nodes,
        { id: MINTED_NODE, lineId: "l1", parentId: null, position: 1, title: "北衙抄档旧事", body: "", textRefs: [], timePointId: null, fieldValues: { "f-stage": "o-bury" } },
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: null, after_id: "n1" },
        payload: { id: MINTED_NODE, title: "北衙抄档旧事", body: "", values: { "f-stage": "o-bury" } },
        base: { exists: true, siblings: [{ id: "n1", title: "沈砚入巡夜司" }] },
      }),
      LINE_BOOK,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(nodeIn(MINTED_NODE)?.fieldValues).toEqual({ "f-stage": "o-bury" }));
  });

  it("新建关系带字段值（名单里的类）：交给后端（POST /change-items/adopt），接书后那条关系带着字段值", async () => {
    const after: Work = {
      ...LINE_BOOK,
      relations: [
        ...LINE_BOOK.relations,
        { id: MINTED_RELATION, aId: "k1", bId: "k3", type: "师徒", value: "传授", directed: true, aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: { "f-trust": { "": "o-hi" } } },
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "relation.add",
        target: { a_id: "k1", b_id: "k3" },
        payload: { id: MINTED_RELATION, type: "师徒", value: "传授", description: "", directed: true, values: { "f-trust": "o-hi" } },
        base: { exists: true, a_id: "k1", b_id: "k3" },
      }),
      LINE_BOOK,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === MINTED_RELATION)?.fieldValues).toEqual({ "f-trust": { "": "o-hi" } }));
  });

  it("新添故事线带作用描述和节点模板（名单里的类）：交给后端（POST /change-items/adopt），接书后那条线带着模板", async () => {
    const lineId = "01ARZ3NDEKTSV4RRFFQ69G5LNE";
    const after: Work = {
      ...LINE_BOOK,
      lines: [
        LINE_BOOK.lines[0],
        { id: lineId, position: 1, title: "南市火案", color: "#d9822b", description: "火案那一路", fields: [STAGE_FIELD] },
        ...LINE_BOOK.lines.slice(1).map((one, idx) => ({ ...one, position: idx + 2 })),
      ],
    };
    const wire = await adoptOne(
      structuralItem({
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: lineId, title: "南市火案", color: "#d9822b", description: "火案那一路", fields: [STAGE_FIELD] },
        base: { siblings: ["l1", "l2"] },
      }),
      LINE_BOOK,
      { remote: { book: after } },
    );
    await adoptedOnBackend(wire);
    await waitFor(() => expect(lineIn(lineId)).toMatchObject({ title: "南市火案", description: "火案那一路", fields: [STAGE_FIELD] }));
  });
});

describe("采纳 · 同一轮里后一条提议指名道姓的就是前一条建出来的那个 id", () => {
  it("lets the next proposal land on the plan node this one just created", async () => {
    const first = structuralItem({
      id: "i1",
      variantGroup: "g1",
      kind: "plan.node.add",
      target: { line_id: "l1", parent_id: null, after_id: "n1" },
      payload: { id: MINTED_NODE, title: "北衙抄档旧事", body: "从名册第三十七行起头。" },
      base: { exists: true, siblings: [] },
      rationale: "先在主线上补出这一处。",
    });
    const second = structuralItem({
      id: "i2",
      variantGroup: "g2",
      kind: "plan.node.move",
      target: { id: MINTED_NODE },
      payload: { after_id: "n6" },
      base: { exists: true, id: MINTED_NODE, parent_id: null, after_id: "n1" },
      rationale: "再把刚补出来的那一处挪到这一层的末尾。",
    });
    const afterAdd: Work = {
      ...work,
      nodes: [
        ...work.nodes.map((one) => (one.lineId === "l1" && one.parentId === null && one.position >= 1 ? { ...one, position: one.position + 1 } : one)),
        { id: MINTED_NODE, lineId: "l1", parentId: null, position: 1, title: "北衙抄档旧事", body: "从名册第三十七行起头。", textRefs: [], timePointId: null, fieldValues: {} },
      ],
    };
    const wire = openChangeList([first, second], { remote: { book: afterAdd } });

    await screen.findByText(first.rationale);
    const later = rowOf(second.rationale);
    expect(within(later).getByText("失败")).toBeInTheDocument();
    expect(within(later).queryByRole("button", { name: "应用" })).toBeNull();

    fireEvent.click(within(rowOf(first.rationale)).getByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire, first.id);

    const next = await waitFor(() =>
      within(rowOf(second.rationale)).getByRole("button", { name: "应用" }),
    );
    fireEvent.click(next);

    expect(await sentBody(wire, "POST", `/plan-nodes/${MINTED_NODE}/move`)).toEqual({ lineId: "l1", parentId: null, afterId: "n6" });
  });

  it("lets the next proposal land on the relation this one just created", async () => {
    const first = structuralItem({
      id: "i1",
      variantGroup: "g1",
      kind: "relation.add",
      target: { a_id: "k1", b_id: "k3" },
      payload: {
        id: MINTED_RELATION,
        type: "凭证",
        description: "青绫纸是沈砚手里唯一拿得出的东西。",
        directed: true,
      },
      base: { exists: true, a_id: "k1", b_id: "k3" },
      rationale: "先把这两张卡之间那条关系立起来。",
    });
    const second = structuralItem({
      id: "i2",
      variantGroup: "g2",
      kind: "card.existence",
      target: { kind: "relation", id: MINTED_RELATION },
      payload: { exists_from: "t3" },
      base: {
        exists: true,
        kind: "relation",
        id: MINTED_RELATION,
        exists_from: null,
        exists_until: null,
      },
      rationale: "再把刚立起来的那条关系收到那一刻之后。",
    });
    const afterAdd: Work = {
      ...work,
      relations: [
        ...work.relations,
        { id: MINTED_RELATION, aId: "k1", bId: "k3", type: "", value: "凭证", directed: true, aliases: [], description: "青绫纸是沈砚手里唯一拿得出的东西。", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} },
      ],
    };
    // 第二条（改在场区间）也在名单里（第 3 批）：后端写完那一份的书里，那条关系从「青绫抵司」（t3）起。
    const afterExistence: Work = {
      ...afterAdd,
      relations: afterAdd.relations.map((one) => (one.id === MINTED_RELATION ? { ...one, existsFrom: "t3" } : one)),
    };
    const wire = openChangeList([first, second], {
      remote: { onAdopt: (itemId) => ({ book: itemId === "i2" ? afterExistence : afterAdd }) },
    });

    await screen.findByText(first.rationale);
    const later = rowOf(second.rationale);
    expect(within(later).getByText("失败")).toBeInTheDocument();
    expect(within(later).queryByRole("button", { name: "应用" })).toBeNull();

    fireEvent.click(within(rowOf(first.rationale)).getByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire, first.id);

    const next = await waitFor(() =>
      within(rowOf(second.rationale)).getByRole("button", { name: "应用" }),
    );
    fireEvent.click(next);

    /*
      ~~第二条落到 `PATCH /cards/relation/{id}/existence`~~：改在场区间搬到了后端（第 3 批）。第二条照样认得出刚建出来的那条关系（判成能应用、有「应用」），
      点下去先问那道门（`existence-impact`），再交给后端——那一笔里点名的就是它；页面一笔 PATCH …/existence 都不发。
    */
    const adopts = () => wire.filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"));
    await waitFor(() => expect(adopts()).toHaveLength(2));
    expect(JSON.parse(String(adopts()[1].body))).toMatchObject({ itemIds: ["i2"] });
    expect(wire.some((one) => one.method === "GET" && one.url.includes(`/cards/relation/${MINTED_RELATION}/existence-impact`))).toBe(true);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/existence"))).toBe(false);
    await waitFor(() => expect(session().planWork.relations.find((one) => one.id === MINTED_RELATION)?.existsFrom).toBe("t3"));
  });
});

describe("采纳 · 稿子那一族：拆章", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 「雨夜」从「火起。」那一段拆开（`structureSplit.testkit.ts`）。base / preview 照后端给，从 `book` 上现算。 */
  const splitItem = (book: Work, overrides: Partial<ChangeItemView> = {}): ChangeItemView => {
    const before = chapterStructureOf(book, "sA");
    return structuralItem({
      kind: "chapter.split",
      target: { chapterId: "sA" },
      payload: {
        chapterId: "sA",
        newChapterId: "sN",
        offset: 11,
        newTitle: "火起",
        preview: { before, after: plannedChapterSplit(before, 11, "sN", "火起") },
      },
      base: before,
      ...overrides,
    });
  };
  const responseOf = (book: Work) => {
    const before = chapterStructureOf(book, "sA");
    return { revision: 2, before, after: plannedChapterSplit(before, 11, "sN", "火起") };
  };

  it("拆章 · 采纳：走 POST /chapters/{id}/split，请求体逐字段对；采纳记录抄回包，卡上有「撤回」", async () => {
    // 5174 上：卡上「章节拆分：第N章 雨夜」，点「应用」，侧栏「拆章卷」多出「火起」排在「雨夜」后面，卡上「已采纳」旁边有「撤回」。
    const book = splitBook();
    const response = responseOf(book);
    const wire = openChangeList([splitItem(book)], { split: response }, book, "雨夜");
    expect(await screen.findByText(/^第\d+章 雨夜$/, { selector: "[data-card-title]" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adopted(wire, "i1");

    expect(await sentBody(wire, "POST", "/chapters/sA/split")).toEqual({ newChapterId: "sN", offset: 11, newTitle: "火起" });
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    // 合同第 5 类 ④：意图四格抄 payload，`before` / `after` 原样是回包那两份。
    expect(status["application"]).toEqual({
      kind: "chapterSplit",
      chapterId: "sA",
      newChapterId: "sN",
      offset: 11,
      newTitle: "火起",
      before: response.before,
      after: response.after,
    });
    expect(
      session()
        .planWork.chapters.filter((one) => one.volumeId === "vs")
        .map((one) => one.id),
    ).toEqual(["sA", "sN", "sB", "sC"]);
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  it("拆章 · 采纳：往返期间正文只读、抬头说「正在拆这一章…」，回话之后恢复", async () => {
    // 5174 上：点「应用」之后服务端回话之前，「雨夜」的正文点不进光标，抬头一行「正在拆这一章…」；回话之后那一行消失。
    const book = splitBook();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wire = openChangeList([splitItem(book)], { split: responseOf(book), gate }, book, "雨夜");
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/split"))).toBe(true));
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    expect(await screen.findByText("正在拆这一章…")).toBeInTheDocument();
    expect(editor.getAttribute("contenteditable")).toBe("false");
    // 事件照样派到编辑器上（比如输入法残留的一下），会话那一层不收。
    editor.textContent = `${SA_TEXT}往返期间`;
    fireEvent.input(editor);
    expect(session().drafts["sA"]).toBeUndefined();

    await act(async () => {
      release();
      await gate;
    });
    await adopted(wire, "i1");
    await waitFor(() => expect(screen.queryByText("正在拆这一章…")).toBeNull());
    expect(screen.getByRole("textbox", { name: "章节正文" }).getAttribute("contenteditable")).toBe("true");
  });

  /*
    fe-frozen ①（fe-writeq 报告第 9 条，那时只读了代码）。同一轮里一张拆「雨夜」的卡、一张改「雨夜」正文的卡——两张卡是两个
    面板，前一张在等回包时后一张的「应用」照样按得下。拆章那一笔在路上，「雨夜」冻着，`setDraftText` 一个字不收就回来了；
    ~~`applyToWork` 照回 `true`，`settleWork` 等的是链上那一笔拆章，它落地就兑现 `true`~~——正文一个字没写，记成已采纳
    （修之前实跑：PATCH …/t1/status 发了 `adopted`，还带一份「到了 → 是半夜到的」的采纳记录；一条 PUT 正文都没有）。
  */
  it("拆章在路上时采纳这一章的正文改动：一个字不写、不记已采纳，卡上说为什么、「应用」回来；存好之后再点照判定层走", async () => {
    const book = splitBook();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const text: ChangeItemView = {
      id: "t1",
      versionRootId: "t1",
      versionNumber: 1,
      setId: "s1",
      position: 1,
      kind: "text.replace",
      target: { chapter_id: "sA", anchor: "信到了。" },
      payload: { text: "信是半夜到的。" },
      rationale: "信要晚一点到",
      base: { exists: true, chapter_id: "sA", text: SA_TEXT },
      variantGroup: "g-t1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    };
    const wire = openChangeList([splitItem(book), text], { split: responseOf(book), gate }, book, "雨夜");
    await screen.findByText(text.rationale);
    fireEvent.click(await within(rowOf("第三章末尾这一处该动一下。")).findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/split"))).toBe(true));
    expect(session().frozenChapters["sA"]).toBeDefined();

    // 拆章还压着：点正文那一张的「应用」。
    fireEvent.click(within(rowOf(text.rationale)).getByRole("button", { name: "应用" }));
    expect(
      await within(rowOf(text.rationale)).findByText("这一章正在拆分，等它存好再应用。"),
    ).toBeInTheDocument();

    await act(async () => {
      release();
      await gate;
    });
    await adopted(wire, "i1");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    // 正文一个字没写、这一条没记已采纳。正文搬到了后端（第 4 批，单子 order-adopt-b4）：~~不发 PATCH / PUT~~——冻着的章一趟 `POST /change-items/adopt` 都不发
    // （`session.adoptRemote` 先问冻结表），后端那一本也没动。
    expect(adoptPosts(wire).some((ids) => ids.includes("t1"))).toBe(false);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/t1"))).toBe(false);
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/chapters/sA/text"))).toBe(false);
    expect(textOnScreen("sA")).toBe("雨夜。\n\n信到了。\n\n");
    expect(backendText("sA")).toBe("雨夜。\n\n信到了。\n\n");
    const row = rowOf(text.rationale);
    expect(within(row).queryByText("已采纳")).toBeNull();

    // 存好之后「应用」回来、按得下，再点交给后端：「信到了。」还在拆完的前半截里，后端照拆完的那一章写进去、记已采纳，页面接回来。
    const again = await within(row).findByRole("button", { name: "应用" });
    expect((again as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(again);
    await adoptedOnTextBackend(wire, "t1");
    expect(backendText("sA")).toBe("雨夜。\n\n信是半夜到的。\n\n");
    await waitFor(() => expect(textOnScreen("sA")).toBe("雨夜。\n\n信是半夜到的。\n\n"));
    // 拆出来的后半截还在、没被整章盖回去。
    expect(session().planWork.chapters.find((one) => one.id === "sN")?.text).toBe("火起。");
    // 每次现找那一行（清单重读、卡重挂，绑死的旧 `<li>` 等不到）。
    await waitFor(() => expect(within(rowOf(text.rationale)).getByText("已采纳")).toBeInTheDocument());
  });

  /*
    fe-frozen ③ 冻结那几行（清点表：`insertBeat` / `setBeatRange` / `deleteBeat` / `reorderBeats` / `setOutlineText`，同上面
    `setDraftText` 那一条）。拆「雨夜」那一笔压着，同一轮另一张卡动的是「雨夜」上的节拍 / 章纲：会话那一层一个字不收，采纳当场
    停下、卡上说为什么、不记已采纳；拆章落地之后那一条也没被它「顺带」记成已采纳。
  */
  const SPLIT_WHY = "第三章末尾这一处该动一下。";
  const onSA = (kind: string, fields: Partial<ChangeItemView>): ChangeItemView =>
    structuralItem({ id: "f1", kind, rationale: "冻着的时候点", variantGroup: "g-f1", position: 1, ...fields });
  const frozenRows: { name: string; item: ChangeItemView }[] = [
    {
      name: "新添节拍（insertBeat）",
      item: onSA("beat.add", {
        target: { chapterId: "sA", afterId: "bA1" },
        payload: {
          beatId: "bN",
          chapterId: "sA",
          afterId: "bA1",
          title: "雷",
          rangeStart: null,
          rangeEnd: null,
          color: "#64748b",
          tailFollowing: false,
        },
        base: {},
      }),
    },
    {
      name: "改节拍范围（setBeatRange）",
      item: onSA("beat.range", {
        target: { beatId: "bA2" },
        payload: { beatId: "bA2", rangeStart: 5, rangeEnd: 8 },
        base: { chapterId: "sA", rangeStart: 5, rangeEnd: 9 },
      }),
    },
    {
      name: "删节拍（deleteBeat）",
      item: onSA("beat.remove", {
        target: { beatId: "bA2" },
        payload: { beatId: "bA2" },
        base: { chapterId: "sA", title: "信" },
      }),
    },
    {
      name: "挪节拍（reorderBeats）",
      item: onSA("beat.move", {
        target: { beatId: "bA1" },
        payload: { beatId: "bA1", chapterId: "sA", afterId: "bA2" },
        base: { chapterId: "sA", siblings: ["bA1", "bA2", "bA3"] },
      }),
    },
    {
      name: "章纲修改（setOutlineText）",
      item: onSA("chapter.outline", {
        target: { chapter_id: "sA" },
        payload: { outline: "雨夜里信到了。" },
        base: { exists: true, chapter_id: "sA", outline: "" },
      }),
    },
  ];

  it.each(frozenRows)("拆章在路上时采纳「雨夜」的$name：卡上说「等它存好再应用」，不记已采纳", async ({ item }) => {
    const book = splitBook();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wire = openChangeList([splitItem(book), item], { split: responseOf(book), gate }, book, "雨夜");
    await screen.findByText(item.rationale);
    fireEvent.click(await within(rowOf(SPLIT_WHY)).findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/split"))).toBe(true));

    fireEvent.click(await within(rowOf(item.rationale)).findByRole("button", { name: "应用" }));
    expect(
      await within(rowOf(item.rationale)).findByText("这一章正在拆分，等它存好再应用。"),
    ).toBeInTheDocument();

    await act(async () => {
      release();
      await gate;
    });
    await adopted(wire, "i1");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/f1"))).toBe(false);
    expect(within(rowOf(item.rationale)).queryByText("已采纳")).toBeNull();
  });

  it("撤回那一侧同理：拆章在路上时撤回「雨夜」上一条已采纳的改节拍范围，卡上说「等它存好再撤回」，不发 …/revert", async () => {
    // 采纳之后的书：「信」已经是 [5,8]。拆章的卡照这本书现算（范围不影响从「火起。」拆开）。
    const base = splitBook();
    const book: Work = {
      ...base,
      chapters: base.chapters.map((one) =>
        one.id === "sA"
          ? { ...one, beats: one.beats.map((beat) => (beat.id === "bA2" ? { ...beat, range: { start: 5, end: 8 } } : beat)) }
          : one,
      ),
    };
    const adoptedRange = onSA("beat.range", {
      target: { beatId: "bA2" },
      payload: { beatId: "bA2", rangeStart: 5, rangeEnd: 8 },
      base: { chapterId: "sA", rangeStart: 5, rangeEnd: 9 },
      status: "adopted",
      application: {
        kind: "beatRange",
        beatId: "bA2",
        before: { rangeStart: 5, rangeEnd: 9 },
        after: { rangeStart: 5, rangeEnd: 8 },
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wire = openChangeList([splitItem(book), adoptedRange], { split: responseOf(book), gate }, book, "雨夜");
    await screen.findByText(adoptedRange.rationale);
    fireEvent.click(await within(rowOf(SPLIT_WHY)).findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/split"))).toBe(true));

    fireEvent.click(await within(rowOf(adoptedRange.rationale)).findByRole("button", { name: "撤回" }));
    expect(
      await within(rowOf(adoptedRange.rationale)).findByText("这一章正在拆分，等它存好再撤回。"),
    ).toBeInTheDocument();
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/bA2"))).toBe(false);

    await act(async () => {
      release();
      await gate;
    });
    await adopted(wire, "i1");
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(wire.some((one) => one.url.endsWith("/change-items/f1/revert"))).toBe(false);
    // 仍是「已采纳」，「撤回」还在：等它存好再点。
    expect(within(rowOf(adoptedRange.rationale)).getByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  /*
    fe-frozen2 A1（CONTROL 核 fe-frozen 时那一刀：删掉「会话那一层一笔没写」那一支的 `finish`，四个文件 0 红）。「一起采纳」
    走到一步落在冻着的章上：那一支不叫 `finish`，链在等 `landed` 永远等不到——卡死。

    ~~造法：同一处三步（「信到了。」→「信来了。」→「信送来。」→「信寄来。」，等长替换，拆点偏移不变）；另一张拆「雨夜」的卡，底稿是
    **第 1 步写完之后**的正文——一开始它判成原文已变、没有「应用」，第 1 步写进去它才站得住。压住第 1 步记账那一趟，这时点
    拆章（回包也压着，「雨夜」冻上），再放行第 1 步：链往下走到第 2 步，正好撞上冻着的章。~~
    正文搬到了后端（第 4 批，单子 order-adopt-b4）：上面那个造法走不到了——一起采纳这一趟从第 1 步起就把「雨夜」冻着（`openRemoteRun` 冻住碰到的章，
    `closeRemoteRun` 才放开），书在整趟走完以后才接，第 1 步写进去之前拆章那张一直是原文已变、按不下；这一趟里点拆章也被这一趟的冻结挡住。冻着的章此刻只能
    撞在第 1 步：拆章先在路上，再点一起采纳——链当场停下说为什么（不挂住），一趟 `POST /change-items/adopt` 都不发；拆分存好之后再点，三步照拆完的那一章
    一条一条交给后端。
  */
  it("一起采纳的第 1 步落在正在拆分的那一章上：链停下说为什么，第 2–3 步没写；拆分存好之后接着点", async () => {
    const base = splitBook();
    const T0 = SA_TEXT;
    const T1 = SA_TEXT.replace("信到了。", "信来了。");
    const T2 = T1.replace("来了", "送来");
    const step = (id: string, position: number, anchor: string, text: string, baseText: string, why: string): ChangeItemView => ({
      id,
      versionRootId: id,
      versionNumber: 1,
      setId: "s1",
      position,
      kind: "text.replace",
      target: { chapter_id: "sA", anchor },
      payload: { text },
      rationale: why,
      base: { exists: true, chapter_id: "sA", text: baseText },
      variantGroup: `g-${id}`,
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    });
    const k1 = step("k1", 1, "信到了。", "信来了。", T0, "信先到");
    const k2 = step("k2", 2, "来了", "送来", T1, "信是人送来的");
    const k3 = step("k3", 3, "送来", "寄来", T2, "信是寄来的");
    const splitCard = splitItem(base);
    let releaseSplit: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseSplit = resolve;
    });
    const thread = {
      rounds: [
        {
          id: "stored-round-0",
          userMessage: "第 1 轮：这一章再动几处",
          assistantText: "提好了。",
          toolCalls: [splitCard, k1, k2, k3].map((item) => ({
            name: "propose_text_change",
            args: {},
            result: { message: "已记入清单", item },
          })),
        },
      ],
    };
    const wire = openChangeList([splitCard, k1, k2, k3], { split: responseOf(base), gate, thread }, base, "雨夜");
    const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
    const card = (itemId: string) =>
      sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);

    await waitFor(() => expect(sidebar().querySelector("[data-proposal-same-spot]")).not.toBeNull());
    fireEvent.click(
      within(sidebar().querySelector<HTMLElement>("[data-proposal-same-spot]") as HTMLElement).getByRole("button", {
        name: "展开这 3 条",
      }),
    );
    await waitFor(() => expect(card("k3")).not.toBeNull());

    // 拆章先在路上（回包压着，「雨夜」冻上），再点一起采纳。
    fireEvent.click(await within(rowOf(SPLIT_WHY)).findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/split"))).toBe(true));
    expect(session().frozenChapters["sA"]).toBeDefined();
    fireEvent.click(within(card("k3") as HTMLElement).getByRole("button", { name: TOGETHER }));
    expect(
      await within(card("k3") as HTMLElement).findByText(
        "一起采纳停在第 1 步：这一章正在拆分，等它存好再应用。第 2–3 步没有写。",
        {},
      ),
    ).toBeInTheDocument();
    expect(adoptPosts(wire)).toEqual([]);
    expect(backendText("sA")).toBe(T0);
    expect(session().changePreview).toBeNull();

    // 拆分存好：再点一起采纳，三步照拆完的那一章（「雨夜。\n\n信到了。\n\n」）一条一条交给后端，接书之后是第 3 步写完的样子，拆出去的那一章没被盖回来。
    await act(async () => {
      releaseSplit();
      await gate;
    });
    await adopted(wire, "i1");
    await waitFor(() => expect(session().frozenChapters["sA"]).toBeUndefined());
    expect(backendText("sN")).toBe("火起。");
    fireEvent.click(await within(card("k3") as HTMLElement).findByRole("button", { name: TOGETHER }));
    await adoptedOnTextBackend(wire, "k3");
    expect(adoptPosts(wire)).toEqual([["k1"], ["k2"], ["k3"]]);
    expect(backendText("sA")).toBe("雨夜。\n\n信寄来。\n\n");
    await waitFor(() => expect(textOnScreen("sA")).toBe("雨夜。\n\n信寄来。\n\n"));
    expect(session().planWork.chapters.find((one) => one.id === "sN")?.text).toBe("火起。");
  });

  it("拆章 · 原文已变的卡上没有采纳按钮", async () => {
    // 5174 上：AI 提议之后作者在「雨夜」里补过一个字，卡上「原文已变」，只有「使用新版重做」和「放弃」。
    const book = splitBook();
    const item = splitItem(book);
    const edited: Work = {
      ...book,
      chapters: book.chapters.map((one) => (one.id === "sA" ? { ...one, text: `${SA_TEXT}补` } : one)),
    };
    openChangeList([item], {}, edited, "雨夜");
    expect(await screen.findByText("原文已变")).toBeInTheDocument();
    const row = rowOf(item.rationale);
    expect(within(row).queryByRole("button", { name: "应用" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "覆盖应用" })).toBeNull();
    expect(within(row).getByRole("button", { name: "使用新版重做" })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "放弃" })).toBeInTheDocument();
  });

  it("拆章 · 被拆的章排在第 12 章时，收着的卡里也看得到它", async () => {
    // 5174 上：「拆章卷」二十章，拆第 12 章「雨夜」。收着的卡上两栏都露出「雨夜」，「改完之后」那一栏还有「火起」，
    // 窗上一行「前面还有 N 章」、窗下一行「后面还有 N 章」；点「展开全文」看全部二十一章。
    const base = splitBook();
    const filler = (index: number) => ({
      id: `f${index}`,
      volumeId: "vs",
      position: 0,
      title: `过场${index}`,
      wordCount: 0,
      version: 0,
      timePointId: null,
      outline: "",
      beats: [],
      text: "",
    });
    const vs = base.chapters.filter((one) => one.volumeId === "vs");
    const ordered = [
      ...Array.from({ length: 11 }, (_, index) => filler(index + 1)),
      ...vs,
      ...Array.from({ length: 6 }, (_, index) => filler(index + 12)),
    ].map((one, position) => ({ ...one, position }));
    const book: Work = { ...base, chapters: [...base.chapters.filter((one) => one.volumeId !== "vs"), ...ordered] };
    expect(ordered.findIndex((one) => one.id === "sA")).toBe(11);
    const item = splitItem(book);
    openChangeList([item], {}, book, "雨夜");
    await screen.findByText(/^第\d+章 雨夜$/, { selector: "[data-card-title]" });
    const row = rowOf(item.rationale);
    // 完整的前后结构在卡的「展开」里（作者 2026-09-23：收着只两行）。
    fireEvent.click(within(row).getByRole("button", { name: "展开" }));
    const now = within(row).getByRole("region", { name: "现在" });
    const next = within(row).getByRole("region", { name: "改完之后" });
    expect(within(now).getByText("雨夜")).toBeInTheDocument();
    expect(within(next).getByText("雨夜")).toBeInTheDocument();
    expect(within(next).getByText("火起")).toBeInTheDocument();
    expect(within(next).getAllByRole("listitem")).toHaveLength(8);
    expect(within(next).queryByText("过场1")).toBeNull();
    expect(within(next).getByText(/前面还有 \d+ 章/)).toBeInTheDocument();
    expect(within(next).getByText(/后面还有 \d+ 章/)).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "展开全文" }));
    expect(within(row).getByRole("region", { name: "改完之后" }).querySelectorAll("li")).toHaveLength(21);
  });

  it("拆章 · 撤回：面板走 POST …/restore-structure 再记账，「火起」没了", async () => {
    // 5174 上：已采纳的「拆章」点「撤回」，侧栏「拆章卷」回到 雨夜 / 两段 / 空章。
    const base = splitBook();
    const { before, after } = responseOf(base);
    const book: Work = {
      ...base,
      chapters: landChapters(base.chapters, before, after),
      nodes: landTextRefs(base.nodes, after),
    };
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList(
      [
        splitItem(base, {
          status: "adopted",
          application: { kind: "chapterSplit", chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", before, after },
        }),
      ],
      { restoredStructure: before },
      book,
      "雨夜",
    );
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const restoredAt = wire.findIndex((one) => one.method === "POST" && one.url.endsWith("/change-items/i1/restore-structure"));
    expect(restoredAt, "复原结构接口没有调").toBeGreaterThan(-1);
    expect(restoredAt).toBeLessThan(wire.findIndex(isRevert));
    expect(
      session()
        .planWork.chapters.filter((one) => one.volumeId === "vs")
        .map((one) => one.id),
    ).toEqual(["sA", "sB", "sC"]);
  });
});

describe("采纳 · 稿子那一族：合并章 / 合并节拍", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const book = splitBook();
  const chapterBefore = chapterStructureNow(manuscriptOf(book), ["sA", "sB"]) as ChapterStructure;
  const chapterAfter = plannedChapterMerge(chapterBefore, ["sA", "sB"], "sA");
  const beatBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2", "bA3"]) as BeatStructure;
  const beatAfter = plannedBeatMerge(beatBefore, ["bA2", "bA3"], "bA2");
  const chapterApplication = {
    kind: "chapterMerge",
    chapterIds: ["sA", "sB"],
    keepChapterId: "sA",
    before: chapterBefore,
    after: chapterAfter,
  };
  const beatApplication = { kind: "beatMerge", beatIds: ["bA2", "bA3"], keepBeatId: "bA2", before: beatBefore, after: beatAfter };

  const chapterItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "chapter.merge",
      target: { chapterIds: ["sA", "sB"] },
      payload: { chapterIds: ["sA", "sB"], keepChapterId: "sA", preview: { before: chapterBefore, after: chapterAfter } },
      base: chapterBefore,
      ...overrides,
    });
  const beatItem = (overrides: Partial<ChangeItemView> = {}): ChangeItemView =>
    structuralItem({
      kind: "beat.merge",
      target: { beatIds: ["bA2", "bA3"] },
      payload: { beatIds: ["bA2", "bA3"], keepBeatId: "bA2", preview: { before: beatBefore, after: beatAfter } },
      base: beatBefore,
      ...overrides,
    });

  /** 合章采纳之后的书。 */
  const chapterMerged: Work = {
    ...book,
    chapters: landChapters(book.chapters, chapterBefore, chapterAfter),
    nodes: landTextRefs(book.nodes, chapterAfter),
  };
  /** 合节拍采纳之后的书。 */
  const beatMerged: Work = {
    ...book,
    chapters: book.chapters.map((one) => (one.id !== "sA" ? one : { ...one, beats: beatAfter.beats.map(beatOfRow) })),
    nodes: landTextRefs(book.nodes, beatAfter),
  };

  it("合并章 · 一张卡摆完整前后结构，采纳走 POST /chapters/merge、记录抄回包；已采纳旁边「撤回会把这几章拆回原样」", async () => {
    /*
     * 5174 上：卡上「章节合并：第N章 雨夜、第M章 两段」。「现在」那一栏：雨夜 / 两段（行尾一行小字「并进雨夜」）/ 空章；「改完之后」那一栏：
     * 雨夜 / 空章，没有两段。点「应用」，侧栏「拆章卷」剩 雨夜 / 空章，卡上「已采纳」旁边是「撤回」和一句「撤回会把这几章
     * 拆回原样」。
     */
    const response = { revision: 2, before: chapterBefore, after: chapterAfter };
    const wire = openChangeList([chapterItem()], { merge: response }, book, "雨夜");
    expect(await screen.findByText(/^第\d+章 雨夜、第\d+章 两段$/, { selector: "[data-card-title]" })).toBeInTheDocument();
    const row = rowOf(chapterItem().rationale);
    // 完整的前后结构在卡的「展开」里（作者 2026-09-23：收着只两行）。
    fireEvent.click(within(row).getByRole("button", { name: "展开" }));
    const now = within(row).getByRole("region", { name: "现在" });
    const next = within(row).getByRole("region", { name: "改完之后" });
    expect(within(now).getByText("两段").closest("li")).toHaveTextContent("并进雨夜");
    expect(within(now).getByText("雨夜").closest("li")).not.toHaveTextContent("并进");
    expect(within(next).queryByText("两段")).toBeNull();
    expect(within(next).queryByText(/并进/)).toBeNull();
    expect(within(next).getAllByRole("listitem").map((one) => one.querySelector("span")?.textContent)).toEqual(["雨夜", "空章"]);

    fireEvent.click(within(row).getByRole("button", { name: "应用" }));
    await adopted(wire, "i1");
    expect(await sentBody(wire, "POST", "/chapters/merge")).toEqual({ chapterIds: ["sA", "sB"], keepChapterId: "sA" });
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual(chapterApplication);
    expect(
      session()
        .planWork.chapters.filter((one) => one.volumeId === "vs")
        .map((one) => one.id),
    ).toEqual(["sA", "sC"]);
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
    expect(screen.getByText("撤回会把这几章拆回原样")).toBeInTheDocument();
  });

  it("合并章 / 合并节拍 · 「撤回会把……拆回原样」只在有撤回按钮时出现", async () => {
    // 5174 上：采纳之后在「雨夜」下面加了个节拍 → 卡上「已经修改，无法撤回」，没有按钮，也**没有**那一句（说一件做不了的事）；
    // 合并节拍那一张没动过 → 「撤回」旁边「撤回会把这几个节拍拆回原样」。
    const withBeat: Work = {
      ...chapterMerged,
      chapters: chapterMerged.chapters.map((one) =>
        one.id !== "sA"
          ? one
          : { ...one, beats: [...one.beats, { id: "bNew", position: 4, title: "新加的", range: null, color: "#64748b", tailFollowing: false }] },
      ),
    };
    openChangeList(
      [
        chapterItem({ id: "i1", status: "adopted", application: chapterApplication, rationale: "合章那一条。" }),
        beatItem({ id: "i2", status: "adopted", application: beatApplication, rationale: "合节拍那一条。" }),
      ],
      {},
      withBeat,
      "雨夜",
    );
    const chapterRow = await waitFor(() => rowOf("合章那一条。"));
    await waitFor(() => expect(within(chapterRow).getByText("已经修改，无法撤回")).toBeInTheDocument());
    expect(within(chapterRow).queryByRole("button", { name: "撤回" })).toBeNull();
    expect(within(chapterRow).queryByText(/撤回会把/)).toBeNull();
    // 合节拍那一条对的是另一本书（雨夜的节拍没合过），在这本书上同样撤不回，同样没有那一句。
    const beatRow = rowOf("合节拍那一条。");
    expect(within(beatRow).queryByText(/撤回会把/)).toBeNull();
  });

  it("节拍合并 · 没动过：「撤回」旁边「撤回会把这几个节拍拆回原样」；面板撤回走 restore-structure，「火」回来", async () => {
    // 5174 上：已采纳的「节拍合并：信、火」点「撤回」，节拍栏回到 雨 / 信 / 火。
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList(
      [beatItem({ status: "adopted", application: beatApplication })],
      { restoredStructure: beatBefore },
      beatMerged,
      "雨夜",
    );
    const button = await screen.findByRole("button", { name: "撤回" });
    expect(screen.getByText("撤回会把这几个节拍拆回原样")).toBeInTheDocument();
    expect(screen.queryByText("撤回会把这几章拆回原样")).toBeNull();
    fireEvent.click(button);
    const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const restoredAt = wire.findIndex((one) => one.method === "POST" && one.url.endsWith("/change-items/i1/restore-structure"));
    expect(restoredAt, "复原结构接口没有调").toBeGreaterThan(-1);
    expect(restoredAt).toBeLessThan(wire.findIndex(isRevert));
    expect(session().planWork.chapters.find((one) => one.id === "sA")?.beats.map((one) => one.id)).toEqual(["bA1", "bA2", "bA3"]);
  });

  it("合并章 · 撤回：面板走 POST …/restore-structure 再记账，「两段」插回来", async () => {
    // 5174 上：已采纳的「合并章」点「撤回」，侧栏「拆章卷」回到 雨夜 / 两段 / 空章。
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList(
      [chapterItem({ status: "adopted", application: chapterApplication })],
      { restoredStructure: chapterBefore },
      chapterMerged,
      "雨夜",
    );
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    expect(
      session()
        .planWork.chapters.filter((one) => one.volumeId === "vs")
        .map((one) => [one.id, one.version]),
    ).toEqual([
      ["sA", 3],
      ["sB", 0],
      ["sC", 3],
    ]);
  });
});

/**
 * **写入回包早于下一帧渲染**（fe-writeq，CONTROL 2026-09-24 批的产品竞态）。
 *
 * 从前面板靠看保存状态的两帧推断「写完了」：先见到「保存中」、再见到「已保存」才收口。写那一趟要是在 React 下一次渲染
 * 之前就回来了（本机后端、机器一忙，两件事谁先谁后浏览器不保证），两次状态并成一次渲染，面板只看得到「已保存」、永远
 * 等不到「保存中」——采纳不记 `adopted`、撤回不记账，卡一直 busy，后面的「应用」点下去一声不响。
 *
 * 这一组让写那几趟**同轮就回**（`replies: "same-turn"`），把那个先后钉死在会出事的一侧。面板现在等的是写入链自己交回来的
 * 落定（`settleWork` → `writeQueue.settle`），这一组要绿；换回看中间帧，这一组整组红。「一起采纳」那条链在
 * `variants/adopt-together.test.tsx` 里同一个口子。
 */
describe("写入回包早于下一帧渲染：采纳、撤回照样收口", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    这一组守的是**前端老路**那一套收口（写落定 → 记账 / 回滚）在回包同轮就回时照样走得完。~~改章名（`c3` 改名「夜巡」）、撤回改卡片描述（删那一刻那一版）~~：
    这两类搬到了后端（采纳搬到后端第 3 批，单子 order-adopt-b3），不再经这一套；换成还在老路上的挪章（第 5 批）：同一卷里把 `c3`「青绫纸」挪到 `c4`「南市」
    后面。回滚型的写：失败时那一卷退回原来的先后。
  */
  const V1 = ["c1", "c2", "c3", "c4", "c5", "c6"];
  const V1_MOVED = ["c1", "c2", "c4", "c3", "c5", "c6"];
  const moveItem = (): ChangeItemView =>
    structuralItem({
      kind: "chapter.move",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3", volumeId: "v1", afterId: "c4" },
      base: { volumeId: "v1", siblings: V1 },
    });
  const MOVE_APP = { kind: "chapterMove", chapterId: "c3", before: { volumeId: "v1", siblings: V1 }, after: { volumeId: "v1", siblings: V1_MOVED } };
  /** 采纳过的那一条挪章：书里已经是挪过的样子（`c3` 排在 `c4` 后面）。撤回就是挪回去。 */
  const movedBook = (): Work => {
    const at = (id: string) => work.chapters.find((one) => one.id === id)?.position ?? 0;
    const [three, four] = [at("c3"), at("c4")];
    return { ...work, chapters: work.chapters.map((one) => (one.id === "c3" ? { ...one, position: four } : one.id === "c4" ? { ...one, position: three } : one)) };
  };
  const adoptedMove = (): ChangeItemView => structuralItem({ ...moveItem(), status: "adopted", application: MOVE_APP });
  const isMoveWrite = (method: string, url: string) => method === "PUT" && url.endsWith("/chapters/c3/location");
  const v1Order = () =>
    session()
      .planWork.chapters.filter((one) => one.volumeId === "v1")
      .sort((a, b) => a.position - b.position)
      .map((one) => one.id);
  const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
  const statusPatched = (wire: Wire[]) =>
    wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/i1"));

  it("采纳一条：写落定之后记 adopted（带采纳记录），卡上换成「撤回」", async () => {
    const wire = openChangeList([moveItem()], { replies: "same-turn" });
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));

    await adopted(wire, "i1");
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status).toEqual({ status: "adopted", application: MOVE_APP });
    expect(await screen.findByRole("button", { name: "撤回" })).toBeEnabled();
  });

  it("采纳挪章：采纳记录的「后」是写完之后那一次渲染里的作品，不是落定那一刻还没渲染的那份", async () => {
    // 采纳记录里真去读「写完之后的作品」的只有挪章 / 挪节拍 / 挪时刻 / 挪计划节点这几类（`applicationOf`）；改章名、改正文
    // 的「后」直接取自这一笔本身，上面那一条咬不到这件事。回包同轮就回，写落定的那一刻 React 还没把挪完的卷二渲染出来——
    // 就地取，卷二那一组就还是挪之前的 [c7, c8]。
    const wire = openChangeList(
      [
        structuralItem({
          kind: "chapter.move",
          target: { chapterId: "c3" },
          payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
          base: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
        }),
      ],
      { replies: "same-turn" },
    );
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));

    await adopted(wire, "i1");
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "chapterMove",
      chapterId: "c3",
      before: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
      after: { volumeId: "v2", siblings: ["c7", "c3", "c8"] },
    });
  });

  it("撤回：写落定之后记账（POST …/revert），重读之后卡上不再是「已采纳」", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList([adoptedMove()], { replies: "same-turn" }, movedBook());
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));

    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const moved = wire.findIndex((one) => isMoveWrite(one.method, one.url));
    expect(moved).toBeGreaterThan(-1);
    expect(moved).toBeLessThan(wire.findIndex(isRevert));
    // 记账之后那一趟重读回来，卡跟着换成待处理那一档：「撤回」那颗按钮没了。
    await waitFor(() => expect(screen.queryByRole("button", { name: "撤回" })).toBeNull());
  });

  it("采纳那一笔写失败：卡上说清没写进去、没记成已采纳，「应用」还能点——不许一直 busy", async () => {
    const wire = openChangeList([moveItem()], {
      replies: "same-turn",
      failWrite: isMoveWrite,
    });
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));

    expect(
      await screen.findByText("这一条没有写进作品、也没有记成已采纳。"),
    ).toBeInTheDocument();
    expect(statusPatched(wire)).toBe(false);
    expect(screen.getByRole("button", { name: "应用" })).toBeEnabled();
    // 屏幕上的先后也退回去（EXP-BATCH2 单 4 · M2）：D-3 的「存不上留在屏幕上、等重试」只给作者亲手打的字，采纳那一路照旧回滚——
    // 留着挪过的先后、过一会儿自动重试存进去，作品里挪了、清单上还是待处理，上面那句话也成了假的。
    await waitFor(() => expect(v1Order()).toEqual(V1));
  });

  it("撤回那一笔写失败：卡上说「撤回没写进去，可以再点一次」，不记账，「撤回」还能点", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const wire = openChangeList([adoptedMove()], { replies: "same-turn", failWrite: isMoveWrite }, movedBook());
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));

    expect(await screen.findByText("撤回没写进去，可以再点一次")).toBeInTheDocument();
    expect(wire.some(isRevert)).toBe(false);
    expect(screen.getByRole("button", { name: "撤回" })).toBeEnabled();
  });
});

/**
 * **提议卡 fe-newkinds 的十类**（章纲 / 卷纲、故事线、卷），真挂载点：从 `VariantA` 进来、跑真的 `SessionProvider`，断的是真的
 * 发出去的那几条 HTTP（接口说明 §2 那张表：采纳写哪条路由、撤回写回哪条）和采纳记录的形状。
 *
 * 样例书（`fixture.ts`）的两根线底下都挂着计划节点、两卷里都有章，删线 / 删卷采纳得了的那一种要一根空线、一卷空卷，所以这一组
 * 另拼一本书：样例书加一根「空线」`l3`、一卷「空卷」`v3`。
 */
describe("提议卡 fe-newkinds · 十类在真挂载点上的采纳与撤回", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const book: Work = {
    ...work,
    lines: [...work.lines, { id: "l3", position: work.lines.length, title: "空线", color: "#5b8def", description: "", fields: [] }],
    volumes: [...work.volumes, { id: "v3", position: work.volumes.length, title: "空卷", outline: "" }],
  };
  const MINTED_LINE = "01ARZ3NDEKTSV4RRFFQ69G5LNE";
  const MINTED_VOLUME = "01ARZ3NDEKTSV4RRFFQ69G5VOL";

  type Row = {
    name: string;
    item: ChangeItemView;
    /** 采纳时写作品的那几条（方法 + 路径 + 请求体），按发出去的先后。 */
    writes: [string, string, Record<string, unknown>][];
    application: Record<string, unknown>;
  };
  const rows: Row[] = [
    {
      name: "章纲修改",
      item: structuralItem({
        kind: "chapter.outline",
        target: { chapter_id: "c3" },
        payload: { outline: "沈砚认出了青绫纸。" },
        base: { exists: true, chapter_id: "c3", outline: "" },
      }),
      writes: [["PUT", "/chapters/c3/outline", { text: "沈砚认出了青绫纸。" }]],
      application: { kind: "chapterOutline", chapterId: "c3", before: "", after: "沈砚认出了青绫纸。" },
    },
    {
      name: "卷纲修改",
      item: structuralItem({
        kind: "volume.outline",
        target: { volume_id: "v2" },
        payload: { outline: "旧档重启那一年。" },
        base: { exists: true, volume_id: "v2", outline: "" },
      }),
      writes: [["PUT", "/volumes/v2/outline", { text: "旧档重启那一年。" }]],
      application: { kind: "volumeOutline", volumeId: "v2", before: "", after: "旧档重启那一年。" },
    },
    {
      name: "故事线新增",
      item: structuralItem({
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: MINTED_LINE, title: "南市火案", color: "#d9822b" },
        base: { siblings: ["l1", "l2", "l3"] },
      }),
      // 排在主线后面 = 第 1 格（后端 `_insert_at` 插入、其后顺延）。作用描述、节点模板（C2 B 步）总带：老提议没有，就是空的。
      writes: [["POST", "/story-lines", { id: MINTED_LINE, position: 1, title: "南市火案", color: "#d9822b", description: "", fields: [] }]],
      application: { kind: "storyLineAdd", lineId: MINTED_LINE, afterId: "l1", title: "南市火案", color: "#d9822b" },
    },
    {
      name: "故事线修改",
      item: structuralItem({
        kind: "story_line.rename",
        target: { id: "l2" },
        payload: { title: "北衙旧档" },
        base: { exists: true, title: "北衙旧案" },
      }),
      writes: [["PATCH", "/story-lines/l2", { title: "北衙旧档" }]],
      application: { kind: "storyLineRename", lineId: "l2", before: { title: "北衙旧案" }, after: { title: "北衙旧档" } },
    },
    {
      name: "故事线移动",
      item: structuralItem({
        kind: "story_line.move",
        target: { id: "l3" },
        payload: { after_id: null },
        base: { siblings: ["l1", "l2", "l3"] },
      }),
      writes: [["PUT", "/story-lines/order", { lineIds: ["l3", "l1", "l2"] }]],
      application: {
        kind: "storyLineMove",
        lineId: "l3",
        before: { siblings: ["l1", "l2", "l3"] },
        after: { siblings: ["l3", "l1", "l2"] },
      },
    },
    {
      name: "故事线删除",
      item: structuralItem({
        kind: "story_line.remove",
        target: { id: "l3" },
        payload: {},
        base: { exists: true, title: "空线", color: "#5b8def", position: 2 },
      }),
      writes: [["DELETE", "/story-lines/l3", {}]],
      // C2 B 步起的新形状：连作用描述、节点模板一起记（撤回照原样建回来）。
      application: { kind: "storyLineRemove", lineId: "l3", title: "空线", color: "#5b8def", position: 2, description: "", fields: [] },
    },
    {
      name: "故事线设置修改",
      item: structuralItem({
        kind: "story_line.settings",
        target: { id: "l3" },
        payload: { description: "南市火案那一路的线索" },
        base: { exists: true, title: "空线", description: "", fields: [] },
      }),
      // 改作用描述走 `setStoryLineDescription`（同作者在线的设置里打字那一条）：PATCH 只带描述。
      writes: [["PATCH", "/story-lines/l3", { description: "南市火案那一路的线索" }]],
      application: {
        kind: "storyLineSettings",
        lineId: "l3",
        before: { description: "" },
        after: { description: "南市火案那一路的线索" },
        droppedValues: {},
      },
    },
    {
      name: "卷新增",
      item: structuralItem({
        kind: "volume.add",
        target: { afterId: "v1" },
        payload: { volumeId: MINTED_VOLUME, afterId: "v1", title: "卷三 · 南市", outline: "南市那一年。" },
        base: { siblings: ["v1", "v2", "v3"] },
      }),
      // 分两笔：建卷不带卷纲（`POST /volumes` 的键集合钉死三格），卷纲不空再写一笔。
      writes: [
        ["POST", "/volumes", { id: MINTED_VOLUME, position: 1, title: "卷三 · 南市" }],
        ["PUT", `/volumes/${MINTED_VOLUME}/outline`, { text: "南市那一年。" }],
      ],
      application: { kind: "volumeAdd", volumeId: MINTED_VOLUME, afterId: "v1", title: "卷三 · 南市", outline: "南市那一年。" },
    },
    {
      name: "卷修改",
      item: structuralItem({
        kind: "volume.rename",
        target: { volumeId: "v2" },
        payload: { volumeId: "v2", title: "卷二 · 旧档" },
        base: { exists: true, title: "卷二 · 未名" },
      }),
      writes: [["PATCH", "/volumes/v2", { title: "卷二 · 旧档" }]],
      application: { kind: "volumeRename", volumeId: "v2", before: { title: "卷二 · 未名" }, after: { title: "卷二 · 旧档" } },
    },
    {
      name: "卷移动",
      item: structuralItem({
        kind: "volume.move",
        target: { volumeId: "v3" },
        payload: { volumeId: "v3", afterId: null },
        base: { siblings: ["v1", "v2", "v3"] },
      }),
      writes: [["PUT", "/volumes/order", { volumeIds: ["v3", "v1", "v2"] }]],
      application: {
        kind: "volumeMove",
        volumeId: "v3",
        before: { siblings: ["v1", "v2", "v3"] },
        after: { siblings: ["v3", "v1", "v2"] },
      },
    },
    {
      name: "卷删除",
      item: structuralItem({
        kind: "volume.remove",
        target: { volumeId: "v3" },
        payload: { volumeId: "v3" },
        base: { exists: true, title: "空卷", outline: "", position: 2 },
      }),
      writes: [["DELETE", "/volumes/v3", {}]],
      application: { kind: "volumeRemove", volumeId: "v3", title: "空卷", outline: "", position: 2 },
    },
  ];

  const sentTo = (wire: Wire[], method: string, path: string) =>
    wire.findIndex((one) => one.method === method && new URL(one.url, "http://x").pathname.endsWith(path));

  it.each(rows)("$name · 采纳：名单内走后端、名单外照老路由写后记账", async (row) => {
    // ~~`row.item.kind === "story_line.add" || row.item.kind === "volume.add"`~~：照两边共读的那份名单认（第 3 批又搬过去章纲、卷纲、改线名、改卷名）。
    const onBackend = adoptsOnBackend(row.item.kind);
    const wire = openChangeList([row.item], onBackend ? { remote: { book: afterAdopting(row.application), application: row.application } } : {}, book);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    if (onBackend) {
      await adoptedOnBackend(wire, "i1");
      // 写哪条路由是后端的事；接书之后本地这一行动的那一处就是后端写过之后那一份（`afterAdopting`）里的样子。
      await waitFor(() => expect(touched(row.application, session().planWork)).toEqual(touched(row.application, afterAdopting(row.application))));
      return;
    }
    await adopted(wire, "i1");

    let last = -1;
    for (const [method, path, body] of row.writes) {
      const at = sentTo(wire, method, path);
      expect(at, `${method} ${path} 没有发出去`).toBeGreaterThan(last);
      if (method !== "DELETE") expect(JSON.parse(wire[at].body ?? "{}")).toEqual(body);
      last = at;
    }
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    // 写作品的每一笔都在记 adopted 之前出门。
    expect(sentTo(wire, "PATCH", "/change-items/i1/status")).toBeGreaterThan(last);
    expect(status).toEqual({ status: "adopted", application: row.application });
  });

  it.each(rows)("$name · 撤回：名单内走后端、名单外先写回再 POST …/revert", async (row) => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const onBackend = adoptsOnBackend(row.item.kind);
    // 采纳之后的那本书：把这一行的采纳写进去，再挂一条带着记录的已采纳条目。
    const after: Work = afterAdopting(row.application);
    const wire = openChangeList([{ ...row.item, status: "adopted", application: row.application }], onBackend ? { remote: { book } } : {}, after);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    if (onBackend) {
      await undoneOnBackend(wire, "i1");
      // 写回哪条路由是后端的事；接书之后本地这一行动的那一处回到采纳之前那一份（`book`）里的样子。
      await waitFor(() => expect(touched(row.application, session().planWork)).toEqual(touched(row.application, book)));
      return;
    }
    const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const undo = undoWrite(row.application);
    const at = sentTo(wire, undo[0], undo[1]);
    expect(at, `${undo[0]} ${undo[1]} 没有发出去`).toBeGreaterThan(-1);
    if (undo[0] !== "DELETE") expect(JSON.parse(wire[at].body ?? "{}")).toEqual(undo[2]);
    expect(at).toBeLessThan(wire.findIndex(isRevert));
  });

  /** 名单里那几行动的是哪一处（接书之后拿它比）。 */
  function touched(application: Record<string, unknown>, one: Work): unknown {
    switch (application.kind) {
      case "chapterOutline":
        return one.chapters.find((chapter) => chapter.id === "c3")?.outline;
      case "volumeOutline":
        return one.volumes.find((volume) => volume.id === "v2")?.outline;
      case "storyLineAdd":
        return one.lines.some((line) => line.id === MINTED_LINE);
      case "storyLineRename":
        return one.lines.find((line) => line.id === "l2")?.title;
      case "volumeAdd":
        return one.volumes.some((volume) => volume.id === MINTED_VOLUME);
      case "volumeRename":
        return one.volumes.find((volume) => volume.id === "v2")?.title;
      default:
        throw new Error(`这一种不在名单里，不该走到这里：${String(application.kind)}`);
    }
  }

  /** 采纳那一笔写完之后的书（撤回那一组从这里开始）。 */
  function afterAdopting(application: Record<string, unknown>): Work {
    const lineAt = (id: string, title: string, color: string, position: number) => ({ id, title, color, position, description: "", fields: [] });
    switch (application.kind) {
      case "chapterOutline":
        return { ...book, chapters: book.chapters.map((one) => (one.id === "c3" ? { ...one, outline: String(application.after) } : one)) };
      case "volumeOutline":
        return { ...book, volumes: book.volumes.map((one) => (one.id === "v2" ? { ...one, outline: String(application.after) } : one)) };
      case "storyLineAdd":
        return {
          ...book,
          lines: [book.lines[0], lineAt(MINTED_LINE, "南市火案", "#d9822b", 1), ...book.lines.slice(1)].map((one, position) => ({ ...one, position })),
        };
      case "storyLineRename":
        return { ...book, lines: book.lines.map((one) => (one.id === "l2" ? { ...one, title: "北衙旧档" } : one)) };
      case "storyLineMove":
        return { ...book, lines: ["l3", "l1", "l2"].map((id, position) => ({ ...book.lines.find((one) => one.id === id)!, position })) };
      case "storyLineRemove":
        return { ...book, lines: book.lines.filter((one) => one.id !== "l3") };
      case "storyLineSettings":
        return { ...book, lines: book.lines.map((one) => (one.id === "l3" ? { ...one, description: "南市火案那一路的线索" } : one)) };
      case "volumeAdd":
        return {
          ...book,
          volumes: [book.volumes[0], { id: MINTED_VOLUME, position: 1, title: "卷三 · 南市", outline: "南市那一年。" }, ...book.volumes.slice(1)].map(
            (one, position) => ({ ...one, position }),
          ),
        };
      case "volumeRename":
        return { ...book, volumes: book.volumes.map((one) => (one.id === "v2" ? { ...one, title: "卷二 · 旧档" } : one)) };
      case "volumeMove":
        return { ...book, volumes: ["v3", "v1", "v2"].map((id, position) => ({ ...book.volumes.find((one) => one.id === id)!, position })) };
      case "volumeRemove":
        return { ...book, volumes: book.volumes.filter((one) => one.id !== "v3") };
      default:
        throw new Error(`没有这一种：${String(application.kind)}`);
    }
  }

  /** 撤回那一笔写的是哪条路由（接口说明 §2「撤回时写」那一列）。 */
  function undoWrite(application: Record<string, unknown>): [string, string, Record<string, unknown>] {
    switch (application.kind) {
      case "chapterOutline":
        return ["PUT", "/chapters/c3/outline", { text: "" }];
      case "volumeOutline":
        return ["PUT", "/volumes/v2/outline", { text: "" }];
      case "storyLineAdd":
        return ["DELETE", `/story-lines/${MINTED_LINE}`, {}];
      case "storyLineRename":
        return ["PATCH", "/story-lines/l2", { title: "北衙旧案" }];
      case "storyLineMove":
        return ["PUT", "/story-lines/order", { lineIds: ["l1", "l2", "l3"] }];
      case "storyLineRemove":
        return ["POST", "/story-lines", { id: "l3", position: 2, title: "空线", color: "#5b8def", description: "", fields: [] }];
      case "storyLineSettings":
        return ["PATCH", "/story-lines/l3", { description: "" }];
      case "volumeAdd":
        return ["DELETE", `/volumes/${MINTED_VOLUME}`, {}];
      case "volumeRename":
        return ["PATCH", "/volumes/v2", { title: "卷二 · 未名" }];
      case "volumeMove":
        return ["PUT", "/volumes/order", { volumeIds: ["v1", "v2", "v3"] }];
      case "volumeRemove":
        return ["POST", "/volumes", { id: "v3", position: 2, title: "空卷" }];
      default:
        throw new Error(`没有这一种：${String(application.kind)}`);
    }
  }

  /*
    上面那一组的「卷删除」删的是一卷空卷纲的空卷：重建时卷纲写不写回，书都一样，那一行咬不住（变异：撤回重建传 `outline: ""`，
    全绿）。这一条删的卷带着卷纲——重建是 `POST /volumes`（只收 id / 位置 / 卷名），卷纲要另一笔 `PUT …/outline` 写回去。
  */
  it("卷删除 · 撤回：那一卷原来带着卷纲，重建之后卷纲也写回去，两笔都在 …/revert 之前", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const outline = "留给南市那一年。";
    const application = { kind: "volumeRemove", volumeId: "v3", title: "空卷", outline, position: 2 };
    const item = structuralItem({
      kind: "volume.remove",
      target: { volumeId: "v3" },
      payload: { volumeId: "v3" },
      base: { exists: true, title: "空卷", outline, position: 2 },
    });
    const wire = openChangeList([{ ...item, status: "adopted", application }], {}, afterAdopting(application));
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const rebuilt = sentTo(wire, "POST", "/volumes");
    expect(rebuilt, "那一卷没有重建").toBeGreaterThan(-1);
    expect(JSON.parse(wire[rebuilt].body ?? "{}")).toEqual({ id: "v3", position: 2, title: "空卷" });
    const written = sentTo(wire, "PUT", "/volumes/v3/outline");
    expect(written, "卷纲没有写回").toBeGreaterThan(rebuilt);
    expect(JSON.parse(wire[written].body ?? "{}")).toEqual({ text: outline });
    expect(written).toBeLessThan(wire.findIndex(isRevert));
  });

  it("故事线删除 · 线下挂着计划节点：卡上说为什么、不给「应用」，一笔写都不发", async () => {
    // 主线 l1 下挂着好几个节点（样例书）。
    const wire = openChangeList(
      [
        structuralItem({
          kind: "story_line.remove",
          target: { id: "l1" },
          payload: {},
          base: { exists: true, title: "主线", color: "#b45309", position: 0 },
        }),
      ],
      {},
      book,
    );
    const nodes = work.nodes.filter((one) => one.lineId === "l1").length;
    expect(
      await screen.findByText(`这条故事线下现在挂着 ${nodes} 个计划节点，删线会把它们一起删掉；先把节点挪到别的线上或删掉，再来采纳`),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wire.some((one) => one.url.includes("/story-lines") && one.method !== "GET")).toBe(false);
  });

  it("卷删除 · 卷里还有章：卡上说为什么、不给「应用」，一笔写都不发", async () => {
    const wire = openChangeList(
      [
        structuralItem({
          kind: "volume.remove",
          target: { volumeId: "v2" },
          payload: { volumeId: "v2" },
          base: { exists: true, title: "卷二 · 未名", outline: "", position: 1 },
        }),
      ],
      {},
      book,
    );
    const chapters = work.chapters.filter((one) => one.volumeId === "v2").length;
    expect(
      await screen.findByText(`这一卷里现在还有 ${chapters} 章，卷只能空着的时候删；先把章移到别的卷，再来采纳`),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(wire.some((one) => one.url.includes("/volumes") && one.method !== "GET")).toBe(false);
  });

  it("故事线新增 · 撤回：线下已经挂了节点 → 卡上说撤不回的理由，没有「撤回」", async () => {
    const application = { kind: "storyLineAdd", lineId: MINTED_LINE, afterId: "l1", title: "南市火案", color: "#d9822b" };
    const after = afterAdopting(application);
    const hung: Work = {
      ...after,
      nodes: [...after.nodes, { ...after.nodes[0], id: "n-new", lineId: MINTED_LINE, parentId: null, position: 0, textRefs: [] }],
    };
    openChangeList([{ ...rows[2].item, status: "adopted", application }], {}, hung);
    expect(
      await screen.findByText("这条故事线下已经挂了 1 个计划节点，撤回要删掉这条线、会把它们一起删掉，所以不能撤回"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });
});

describe("fe-frozen · 会话那一层一笔没写：不记已采纳、不发 …/revert，卡上说为什么", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    清点表里「判定时在、写的时候不在了」那几行（竞态），和不靠竞态的「挪进自己的子树」。采纳按下去之后、写之前有一段空档：先打
    「应用变更前」那个历史点（`ensurePoint`，一次往返）。桩把那一趟压住，这段时间里从会话那一层把目标删掉（真的删，走的是作者
    自己删的那条路），再放行——`applyToWork` 拿着按下那一刻判出来的 `apply` 去写，会话那一层找不到它。

    **链上另挂一笔作者别处没存的字**（c1 的正文，压在合并器里）：从前这些入口光杆 `return`、`applyToWork` 照回 `true`，
    `settleWork` 等的就是这一笔，它落地就记成已采纳——修之前的样子要在这里现形。没有它，`settleWork` 交回 `null`（链是空的），
    那条路本来就算「没写」，守不住这里要守的东西。
  */
  const RATIONALE = "第三章末尾这一处该动一下。";
  const C5_TEXT = "火班这一夜无事。";
  /** 光章 c5「火班」配上一段正文；外加一条空线 l3、一卷空卷 v3（删它们时桩回的账对得上，不会引出回滚横条）。 */
  const book: Work = {
    ...work,
    chapters: work.chapters.map((one) => (one.id === "c5" ? { ...one, text: C5_TEXT } : one)),
    lines: [...work.lines, { id: "l3", position: work.lines.length, title: "空线", color: "#5b8def", description: "", fields: [] }],
    volumes: [...work.volumes, { id: "v3", position: work.volumes.length, title: "空卷", outline: "" }],
  };
  const statusPatched = (wire: Wire[]) =>
    wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/i1/status"));
  const historyPosted = (wire: Wire[]) => wire.some((one) => one.method === "POST" && one.url.includes("/history"));
  /** 作者在 c1 上敲的字，压在合并器里没发。 */
  const typeElsewhere = () =>
    act(() => {
      session().setDraftText("c1", "作者在别处敲的一句，还压在合并器里。");
    });

  /*
    fe-stale 起采纳写之前对着最新的作品重判（`ChangeListPanel` 的 `applyNow`）：目标在打点那段空档里没了，重判先挡住，卡上说
    「按下「应用」之后这一处又被改过了……」，走不到会话那一层。~~卡上是会话给的那一句（`${why}，这一条没有写进作品……`）~~——
    那几道会话层的「没写」对采纳这条路成了第二道闸，另有一条直接问会话的测试逐行咬住它们（下面「会话那一层的每一道」）。
    `judgeSees: false` 的那一行（挪进自己的子树）判定层看不出来，照旧落到会话那一道。
  */
  /*
    ~~改章名（renameChapter：章不在了）、改线名（renameStoryLine：线不在了）、改卷名（renameVolume：卷不在了）那三行~~：那三类搬到了后端（采纳搬到后端第 3 批，
    单子 order-adopt-b3），同下面第 1 批那三行：竞态在后端那一把采纳锁里判（目标不在回 `target_missing`、判定之后写之前作者的保存落库回 `stale`，
    `backend/tests/test_adopt_b3.py`）。会话那一层那几道「没写」照旧由「会话那一层的每一道」咬住。
  */
  /*
    ~~删时间点（deleteTimeNode）、删计划节点（deletePlanNode）、删节拍（deleteBeat：节拍不在了）那三行~~：那三类搬到了后端（采纳搬到后端第 1 批）——
    卡上「应用」不再先打「应用变更前」的点、不再在这一头写，「判定之后、写之前目标没了」这一段竞态在后端那一把采纳锁里判（判不过回 `target_missing`，
    卡上照它说，`adopt-remote.test.tsx`）。会话那一层那几道「没写」照旧由下面「会话那一层的每一道」逐行咬住（撤回「新增」那一路还走它们）。
  */
  /*
    ~~正文（setDraftText：章不在了）那一行~~：正文两类搬到了后端（采纳搬到后端第 4 批，单子 order-adopt-b4），同上面第 1、3 批那几行——卡上「应用」不再先打
    「应用变更前」的点、不在这一头写，「判定之后、写之前那一章没了」在后端那一把采纳锁里判：那一章不在判成 `missing`（合同 `text.replace · 锚点 · 那一章不在`、
    `text.replace · 段号那一路 · 那一章不在`、`text.insert · 老写法 · 那一章不在`，前后端两侧逐条比），回 `target_missing`、卡上照后端那一句说（句子核在
    `test_adopt_b4.py` 的 `test_the_refusal_sentences_the_double_copies_are_the_backends`，卡上照 `why` 说在 `adopt-remote.test.tsx`）。会话那一层 `setDraftText`
    那一道「没写」照旧由下面「会话那一层的每一道」咬住。
  */
  const rows: { name: string; item: ChangeItemView; vanish: () => unknown; why: string; judgeSees?: false }[] = [
    {
      name: "挪时间点（relocateTimeNode：它不在了）",
      item: structuralItem({
        kind: "time.point.move",
        target: { id: "t3" },
        payload: { parent_id: "sf2", after_id: "t2" },
        base: { exists: true, id: "t3", parent_id: "sf3", after_id: null },
      }),
      vanish: () => session().deleteTimeNode("t3"),
      why: "这个时间点已经不在了",
    },
    {
      // 不靠竞态：`sf3`「青绫案发」就在 `sf2` 底下。判定那一层只查文件夹在不在（`landingExists`），这张卡是「可应用」。
      name: "挪时间点（relocateTimeNode：要挪进的文件夹在它自己底下）",
      item: structuralItem({
        kind: "time.point.move",
        target: { id: "sf2" },
        payload: { parent_id: "sf3", after_id: null },
        base: { exists: true, id: "sf2", parent_id: null, after_id: "sf1" },
      }),
      vanish: () => undefined,
      why: "要挪进的那个文件夹现在在它自己底下，挪不进去",
      judgeSees: false,
    },
    {
      name: "挪计划节点（reorderPlanNode）",
      item: structuralItem({
        kind: "plan.node.move",
        target: { id: "n1" },
        payload: { after_id: "n3" },
        base: { exists: true, id: "n1", parent_id: null, after_id: null },
      }),
      vanish: () => session().deletePlanNode("n1"),
      why: "这条计划节点已经不在了",
    },
    {
      name: "挪章（relocateChapter）",
      item: structuralItem({
        kind: "chapter.move",
        target: { chapterId: "c5" },
        payload: { chapterId: "c5", volumeId: "v2", afterId: "c7" },
        base: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
      }),
      vanish: () => session().deleteChapter("c5", () => true),
      why: "这一章已经不在了",
    },
    {
      name: "删故事线（deleteStoryLine）",
      item: structuralItem({
        kind: "story_line.remove",
        target: { id: "l3" },
        payload: {},
        base: { exists: true, title: "空线", color: "#5b8def", position: 2 },
      }),
      vanish: () => session().deleteStoryLine("l3", () => true),
      why: "这条故事线已经不在了",
    },
    {
      name: "删卷（deleteVolume：卷不在了）",
      item: structuralItem({
        kind: "volume.remove",
        target: { volumeId: "v3" },
        payload: { volumeId: "v3" },
        base: { exists: true, title: "空卷", outline: "", position: 2 },
      }),
      vanish: () => session().deleteVolume("v3"),
      why: "这一卷已经不在了",
    },
    {
      name: "删卷（deleteVolume：卷里有章了）",
      item: structuralItem({
        kind: "volume.remove",
        target: { volumeId: "v3" },
        payload: { volumeId: "v3" },
        base: { exists: true, title: "空卷", outline: "", position: 2 },
      }),
      vanish: () => session().relocateChapter("c5", "v3", ["c5"]),
      why: "这一卷里现在有 1 章，卷只能空着的时候删",
    },
    {
      name: "改节拍范围（setBeatRange：节拍不在了）",
      item: structuralItem({
        kind: "beat.range",
        target: { beatId: "b6" },
        payload: { beatId: "b6", rangeStart: 105, rangeEnd: 293 },
        base: { chapterId: "c3", rangeStart: 105, rangeEnd: 303 },
      }),
      vanish: () => session().deleteBeat("b6"),
      why: "这个节拍已经不在了",
    },
  ];

  it.each(rows)("采纳 · $name：卡上说为什么，不记已采纳（链上挂着别的一笔也一样）", async ({ item, vanish, why, judgeSees }) => {
    let release: () => void = () => {};
    const historyGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const wire = openChangeList([item], { historyGate }, book);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(historyPosted(wire)).toBe(true));

    await act(async () => {
      await vanish();
      await new Promise((done) => setTimeout(done, 20));
    });
    typeElsewhere();
    await act(async () => {
      release();
      await historyGate;
    });

    const sentence =
      judgeSees === false
        ? `${why}，这一条没有写进作品、也没有记成已采纳。`
        : "按下「应用」之后这一处又被改过了，这一条没有写进作品、也没有记成已采纳。看一眼再应用。";
    await waitFor(() => expect(within(rowOf(RATIONALE)).getByText(sentence)).toBeInTheDocument());
    // 等过合并器那 300 毫秒：c1 那一笔自己落了盘，这一条照样没记。
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/chapters/c1/text"))).toBe(true);
    expect(statusPatched(wire)).toBe(false);
  });

  /*
    会话那一层的每一道「没写」直接问：采纳那条路上它们现在是写之前重判后面的第二道闸（见上面 `rows` 那一段），撤回那条路、
    判定层看不出来的情形（挪进自己的子树、冻着的章）仍靠它们。每一道把「没写」改回光杆 `return`，这里红在那一行。
  */
  it.each([
    { name: "setDraftText：章不在了", call: () => session().setDraftText("gone", "字"), why: "这一章已经不在了" },
    { name: "deleteTimeNode：时间点不在了", call: () => session().deleteTimeNode("gone"), why: "这个时间点已经不在了" },
    { name: "relocateTimeNode：时间点不在了", call: () => session().relocateTimeNode("gone", null, 0), why: "这个时间点已经不在了" },
    { name: "deletePlanNode：节点不在了", call: () => session().deletePlanNode("gone"), why: "这条计划节点已经不在了" },
    { name: "reorderPlanNode：节点不在了", call: () => session().reorderPlanNode("gone", 0), why: "这条计划节点已经不在了" },
    { name: "renameChapter：章不在了", call: () => session().renameChapter("gone", "新名"), why: "这一章已经不在了" },
    { name: "relocateChapter：章不在了", call: () => session().relocateChapter("gone", "v1", ["gone"]), why: "这一章已经不在了" },
    { name: "deleteStoryLine：线不在了", call: () => session().deleteStoryLine("gone", () => true), why: "这条故事线已经不在了" },
    { name: "renameStoryLine：线不在了", call: () => session().renameStoryLine("gone", "新名"), why: "这条故事线已经不在了" },
    { name: "renameVolume：卷不在了", call: () => session().renameVolume("gone", "新名"), why: "这一卷已经不在了" },
    { name: "deleteVolume：卷不在了", call: () => session().deleteVolume("gone"), why: "这一卷已经不在了" },
    { name: "deleteVolume：卷里有章", call: () => session().deleteVolume("v1"), why: "这一卷里现在有 6 章，卷只能空着的时候删" },
    { name: "dissolveVolume：卷不在了", call: () => session().dissolveVolume("gone", () => true), why: "这一卷已经不在了" },
    { name: "setBeatRange：节拍不在了", call: () => session().setBeatRange("gone", null), why: "这个节拍已经不在了" },
    { name: "deleteBeat：节拍不在了", call: () => session().deleteBeat("gone"), why: "这个节拍已经不在了" },
    { name: "deleteChapter：章不在了", call: () => session().deleteChapter("gone", () => true), why: "这一章已经不在了" },
  ])("会话那一层的每一道 · $name：交回「没写」和整句理由，一笔不发", async ({ call, why }) => {
    const wire = openChangeList([structuralItem({ kind: "time.point.remove", target: { id: "t4" }, payload: {}, base: { exists: true, id: "t4", title: "南市火后" } })], {}, book);
    await screen.findByRole("button", { name: "应用" });
    const writesBefore = wire.filter((one) => one.method !== "GET").length;
    let answered: unknown;
    await act(async () => {
      answered = await call();
    });
    expect(answered).toEqual({ why, wait: false });
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(wire.filter((one) => one.method !== "GET")).toHaveLength(writesBefore);
  });

  /*
    ~~撤回 · 新添一章（deleteChapter：章不在了）~~：新添一章搬到了后端（第 2 批），撤回不先打点再在前端删，竞态在后端采纳锁里判。
    会话那一道（`deleteChapter` 章不在了）仍在下面「会话那一层的每一道」里直接咬。
  */

  it("改名三个入口：名字规整之后是空的，一笔不发、交回「没写」和为什么", async () => {
    // 采纳走不到这几支（判定层、后端提议那一关都挡空名）；撤回「改章名」、采纳之前没有名字那一种判定层现在也挡
    // （`CHAPTER_WAS_UNNAMED`）。这里直接问会话那一层：它是最后那道闸，光杆 `return` 就又是「没写却记成写了」。
    const wire = openChangeList([structuralItem({ kind: "time.point.remove", target: { id: "t4" }, payload: {}, base: { exists: true, id: "t4", title: "南市火后" } })], {}, book);
    await screen.findByRole("button", { name: "应用" });
    expect(session().renameChapter("c1", "第三章")).toEqual({ why: "章名改不回「没有名字」", wait: false });
    expect(session().renameStoryLine("l1", "  ")).toEqual({ why: "线名改不成空的", wait: false });
    expect(session().renameVolume("v1", " ")).toEqual({ why: "卷名改不成空的", wait: false });
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(wire.some((one) => one.method === "PATCH" && /\/(chapters\/c1|story-lines\/l1|volumes\/v1)$/.test(new URL(one.url, "http://x").pathname))).toBe(false);
  });
});

describe("fe-frozen2 A2 · 五种冻结原因各说各的：拆 / 合 / 撤回拆合在路上时采纳这一章的正文改动", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    CONTROL 核 fe-frozen 时那一刀：把合并章那一句冻结原因改成「这一章正在拆分」，0 红——五种里只有拆分那一句被断言过。这里
    五种各造一次「在路上」（回包压着），同一轮另一张卡改「雨夜」的正文，点它的「应用」，卡上是各自那一句。每一行的原因改一个字，
    红在自己那一行。
  */
  const book = splitBook();
  const chapterSplitBefore = chapterStructureOf(book, "sA");
  const chapterSplitAfter = plannedChapterSplit(chapterSplitBefore, 11, "sN", "火起");
  const beatSplitBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2"]) as BeatStructure;
  const beatSplitAfter = plannedBeatSplit(beatSplitBefore, "bA2", 7, "bA2b", "后半");
  const chapterMergeBefore = chapterStructureNow(manuscriptOf(book), ["sA", "sB"]) as ChapterStructure;
  const chapterMergeAfter = plannedChapterMerge(chapterMergeBefore, ["sA", "sB"], "sA");
  const beatMergeBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2", "bA3"]) as BeatStructure;
  const beatMergeAfter = plannedBeatMerge(beatMergeBefore, ["bA2", "bA3"], "bA2");
  /** 拆章采纳之后的书（撤回拆章那一行从这里开始）：「雨夜」只剩前两段。 */
  const splitLanded: Work = {
    ...book,
    chapters: landChapters(book.chapters, chapterSplitBefore, chapterSplitAfter),
    nodes: landTextRefs(book.nodes, chapterSplitAfter),
  };
  const OP_WHY = "第三章末尾这一处该动一下。";
  const textOnSA = (text: string): ChangeItemView => ({
    id: "f1",
    versionRootId: "f1",
    versionNumber: 1,
    setId: "s1",
    position: 1,
    kind: "text.replace",
    target: { chapter_id: "sA", anchor: "信到了。" },
    payload: { text: "信来了。" },
    rationale: "冻着的时候点",
    base: { exists: true, chapter_id: "sA", text },
    variantGroup: "g-f1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  });

  const rows: {
    name: string;
    op: ChangeItemView;
    extra: Parameters<typeof stubChangeList>[1];
    at: Work;
    press: "应用" | "撤回";
    sentence: string;
  }[] = [
    {
      name: "拆分这一章",
      op: structuralItem({
        kind: "chapter.split",
        target: { chapterId: "sA" },
        payload: { chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", preview: { before: chapterSplitBefore, after: chapterSplitAfter } },
        base: chapterSplitBefore,
      }),
      extra: { split: { revision: 2, before: chapterSplitBefore, after: chapterSplitAfter } },
      at: book,
      press: "应用",
      sentence: "这一章正在拆分，等它存好再应用。",
    },
    {
      name: "合并这几章",
      op: structuralItem({
        kind: "chapter.merge",
        target: { chapterIds: ["sA", "sB"] },
        payload: { chapterIds: ["sA", "sB"], keepChapterId: "sA", preview: { before: chapterMergeBefore, after: chapterMergeAfter } },
        base: chapterMergeBefore,
      }),
      extra: { merge: { revision: 2, before: chapterMergeBefore, after: chapterMergeAfter } },
      at: book,
      press: "应用",
      sentence: "这一章正在合并，等它存好再应用。",
    },
    {
      name: "拆这一章里的节拍",
      op: structuralItem({
        kind: "beat.split",
        target: { beatId: "bA2" },
        payload: { beatId: "bA2", newBeatId: "bA2b", offset: 7, newTitle: "后半", preview: { before: beatSplitBefore, after: beatSplitAfter } },
        base: beatSplitBefore,
      }),
      extra: { split: { revision: 2, before: beatSplitBefore, after: beatSplitAfter } },
      at: book,
      press: "应用",
      sentence: "这一章里正在拆节拍，等它存好再应用。",
    },
    {
      name: "合并这一章里的节拍",
      op: structuralItem({
        kind: "beat.merge",
        target: { beatIds: ["bA2", "bA3"] },
        payload: { beatIds: ["bA2", "bA3"], keepBeatId: "bA2", preview: { before: beatMergeBefore, after: beatMergeAfter } },
        base: beatMergeBefore,
      }),
      extra: { merge: { revision: 2, before: beatMergeBefore, after: beatMergeAfter } },
      at: book,
      press: "应用",
      sentence: "这一章里正在合并节拍，等它存好再应用。",
    },
    {
      name: "撤回上一次拆分",
      op: structuralItem({
        kind: "chapter.split",
        target: { chapterId: "sA" },
        payload: { chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", preview: { before: chapterSplitBefore, after: chapterSplitAfter } },
        base: chapterSplitBefore,
        status: "adopted",
        application: {
          kind: "chapterSplit",
          chapterId: "sA",
          newChapterId: "sN",
          offset: 11,
          newTitle: "火起",
          before: chapterSplitBefore,
          after: chapterSplitAfter,
        },
      }),
      extra: { restoredStructure: chapterSplitBefore },
      at: splitLanded,
      press: "撤回",
      sentence: "这一章正在撤回上一次拆分 / 合并，等它存好再应用。",
    },
  ];

  it.each(rows)("$name 在路上：卡上是「$sentence」", async ({ op, extra, at, press, sentence }) => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sATextNow = at.chapters.find((one) => one.id === "sA")?.text ?? "";
    const text = textOnSA(sATextNow);
    const wire = openChangeList([op, text], { ...extra, gate }, at, "雨夜");
    await screen.findByText(text.rationale);
    fireEvent.click(await within(rowOf(OP_WHY)).findByRole("button", { name: press }));
    await waitFor(() => expect(session().frozenChapters["sA"]).toBeDefined());

    fireEvent.click(await within(rowOf(text.rationale)).findByRole("button", { name: "应用" }));
    expect(await within(rowOf(text.rationale)).findByText(sentence)).toBeInTheDocument();
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/f1"))).toBe(false);

    await act(async () => {
      release();
      await gate;
    });
  });
});

describe("fe-frozen2 B · 一章在拆 / 合的路上：第二笔拆 / 合、改章名、挪章都不开，说为什么", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const book = splitBook();
  const beatBefore = beatStructureNow(manuscriptOf(book), "sA", ["bA2"]) as BeatStructure;
  const beatAfter = plannedBeatSplit(beatBefore, "bA2", 7, "bA2b", "后半");
  const chBefore = chapterStructureOf(book, "sA");
  const chAfter = plannedChapterSplit(chBefore, 11, "sN", "火起");
  // 每条测试现造：桩记账时直接改条目对象的 `status`，共享一份的话上一条采纳过，下一条就只剩「已采纳」。
  const beatSplit = (): ChangeItemView => structuralItem({
    id: "oa",
    rationale: "先拆节拍",
    kind: "beat.split",
    target: { beatId: "bA2" },
    payload: { beatId: "bA2", newBeatId: "bA2b", offset: 7, newTitle: "后半", preview: { before: beatBefore, after: beatAfter } },
    base: beatBefore,
    variantGroup: "g-oa",
  });
  const chapterSplit = (): ChangeItemView => structuralItem({
    id: "ob",
    rationale: "拆这一章",
    kind: "chapter.split",
    target: { chapterId: "sA" },
    payload: { chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", preview: { before: chBefore, after: chAfter } },
    base: chBefore,
    variantGroup: "g-ob",
    position: 1,
  });
  const gated = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { gate, release: () => act(async () => {
      release();
      await gate;
      await new Promise((done) => setTimeout(done, 50));
    }) };
  };
  const sent = (wire: Wire[], method: string, path: string) =>
    wire.some((one) => one.method === method && new URL(one.url, "http://x").pathname.endsWith(path));
  /*
    **每次现找那一行**：`within(rowOf(…))` 在调用那一刻就把那个 `<li>` 绑死了，卡随后重挂一次（清单读回来、判定换了），绑着
    的是一个已经摘下来的旧节点，`findBy…` 等满也等不到。
  */
  const press = async (rationale: string, name: string) =>
    fireEvent.click(await waitFor(() => within(rowOf(rationale)).getByRole("button", { name })));
  const says = (rationale: string, text: string) =>
    waitFor(() => expect(within(rowOf(rationale)).getByText(text)).toBeInTheDocument());

  /*
    修之前实跑（同一轮三张卡：拆「信」这个节拍、拆「雨夜」、改「雨夜」的正文）：拆节拍在路上时点拆章，照样放上链、冻结表被
    覆盖成「正在拆这一章…」；拆节拍一落地就把「雨夜」解冻了——拆章还在路上。这时采纳正文那张：草稿是**整章**旧正文加新字
    （「雨夜。\n\n信来了。\n\n火起。」），拆章落地之后那一笔 `PUT /chapters/sA/text` 照整章发出去——拆出来的前半截被整章盖掉，
    「火起。」在「雨夜」和新章「火起」里各一份；三张卡都记了已采纳。
  */
  it("拆节拍在路上时点拆章：拆章那张说「这一章里正在拆节拍，等它存好再应用。」，一笔不发；拆节拍存好之后正文照常写、没有整章覆盖", async () => {
    const a = gated();
    const text: ChangeItemView = {
      id: "tt",
      versionRootId: "tt",
      versionNumber: 1,
      setId: "s1",
      position: 2,
      kind: "text.replace",
      target: { chapter_id: "sA", anchor: "信到了。" },
      payload: { text: "信来了。" },
      rationale: "信换个说法",
      base: { exists: true, chapter_id: "sA", text: SA_TEXT },
      variantGroup: "g-tt",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    };
    const wire = openChangeList(
      [beatSplit(), chapterSplit(), text],
      {
        structureReply: (url) =>
          url.includes("/beats/")
            ? { gate: a.gate, body: { revision: 2, before: beatBefore, after: beatAfter } }
            : { body: { revision: 3, before: chBefore, after: chAfter } },
      },
      book,
      "雨夜",
    );
    await screen.findByText(text.rationale);
    await press("先拆节拍", "应用");
    await waitFor(() => expect(sent(wire, "POST", "/beats/bA2/split")).toBe(true));

    await press("拆这一章", "应用");
    await says("拆这一章", "这一章里正在拆节拍，等它存好再应用。");

    await a.release();
    await adopted(wire, "oa");
    expect(session().frozenChapters["sA"]).toBeUndefined();
    await press("信换个说法", "应用");
    // 正文搬到了后端（第 4 批，单子 order-adopt-b4）：~~等 PATCH …/tt/status~~——交给后端写（`POST /change-items/adopt`），页面接回后端那一本。
    await adoptedOnTextBackend(wire, "tt");
    expect(backendText("sA")).toBe("雨夜。\n\n信来了。\n\n火起。");
    await waitFor(() => expect(textOnScreen("sA")).toBe("雨夜。\n\n信来了。\n\n火起。"));
    // 拆节拍落下的那个新节拍跟着接回来的书还在。
    expect(session().planWork.chapters.find((one) => one.id === "sA")?.beats.map((one) => one.id)).toContain("bA2b");
    // 拆章那一笔从头到尾没发；「雨夜」没被拆，也就没有哪一半被整章盖回去。
    expect(sent(wire, "POST", "/chapters/sA/split")).toBe(false);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/ob/status"))).toBe(false);
    expect(session().planWork.chapters.some((one) => one.id === "sN")).toBe(false);
  });

  /*
    修之前实跑：拆章在路上时采纳改章名，本地先改成「夜雨」；拆章落地（`landChapters` 按 id 覆盖章名）把它盖回「雨夜」，之后那一笔
    `PATCH /chapters/sA {"title":"夜雨"}` 照发——盘上「夜雨」、屏幕「雨夜」，卡记已采纳。
  */
  /*
    改章名搬到了后端（采纳搬到后端第 3 批，单子 order-adopt-b3）：~~不发 PATCH~~——拆章在路上时卡上「应用」照旧先挡（会话那一层的章级冻结，同挪章那一条），
    `POST /change-items/adopt` 一趟都不发；拆章存好之后再点，才交给后端，接书之后本地是新章名。后端那一份书照这一刻本地的样子（拆完了）再改名。
  */
  /*
    后端改完章名以后 `GET /work` 读回来的那一本：章名换了，**revision 也往前走了**——真后端写一笔就加一，比这一趟里拆 / 合回包报过的那一个（2）大。
    ~~照搬页面上那一份的 revision~~：读回来的比写入链已经见过的旧，接书照 F3 那一道当没读回来（连读三次都旧就隔一会儿再接），新章名一直接不上。
  */
  const renamedNow = (): Work => ({
    ...session().planWork,
    revision: 3,
    chapters: session().planWork.chapters.map((one) => (one.id === "sA" ? { ...one, title: "夜雨" } : one)),
  });
  const adoptsOf = (wire: Wire[], itemId: string) =>
    wire.filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt") && JSON.parse(String(one.body)).itemIds?.[0] === itemId);

  it("拆章在路上时改章名：卡上「这一章正在拆分，等它存好再应用。」，不调后端；存好之后再点交给后端（POST /change-items/adopt），接书之后是新章名", async () => {
    const b = gated();
    const rename = structuralItem({
      id: "rn",
      rationale: "换个章名",
      kind: "chapter.rename",
      target: { chapterId: "sA" },
      payload: { chapterId: "sA", title: "夜雨" },
      base: { title: "雨夜" },
      variantGroup: "g-rn",
      position: 1,
    });
    const wire = openChangeList(
      [chapterSplit(), rename],
      { structureReply: () => ({ gate: b.gate, body: { revision: 2, before: chBefore, after: chAfter } }), remote: { onAdopt: () => ({ book: renamedNow() }) } },
      book,
      "雨夜",
    );
    await screen.findByText("换个章名");
    await press("拆这一章", "应用");
    await waitFor(() => expect(sent(wire, "POST", "/chapters/sA/split")).toBe(true));

    await press("换个章名", "应用");
    await says("换个章名", "这一章正在拆分，等它存好再应用。");
    expect(adoptsOf(wire, "rn")).toEqual([]);
    await b.release();
    await adopted(wire, "ob");
    expect(adoptsOf(wire, "rn")).toEqual([]);

    await press("换个章名", "应用");
    await waitFor(() => expect(adoptsOf(wire, "rn")).toHaveLength(1));
    expect(sent(wire, "PATCH", "/chapters/sA")).toBe(false);
    await waitFor(() => expect(session().planWork.chapters.find((one) => one.id === "sA")?.title).toBe("夜雨"));
  });

  /*
    修之前实跑：拆「雨夜」在路上时把同一卷的「空章」挪到最前，本地先排成 空章 / 雨夜 / 两段；拆章落地照回包的 `siblings` 重排这一卷，
    退回 雨夜 / 火起 / 两段 / 空章；之后那一笔 `PUT /chapters/sC/location` 带的整组是挪的那一刻算的 `["sC","sA","sB"]`——缺了拆出来的
    「火起」（真后端「完整的一组」那道校验会拒）。
  */
  it("拆「雨夜」在路上时挪同一卷的另一章：卡上「「雨夜」那一章正在拆分，等它存好再应用。」，不发 PUT location", async () => {
    const b = gated();
    const move = structuralItem({
      id: "mv",
      rationale: "空章放最前",
      kind: "chapter.move",
      target: { chapterId: "sC" },
      payload: { chapterId: "sC", volumeId: "vs", afterId: null },
      base: { volumeId: "vs", siblings: ["sA", "sB", "sC"] },
      variantGroup: "g-mv",
      position: 1,
    });
    const wire = openChangeList([chapterSplit(), move], { structureReply: () => ({ gate: b.gate, body: { revision: 2, before: chBefore, after: chAfter } }) }, book, "雨夜");
    await screen.findByText("空章放最前");
    await press("拆这一章", "应用");
    await waitFor(() => expect(sent(wire, "POST", "/chapters/sA/split")).toBe(true));

    await press("空章放最前", "应用");
    await says("空章放最前", "「雨夜」那一章正在拆分，等它存好再应用。");
    await b.release();
    await adopted(wire, "ob");
    expect(sent(wire, "PUT", "/chapters/sC/location")).toBe(false);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/mv/status"))).toBe(false);
  });

  /*
    删卷（创作页侧栏卷上的 ×，作者 09-30）把这一卷的章整组交给相邻那一卷、两组都重编号；拆章落地又照回包的 `siblings` 重排这一卷——
    两笔打架，同上一条挪章。所以章冻着的时候不给删（「同删章」），连问都不问。
  */
  it("拆「雨夜」在路上时删它那一卷：交回「「雨夜」那一章正在拆分」，不问作者、不发 DELETE", async () => {
    const b = gated();
    const wire = openChangeList([chapterSplit()], { structureReply: () => ({ gate: b.gate, body: { revision: 2, before: chBefore, after: chAfter } }) }, book, "雨夜");
    await press("拆这一章", "应用");
    await waitFor(() => expect(sent(wire, "POST", "/chapters/sA/split")).toBe(true));

    const ask = vi.fn(() => true);
    let answered: unknown;
    act(() => {
      answered = session().dissolveVolume("vs", ask);
    });
    expect(answered).toEqual({ why: "「雨夜」那一章正在拆分", wait: true });
    expect(ask).not.toHaveBeenCalled();
    await b.release();
    await adopted(wire, "ob");
    expect(wire.some((one) => one.method === "DELETE" && one.url.includes("/volumes/"))).toBe(false);
    expect(session().planWork.volumes.some((one) => one.id === "vs")).toBe(true);
  });

  /*
    侧栏里拖章（作者 09-30）：「雨夜」冻着的时候它那一行的「·」不给抓手光标，按下拖动也拖不起来（拖不起来就没有跟手的那一行）；
    拆章存好、解冻之后又拖得动。会话那一层 `relocateChapter` 本来也会挡（上面挪章那一条），这里问的是界面那一道：不让作者拖出一个
    松手才被拒的样子。
  */
  it("拆「雨夜」在路上时在侧栏拖它：「·」不给抓手光标、拖不起来、一笔不发；存好之后又拖得动", async () => {
    const b = gated();
    const wire = openChangeList([chapterSplit()], { structureReply: () => ({ gate: b.gate, body: { revision: 2, before: chBefore, after: chAfter } }) }, book, "雨夜");
    await press("拆这一章", "应用");
    await waitFor(() => expect(sent(wire, "POST", "/chapters/sA/split")).toBe(true));

    const handle = () => document.querySelector<HTMLElement>('[data-chapter-block="sA"] [data-drag-handle]')!;
    expect(handle().className).not.toContain("cursor-grab");
    fireEvent.pointerDown(handle(), { pointerId: 3, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 40, clientY: 200 });
    expect(document.querySelector("[data-drag-ghost]")).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 40, clientY: 200 });

    await b.release();
    await adopted(wire, "ob");
    expect(handle().className).toContain("cursor-grab");
    expect(sent(wire, "PUT", "/chapters/sA/location")).toBe(false);
  });

  // ~~照常写（`PATCH /chapters/sA`）~~：改章名搬到了后端（第 3 批）。节拍那两种落地不动章表，照旧不拦：交给后端，接书之后是新章名。
  it("拆节拍在路上时改章名照常交给后端：节拍那两种落地不动章表，不拦", async () => {
    const a = gated();
    const rename = structuralItem({
      id: "rn",
      rationale: "换个章名",
      kind: "chapter.rename",
      target: { chapterId: "sA" },
      payload: { chapterId: "sA", title: "夜雨" },
      base: { title: "雨夜" },
      variantGroup: "g-rn",
      position: 1,
    });
    const wire = openChangeList(
      [beatSplit(), rename],
      { structureReply: () => ({ gate: a.gate, body: { revision: 2, before: beatBefore, after: beatAfter } }), remote: { onAdopt: () => ({ book: renamedNow() }) } },
      book,
      "雨夜",
    );
    await screen.findByText("换个章名");
    await press("先拆节拍", "应用");
    await waitFor(() => expect(sent(wire, "POST", "/beats/bA2/split")).toBe(true));
    await press("换个章名", "应用");
    await a.release();
    await waitFor(() => expect(adoptsOf(wire, "rn")).toHaveLength(1));
    expect(sent(wire, "PATCH", "/chapters/sA")).toBe(false);
    await waitFor(() => expect(session().planWork.chapters.find((one) => one.id === "sA")?.title).toBe("夜雨"));
    expect(within(rowOf("换个章名")).queryByText(/正在拆/)).toBeNull();
  });
});

describe("fe-frozen2 C · 写入在路上时作品被整个换掉（还原 / 换回 / 导入）：那一笔作废，不记已采纳、不记撤回", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    换世界那几条路（全局历史还原、本章历史换回、导入、TXT 导入）都在会话开着的时候调 `session.reloadWork()`，它在里面
    `queue.resetConfirmed()`：在途的回来时 epoch 对不上、既不 confirm 也不算失败；排在后面还没发的到点直接不发。~~`settle` 只比
    失败次数~~——它交回 `true`，采纳那条路照记已采纳，作品里却没有这一笔（修之前实跑：PATCH …/status adopted 照发）。
    这里直接调 `reloadWork()`：那几条路调的就是它，面板那一侧（还原框、导入框）和这里要问的事无关。切书那条路切之前先等链落定
    （`PackagePanel`），和采纳重不了叠。
  */
  /*
    ~~改正文（`text.replace`，`PUT /chapters/c3/text`）~~：正文两类搬到了后端（采纳搬到后端第 4 批，单子 order-adopt-b4），采纳那一笔不在这一头的写入链上了——
    换世界那一下（`resetConfirmed`）作废不了后端那一趟，后端那一本按它自己的锁先后来。这两条要问的是**写入链上那一笔采纳**被换世界作废，换成一类还走前端那条路
    的：改节拍范围（`beat.range`，`PATCH /beats/b6`）。
  */
  const rangeItem = (): ChangeItemView =>
    structuralItem({
      kind: "beat.range",
      target: { beatId: "b6" },
      payload: { beatId: "b6", rangeStart: 105, rangeEnd: 293 },
      base: { chapterId: "c3", rangeStart: 105, rangeEnd: 303 },
      rationale: "开头要慢一点",
    });
  const REPLACED = "作品刚被整个换过一次（还原或导入），这一条没有写进作品、也没有记成已采纳。";
  const gated = () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { gate, release };
  };
  const says = (rationale: string, text: string) =>
    waitFor(() => expect(within(rowOf(rationale)).getByText(text)).toBeInTheDocument());
  const statusPatched = (wire: Wire[], id = "i1") =>
    wire.some((one) => one.method === "PATCH" && one.url.includes(`/change-items/${id}/status`));

  it("采纳那一笔已经发出去、回包还没到时换世界：卡上说作品被换过，不记已采纳", async () => {
    const held = gated();
    const wire = openChangeList([rangeItem()], {
      reloaded: work,
      writeGate: (method, url) => (method === "PATCH" && url.includes("/beats/b6") ? held.gate : undefined),
    });
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/b6"))).toBe(true));
    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });
    await act(async () => {
      held.release();
      await held.gate;
    });
    await says("开头要慢一点", REPLACED);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 100));
    });
    expect(statusPatched(wire)).toBe(false);
  });

  it("采纳那一笔还排在别人后面没发时换世界：它到点不发了，卡上说作品被换过，不记已采纳", async () => {
    const held = gated();
    const wire = openChangeList([rangeItem()], {
      reloaded: work,
      writeGate: (method, url) => (method === "PUT" && url.includes("/chapters/c1/text") ? held.gate : undefined),
    });
    await screen.findByRole("button", { name: "应用" });
    // 作者别处的一笔先上链、回包压着：采纳那一笔排在它后面。
    act(() => {
      session().setDraftText("c1", "作者在别处敲的一句。");
      session().flushAllWrites();
    });
    await waitFor(() => expect(wire.some((one) => one.method === "PUT" && one.url.includes("/chapters/c1/text"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/b6"))).toBe(false);
    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });
    await act(async () => {
      held.release();
      await held.gate;
    });
    await says("开头要慢一点", REPLACED);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 100));
    });
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/b6"))).toBe(false);
    expect(statusPatched(wire)).toBe(false);
  });

  it("撤回那一笔在路上时换世界：卡上说作品被换过、撤回没写进去，不发 …/revert", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const held = gated();
    const item = structuralItem({
      kind: "beat.range",
      status: "adopted",
      application: {
        kind: "beatRange",
        beatId: "b6",
        before: { rangeStart: 105, rangeEnd: 293 },
        after: { rangeStart: 105, rangeEnd: 303 },
      },
    });
    const wire = openChangeList([item], {
      reloaded: work,
      writeGate: (method, url) => (method === "PATCH" && url.includes("/beats/b6") ? held.gate : undefined),
    });
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/b6"))).toBe(true));
    await act(async () => {
      expect(await session().reloadWork()).toBe(true);
    });
    await act(async () => {
      held.release();
      await held.gate;
    });
    await says(item.rationale, "作品刚被整个换过一次（还原或导入），撤回没有写进去。");
    expect(wire.some((one) => one.url.endsWith("/change-items/i1/revert"))).toBe(false);
  });
});

describe("fe-frozen2 D · 撤回那条路上接线层算槽号时抛了：卡上说一句，不卡在 busy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    接线层 `slotFor` / `chapterOrderFor` 那几个函数落点找不到就抛（「判定那一层本该先挡住」）。采纳读的是点击那一刻的作品
    （`applyToWork` 是那一次渲染的闭包），真路径上抛不出来；**撤回读的是最新的**（`latest.current.applyToWork`），而它在判定之后
    要等「撤回变更前」那个点打完——这段空档里落点没了，就抛。从前抛在 `void (async …)()` 里，`stop` 一次都不叫，卡一直 busy。

    造法：「南市火后」之后的「结案前夜」（t5）采纳时被挪进了「卷一 · 青绫」、排在「名册被点」后面；撤回要把它挪回「青绫案发」、
    排在「南市火后」（t4）后面。压住打点那一趟，这时把 t4 删掉——`slotFor("sf3", "t4")` 找不到落点。
  */
  it("撤回挪时间点：打点那一趟压着时它要排在后面的那一条被删了——写回之前的重判先挡住、说清原因（~~「写回作品那一步出了意外」~~），不发 …/revert", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let release: () => void = () => {};
    const historyGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const book: Work = {
      ...work,
      timeNodes: work.timeNodes.map((node) =>
        node.id === "t5" ? { ...node, parentId: "sf2", position: 2 } : node.id === "sf3" ? { ...node, position: 3 } : node,
      ),
    };
    const item = structuralItem({
      kind: "time.point.move",
      status: "adopted",
      application: {
        kind: "timePointMove",
        timeNodeId: "t5",
        before: { parentId: "sf3", siblings: ["t3", "t4", "t5"] },
        after: { parentId: "sf2", siblings: ["t1", "t2", "t5", "sf3"] },
      },
    });
    const wire = openChangeList([item], { historyGate }, book);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.includes("/history"))).toBe(true));
    await act(async () => {
      session().deleteTimeNode("t4");
      await new Promise((done) => setTimeout(done, 20));
    });
    await act(async () => {
      release();
      await historyGate;
    });

    // fe-stale-undo 起撤回写回之前重判，落点没了先被挡住、说清原因：~~「写回作品那一步出了意外，撤回没有写进去。」~~（接线层抛那一道
    // 兜底改在面板单测里直接让它抛，`ChangeListPanel.test.tsx`「撤回时 applyToWork 抛了」）。
    await waitFor(
      () =>
        expect(within(rowOf(item.rationale)).getByText("按下「撤回」之后这一处又被改过了，撤回没有写进去。看一眼再撤。")).toBeInTheDocument(),
    );
    expect(wire.some((one) => one.url.endsWith("/change-items/i1/revert"))).toBe(false);
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/time-nodes/t5/location"))).toBe(false);
  });
});

describe("fe-stale · 按下「应用」到真正写之间作品变了：写之前对着最新的作品重判", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    采纳按下去之后先打「应用变更前」那个历史点（一次往返），然后才写。~~写的时候用的是点击那一刻判出来的 apply，接线层也是点击
    那一刻那次渲染的闭包（槽号、整组先后照那时的作品算）~~——这段空档里作品被别处改过（另一张卡、作者自己），写进去的就是按旧作品
    算的：位置错一格、整组缺一章被后端拒、整章正文把刚改的字盖掉。这里把打点那一趟压住，趁这时从会话那一层改作品，再放行。
  */
  const STALE = "按下「应用」之后这一处又被改过了，这一条没有写进作品、也没有记成已采纳。看一眼再应用。";
  const hold = () => {
    let release: () => void = () => {};
    const historyGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      historyGate,
      release: () =>
        act(async () => {
          release();
          await historyGate;
          await new Promise((done) => setTimeout(done, 20));
        }),
    };
  };
  const pressApply = async (wire: Wire[]) => {
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.includes("/history"))).toBe(true));
  };
  const change = (run: () => unknown) =>
    act(async () => {
      await run();
      await new Promise((done) => setTimeout(done, 30));
    });
  const statusBody = (wire: Wire[]) => {
    const hit = wire.find((one) => one.method === "PATCH" && one.url.includes("/change-items/i1/status"));
    return hit === undefined ? null : (JSON.parse(hit.body ?? "{}") as Record<string, unknown>);
  };
  const says = (text: string) =>
    waitFor(() => expect(within(rowOf("第三章末尾这一处该动一下。")).getByText(text)).toBeInTheDocument());

  /** 把 `t3`「青绫抵司」从「青绫案发」挪进「卷一 · 青绫」、排在 `t2`「名册被点」后面。 */
  const moveT3 = () =>
    structuralItem({
      kind: "time.point.move",
      target: { id: "t3" },
      payload: { parent_id: "sf2", after_id: "t2" },
      base: { exists: true, id: "t3", parent_id: "sf3", after_id: null },
    });

  it("挪时间点 · 压着打点时「卷一 · 青绫」最前面新添了一条：照最新的那一组排，落在「名册被点」后面", async () => {
    const h = hold();
    const wire = openChangeList([moveT3()], { historyGate: h.historyGate });
    await pressApply(wire);
    let fresh = "";
    await change(() => {
      fresh = session().insertTimeNode("point", "sf2", 0);
    });
    await h.release();
    await adopted(wire, "i1");
    const sent = await sentBody(wire, "PUT", "/time-nodes/t3/location");
    expect(sent).toEqual({ parentId: "sf2", orderedSiblingIds: [fresh, "t1", "t2", "t3", "sf3"] });
  });

  it("挪时间点 · 压着打点时它要排在后面的「名册被点」被删了：停下说为什么，不挪、不记已采纳", async () => {
    const h = hold();
    const wire = openChangeList([moveT3()], { historyGate: h.historyGate });
    await pressApply(wire);
    await change(() => session().deleteTimeNode("t2"));
    await h.release();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 300));
    });
    await says(STALE);
    expect(wire.some((one) => one.url.includes("/time-nodes/t3/location"))).toBe(false);
    expect(statusBody(wire)).toBeNull();
  });

  /** 把卷一的 `c3`「青绫纸」挪到卷二、排在 `c7`「旧档重启」后面。 */
  const moveC3 = () =>
    structuralItem({
      kind: "chapter.move",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
      base: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "c5", "c6"] },
    });
  /** 真后端 `relocate_chapter`：整组得恰好是目标卷现在那几章（含它自己），不然 422。 */
  const completeGroup = (expected: readonly string[]) => (method: string, url: string, body: unknown) => {
    if (method !== "PUT" || !url.includes("/chapters/c3/location")) return undefined;
    const ids = (body as { orderedSiblingIds: string[] }).orderedSiblingIds;
    return ids.length === expected.length && ids.every((id) => expected.includes(id))
      ? undefined
      : { status: 422, body: { error: "constraint_violated", detail: "ordered sibling ids must be the complete target sibling group" } };
  };

  it.each([
    {
      name: "同卷新添了一章",
      change: () => session().addChapter({ id: "cX", volumeId: "v2", position: 3, title: "新章", text: "", outline: "" }),
      group: ["c7", "c3", "c8", "cY", "cX"],
    },
    {
      // 删的是另放进卷二的一章光章（没有节拍、没人引用）：删「认纸」的话桩回的账对不上、整笔回滚，它又回来了。
      name: "同卷删了一章",
      change: () => session().deleteChapter("cY", () => true),
      group: ["c7", "c3", "c8"],
    },
  ])("挪章 · 压着打点时卷二$name：带出去的是最新的那一整组，后端收下", async ({ change: run, group }) => {
    const h = hold();
    const withBare: Work = {
      ...work,
      chapters: [
        ...work.chapters,
        { id: "cY", volumeId: "v2", position: 2, title: "空着的一章", text: "", outline: "", wordCount: 0, version: 0, timePointId: null, beats: [] },
      ],
    };
    const wire = openChangeList([moveC3()], { historyGate: h.historyGate, replyWrite: completeGroup(group) }, withBare);
    await pressApply(wire);
    await change(run);
    await h.release();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 300));
    });
    const sent = wire.find((one) => one.method === "PUT" && one.url.includes("/chapters/c3/location"));
    await adopted(wire, "i1");
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({ volumeId: "v2", orderedSiblingIds: group });
  });

  const c3Text = work.chapters.find((one) => one.id === "c3")?.text ?? "";
  /*
    正文两类搬到了后端（采纳搬到后端第 4 批，单子 order-adopt-b4）：下面这几条问的空档换了地方。~~按下之后先打「应用变更前」那个点（一次往返），压着它改作品~~
    ——卡上「应用」不再先打点（点在后端那一趟里打），按下去先**落定**（`queue.settle`：合并器里压着的那一笔先发、在路上的等回包），再冻住这一章、交给后端；
    冻着的这一章作者敲不进字。所以作者那一路的空档是「字还压在防抖里就按了」：那一笔得先进后端，后端判、写的是存好之后那一份。别处（AI 那一路、另一个
    窗口）在后端改过、页面还没接到的那一种，替身那一本直接改（`backendNow().book`）。
  */
  it("正文 · 作者续的一句还压在防抖里就点「应用」：先存进后端再交给后端写，两样都在，没有被点击那一刻的整章盖掉", async () => {
    const OPENING = "雨落到第三更才停。";
    const FIRST = "三更过后，雨才歇了。";
    const item = structuralItem({
      kind: "text.replace",
      target: { chapter_id: "c3", anchor: OPENING },
      payload: { text: FIRST },
      base: { exists: true, chapter_id: "c3", text: c3Text },
    });
    const wire = openChangeList([item]);
    const apply = await screen.findByRole("button", { name: "应用" });
    act(() => {
      session().setDraftText("c3", `${c3Text}作者续的一句。`);
    });
    fireEvent.click(apply);
    await adoptedOnTextBackend(wire, "i1");
    // 先落定：作者那一笔 PUT 排在交给后端那一趟前面。
    const saved = wire.findIndex((one) => one.method === "PUT" && one.url.includes("/chapters/c3/text"));
    const handed = wire.findIndex((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"));
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(saved).toBeLessThan(handed);
    const both = `${c3Text.replace(OPENING, FIRST)}作者续的一句。`;
    expect(backendText("c3")).toBe(both);
    await waitFor(() => expect(textOnScreen("c3")).toBe(both));
    // 采纳记录只记这一条写的那一处（后端记的那一份，替身照抄 `adopt_text.record`）：「前」取的是后端判的那一刻（已经带着续的那一句）——~~按下那一刻~~的话
    // 「前后」一比，续的那一句也算进这一条里，撤回会连作者的字一起撤掉。不带句号断：记录逐字裁掉公共的头尾，句尾那个「。」和原文共用，会被裁掉。
    expect(item.application).toMatchObject({ kind: "chapter", chapterId: "c3" });
    expect(JSON.stringify(item.application)).not.toContain("作者续的一句");
    expect(within(rowOf("第三章末尾这一处该动一下。")).queryByText(STALE)).toBeNull();
  });

  /*
    fe-stale-undo ⓪（CONTROL 核 fe-stale 时那一刀：重判停下那一支 `finish(false, STALE.why)` 改成 `finish(false)`，0 红）。「一起采纳」停在第 1 步、说为什么。
    ~~打点压着时作者把第 1 步要改的那一句改掉了~~——正文搬到后端（第 4 批）以后作者那一路改不进冻着的章，判也在后端：别处在后端把第 1 步要改的那一句改掉了、
    页面还没接到，后端判成那一处不在，链停在第 1 步说后端那一句，第 2 步不交。
  */
  it("一起采纳 · 第 1 步要改的那一句在后端被别处改掉了（页面还没接到）：链停在第 1 步说后端那一句，第 2 步没交、没写", async () => {
    const OPENING = "雨落到第三更才停。";
    const FIRST = "三更过后，雨才歇了。";
    const SECOND = "三更过后，雨才歇了，檐下还在滴水。";
    const step = (id: string, position: number, anchor: string, text: string, base: string, why: string): ChangeItemView => ({
      id,
      versionRootId: id,
      versionNumber: 1,
      setId: "s1",
      position,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor },
      payload: { text },
      rationale: why,
      base: { exists: true, chapter_id: "c3", text: base },
      variantGroup: `g-${id}`,
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    });
    const a = step("sa", 0, OPENING, FIRST, c3Text, "开头要慢一点");
    const b = step("sb", 1, FIRST, SECOND, c3Text.replace(OPENING, FIRST), "补一个声音");
    const thread = {
      rounds: [
        {
          id: "stored-round-0",
          userMessage: "第 1 轮",
          assistantText: "提好了。",
          toolCalls: [a, b].map((item) => ({ name: "propose_text_change", args: {}, result: { message: "已记入清单", item } })),
        },
      ],
    };
    const wire = openChangeList([a, b], { thread });
    const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
    const card = (itemId: string) =>
      sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
    await waitFor(() => expect(sidebar().querySelector("[data-proposal-same-spot]")).not.toBeNull());
    fireEvent.click(
      within(sidebar().querySelector<HTMLElement>("[data-proposal-same-spot]") as HTMLElement).getByRole("button", {
        name: "展开这 2 条",
      }),
    );
    await waitFor(() => expect(card("sb")).not.toBeNull());
    // 别处（AI 那一路、另一个窗口）在后端改了这一句，页面还没接到。
    const elsewhere = c3Text.replace(OPENING, "雨一直没停。");
    const chapter = backendNow().book.chapters.find((one) => one.id === "c3");
    if (chapter === undefined) throw new Error("fixture broken: 没有第 3 章");
    chapter.text = elsewhere;
    backendNow().bump();
    fireEvent.click(within(card("sb") as HTMLElement).getByRole("button", { name: TOGETHER }));
    await waitFor(
      () =>
        expect(
          within(card("sb") as HTMLElement).getByText(`一起采纳停在第 1 步：${RESPONSE_SHAPE.sentences.textReplaceGone}。第 2 步没有写。`),
        ).toBeInTheDocument(),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(adoptPosts(wire)).toEqual([["sa"]]);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/change-items/"))).toBe(false);
    expect(backendText("c3")).toBe(elsewhere);
    expect(textOnScreen("c3")).not.toContain(SECOND);
  });

  it("原文不止一处 · 作者指了其中一处，点下去之前这一章在后端被别处改过：作者指的是那时候的第几处（指纹对不上），停下，不写", async () => {
    const TWICE = "火起。\n\n火起。";
    const twice: Work = {
      ...work,
      chapters: work.chapters.map((one) => (one.id === "c5" ? { ...one, text: TWICE } : one)),
    };
    const item = structuralItem({
      kind: "text.replace",
      target: { chapter_id: "c5", anchor: "火起。" },
      payload: { text: "火灭了。" },
      base: { exists: true, chapter_id: "c5", text: TWICE },
    });
    const wire = openChangeList([item], {}, twice);
    const picks = await screen.findAllByRole("button", { name: "就用这一处" });
    // 别处（AI 那一路、另一个窗口）在后端往前面插了一段，页面还没接到：作者指的「第二处」在后端那一份里已经不是那时候那一处的位置了。
    const moved = "火起。\n\n前面插进来一段。\n\n火起。";
    const chapter = backendNow().book.chapters.find((one) => one.id === "c5");
    if (chapter === undefined) throw new Error("fixture broken: 没有第 5 章");
    chapter.text = moved;
    backendNow().bump();
    fireEvent.click(picks[1]);
    // 交给后端的是第几处 + 按下那一刻这一章正文的指纹（CONTROL 11-26 定 A）；后端那一份对不上，回 `stale`，卡上说后端那一句。
    await waitFor(() => expect(adoptPosts(wire)).toEqual([["i1"]]));
    const sent = JSON.parse(String(wire.find((one) => one.url.endsWith("/change-items/adopt"))?.body)) as { seen: Record<string, AdoptSeen> };
    expect(sent.seen["i1"]).toEqual({ outcome: "ambiguous", occurrence: 1, textHash: await textHash(TWICE) });
    await says(RESPONSE_SHAPE.sentences.stale);
    expect(backendText("c5")).toBe(moved);
    expect(item.status).toBe("pending");
  });

  it("原文不止一处 · 作者指了第二处、后端那一份没变：照那一处写", async () => {
    const TWICE = "火起。\n\n火起。";
    const twice: Work = {
      ...work,
      chapters: work.chapters.map((one) => (one.id === "c5" ? { ...one, text: TWICE } : one)),
    };
    const item = structuralItem({
      kind: "text.replace",
      target: { chapter_id: "c5", anchor: "火起。" },
      payload: { text: "火灭了。" },
      base: { exists: true, chapter_id: "c5", text: TWICE },
    });
    const wire = openChangeList([item], {}, twice);
    fireEvent.click((await screen.findAllByRole("button", { name: "就用这一处" }))[1]);
    await adoptedOnTextBackend(wire, "i1");
    expect(backendText("c5")).toBe("火起。\n\n火灭了。");
    await waitFor(() => expect(session().planWork.chapters.find((one) => one.id === "c5")?.text).toBe("火起。\n\n火灭了。"));
    expect(item.status).toBe("adopted");
  });

  it("节拍范围 · 压着打点时作者在章首加了一句（范围跟着往后挪）：不按点击那一刻的绝对位置写，停下说为什么", async () => {
    const h = hold();
    const item = structuralItem({
      kind: "beat.range",
      target: { beatId: "b6" },
      payload: { beatId: "b6", rangeStart: 105, rangeEnd: 293 },
      base: { chapterId: "c3", rangeStart: 105, rangeEnd: 303 },
    });
    const wire = openChangeList([item], { historyGate: h.historyGate });
    await pressApply(wire);
    await change(() => session().setDraftText("c3", `前面加一句。${c3Text}`));
    const shifted = session().planWork.chapters.find((one) => one.id === "c3")?.beats.find((one) => one.id === "b6")?.range;
    await h.release();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 600));
    });
    await says(STALE);
    expect(wire.some((one) => one.method === "PATCH" && one.url.includes("/beats/b6"))).toBe(false);
    expect(statusBody(wire)).toBeNull();
    // 按钮回来：卡此刻摆的是「原文已变」，「覆盖应用」按得下——作者看过这一变，自己决定。
    expect(
      await waitFor(() => within(rowOf("第三章末尾这一处该动一下。")).getByRole("button", { name: "覆盖应用" })),
    ).toBeEnabled();
  });

  it("一起采纳 · 作者续的一句还压在防抖里就点：先存进后端，每一步都照后端此刻的正文写，续的那一句还在", async () => {
    const OPENING = "雨落到第三更才停。";
    const FIRST = "三更过后，雨才歇了。";
    const SECOND = "三更过后，雨才歇了，檐下还在滴水。";
    const step = (id: string, position: number, anchor: string, text: string, base: string, why: string): ChangeItemView => ({
      id,
      versionRootId: id,
      versionNumber: 1,
      setId: "s1",
      position,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor },
      payload: { text },
      rationale: why,
      base: { exists: true, chapter_id: "c3", text: base },
      variantGroup: `g-${id}`,
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    });
    const a = step("sa", 0, OPENING, FIRST, c3Text, "开头要慢一点");
    const b = step("sb", 1, FIRST, SECOND, c3Text.replace(OPENING, FIRST), "补一个声音");
    const thread = {
      rounds: [
        {
          id: "stored-round-0",
          userMessage: "第 1 轮",
          assistantText: "提好了。",
          toolCalls: [a, b].map((item) => ({ name: "propose_text_change", args: {}, result: { message: "已记入清单", item } })),
        },
      ],
    };
    const wire = openChangeList([a, b], { thread });
    const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
    const card = (itemId: string) =>
      sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
    await waitFor(() => expect(sidebar().querySelector("[data-proposal-same-spot]")).not.toBeNull());
    fireEvent.click(
      within(sidebar().querySelector<HTMLElement>("[data-proposal-same-spot]") as HTMLElement).getByRole("button", {
        name: "展开这 2 条",
      }),
    );
    await waitFor(() => expect(card("sb")).not.toBeNull());
    act(() => {
      session().setDraftText("c3", `${c3Text}作者续的一句。`);
    });
    fireEvent.click(within(card("sb") as HTMLElement).getByRole("button", { name: TOGETHER }));
    await adoptedOnTextBackend(wire, "sb");
    expect(adoptPosts(wire)).toEqual([["sa"], ["sb"]]);
    const saved = wire.findIndex((one) => one.method === "PUT" && one.url.includes("/chapters/c3/text"));
    const handed = wire.findIndex((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"));
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(saved).toBeLessThan(handed);
    const all = `${c3Text.replace(OPENING, SECOND)}作者续的一句。`;
    expect(backendText("c3")).toBe(all);
    await waitFor(() => expect(textOnScreen("c3")).toBe(all));
  });
});

describe("fe-stale-undo · 按下「撤回」到真正写回之间作品变了：写回之前对着最新的作品重判", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /*
    撤回先判（`assessUndo`）、再问、再打「撤回变更前」那个点（一次往返），然后才写回。~~写回用的是打点之前判出来的 apply~~——
    正文撤回那一份是按判定那一刻的正文算好的**整章**，打点那段空档里作者在这一章敲的字会被盖掉；改名、改纲那种整格写回，作者
    空档里刚改的那一格被撤没；挪动那几类落点变了就落到接线层抛（fe-frozen2 D 的兜底，卡上只说「出了意外」）。这里把打点那一趟
    压住，趁这时从会话那一层改作品，再放行。
  */
  const UNDO_STALE = "按下「撤回」之后这一处又被改过了，撤回没有写进去。看一眼再撤。";
  const hold = () => {
    let release: () => void = () => {};
    const historyGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      historyGate,
      release: () =>
        act(async () => {
          release();
          await historyGate;
          await new Promise((done) => setTimeout(done, 20));
        }),
    };
  };
  const change = (run: () => unknown) =>
    act(async () => {
      await run();
      await new Promise((done) => setTimeout(done, 30));
    });
  const pressUndo = async (wire: Wire[]) => {
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.includes("/history"))).toBe(true));
  };
  const reverted = (wire: Wire[]) => wire.some((one) => one.url.endsWith("/change-items/i1/revert"));
  const says = (text: string) =>
    waitFor(() => expect(within(rowOf("第三章末尾这一处该动一下。")).getByText(text)).toBeInTheDocument());
  const settle = () =>
    act(async () => {
      await new Promise((done) => setTimeout(done, 400));
    });
  const c3Text = work.chapters.find((one) => one.id === "c3")?.text ?? "";
  const OPENING = "雨落到第三更才停。";
  const FIRST = "三更过后，雨才歇了。";

  /*
    正文撤回搬到了后端（第 4 批，单子 order-adopt-b4）：~~打点压着时作者在这一章续了一句~~——撤回不再先打「撤回变更前」那个点（后端那一趟里打），按下去先落定、
    冻住这一章再 `POST …/undo`。作者那一路的空档是「字还压在防抖里就按了撤回」：那一笔先进后端，后端照存好之后那一份撤掉这一处。
  */
  it("正文 · 作者续的一句还压在防抖里就点「撤回」：先存进后端，后端写回的是那一份去掉这一处，续的那一句还在", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const adoptedText = c3Text.replace(OPENING, FIRST);
    const book: Work = {
      ...work,
      chapters: work.chapters.map((one) => (one.id === "c3" ? { ...one, text: adoptedText } : one)),
    };
    const item = structuralItem({
      kind: "text.replace",
      target: { chapter_id: "c3", anchor: OPENING },
      payload: { text: FIRST },
      base: { exists: true, chapter_id: "c3", text: c3Text },
      status: "adopted",
      application: {
        kind: "chapter",
        chapterId: "c3",
        before: "雨落到第三更才停",
        after: "三更过后，雨才歇了",
        contextBefore: "",
        contextAfter: "。沈砚站在巡夜司",
      },
    });
    const wire = openChangeList([item], {}, book);
    const undo = await screen.findByRole("button", { name: "撤回" });
    act(() => {
      session().setDraftText("c3", `${adoptedText}作者续的一句。`);
    });
    fireEvent.click(undo);
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/change-items/i1/undo"))).toBe(true));
    const saved = wire.findIndex((one) => one.method === "PUT" && one.url.includes("/chapters/c3/text"));
    const handed = wire.findIndex((one) => one.method === "POST" && one.url.endsWith("/change-items/i1/undo"));
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(saved).toBeLessThan(handed);
    const back = `${c3Text}作者续的一句。`;
    expect(backendText("c3")).toBe(back);
    await waitFor(() => expect(textOnScreen("c3")).toBe(back));
    expect(reverted(wire)).toBe(false);
    expect(item.status).toBe("pending");
  });

  it("挪时间点 · 打点时它原来排在后面的那一条被删了：停下说为什么，不写回、不发 …/revert", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const h = hold();
    const book: Work = {
      ...work,
      timeNodes: work.timeNodes.map((node) =>
        node.id === "t5" ? { ...node, parentId: "sf2", position: 2 } : node.id === "sf3" ? { ...node, position: 3 } : node,
      ),
    };
    const item = structuralItem({
      kind: "time.point.move",
      status: "adopted",
      application: {
        kind: "timePointMove",
        timeNodeId: "t5",
        before: { parentId: "sf3", siblings: ["t3", "t4", "t5"] },
        after: { parentId: "sf2", siblings: ["t1", "t2", "t5", "sf3"] },
      },
    });
    const wire = openChangeList([item], { historyGate: h.historyGate }, book);
    await pressUndo(wire);
    await change(() => session().deleteTimeNode("t4"));
    await h.release();
    await says(UNDO_STALE);
    await settle();
    expect(reverted(wire)).toBe(false);
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/time-nodes/t5/location"))).toBe(false);
  });

  it("挪章 · 打点时它原来排在后面的那一章被删了：停下说为什么，不写回、不发 …/revert", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const h = hold();
    // 卷一另放一章光章「空着的一章」（cZ，没有节拍、没人引用：删它时桩回的账对得上）；采纳时把「火班」（c5）从它后面挪进了卷二。
    const book: Work = {
      ...work,
      chapters: [
        ...work.chapters.map((one) =>
          one.id === "c5"
            ? { ...one, volumeId: "v2", position: 1 }
            : one.id === "c8"
              ? { ...one, position: 2 }
              : one.id === "c6"
                ? { ...one, position: 5 }
                : one,
        ),
        { id: "cZ", volumeId: "v1", position: 4, title: "空着的一章", text: "", outline: "", wordCount: 0, version: 0, timePointId: null, beats: [] },
      ],
    };
    const item = structuralItem({
      kind: "chapter.move",
      status: "adopted",
      application: {
        kind: "chapterMove",
        chapterId: "c5",
        before: { volumeId: "v1", siblings: ["c1", "c2", "c3", "c4", "cZ", "c5", "c6"] },
        after: { volumeId: "v2", siblings: ["c7", "c5", "c8"] },
      },
    });
    const wire = openChangeList([item], { historyGate: h.historyGate }, book);
    await pressUndo(wire);
    await change(() => session().deleteChapter("cZ", () => true));
    await h.release();
    await says(UNDO_STALE);
    await settle();
    expect(reverted(wire)).toBe(false);
    expect(wire.some((one) => one.method === "PUT" && one.url.includes("/chapters/c5/location"))).toBe(false);
  });

  /*
    ~~「改章名 · 打点时作者又把这一章改了个名」「改章纲 · 打点时作者又改了这一章的章纲」：停下说为什么、不发 …/revert~~——改章名、改章纲搬到了后端
    （采纳搬到后端第 3 批，单子 order-adopt-b3），撤回调 `POST …/undo`，页面不打点、不写回、不重判：「按下撤回到写回之间那一格又被改了」由后端判
    （判撤回之后、写回之前作者的保存落库 → 那一笔底稿对不上、一个字不写，回 `modified`，`backend/tests/test_adopt_b3.py` 的
    `test_author_save_landing_between_undo_check_and_write_back_is_not_overwritten`），卡上照 `modified` 说「已经修改，无法撤回」（`adopt-remote.test.tsx`）。
    老路这一套（打点之后对着最新的作品重判）由上面正文、挪时间点、挪章那几条接着守。
  */

});

/* ==========================================================================
 * 设定卡的分类那五类（`card_category.*`，D，作者 10-14）：在真挂载点上采纳、撤回，断真的发出去的那几条 HTTP
 * ========================================================================== */

describe("采纳 / 撤回 · 设定卡的分类（D，作者 10-14）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const REALM: FieldDef = {
    id: "f-realm",
    name: "境界",
    type: "single",
    options: [
      { id: "o-lian", label: "练气" },
      { id: "o-jin", label: "金丹" },
    ],
  };
  const REALM_LIAN_ONLY: FieldDef = { ...REALM, options: [{ id: "o-lian", label: "练气" }] };
  const SIDE: FieldDef = { id: "f-side", name: "阵营", type: "text", options: [] };
  const GRADE: FieldDef = { id: "f-grade", name: "品阶", type: "text", options: [] };
  const NEW_ID = "01ARZ3NDEKTSV4RRFFQ69G5CAT";

  /** 样例书上补几样：「人物」带描述、模板、两格字段，沈砚两格都填了；另加一个一张卡都没用的「空分类」排在最后。 */
  const CATEGORY_BOOK: Work = {
    ...work,
    cardCategories: [
      ...work.cardCategories.map((one) =>
        one.id === "cat-person" ? { ...one, description: "人物卡", template: "外貌：", fields: [REALM, SIDE] } : one,
      ),
      { id: "cat-empty", kind: "concept", name: "空分类", template: "", position: 4, description: "旧分类", fields: [] },
    ],
    concepts: work.concepts.map((card) =>
      card.id === "k1" ? { ...card, fieldValues: { "f-realm": { "": "o-jin" }, "f-side": { "": "正派" } } } : card,
    ),
  };
  const isRevert = (one: Wire) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert");
  const categoryIn = (id: string) => session().planWork.cardCategories.find((one) => one.id === id);
  /** 建分类、删分类回包要的那两格（后端 `create_category` / `delete_category`）；别的写照常回 `{revision}`。 */
  const categoryReplies = {
    replyWrite: (method: string, url: string, body: unknown) => {
      if (method === "POST" && new URL(url, "http://x").pathname.endsWith("/card-categories")) {
        return { status: 200, body: { revision: 1, id: (body as { id?: string }).id ?? "minted" } };
      }
      if (method === "DELETE" && url.includes("/card-categories/")) return { status: 200, body: { revision: 1, cleared: 0 } };
      return undefined;
    },
  };
  const position = (wire: Wire[], test: (one: Wire) => boolean) => wire.findIndex(test);

  it("新建（名单里的类）：交给后端（POST /change-items/adopt），接书之后新分类在本地、卡上有「撤回」", async () => {
    const item = structuralItem({
      kind: "card_category.add",
      target: { card_kind: "concept", after_id: "cat-person" },
      payload: { id: NEW_ID, name: "法器", description: "拿在手里用的", template: "来历：", fields: [GRADE] },
      base: { siblings: ["cat-person", "cat-faction", "cat-object", "cat-place", "cat-empty"] },
    });
    const after: Work = {
      ...CATEGORY_BOOK,
      cardCategories: [
        CATEGORY_BOOK.cardCategories[0],
        { id: NEW_ID, kind: "concept", name: "法器", template: "来历：", position: 1, description: "拿在手里用的", fields: [GRADE] },
        ...CATEGORY_BOOK.cardCategories.slice(1).map((one, idx) => (one.kind === "concept" ? { ...one, position: idx + 2 } : one)),
      ],
    };
    const wire = openChangeList(
      [item],
      {
        ...categoryReplies,
        remote: { book: after, application: { kind: "cardCategoryAdd", categoryId: NEW_ID, cardKind: "concept", afterId: "cat-person", name: "法器" } },
      },
      CATEGORY_BOOK,
    );
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.url.includes("/card-categories"))).toBe(false);
    await waitFor(() => expect(categoryIn(NEW_ID)).toMatchObject({ name: "法器", description: "拿在手里用的", template: "来历：", fields: [GRADE] }));
    expect(await screen.findByRole("button", { name: "撤回" })).toBeInTheDocument();
  });

  it("撤回新建（名单里的类）：交给后端（POST …/undo），接书之后本地没了那个分类", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const book: Work = {
      ...CATEGORY_BOOK,
      cardCategories: [
        ...CATEGORY_BOOK.cardCategories,
        { id: NEW_ID, kind: "concept", name: "法器", template: "来历：", position: 5, description: "拿在手里用的", fields: [GRADE] },
      ],
    };
    const item = structuralItem({
      kind: "card_category.add",
      target: { card_kind: "concept", after_id: "cat-person" },
      payload: { id: NEW_ID, name: "法器", description: "拿在手里用的", template: "来历：", fields: [GRADE] },
      base: { siblings: [] },
      status: "adopted",
      application: { kind: "cardCategoryAdd", categoryId: NEW_ID, cardKind: "concept", afterId: "cat-person", name: "法器" },
    });
    const wire = openChangeList([item], { ...categoryReplies, remote: { book: CATEGORY_BOOK } }, book);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await undoneOnBackend(wire);
    await waitFor(() => expect(categoryIn(NEW_ID)).toBeUndefined());
  });

  const RENAMED_PLACE: Work = {
    ...CATEGORY_BOOK,
    cardCategories: CATEGORY_BOOK.cardCategories.map((one) => (one.id === "cat-place" ? { ...one, name: "场所" } : one)),
    concepts: CATEGORY_BOOK.concepts.map((card) => (card.id === "k4" ? { ...card, type: "场所" } : card)),
  };
  const RENAME_PLACE = { kind: "cardCategoryRename", categoryId: "cat-place", before: { name: "地点" }, after: { name: "场所" } };

  /*
    ~~「改名：PATCH 只带名字，用它的卡跟着改名；撤回改回旧名」~~：改分类名搬到了后端（采纳搬到后端第 3 批，单子 order-adopt-b3）。只写名字、用旧名的卡在同一个
    事务里跟着改名，是后端那一笔的事（`update_category`、`backend/tests/test_adopt_b3.py`）；页面接书。
  */
  it("改名（名单里的类）：交给后端（POST /change-items/adopt），页面不发 PATCH /card-categories；接书之后本地那个分类是新名字、用它的卡跟着是新名字", async () => {
    const item = structuralItem({
      kind: "card_category.rename",
      target: { id: "cat-place", card_kind: "concept" },
      payload: { name: "场所" },
      base: { exists: true, name: "地点", cards: 1 },
    });
    const wire = openChangeList([item], { ...categoryReplies, remote: { book: RENAMED_PLACE, application: RENAME_PLACE } }, CATEGORY_BOOK);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && one.url.includes("/card-categories"))).toBe(false);
    await waitFor(() => expect(categoryIn("cat-place")?.name).toBe("场所"));
    expect(session().planWork.concepts.find((one) => one.id === "k4")?.type).toBe("场所");
  });

  // ~~「撤回改名：改回旧名，在 …/revert 之前」~~：撤回改分类名搬到了后端（同上一条），页面接书。
  it("撤回改名（名单里的类）：交给后端（POST …/undo），页面不发 PATCH /card-categories、不记账；接书之后分类和用它的卡都回到旧名", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const item = structuralItem({
      kind: "card_category.rename",
      target: { id: "cat-place", card_kind: "concept" },
      payload: { name: "场所" },
      base: { exists: true, name: "地点", cards: 1 },
      status: "adopted",
      application: RENAME_PLACE,
    });
    const wire = openChangeList([item], { ...categoryReplies, remote: { book: CATEGORY_BOOK } }, RENAMED_PLACE);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await undoneOnBackend(wire);
    expect(wire.some((one) => one.method !== "GET" && one.url.includes("/card-categories"))).toBe(false);
    await waitFor(() => expect(categoryIn("cat-place")?.name).toBe("地点"));
    expect(session().planWork.concepts.find((one) => one.id === "k4")?.type).toBe("地点");
  });

  it("挪：PUT 这一类整份先后；采纳记录两侧是 {siblings}", async () => {
    const item = structuralItem({
      kind: "card_category.move",
      target: { id: "cat-place", card_kind: "concept" },
      payload: { after_id: null },
      base: { siblings: ["cat-person", "cat-faction", "cat-object", "cat-place", "cat-empty"] },
    });
    const wire = openChangeList([item], categoryReplies, CATEGORY_BOOK);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adopted(wire, "i1");
    expect(await sentBody(wire, "PUT", "/card-categories/order")).toEqual({
      kind: "concept",
      ids: ["cat-place", "cat-person", "cat-faction", "cat-object", "cat-empty"],
    });
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "cardCategoryMove",
      categoryId: "cat-place",
      before: { siblings: ["cat-person", "cat-faction", "cat-object", "cat-place", "cat-empty"] },
      after: { siblings: ["cat-place", "cat-person", "cat-faction", "cat-object", "cat-empty"] },
    });
  });

  it("删：DELETE 那个分类；采纳记录连描述、模板、字段和它排第几一起记", async () => {
    const item = structuralItem({
      kind: "card_category.remove",
      target: { id: "cat-empty", card_kind: "concept" },
      payload: {},
      base: { exists: true, name: "空分类", description: "旧分类", template: "", fields: [], position: 4 },
    });
    const wire = openChangeList([item], categoryReplies, CATEGORY_BOOK);
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await adopted(wire, "i1");
    expect(wire.some((one) => one.method === "DELETE" && one.url.includes("/card-categories/cat-empty"))).toBe(true);
    expect(categoryIn("cat-empty")).toBeUndefined();
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "cardCategoryRemove",
      categoryId: "cat-empty",
      cardKind: "concept",
      name: "空分类",
      description: "旧分类",
      template: "",
      fields: [],
      position: 4,
    });
  });

  it("撤回删分类：照原 id、原样建回来，放回原来那一格（POST 之后跟一笔 PUT order），都在 …/revert 之前", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const book: Work = {
      ...CATEGORY_BOOK,
      cardCategories: CATEGORY_BOOK.cardCategories
        .filter((one) => one.id !== "cat-place")
        .map((one) => (one.position > 3 ? { ...one, position: one.position - 1 } : one)),
      concepts: CATEGORY_BOOK.concepts.map((card) => (card.id === "k4" ? { ...card, type: "" } : card)),
    };
    const item = structuralItem({
      kind: "card_category.remove",
      target: { id: "cat-place", card_kind: "concept" },
      payload: {},
      base: { exists: true, name: "地点", description: "", template: "", fields: [], position: 3 },
      status: "adopted",
      application: {
        kind: "cardCategoryRemove",
        categoryId: "cat-place",
        cardKind: "concept",
        name: "地点",
        description: "城里的地方",
        template: "方位：",
        fields: [SIDE],
        position: 3,
      },
    });
    const wire = openChangeList([item], categoryReplies, book);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const created = position(wire, (one) => one.method === "POST" && new URL(one.url, "http://x").pathname.endsWith("/card-categories"));
    expect(created, "分类没有建回来").toBeGreaterThan(-1);
    expect(JSON.parse(wire[created].body ?? "{}")).toEqual({
      kind: "concept",
      name: "地点",
      template: "方位：",
      id: "cat-place",
      description: "城里的地方",
      fields: [SIDE],
    });
    const ordered = position(wire, (one) => one.method === "PUT" && one.url.includes("/card-categories/order"));
    expect(ordered).toBeGreaterThan(created);
    expect(JSON.parse(wire[ordered].body ?? "{}")).toEqual({
      kind: "concept",
      ids: ["cat-person", "cat-faction", "cat-object", "cat-place", "cat-empty"],
    });
    expect(ordered).toBeLessThan(position(wire, isRevert));
  });

  it("改正文模板：PATCH 只带模板（走合并器，落定才记）；采纳记录前后是那一格", async () => {
    const item = structuralItem({
      kind: "card_category.settings",
      target: { id: "cat-person", card_kind: "concept" },
      payload: { template: "外貌：\n来历：" },
      base: { exists: true, name: "人物", description: "人物卡", template: "外貌：", fields: [REALM, SIDE] },
    });
    const wire = openChangeList([item], categoryReplies, CATEGORY_BOOK);
    await screen.findByRole("button", { name: "应用" });
    // 卡上是那一段字的前后（同章纲那一类，收着时是改动那一截），提议加的那一行在卡上。
    expect(rowOf(item.rationale).textContent).toContain("来历：");
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await adopted(wire, "i1");
    expect(await sentBody(wire, "PATCH", "/card-categories/cat-person")).toEqual({ template: "外貌：\n来历：" });
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "cardCategorySettings",
      categoryId: "cat-person",
      before: { template: "外貌：" },
      after: { template: "外貌：\n来历：" },
      droppedValues: [],
    });
  });

  /*
    ~~采纳带 dropValues 发~~（EXP-BATCH4 P2 推翻，理由同故事线那一条「换模板会清掉值」）：卡上那一句照现在的书现算，点「应用」先不带
    `dropValues`，后端 409 就照回包问作者；取消一格不清、不记账，这一条留待处理。提议里冻住的 `base.impact` 只有「阵营」那一格（过时的）。
  */
  it("改字段表会清掉值：卡上照现在的书说清会清掉几张卡；点「应用」先问，取消一格不清、不记账、不挂横条，卡还待处理；再点、点「删掉」才带 dropValues 重发，本地那几格跟着清；记录逐格记原来的值", async () => {
    const drop = {
      cards: 1,
      fields: [{ id: "f-side", name: "阵营", cards: 1 }],
      options: [{ fieldId: "f-realm", fieldName: "境界", optionId: "o-jin", label: "金丹", cards: 1 }],
    };
    const item = structuralItem({
      kind: "card_category.settings",
      target: { id: "cat-person", card_kind: "concept" },
      payload: { fields: [REALM_LIAN_ONLY] },
      base: {
        exists: true,
        name: "人物",
        description: "人物卡",
        template: "外貌：",
        fields: [REALM, SIDE],
        impact: { cards: 1, fields: [{ id: "f-side", name: "阵营", cards: 1 }], options: [] },
      },
    });
    /** 书里那一刻的分类清单：409 那一笔一个字不写，带 `dropValues` 那一笔成了才换（同真后端）。 */
    let truth = CATEGORY_BOOK.cardCategories;
    const replies = fieldDropReplies("/card-categories/cat-person", drop, (method, url, body) => {
      const confirmed = (body ?? {}) as { dropValues?: boolean };
      if (method === "PATCH" && new URL(url, "http://x").pathname === "/api/card-categories/cat-person" && confirmed.dropValues === true) {
        truth = truth.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM_LIAN_ONLY] } : one));
      }
      return categoryReplies.replyWrite(method, url, body);
    });
    const wire = openChangeList([item], { ...replies, cardCategories: () => truth }, CATEGORY_BOOK);
    await screen.findByRole("button", { name: "应用" });
    await waitFor(() => expect(rowOf(item.rationale).textContent).toContain("会清掉 1 张卡上的值：「阵营」1 张卡、「境界」的选项「金丹」1 张卡"));
    const k1 = () => session().planWork.concepts.find((one) => one.id === "k1")?.fieldValues;

    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    const asked = await screen.findByRole("alertdialog", { name: "删掉有值的字段" });
    expect(asked).toHaveTextContent("1 张卡上有这一格的值，删掉会一起清掉：「阵营」1 张、「境界」的选项「金丹」1 张。");
    const beforeCancel = wire.length;
    fireEvent.click(within(asked).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(rowOf(item.rationale).textContent).toContain("这一条没有写进作品、也没有记成已采纳。"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(bodiesTo(wire, "PATCH", "/card-categories/cat-person")).toEqual([{ fields: [REALM_LIAN_ONLY] }]);
    expect(k1()).toEqual({ "f-realm": { "": "o-jin" }, "f-side": { "": "正派" } });
    // 分类清单（点「应用」时先乐观换成了新字段表）不在写入链的槽里，失败都靠取消以后那一读回滚（`refreshCardCategories`）：读回来是书里那一刻的
    // 「境界 + 阵营」。读回来之前卡上一度是「已经变过」（清单还是新字段表），读回来以后「应用」回来。真后端那一路同样守在 `e2e/card-category-tool.spec.ts`。
    await waitFor(() => expect(categoryIn("cat-person")?.fields).toEqual([REALM, SIDE]));
    expect(wire.slice(beforeCancel).some((one) => one.method === "GET" && new URL(one.url, "http://x").pathname === "/api/card-categories")).toBe(true);
    expect(wire.some((one) => one.url.includes("/change-items/i1/status"))).toBe(false);
    expect(screen.queryByRole("button", { name: "重试保存" })).toBeNull();

    fireEvent.click(within(rowOf(item.rationale)).getByRole("button", { name: "应用" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删掉有值的字段" })).getByRole("button", { name: "删掉" }));
    await adopted(wire, "i1");
    expect(bodiesTo(wire, "PATCH", "/card-categories/cat-person")).toEqual([
      { fields: [REALM_LIAN_ONLY] },
      { fields: [REALM_LIAN_ONLY] },
      { fields: [REALM_LIAN_ONLY], dropValues: true },
    ]);
    expect(k1()).toEqual({});
    await waitFor(() => expect(categoryIn("cat-person")?.fields).toEqual([REALM_LIAN_ONLY]));
    const status = await sentBody(wire, "PATCH", "/change-items/i1/status");
    expect(status["application"]).toEqual({
      kind: "cardCategorySettings",
      categoryId: "cat-person",
      before: { fields: [REALM, SIDE] },
      after: { fields: [REALM_LIAN_ONLY] },
      droppedValues: [
        { cardKind: "concept", cardId: "k1", fieldId: "f-realm", timePointId: null, value: "o-jin" },
        { cardKind: "concept", cardId: "k1", fieldId: "f-side", timePointId: null, value: "正派" },
      ],
    });
  });

  it("撤回改字段表：先写回原来的字段表，再把清掉的那几格写回那张卡（PUT field-values），都在 …/revert 之前；本地那几格回来了", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const book: Work = {
      ...CATEGORY_BOOK,
      cardCategories: CATEGORY_BOOK.cardCategories.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM_LIAN_ONLY] } : one)),
      concepts: CATEGORY_BOOK.concepts.map((card) => (card.id === "k1" ? { ...card, fieldValues: {} } : card)),
    };
    const item = structuralItem({
      kind: "card_category.settings",
      target: { id: "cat-person", card_kind: "concept" },
      payload: { fields: [REALM_LIAN_ONLY] },
      base: { exists: true, name: "人物", description: "人物卡", template: "外貌：", fields: [REALM, SIDE] },
      status: "adopted",
      application: {
        kind: "cardCategorySettings",
        categoryId: "cat-person",
        before: { fields: [REALM, SIDE] },
        after: { fields: [REALM_LIAN_ONLY] },
        droppedValues: [
          { cardKind: "concept", cardId: "k1", fieldId: "f-realm", timePointId: null, value: "o-jin" },
          { cardKind: "concept", cardId: "k1", fieldId: "f-side", timePointId: null, value: "正派" },
        ],
      },
    });
    const wire = openChangeList([item], categoryReplies, book);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(wire.some(isRevert), "撤回没有记账").toBe(true));
    const fields = position(wire, (one) => one.method === "PATCH" && one.url.endsWith("/card-categories/cat-person"));
    const cells = position(wire, (one) => one.method === "PUT" && one.url.endsWith("/cards/concept/k1/field-values"));
    expect(fields, "字段表没有写回").toBeGreaterThan(-1);
    expect(JSON.parse(wire[fields].body ?? "{}")).toEqual({ fields: [REALM, SIDE] });
    expect(cells, "清掉的那几格没有写回").toBeGreaterThan(fields);
    expect(JSON.parse(wire[cells].body ?? "{}")).toEqual({ timePointId: null, values: { "f-realm": "o-jin", "f-side": "正派" } });
    expect(cells).toBeLessThan(position(wire, isRevert));
    expect(session().planWork.concepts.find((one) => one.id === "k1")?.fieldValues).toEqual({
      "f-realm": { "": "o-jin" },
      "f-side": { "": "正派" },
    });
  });
});

/*
  EXP-BATCH4 P5（CONTROL 定「采纳跟着预览走」）：两条「新添一章」都挂在卷二 c7 后面，甲在前、乙在后（各一轮）。~~乙插在 c7 紧后面、落成 c7 → 乙 → 甲~~。
  写进书那一笔跳过前面那张卡建的那一行；**采纳记录照旧记提议里那一格锚点**：后端核记录要 `afterId` 和提议一样（`change_set.py` 的 `chapterAdd` 那一支），
  记成跳过以后的那一章就 422、条目挂在待处理（e2e 真后端头一回就红在这里）。
*/
describe("采纳 · 同一个锚点后面挂着两条新添一章（EXP-BATCH4 P5）", () => {
  const add = (id: string, chapterId: string, title: string, position: number): ChangeItemView =>
    structuralItem({
      id,
      versionRootId: id,
      variantGroup: `g-${id}`,
      position,
      kind: "chapter.add",
      target: { volumeId: "v2", afterId: "c7" },
      payload: { chapterId, volumeId: "v2", afterId: "c7", title, text: "", outline: "" },
      base: {},
    });
  const adoptCalls = (wire: Wire[]) =>
    wire
      .filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))
      .flatMap((one) => ((JSON.parse(String(one.body ?? "{}")) as { itemIds?: string[] }).itemIds ?? []));
  const volumeTwo = () =>
    session()
      .planWork.chapters.filter((one) => one.volumeId === "v2")
      .sort((a, b) => a.position - b.position)
      .map((one) => one.id);

  // 新添一章搬到了后端（第 2 批）：同锚点跳过前面已采纳的卡由后端 `_after_earlier_cards` 算（`backend/tests/test_adopt_b2.py` 咬住）；这一头逐条交给后端并接书。
  it("按卡的先后（名单里的类）：逐条交给后端（POST /change-items/adopt），接书后落成 c7 → 甲 → 乙 → c8", async () => {
    const withC9: Work = {
      ...work,
      chapters: [
        ...work.chapters.map((one) => (one.id === "c8" ? { ...one, position: 2 } : one)),
        { id: "c9", volumeId: "v2", position: 1, title: "甲", text: "", wordCount: 0, version: 1, outline: "", beats: [], timePointId: null },
      ],
    };
    const withBoth: Work = {
      ...work,
      chapters: [
        ...work.chapters.map((one) => (one.id === "c8" ? { ...one, position: 3 } : one)),
        { id: "c9", volumeId: "v2", position: 1, title: "甲", text: "", wordCount: 0, version: 1, outline: "", beats: [], timePointId: null },
        { id: "c10", volumeId: "v2", position: 2, title: "乙", text: "", wordCount: 0, version: 1, outline: "", beats: [], timePointId: null },
      ],
    };
    const wire = openChangeList([add("i1", "c9", "甲", 0), add("i2", "c10", "乙", 1)], {
      remote: {
        onAdopt: (id) =>
          id === "i1"
            ? { book: withC9, application: { kind: "chapterAdd", chapterId: "c9", volumeId: "v2", afterId: "c7", title: "甲", text: "", outline: "" } }
            : { book: withBoth, application: { kind: "chapterAdd", chapterId: "c10", volumeId: "v2", afterId: "c7", title: "乙", text: "", outline: "" } },
      },
    });
    const [first] = await screen.findAllByRole("button", { name: "应用" });
    fireEvent.click(first);
    await waitFor(() => expect(adoptCalls(wire)).toEqual(["i1"]));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "应用" })).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(adoptCalls(wire)).toEqual(["i1", "i2"]));

    await waitFor(() => expect(volumeTwo()).toEqual(["c7", "c9", "c10", "c8"]));
    expect(wire.filter((one) => one.method === "POST" && new URL(one.url, "http://x").pathname === "/api/chapters")).toEqual([]);
  });
});

/*
  EXP-BATCH4 单 18 · P1（作者 11-03「按建议派」）：AI 提的「删时间点 / 删文件夹」和作者自己删一样——卡上按 `timeDeleteAccount` 列全（文件夹点名里面的点，
  ~~也叫「时间点删除」~~），采纳前走作者自己删时那一个确认框（`remote.gate`，同删章）。~~卡上只写「整条 → 删除」、采纳不问~~：后端删整棵子树、那几刻的
  快照和字段值、清登场 / 退场、解开计划节点 / 对应正文 / 章的钉，一个字没提。

  数照 exp 子代理在同一份夹具上量的（`exp-batch4-evidence/f/tp_remove.out.json` 的 sf2），不照这一单的函数抄：「卷一 · 青绫」= 里面 5 个时间点 + 1 个
  文件夹，6 个计划节点、4 处对应正文、3 章、3 张卡的快照、3 张卡的登场 / 退场。
*/
describe("采纳 · 删时间点 / 连内容删文件夹（EXP-BATCH4 P1）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const removeItem = (id: string, title: string): ChangeItemView =>
    structuralItem({ kind: "time.point.remove", target: { id }, payload: {}, base: { exists: true, title } });

  /** 作者自己在时间轴里连内容删「卷一 · 青绫」时那个框（`variants/time-delete.test.tsx` 照屏幕上点出来的同一份）。 */
  const FOLDER_CONFIRM = [
    "连同「卷一 · 青绫」里的全部时间点一起删除？",
    "",
    "里面的 5 个时间点一起删除：入司夜、名册被点、青绫抵司、南市火后、结案前夜；还有 1 个文件夹：青绫案发。",
    "",
    "会受影响：",
    "  6 个计划节点的对应时间会被清空",
    "  4 处对应正文的对应时间会被清空",
    "  3 个章节钉住的时间点会被清空",
    "  3 张设定/关系卡在这几刻的快照会被删除",
    "  0 张设定/关系卡在这几刻写的 0 格字段值会被删除",
    "  3 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
    "",
    "初始描述、初始字段值不受影响。",
  ];

  /** 卡上那几行（收着、展开都挂同一组钩子；收着时一行一个 span）。 */
  const cardSays = () => ({
    members: [...new Set(Array.from(document.querySelectorAll("[data-time-members]")).map((one) => one.textContent ?? ""))],
    effects: [...new Set(Array.from(document.querySelectorAll("[data-time-effect]")).map((one) => one.textContent ?? ""))],
  });

  it("删文件夹：卡上点名里面的 5 个时间点和 1 个文件夹，会受影响的那几样一样一行（0 的不写），每一行都是作者自己删时框里那一行", async () => {
    openChangeList([removeItem("sf2", "卷一 · 青绫")]);
    await screen.findByRole("button", { name: "应用" });
    const said = cardSays();
    expect(said.members).toEqual(["里面的 5 个时间点一起删除：入司夜、名册被点、青绫抵司、南市火后、结案前夜；还有 1 个文件夹：青绫案发"]);
    expect(said.effects).toEqual([
      "6 个计划节点的对应时间会被清空",
      "4 处对应正文的对应时间会被清空",
      "3 个章节钉住的时间点会被清空",
      "3 张设定/关系卡在这几刻的快照会被删除",
      "3 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
    ]);
    for (const line of said.effects) expect(FOLDER_CONFIRM).toContain(`  ${line}`);
    // 卡上说的是「文件夹」，不是「时间点」。
    expect(document.querySelector("[data-card-peek]")?.textContent).toMatch(/^文件夹：/);
  });

  it("删文件夹 · 采纳：先弹作者自己删时那一个框（一字不差）；按取消什么都不发、条目还待处理；按确定才交给后端", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    const after: Work = { ...work, timeNodes: work.timeNodes.filter((one) => !["sf2", "t1", "t2", "sf3", "t3", "t4", "t5"].includes(one.id)) };
    const wire = openChangeList([removeItem("sf2", "卷一 · 青绫")], { remote: { book: after } });

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(String(confirm.mock.calls[0][0]).split("\n")).toEqual(FOLDER_CONFIRM);

    // 取消：面板放开，条目仍是待处理；采纳那一路一趟写都没出门（对话那一格自己那几趟 `/agent/…` 不算）。
    await waitFor(() => expect(screen.getByRole("button", { name: "应用" })).toBeEnabled());
    expect(wire.filter((one) => one.method !== "GET" && !one.url.includes("/agent/")).map((one) => `${one.method} ${one.url}`)).toEqual([]);
    expect(session().planWork.timeNodes.some((one) => one.id === "sf2")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await adoptedOnBackend(wire);
    expect(confirm).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(session().planWork.timeNodes.some((one) => one.id === "t3")).toBe(false));
  });

  it("删一个时间点（青绫抵司）· 采纳：框同作者自己删时那一个（一刻、六行）", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openChangeList([removeItem("t3", "青绫抵司")]);
    // 卡上说的是「时间点」，没有「里面的……」那一句。
    await screen.findByRole("button", { name: "应用" });
    expect(document.querySelector("[data-card-peek]")?.textContent).toMatch(/^时间点：/);
    expect(cardSays().members).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    // 数照 exp 量的 t3：1 个计划节点、1 处对应正文、1 章、3 张卡的快照、2 张卡的登场 / 退场（`TimelineWorkbench.test.tsx` 那两条同一组）。
    expect(String(confirm.mock.calls[0][0]).split("\n")).toEqual([
      "删除「青绫抵司」？",
      "",
      "会受影响：",
      "  1 个计划节点的对应时间会被清空",
      "  1 处对应正文的对应时间会被清空",
      "  1 个章节钉住的时间点会被清空",
      "  3 张设定/关系卡在这一刻的快照会被删除",
      "  0 张设定/关系卡在这一刻写的 0 格字段值会被删除",
      "  2 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
      "",
      "初始描述、初始字段值不受影响。",
    ]);
  });

  it("B1 那种只带字段值的时间点，AI 提删时卡上、框里同样数得出那一格", async () => {
    const FIELD = "fld-realm";
    const realm: Work = {
      ...work,
      cardCategories: work.cardCategories.map((category) =>
        category.kind === "concept" && category.name === "地点"
          ? { ...category, fields: [{ id: FIELD, name: "境界", type: "text" as const, options: [] }] }
          : category,
      ),
      timeNodes: [...work.timeNodes, { id: "t9", parentId: null, position: 99, kind: "point" as const, title: "突破之夜", description: "" }],
      concepts: work.concepts.map((card) => (card.id === "k4" ? { ...card, fieldValues: { [FIELD]: { "": "练气", t9: "筑基" } } } : card)),
    };
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openChangeList([removeItem("t9", "突破之夜")], {}, realm);
    await screen.findByRole("button", { name: "应用" });
    expect(cardSays().effects).toEqual(["1 张设定/关系卡在这一刻写的 1 格字段值会被删除"]);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(String(confirm.mock.calls[0][0])).toContain("\n  1 张设定/关系卡在这一刻写的 1 格字段值会被删除\n");
  });
});
