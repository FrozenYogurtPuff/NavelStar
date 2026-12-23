// 只从没有 import 的那一份拿（见 `tabModel.ts` 头上）：从 `TabsProvider` 拿会先把整个程序载一遍，测试文件里的 `vi.mock` 接不上。
import { TABS_STORAGE_PREFIX } from "./tabs/tabModel";
// 同上：`writeSpots.ts` 只 import 类型。
import { WRITE_SPOTS_PREFIX } from "./tabs/writeSpots";
// 同上：`bookReplaceMemory.ts` 不 import 任何东西。
import { resetLastReplacesForTests } from "./bookReplaceMemory";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { work as sampleWork } from "./fixture";
import type { ClearedRefs } from "./api/writes";
import { resetAppearanceStore } from "./appearance";
import { resetDeveloperModeStore } from "./developerMode";
import { resetFloatLayoutStore } from "./floatLayout";
import { resetModelSettingsStore } from "./settings/store";
import { forgetChangeListReads } from "./agent/changeListReads";
import { forgetProposalEdits } from "./agent/proposalEdits";
import { backupKey } from "./draftBackup";
import { resetChatDraftsForTests } from "./agent/chatDrafts";
import { resetWrapUpForTests } from "./agent/wrapUp";
import { resetThreadTitles } from "./agent/threadTitles";
import type { Fielded, Tensed } from "./types";

/**
 * `findBy*` / `waitFor` 等多久才算失败。默认 1000ms，~~这里放到 5000ms~~（09-17）→ **15000ms**（10-07）。
 *
 * 这台机器是共用的（5174 / 8000、后端那边的门槛都在上面）。全量跑起来时 load
 * average 到过 88–191，那一刻一条本来几十毫秒的等待会被拉到几秒——红的不是断言，
 * 是机器忙。`margin-panel` 的「采纳落到 agent 说的那一刻」和 `card-existence-gate`
 * 的「在门上取消」都这样假红过（`Unable to find role="button" and name "应用"`），
 * 单跑 24/24。
 *
 * **动的只有「等多久」，一个断言都没改**：真失败照旧失败，只是慢的那一次不再被
 * 误判。余量是反着量出来的（不人为压 CPU）：把这个值压到 150ms 红 80 条、压到
 * 300ms 红 37 条、默认 1000ms 全绿——名单和数字见这一笔的提交说明。
 *
 * **为什么调长不会让整轮变慢**：只有「最终等不到、要靠超时到期收场」的等待才会
 * 多花时间，而全仓没有这种写法（`await expect(waitFor(…)).rejects` 一处都没有）。
 * 那 62 处「等一下再断言某事没发生」用的全是裸计时器与微任务泵（`settle()` /
 * `flush()` / `setTimeout(…, 0)`），不走 testing-library，这个值碰不到它们。
 *
 * **10-07 再放到 15000，并且只剩这一个旋钮。** 门槛改成并行之后（pytest `-n auto`、e2e 4 个 worker，加上别人的门槛同时在跑），
 * `change-apply` 章纲 / 卷纲「撤回」、`live-panel-deck`「✎ 多选」反复头一遍红、单跑重跑都绿。那几处等的是改动卡读回来、按钮画
 * 出来（闲着 150–300ms），全是 CPU 活，没有可以不靠时间的写法——机器慢几倍它就等几倍。两件事叠在一起：
 *
 * - 那几处各自单写了一个 3000 的上限（09-08 全局还是 1000 时为了多等一会儿写的，`9e6e6ce`），上面放到 5000 之后它反过来成了
 *   「比全局还急」，还被照抄到了 155 处。10-07 全部拿掉，`src/waitBudget.test.ts` 守着「单处不许比全局短」。
 * - 5000 也不够宽。量过（每一次等待实际多长，临时埋点）：整套 vitest 同时连跑 pytest `-n auto`（负载 100–130）时最长 2.76 秒；
 *   把 vitest 进程组按占空比卡到约 12 倍慢（`SIGSTOP` / `SIGCONT`，不挤别的进程）时 p90 7.6 秒、最长 9.3 秒——同样的压力下，
 *   单写 3000 的 10 遍红 9 遍，只拿掉 3000（回到 5000）9 遍还红 3 遍。15000：慢到 9 秒还有 1.6 倍余量。
 *   `testTimeout`（`vite.config.ts`）是它的四倍、60000（SWITCHPOINT，~~30000，它的一半~~）：一条测试里连着几次这样的等待、
 *   整段都慢时，加起来不撞总时限；真等不到的那一条也还是先报它自己那句，不会被测试整体超时盖掉（为什么是 60 写在那一处）。
 */
configure({ asyncUtilTimeout: 15000 });

/**
 * 默认写入桩：**所有写入都成功，意料之外的请求就抛**。
 *
 * 规格 `write-path-contract.md` 第 7 节点名要装这个，理由值得原样抄一遍：
 *
 * > 否则一接上写入，那批点击型 UI 测试会开始发真请求，回滚落在断言前还是断言
 * > 后取决于微任务时序——**那是间歇性失败，最难查**。
 *
 * 那批测试（`WorldWorkbench` / `TimelineWorkbench` / `TreePicker` /
 * `VariantAWrite` …）一个都没有自己桩 fetch：它们问的是界面，不是写入。没有
 * 这个默认桩，它们每点一次「新建设定」就会真去 fetch，失败后触发回滚，而回滚
 * 是 `.then()` 里跑的——它落在断言之前还是之后，取决于那一次的微任务排布。
 *
 * 自己桩了 fetch 的测试（`materials.test.tsx`、`api/*.test.ts`、
 * `session.test.tsx`）不受影响：它们的 `vi.stubGlobal` 盖住这一个，
 * `vi.unstubAllGlobals()` 之后下一个 `beforeEach` 再把它装回来。
 */

/**
 * jsdom 没有排版，`Range` 上量尺寸的那两个方法**根本不存在**——一调就是
 * `TypeError: range.getClientRects is not a function`，而且它是在
 * `selectionchange` 的回调里炸的（jsdom 用 `setTimeout` 发这个事件），落在测试
 * 之外，成一条谁也接不住的未处理错误。
 *
 * 从前碰不到，是因为没有一条测试真的在正文里划出过一段 DOM 选区：那批测试问的是
 * 界面上的字，选区是它们绕过去的东西。章内查找的「跳到下一处」是第一条**从代码里
 * 主动落一个原生选区**的路（`PlainTextManuscript` 的 `reveal`），于是
 * `syncSelection` 那一整段第一次真的跑了起来。
 *
 * 补回来的是**「量不出来」这个事实**，不是一组假的排版：一律回 0。读它的那几处
 * 本来就是按 0 写的（「jsdom 里所有 rect 都是 0，于是这一段在测试里从不触发」），
 * 所以补上之后，光标旁那些浮动物件的位置在测试里依旧不可断言——**该由真浏览器
 * 回答的问题，这里照旧不回答**。
 */
type RangeGeometry = {
  getClientRects: () => DOMRect[];
  getBoundingClientRect: () => DOMRect;
};
const rangeGeometry = Range.prototype as unknown as Partial<RangeGeometry>;
if (typeof rangeGeometry.getClientRects !== "function") {
  rangeGeometry.getClientRects = () => [];
}
if (typeof rangeGeometry.getBoundingClientRect !== "function") {
  rangeGeometry.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

/** 每次写入都换一个新的 revision，好让「revision 有没有被推进」是可断言的。 */
let revision = 0;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 删除的响应比别的写入多一个 `deleted`，而卡片的删除要拿它**对账**（规格 5B），
 * 所以这里不能只回 `{revision}`——回错了，对账会失败、写入会被判失败、回滚会把
 * 刚删掉的卡放回屏幕上，那批点击型测试就红了，而红的原因和它们问的事情无关。
 *
 * 级联按种子里的关系算：删一个概念，连带失效的是每一条以它为端点的关系。这与
 * 后端 `cards.py` 的规则是同一条，也与 `session.tsx` 乐观清的那一遍是同一条。
 * 需要别的级联结果的测试自己桩 fetch——这只是默认值，不是唯一的答案。
 */
/**
 * `cleared` 只有级联删除（删时刻）带得起来——别的删除回了这个键就是多回了一样
 * 调用方算不出来的东西。类型上写成可选的，是为了让「哪一条分支带 cleared」是一个
 * 看得见的选择，而不是四条分支各回各的形状。
 */
type DeletionBody = {
  revision: number;
  deleted: string[];
  cleared?: ClearedRefs;
  /** 只有删笔记文件夹带：跟着没了的笔记、删之前那一份存档点（这个桩不打，是 `null`）。 */
  deletedNotes?: string[];
  beforeDeleteId?: string | null;
  /** 带墓碑删（`?tombstone=1`）才有：后端记下的墓碑 id。这个桩只在删概念卡那一支回。 */
  tombstoneId?: string;
};

/**
 * 作者从界面删的都带墓碑（`?tombstone=1`，单 31 第一步）：认路径时一律不带查询串；要了墓碑、那一支又没自己回墓碑 id 的，补一个（同后端回包多一格
 * `tombstoneId`）。~~只有删概念卡那一支认查询串~~。
 */
function deletionBody(url: string): DeletionBody | null {
  const body = deletionBodyAt(url.split("?")[0], url);
  if (body === null || !url.includes("tombstone=1") || body.tombstoneId !== undefined) return body;
  return { ...body, tombstoneId: `tomb-${body.deleted[0] ?? "x"}` };
}

function deletionBodyAt(path: string, url: string): DeletionBody | null {
  /*
    删概念卡：作者在卡片那一列点 × 起带墓碑删（`?tombstone=1`，EXP-BATCH4 单 20 · B7）——认路径时不带查询串，带了墓碑就回一个墓碑 id（同后端回包多一格
    `tombstoneId`）。复原（`POST /tombstones/{id}/restore`）走下面那一句默认，回 `{revision}`。只这一支这样认：别的几支带墓碑删的测试各自桩了 fetch。
  */
  const concept = /\/concepts\/([^/?]+)$/.exec(path);
  if (concept !== null) {
    const id = decodeURIComponent(concept[1]);
    return {
      revision,
      deleted: [
        id,
        ...sampleWork.relations
          .filter((card) => card.aId === id || card.bId === id)
          .map((card) => card.id),
      ],
      ...(/[?&]tombstone=1(&|$)/.test(url) ? { tombstoneId: `stub-tombstone-${id}` } : {}),
    };
  }
  const relation = /\/relations\/([^/?]+)$/.exec(path);
  if (relation !== null) {
    return { revision, deleted: [decodeURIComponent(relation[1])] };
  }
  /**
   * 计划节点删的是**整棵子树，连同子树上每一处对应正文**（`backend/plan.py` 的
   * `delete_plan_node`）。只回它自己一条，对账就必然不一致——那批点击型测试会
   * 因为一件与它们无关的事被打回去。
   *
   * **边界：级联按种子算，看不见测试当场造出来的东西。** 下面从
   * `sampleWork.nodes` 找子节点，对应正文也从种子取——一个测试里
   * `insertPlanNode` 新建的节点、`addTextRef` 新加的那一处，这个桩都不知道。
   * 所以**「先建一个节点（或加一处对应正文），再删掉它的祖先」这一类测试，在默认
   * 桩下写不了**：`session.tsx` 那边把新造的 id 算进了自己清掉的那一份，桩不会
   * 把它算进 `deleted`，删除当场判 cascade_mismatch，节点被回滚放回屏幕上——红的
   * 原因和那条测试问的事情无关。
   *
   * 撞上时**不会静默**：横条把两边的 id 列表原样念出来（「服务端删掉的是 …，这边
   * 清掉的是 …」），多出来的那个 ULID 就是当场造的那个。要写这类测试就自己
   * `vi.stubGlobal("fetch", …)`——`plan.test.tsx` 的 `stubPackage` 就是记状态的
   * 那个版本，照它抄。
   *
   * 同样的边界在上面 concepts / relations 那两条分支上一直都在（先建一条关系、再
   * 删它的端点概念），**不是计划树引进来的**；只是计划树的删除现在真的会对账，
   * 踩中的面积比以前大。让桩自己记状态也能解，评审与协调端都不主张为此扩大改动面
   * （`review-w3-plan-tree.md` F2），所以这里选的是把边界写死。
   */
  const planNode = /\/plan-nodes\/([^/?]+)$/.exec(path);
  if (planNode !== null) {
    const doomed = new Set<string>();
    const collect = (nodeId: string) => {
      if (doomed.has(nodeId)) return;
      doomed.add(nodeId);
      sampleWork.nodes
        .filter((node) => node.parentId === nodeId)
        .forEach((child) => collect(child.id));
    };
    collect(decodeURIComponent(planNode[1]));
    return {
      revision,
      deleted: [
        ...doomed,
        ...sampleWork.nodes
          .filter((node) => doomed.has(node.id))
          .flatMap((node) => node.textRefs.map((ref) => ref.id)),
      ],
    };
  }
  const textRef = /\/text-refs\/([^/?]+)$/.exec(path);
  if (textRef !== null) {
    return { revision, deleted: [decodeURIComponent(textRef[1])] };
  }
  /**
   * 删一个时刻是**唯一一个响应里还带 `cleared` 的删除**（`writes.ts:47`）：
   * `deleted` 是被删掉的那些时刻——**整棵子树**，删文件夹连里面的时刻一起走；
   * `cleared` 是没被删、只被清空了一个字段的那些行，四组，一组不少——计划节点
   * 的对应时间 / 对应正文的对应时间 / 章的钉住 / 卡片的快照与存在区间。
   *
   * 这四组**必须按种子真数一遍，不能填空数组**。`session.tsx` 的
   * `cascadeMismatch` 把两份账逐组对，桩少数了一组，删除当场判 cascade_mismatch，
   * 四个槽一起回滚，刚删掉的时刻被放回屏幕上——那和不补这条分支是同一种红，只是
   * 换了个措辞。`ClearedRefs` 是从后端 schema 生成的类型：后端给这份账加一组、
   * 改个名或去掉一组，这里当场编译红，而不是让那一组悄悄退出对账。
   *
   * **边界与上面 plan-nodes 那条是同一条：级联按种子算，看不见测试当场造出来的
   * 东西。** 子树从 `sampleWork.timeNodes` 走，四组账从种子的计划节点 / 对应正文 /
   * 章 / 卡片取。所以**「当场把某样东西钉到一个时刻上，再删这个时刻」这一类测试，
   * 在默认桩下写不了**：`session.tsx` 把新钉的那一条算进自己清掉的那一份，桩不会。
   *
   * 反过来，**当场新建、随即删掉的那个时刻是安全的**：种子里没有任何东西引用它，
   * 四组账两边都是空的，对得上（`TimelineWorkbench.test.tsx` 的两条「全部删除」走
   * 的正是这一条）。撞上不安全的那一类时同样不会静默——横条把两边的 id 列表原样
   * 念出来。要写这类测试就自己 `vi.stubGlobal("fetch", …)`，照
   * `timeline.test.tsx` 的 `stubPackage` 抄，它是记状态的那个版本。
   */
  /**
   * 删一个笔记文件夹：两份账——`deleted` 是它自己连同它下面每一层的文件夹，`deletedNotes` 是这几层里的笔记（`session.deleteNoteFolder`
   * 拿它们对这边拿掉的那一棵，对不上就判 cascade_mismatch、两片一起回滚）。**边界同上面几条：按种子算**，看不见测试当场建的东西——
   * 「当场建一个空文件夹、随即删掉」是安全的（两边都只有它自己）；当场往里放了东西再删，要自己桩 fetch（照 `float-note-folders.test.tsx`
   * 的 `stubPackage`）。
   */
  const noteFolder = /\/note-folders\/([^/?]+)$/.exec(path);
  if (noteFolder !== null) {
    const doomed = new Set<string>();
    const collect = (folderId: string) => {
      if (doomed.has(folderId)) return;
      doomed.add(folderId);
      sampleWork.noteFolders
        .filter((folder) => folder.parentId === folderId)
        .forEach((child) => collect(child.id));
    };
    collect(decodeURIComponent(noteFolder[1]));
    return {
      revision,
      deleted: [...doomed],
      deletedNotes: sampleWork.notes
        .filter((note) => note.folderId !== null && doomed.has(note.folderId))
        .map((note) => note.id),
      beforeDeleteId: null,
    };
  }
  const timeNode = /\/time-nodes\/([^/?]+)$/.exec(path);
  if (timeNode !== null) {
    const doomed = new Set<string>();
    const collect = (nodeId: string) => {
      if (doomed.has(nodeId)) return;
      doomed.add(nodeId);
      sampleWork.timeNodes
        .filter((node) => node.parentId === nodeId)
        .forEach((child) => collect(child.id));
    };
    collect(decodeURIComponent(timeNode[1]));
    const hit = (at: string | null): boolean => at !== null && doomed.has(at);
    // 快照的键、字段值的键、登场时间、退场时间——任意一样指向被删的时刻，这张卡就在账上
    // （同后端 `cards.py` 的 `card_ids_referencing_time_nodes`；前端 `session.tsx` 的 `clearedAccount` 数的必须是同一件事）。
    // 字段值那一样是 EXP-BATCH4 B1 补的：~~只看快照和登场 / 退场~~，后端从来都数它。
    const touched = (card: Tensed & Partial<Fielded>): boolean =>
      Object.keys(card.snapshots).some((at) => doomed.has(at)) ||
      Object.values(card.fieldValues ?? {}).some((history) => Object.keys(history).some((at) => doomed.has(at))) ||
      hit(card.existsFrom) ||
      hit(card.existsUntil);
    return {
      revision,
      deleted: [...doomed],
      cleared: {
        planNodes: sampleWork.nodes
          .filter((node) => hit(node.timePointId))
          .map((node) => node.id),
        textRefs: sampleWork.nodes.flatMap((node) =>
          node.textRefs.filter((ref) => hit(ref.timePointId)).map((ref) => ref.id),
        ),
        chapters: sampleWork.chapters
          .filter((chapter) => hit(chapter.timePointId))
          .map((chapter) => chapter.id),
        // 服务端把两张卡表并成一列，键是 `kind:id`（`backend/cards.py:364`）——照它
        // 的形状数，否则两份账连比都比不了。
        cards: [
          ...sampleWork.concepts.filter(touched).map((card) => `concept:${card.id}`),
          ...sampleWork.relations
            .filter(touched)
            .map((card) => `relation:${card.id}`),
        ],
      },
    };
  }
  return null;
}

function defaultWrites(input: RequestInfo | URL, init?: RequestInit): Response {
  const url = String(input instanceof Request ? input.url : input);
  const method = (init?.method ?? "GET").toUpperCase();

  if (method === "GET") {
    /**
     * **唯一一条例外：登场区间的预检。**
     *
     * 收窄登场区间那道门（`variants/ExistenceHost.tsx`）在 PATCH 之前先发一次
     * GET，所以「点一下登场时间」这个纯界面动作现在会读一次。那批点击型测试一个
     * 都没桩 fetch，照旧抛的话它们全都会走进「这次没能算出来」那个确认框，写入
     * 一笔都发不出去——红的原因和它们问的事情毫无关系。
     *
     * 回 `0` 是**这个默认桩的选择**，不是那条路由的什么规律：0 那一支不弹框、直接
     * 写下去，正好还原成这道门加进来之前的样子。**要问那个确认框的测试必须自己
     * `vi.stubGlobal("fetch", …)` 回一个非 0 的数**（或者回一个错），照
     * `card-existence-gate.test.tsx` 抄——在这里改这个 0 会把那些测试一起改掉。
     */
    if (url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
    /**
     * **第二条例外：挪时间点的预检**（`variants/TimeMoveHost.tsx`，EXP-BATCH3 单 10 · T6）——同上面那一条的理由：拖时间点、按「挪时间点」卡上的
     * 「应用」现在先问一次会不会让卡的在场区间颠倒。回「一张都不会」，还原成这道门加进来之前的样子；要问那个确认框的测试自己桩 fetch。
     */
    if (url.includes("/location-impact")) return json({ invertedCards: [] });
    // 读走的是另一条路（`api/client.ts` + `WorkGate.tsx`）。一个没桩 fetch 却
    // 发起了读的测试，多半是无意的——说出来，别悄悄给它一个空作品。
    throw new Error(
      `test-setup: 没有预料到的读请求 ${method} ${url}。要读就在这个测试里自己 vi.stubGlobal("fetch", …)。`,
    );
  }

  revision += 1;
  return json(method === "DELETE" ? (deletionBody(url) ?? { revision }) : { revision });
}

beforeEach(() => {
  /*
    设置那一份是**模块级**的（`settings/store.ts`），活得比一个测试长。不清，第二个
    测试一渲染就拿到上一个测试留下的设置，而它自己桩的那份后端一次都没被问过——
    那种绿是假的，改坏了实现也照样绿。
  */
  resetModelSettingsStore();
  // ~~`resetCollabSettingsStore()`~~：协作设置那一份（`settings/collabStore.ts`）单 32 拿掉了。
  // 排版与栏宽那一份（`appearance.ts`）落在 localStorage 上——不抹的话，一条用例调过的
  // 字号会跟到下一条里去，而下一条根本不知道自己是在 24px 上跑的。
  resetAppearanceStore();
  // 开发者模式（`developerMode.ts`）同一个道理：上一条开过，下一条的图标栏就多一颗「调试」。
  resetDeveloperModeStore();
  // 浮窗布局（`floatLayout.ts`）同一个道理：模块级、落在 localStorage 上。不抹的话上一条开过的窗口会以「最小化」出现在下一条的列表里。
  resetFloatLayoutStore();
  // 没存上的正文留底（`draftBackup.ts`，EXP-BATCH2 单 4 · M1）也落在 localStorage 上：上一条打过字、还没存好就收场的那一份留着，下一条一开书就冒「找回」那一句。
  for (const key of Object.keys(window.localStorage)) if (key.startsWith(backupKey(""))) window.localStorage.removeItem(key);
  // 协作栏没发出去的字（`agent/chatDrafts.ts`，EXP-BATCH3 单 14 · U4）同一个道理：模块级、落在 localStorage 上。不抹的话上一条打了没发的那句话出现在下一条的框里。
  resetChatDraftsForTests();
  resetWrapUpForTests();
  // 协作对话的 AI 标题（`agent/threadTitles.ts`，作者 11-18）：模块级、这一页一份。不清的话上一条读到 / 问到的标题跟到下一条里，下一条的标签、主页那一行写的是别人的标题。
  resetThreadTitles();
  // 标签页那一份（`tabs/TabsProvider.tsx`，作者 11-15 批的标签页：每本书各记一份）同一个道理：不抹的话上一条开过的标签、停在哪一页，下一条一开书就照着摆回来。
  for (const key of Object.keys(window.localStorage)) if (key.startsWith(TABS_STORAGE_PREFIX)) window.localStorage.removeItem(key);
  // 正文标签停在哪（`tabs/writeSpots.ts`，FINDWRITE 第 3 节）同一个道理：不抹的话下一条一开书就滚到上一条停的地方。
  for (const key of Object.keys(window.localStorage)) if (key.startsWith(WRITE_SPOTS_PREFIX)) window.localStorage.removeItem(key);
  // 最近一次全书替换（`bookReplaceMemory.ts`，FINDWRITE 第 5 节）：模块级。不清的话上一条换过，下一条一开替换就有「撤回替换」。
  resetLastReplacesForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      defaultWrites(input, init),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  /*
    清单共用那一趟读（`agent/changeListReads.ts`）也是模块级的：上一条测试在路上 / 刚读回来的那一份要是留着，下一条一挂卡就
    搭上它，拿到的是上一条那个桩回的清单。
  */
  forgetChangeListReads();
  forgetProposalEdits();
  /*
    `sessionStorage` 和上面那份设置是同一类东西：**它活得比一条测试长**，不跟着
    `cleanup()` 走。今天住在里面的是还原回执（`history/restoreNotice.ts`）等会话级状态（打点记忆 `pointMemory.ts` 已随第 6 批收官删净）。

    不清会怎样：`ChangeListPanel` 那边「同一个标签页里、正文没动过就沿用上一个历史
    点」是**正确行为**（作者 2026-09-11 裁决），于是上一条测试留下的那条记忆会让下一条
    测试整条不打点——`card-existence-gate.test.tsx` 就是这么红的。反过来更糟：一条断言
    「没有再打点」的测试会因为上一条的残留而绿，**那种绿是假的**。

    清在这里而不是逐个文件补：逐个补挡不住下一个人新建的测试文件。`ChangeListPanel`
    和 `card-existence-gate` 两个文件里各自那一句原地留着——一道守卫被更靠外的一道
    盖住，不等于它该消失。

    **故意不套 try/catch。** 有测试把 `sessionStorage` 的取用改成会抛（模拟无痕窗口）
    却忘了还原的话，这里当场炸出来，比让它悄悄漏到下一个文件强。
  */
  sessionStorage.clear();
});

/**
 * `GET /agent/threads/{id}` 的一份回包：每个条目一轮，每轮一次 `propose_text_change`。
 *
 * **为什么测试要走这条路。** 变更清单原来在右栏自己占一格，测试点一下那个标题就能
 * 把面板挂起来；那一格 2026-09-09 整个撤了，面板今天只从一个地方长出来——「协作」
 * 里 `propose_*` 那一轮底下那张卡（`CollabThread` 的 `renderProposedItem`）。所以
 * 要问清单面板的事，得先让脉络上真有那么一轮。
 *
 * 走「存下来的记录」而不是现发一轮，是因为它**一挂上来就有**：`CollabThread` 把读回
 * 来的轮次和活着的轮次并在一起画（那边的 `mergeRounds`），轮次默认是摊开的，卡片又
 * 挂在 `ToolBlock` 外面——渲染完不用点任何东西，卡就在屏幕上。现发一轮得走 SSE，
 * 那是另一件事的判据，不该被每一条清单测试顺带扛着。
 *
 * `args` 故意留空：`proposeTextChangeSummary` 认不出参数时只画中文工具名「提议改正文」，
 * 不会替这些测试凭空多出一句正文。真正承重的只有 `result.item.id`——`proposedItemIdOf`
 * 就读这一处，它是「这一轮提了哪一条」的全部。
 */
export function storedThreadWithProposals(itemIds: readonly string[]) {
  return {
    rounds: itemIds.map((id, index) => ({
      id: `stored-round-${index}`,
      userMessage: `这一段再想想。（${index + 1}）`,
      assistantText: "提了一条。",
      toolCalls: [
        {
          name: "propose_text_change",
          args: {},
          result: { message: `已记入清单第 ${index + 1} 条`, item: { id } },
        },
      ],
    })),
  };
}

/**
 * 渲染完之后**进到正在说的那一条**。
 *
 * ⑤-3c 起开页停在目录（作者 2026-09-16「停在历史列表上，你自己点」，2026-09-17「打开后默认显示
 * 协作消息列表」）。正在说的那一条整片跟着 `hidden`（`CollabPane`），而页边提议卡、「上下文」卡、
 * 每一轮的内容都画在它里面——`getByRole` / `toBeVisible` 一概不命中。问的**不是**历史那一族的判据
 * （清单、提议卡、送出的那一份、字数……）渲染完先叫一声这个，等于作者打开页面之后自己点了一下回到
 * 当前那条对话；那些判据一个字都不用改。
 *
 * **点的是屏幕上真有的按钮，产品这一侧没有为测试开任何口子。** 三条路，按屏幕上此刻有哪一颗挑：
 *
 * - 目录的数据还没读回来时，那一片底下就是「返回当前」（`CollabHistory` 的 `NotYet`——B8-3 给
 *   「目录读不回来作者出不去」留的那颗）。渲染完那一刻常常正是这个样子，所以平时走的是它；
 * - 已经有一条**建起来**的对话、而它还不在服务端目录里时，点目录里标「当前」那一行（`aria-current`）；
 * - ~~两处都不在就当场抛~~ —— ⑤-3d 起开页正是「两处都不在」：**一条对话都没建起来**（作者
 *   2026-09-17：「这一个空对话就不应该出现。它的创建应该推迟到出现用户发问之后。」），所以既没有
 *   「当前」那一行，也没有什么可返回的。这时点**目录抬头上**那颗「＋ 新对话」：它在目录上按得下去
 *   （`newThreadBlocked` 看 `view`），按下去就是进到那条还没建的新对话——输入框、「上下文」卡都在。
 *
 * **那一颗要认准是目录抬头上的那个。** 正在说的那一条的抬头上也有一颗同名的（D68），已经在它上面
 * 时点下去会把手上这条对话换掉。
 *
 * 三条都走不通就**当场抛**：不抛的话「没进去」会被下游读成「进去了，只是里面什么都没有」。
 */
/**
 * 把输入框上面那一条（「提议 N 条 · M 条待处理 ……」）往上弹出的那一栏打开（第二期 2c，`ProposalBar`）：live 胶囊条在那一栏最上面一格。
 * AI 在预览没开时提了新的、顺势进的预览，这一栏收着（`liveEnteredBy`，作者自己点进来的才自己打开）——要点胶囊上那几颗，先展开它，作者也是这样点的。
 * 已经开着、或者那一条不在（这条对话一条提议都没有）就不点。
 */
export function openProposalPopup(): void {
  if (document.querySelector("[data-proposal-popup]") !== null) return;
  const toggle = document.querySelector<HTMLElement>("[data-proposal-bar] [data-proposal-toggle]");
  if (toggle !== null) fireEvent.click(toggle);
}

export function enterLiveThread(): void {
  const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
  /*
    **已经在正在说的那一条上就不点。** LB（协作格只挂一份、换页不卸，`variants/CollabDock.tsx`）起换页不再回到目录：
    从前每换一次页协作格重挂、视图回到目录初值，调用方换完页都要叫一声；现在换完页多半还停在正在说的那一条上。
    判的是那一片**真的露着**（不是 `hidden`），不是「它在 DOM 里」——看目录时它也在 DOM 里，只是藏着。
  */
  const live = sidebar.querySelector<HTMLElement>('[data-collab-view="live"]');
  if (live !== null && !live.hidden) return;
  const back = within(sidebar).queryByRole("button", { name: "返回当前" });
  if (back !== null) {
    fireEvent.click(back);
    return;
  }
  const current = sidebar.querySelector<HTMLElement>(
    '[data-collab-scroll="index"] button[aria-current="true"]',
  );
  if (current !== null) {
    fireEvent.click(current);
    return;
  }
  // 眼前是不是目录（三个筛选是它抬头上的，`expectLive` 反过来认的也是这一个）。
  if (within(sidebar).queryByRole("group", { name: "筛选" }) === null) {
    throw new Error("侧栏上既不是目录，也没有「返回当前」——进不去正在说的那一条");
  }
  const fresh = within(sidebar)
    .getAllByRole("button", { name: "＋ 新对话" })
    .find((button) => button.closest('[data-collab-view="live"]') === null);
  if (fresh === undefined || (fresh as HTMLButtonElement).disabled) {
    throw new Error(
      "目录里没有标「当前」的那一行，目录抬头上的「＋ 新对话」也按不下去——进不去正在说的那一条",
    );
  }
  fireEvent.click(fresh);
}

/**
 * 正文编辑器里**第 `offset` 个字符**落在哪个文本节点的第几位。
 *
 * ~~`editor.firstChild`~~ 是它替下来的写法。2026-09-20 起编辑器在段与段之间塞了一个不含
 * 文字的占位（`PlainTextManuscript` 的 `paragraphGapNode`，为的是让单个 `\n` 分的段看得
 * 出来），于是一章正文**不再是一个文本节点**——照旧拿 `firstChild` 当整章用的话，
 * `range.setStart(node, 200)` 会在第一段那几十个字上越界抛出来。
 *
 * 这里**不借产品代码的 `domPointAtOffset`**：借了的话，那一处的换算错了，靠它搭出来的
 * 选区也会跟着错到同一个地方去，测试反而看不见。这是自己走一遍 DOM 的十行。
 */
export function manuscriptPoint(
  editor: HTMLElement,
  offset: number,
): { node: Node; offset: number } {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, offset);
  let last: Node | null = null;
  let node = walker.nextNode();
  while (node !== null) {
    last = node;
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
    node = walker.nextNode();
  }
  if (last === null) return { node: editor, offset: 0 };
  return { node: last, offset: last.textContent?.length ?? 0 };
}

/** 在正文编辑器里按**整章的字符下标**选出 `[from, to)`。 */
export function selectManuscriptRange(
  editor: HTMLElement,
  from: number,
  to: number,
): Range {
  const start = manuscriptPoint(editor, from);
  const end = manuscriptPoint(editor, to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/**
 * 点一张卡上的「放弃」。
 *
 * 作者 2026-10-11 起**点一下就放弃**（「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」）。~~作者 2026-09-23 起点「放弃」
 * 先开理由框（`agent/RejectNote.tsx`），框里那颗「放弃」才是真的放弃~~。问的是「放弃之后怎样」的那些测试走这一个口子，点法只在这里
 * 写一遍。点完卡上又冒出一个输入框就当场报错（那正是理由框被改回来了）。
 */
export function discardWithoutNote(button: HTMLElement): void {
  const card = button.closest("li") ?? document.body;
  fireEvent.click(button);
  if (card.querySelector("textarea") !== null) throw new Error("点「放弃」开出了一个框：放弃应该点一下就生效");
}

/**
 * 提议卡卡头那颗「进预览」的 ↗（作者 10-28：「点击卡片的逻辑改为展开/收起。卡片原来点击会定位的行为，改为卡片右上角添加一个跳转按钮，类似 ↗」；单子
 * order-fe-copy-everywhere）。~~标题那一行是那颗进预览的按钮（`getByRole("button", { name: 标题 })`）~~：标题现在只是字，进预览、跳过去是这一颗。
 * 认法同原来：标题是 `title` 的那几张卡里**能进预览**的那几颗（悬停「在正文里看这一处」；已处理那几张的 ↗ 是「看当时的改动」（~~「滚到这条」~~，作者 10-29；失败的不画 ↗），不算，原来它们的标题
 * 也不是按钮）。`root` 同原来 `within(…)` 那一层。
 */
export const PREVIEW_JUMP_NAME = "在正文里看这一处";

export function queryCardJumps(root: ParentNode, title: string): HTMLElement[] {
  // `root` 自己就是那张卡（`within(card)` 那种写法）也算。
  const self = root instanceof HTMLElement && root.matches("li[data-fold-block]") ? [root] : [];
  return [...self, ...root.querySelectorAll<HTMLElement>("li[data-fold-block]")]
    .filter((card) => card.querySelector("[data-card-title]")?.textContent === title)
    .map((card) => card.querySelector<HTMLElement>("[data-card-jump]"))
    .filter((jump): jump is HTMLElement => jump !== null && jump.getAttribute("aria-label") === PREVIEW_JUMP_NAME)
    // 藏着的不算（同 `getByRole` 缺省不认藏起来的）：看目录时正在说的那一条整片 `hidden`，那里面的卡点不到。
    .filter((jump) => jump.closest('[hidden], [aria-hidden="true"]') === null);
}

export function getCardJumps(root: ParentNode, title: string): HTMLElement[] {
  const found = queryCardJumps(root, title);
  if (found.length === 0) throw new Error(`没有标题是「${title}」、能进预览的卡（卡头 ↗）`);
  return found;
}

export function queryCardJump(root: ParentNode, title: string): HTMLElement | null {
  const found = queryCardJumps(root, title);
  if (found.length > 1) throw new Error(`标题是「${title}」、能进预览的卡不止一张（${found.length} 张）`);
  return found[0] ?? null;
}

export function getCardJump(root: ParentNode, title: string): HTMLElement {
  const found = queryCardJump(root, title);
  if (found === null) throw new Error(`没有标题是「${title}」、能进预览的卡（卡头 ↗）`);
  return found;
}

export const findCardJumps = (root: ParentNode, title: string): Promise<HTMLElement[]> => waitFor(() => getCardJumps(root, title));
export const findCardJump = (root: ParentNode, title: string): Promise<HTMLElement> => waitFor(() => getCardJump(root, title));

/**
 * 别的窗口写了 localStorage 里的 `key`（同一个地址开着两页，order-fe-appearance-cross-tab）：两页共用一份 localStorage，那边先写进去，
 * 浏览器再在**这一页**上发 `storage`（写的那一页自己收不到）。不经这一页的 `setAppearance` / `updateFloatLayout`——那是这一页自己改。
 * `value` 为 `null` 是那边删了这一把；`key` 为 `null` 是那边 `localStorage.clear()`。
 *
 * 交回发事件那一下这一页往 localStorage 写了几次：收到别的窗口写的不该往回写（写回去那边又收到一次，两页来回回声），该是 0。
 */
export function storageWrittenElsewhere(key: string | null, value: string | null): number {
  const oldValue = key === null ? null : window.localStorage.getItem(key);
  if (key === null) window.localStorage.clear();
  else if (value === null) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, value);
  const writes = [vi.spyOn(Storage.prototype, "setItem"), vi.spyOn(Storage.prototype, "removeItem"), vi.spyOn(Storage.prototype, "clear")];
  try {
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue: key === null ? null : value, storageArea: window.localStorage }));
    });
    return writes.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  } finally {
    writes.forEach((spy) => spy.mockRestore());
  }
}
