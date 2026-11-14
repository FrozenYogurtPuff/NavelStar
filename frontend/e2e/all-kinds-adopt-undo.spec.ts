import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { expect, test as base, type Page } from "@playwright/test";

import { REPO_ROOT } from "./lib/paths";
import { resolvePython } from "./lib/python";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

const execFileAsync = promisify(execFile);

/**
 * T11-b：~~30 类写作提议样例包；其中可应用的 16 类~~ 45 类写作提议样例包；其中可应用的 32 类在真浏览器里的落点（30 → 40、
 * 16 → 26 是提议卡 fe-newkinds：章纲 / 卷纲、故事线、卷那十类；40 → 43、26 → 29 是对应正文那三类，2026-10-05；43 → 44、
 * 29 → 30 是改设定卡的几格 `card.fields`，作者 10-06 设定卡分类那一单；44 → 45、30 → 32 是调整大纲那一单，作者 10-07：新的一类
 * `plan.node.fields`，外加 `plan.node.move`——它原来就在那 45 类里，CONTROL 10-07 把它的 `proposalKind` 从 `null` 改成它自己，
 * 好让这里逐类「应用 → 撤回 → 再应用」走到挪动，同层、跨线各一条；45 → 46、32 → 33 是改设定卡的字段值 `card.field_values`，
 * C2 A 步，作者 10-10；46 → 47、33 → 34 是改故事线的作用描述 / 节点模板 `story_line.settings`，C2 B 步；47 → 55、34 → 42 是笔记、
 * 笔记文件夹那 8 类，G 单，作者 10-15；55 → 60、42 → 47 是设定卡的分类
 * `card_category.*` 那五类，D 单，作者 10-14 分类工具；60 → 65、47 → 52 是 H 单那五类：参考资料挪 / 删、改节拍的一格、时间轴分组新建 / 解散；65 → 66 是删概念卡 `card.remove`，E 单，作者 10-15——它的采纳
 * 记录 `conceptRemove` 同 `relationRemove`，`proposalKind` 为 `null`，不进下面逐类那一串，可应用的照旧 52 类；逐类采纳 / 撤回在
 * `card-tool-gaps.spec.ts`；66 → 69、52 → 55 是 F 单那三类：写作守则改一格 / 删、改书名）。
 *
 * 这条链不从 DOM 顺序猜「第几张卡」：每一类都按作者看得到的卡片标题定位，逐类走
 * 「应用 → 撤回」，并在每一类之后重读 `GET /api/work`，逐字段核对作品回到应用之前
 * （只排除正反写必然推进的持久化代次）。合并类的对象名由真实 payload 与当前作品动态
 * 推导，避免把 E2E 绑在样例书今天的标题上。
 */

type ProposalCase = {
  readonly kind: string;
  readonly title?: string | RegExp;
  /** 同一类有两条时（挪计划节点：同层、跨线）各叫什么，进用例名——Playwright 一份文件里用例名不许重。 */
  readonly name?: string;
  /** 同一类有两条时按 `target.id` 认是哪一条（读回 change item 的状态用）。 */
  readonly targetId?: string;
};

/*
  卡上标题行只写**标题名**（作者 2026-09-23 那一版：~~「类名：标题名」~~，类名由首行 badge 说；`changeList.ts` 的 `KIND_NAMES`）。
  几处标题名的取法：
  - 章名修改：「旧名 → 新名」，旧名取提议那一刻的 `base.title`；
  - 章节移动 / 拆分 / 合并：章还在就摆它的 `label`（「第N章 名字」）——样例书卷一六章、卷二两章，认纸是第 8 章。
    采纳之后号会变（挪走），撤回之后回来；卡按标题找是惰性的，撤回后再找那一下拿到的还是这一个号；
  - 章节删除：提议那一刻记下的章名（`base.title`），不带号——采纳后章没了、号也跟着没了，抬头不该跳；
  - 节拍新增 / 章节新增：新东西自己的名字（payload 的 `title`），不再是「在〈章〉」/ 卷名；
  - 写作守则新增：守则的前 14 个字，超出补「…」。两条守则的标题名因此不同，那条区分文字留着不碍事。
*/
const PROPOSALS = [
  { kind: "chapter.rename", title: "对质 → 对质（T11）" },
  { kind: "chapter.move", title: "第8章 认纸" },
  { kind: "chapter.remove", title: "旧档重启" },
  { kind: "chapter.split", title: "第3章 青绫纸" },
  { kind: "chapter.merge" },
  { kind: "beat.add", title: "T11新增节拍" },
  { kind: "beat.remove", title: "旧档" },
  { kind: "beat.move", title: "名册" },
  { kind: "beat.range", title: "夜试" },
  { kind: "beat.split", title: "南市火光" },
  { kind: "beat.merge" },
  { kind: "material.edit", title: "唐代巡夜职掌摘录" },
  { kind: "writing.rule.add", title: "T11 撤回验收期间保持样例…" },
  { kind: "chapter.add", title: "T11样例新增章" },
  { kind: "material.add", title: "T11撤回验收资料" },
  // 第 16 类。标题名是**这张新卡的标题**（`cardAddSubject`：卡还不存在，查不到现名），夹具里那一条
  // `propose_card` 给的就是「T11新人物」。
  { kind: "card.add", title: "T11新人物" },
  // 改设定卡的几格（`card.fields`，作者 10-06）：夹具给程录事（k5）换分类「嫌疑人」（没有模板，正文不动）。标题名是那张卡现在的名字。
  { kind: "card.fields", title: "程录事" },
  /*
    改设定卡的字段值（`card.field_values`，C2）：夹具给「势力」分类加了一格任意值「驻地」，提议巡夜司（k2）最初那一份的驻地写「南城」。
    标题名是那张卡的名字；改的是最初那一份，后面不跟时间点名（同 `card.description`）。撤回：原来没填，写那一类的空值 = 删掉那一行，
    `GET /work` 里 k2 的字段值回到应用之前（空的）。
  */
  { kind: "card.field_values", title: "巡夜司" },
  /*
    提议卡 fe-newkinds 那十类（夹具 `backend/e2e_fixture.py` 调用表末尾那十条）。新增、删除的标题名是夹具写死的名字；改纲、改名、
    挪动落在样例书的章 / 前两条线 / 前两卷上，标题名照真实作品现算（`visibleTitle`），不绑样例书今天的名字。
  */
  { kind: "chapter.outline" },
  { kind: "volume.outline" },
  { kind: "story_line.add", title: "T11样例故事线" },
  { kind: "story_line.rename" },
  { kind: "story_line.move" },
  // 删除取提议那一刻记下的名字（`base.title`）：夹具先建的那一条空线、那一卷空卷。
  { kind: "story_line.remove", title: "T11待删的线" },
  /*
    改故事线的设置（`story_line.settings`，C2 B 步）：夹具给第二条线套「情绪折线」节点模板（`backend/e2e_fixture.py`）。标题名是那条线现在的
    名字（`visibleTitle` 照真实作品现算）。撤回：模板写回空的（那条线上没有节点填过值，不清掉什么），`GET /work` 回到应用之前；再应用是同一份
    字段 id（提议里铸好的）。
  */
  { kind: "story_line.settings" },
  /*
    设定卡的分类（作者 10-14，`propose_card_category`）：各落在夹具先建的那几个专用空分类上（`backend/e2e_fixture.py` 的 `T11_CATEGORIES`），
    逐类「应用 → 撤回」互不牵连。标题名是分类名（改名是「旧名 → 新名」），都是夹具定死的。
  */
  { kind: "card_category.add", title: "T11样例分类" },
  { kind: "card_category.rename", title: "T11待改名的分类 → T11待改名的分类（T11）" },
  { kind: "card_category.move", title: "T11待挪的分类" },
  { kind: "card_category.remove", title: "T11待删的分类" },
  { kind: "card_category.settings", title: "T11待改模板的分类" },
  { kind: "volume.add", title: "T11样例卷" },
  { kind: "volume.rename" },
  { kind: "volume.move" },
  { kind: "volume.remove", title: "T11待删的卷" },
  /*
    对应正文那三类（2026-10-05，夹具末尾那三条）：标题名是那个计划节点的名字（`changeList.ts` 的 `KIND_NAMES`）——给 n4 加一段、
    改 n3 那一段、删 n2 那一段。
  */
  { kind: "plan.node.ref.add", title: "南市放火" },
  { kind: "plan.node.ref.update", title: "青绫私信" },
  { kind: "plan.node.ref.remove", title: "名册第三十七行" },
  /*
    调整大纲那一单（作者 10-07）。改标题：标题名是「旧名 → 新名」（旧名取提议那一刻的 `base.title`）。挪动两条：标题名是那个节点的名字——
    同层那一条把「当众揭穿」挪到「沈砚入巡夜司」后面（第一轮）；跨线那一条把「青绫私信」连同「南市放火」挪到北衙旧案、「北衙抄档旧事」
    后面（第三轮，`backend/e2e_fixture.py` 的 `CROSS_LINE_MOVE_CALL`；三轮在同一条对话里，打开那条对话就都在），撤回时子节点要跟着回主线。
  */
  { kind: "plan.node.fields", title: "沈砚入巡夜司 → 沈砚入巡夜司（T11）" },
  { kind: "plan.node.move", title: "当众揭穿", name: "plan.node.move（同层）", targetId: "n6" },
  { kind: "plan.node.move", title: "青绫私信", name: "plan.node.move（跨线、连子树）", targetId: "n3" },
  /*
    笔记、笔记文件夹那 8 类（G 单，作者 10-15；夹具 `backend/e2e_fixture.py` 的 `ALL_KINDS_NOTES` / `ALL_KINDS_NOTE_FOLDERS` 先建好几样）。笔记的
    名字是正文第一行；改正文、删笔记、删文件夹、文件夹改名取提议那一刻的（`changeList.ts` 的 `KIND_NAMES`）。
  */
  { kind: "note.add", title: "T11新增笔记" },
  { kind: "note.edit", title: "T11要改的笔记" },
  { kind: "note.move", title: "T11要挪的笔记" },
  { kind: "note.remove", title: "T11要删的笔记" },
  { kind: "note.folder.add", title: "T11新建文件夹" },
  { kind: "note.folder.rename", title: "T11笔记文件夹 → T11笔记文件夹（改）" },
  { kind: "note.folder.move", title: "T11要挪的文件夹" },
  { kind: "note.folder.remove", title: "T11待删的文件夹" },
  /*
    H 单那五类（作者 10-15；夹具 `backend/e2e_fixture.py` 的 `ALL_KINDS_MATERIALS` / `ALL_KINDS_TIME_FOLDER` 先建好几样）。挪的那一份资料
    现在的名字；删资料、解散分组取提议那一刻的名字；改节拍一格是那一拍现在的名字（改的是颜色，名字不变）；新建分组是它自己的名字。
  */
  { kind: "material.move", title: "T11要挪的资料" },
  { kind: "material.remove", title: "T11要删的资料" },
  { kind: "beat.fields", title: "夜试" },
  { kind: "time.folder.add", title: "T11新建分组" },
  { kind: "time.folder.dissolve", title: "T11要解散的分组" },
  /*
    F 单那三类（作者 10-15；夹具 `backend/e2e_fixture.py` 先建两条守则：WR1 启用着、提议改正文，WR0 停用着、提议删它）。守则的卡写正文头
    十四个字：改正文那一条是它现在的正文，删的那一条取提议那一刻的；改书名「旧 → 新」。
  */
  { kind: "writing.rule.edit", title: "T11要改的守则：对白不加引…" },
  { kind: "writing.rule.remove", title: "T11要删的守则：停用着，删…" },
  { kind: "work.title", title: "巡夜录 → T11巡夜录（新）" },
] as const satisfies readonly ProposalCase[];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const test = base.extend<{ world: World; fixture: FixtureResult }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  fixture: async ({ world }, use) => {
    await use(await createAllKindsFixture(world));
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

/*
  **这一份文件里的用例并行跑**（作者 10-05 嫌整套检查慢）。e2e 改成几个 worker 并行之后，整套的长度卡在这一份上：30 条（闭集一条 +
  可应用那 29 类各一条；10-07 起 31 条、30 类）一条 7–9 秒，挤在一个 worker 里一条接一条，自己就 5–6 分钟（`Slow test file … (5.8m)`），worker 再加也不变快。
  这 30 条互不相干：`world`、`fixture` 都是每条用例自己起的（上面那一段 `base.extend`，缺省按用例），模块顶上没有存东西、没有
  `beforeAll`，谁先谁后都一样。所以只在这一份里放开（全局的 `fullyParallel` 不开，理由在 `playwright.config.ts`）。
*/
test.describe.configure({ mode: "parallel" });

type FixtureResult = {
  readonly thread_id: string;
  readonly round_id: string;
  readonly derived_round_id: string;
  /** 第三轮：跨线挪动那一条（be 10-07）。 */
  readonly layout_round_id: string;
  readonly round_ids: readonly string[];
  readonly items: readonly {
    readonly kind: string;
    readonly id: string;
    readonly status: string;
    readonly derivedFromItemId?: string | null;
  }[];
};

type JsonObject = Record<string, unknown>;

type ChangeItem = {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly derivedFromItemId?: string | null;
  readonly target: JsonObject;
  readonly payload: JsonObject;
};

function proposalKindsFromContract(): string[] {
  const contract = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "contracts/change-applications.json"), "utf8"),
  ) as { kinds: Record<string, { proposalKind: string | null }> };
  return Object.values(contract.kinds)
    .flatMap((entry) => (entry.proposalKind === null ? [] : [entry.proposalKind]))
    .sort();
}

/**
 * all-kinds fixture 自己会再拒一次真实 `data/` 和未隔离 config；这里把 HOME / works /
 * config 三条也全部钉在本用例的临时世界。`PYTHONUSERBASE` 只保留当前解释器已经在用的
 * 依赖目录，不让临时 HOME 把本地安装的 FastAPI / pydantic-ai 隐掉。
 */
async function createAllKindsFixture(world: World): Promise<FixtureResult> {
  const python = resolvePython();
  const isolatedHome = path.join(world.dir, "fixture-home");
  const isolatedRunFolder = path.join(world.dir, "fixture-run-folder");
  fs.mkdirSync(isolatedHome, { recursive: true });
  fs.mkdirSync(isolatedRunFolder, { recursive: true });
  // 两次 python 都异步跑（~~`execFileSync`~~）：同步跑会把 worker 的事件循环堵上几秒，后面的请求撞上被对面关掉的闲连接
  // （`e2e/README.md`「worker 不许堵事件循环」）。
  const { stdout: userBase } = await execFileAsync(
    python,
    ["-c", "import site; print(site.getuserbase())"],
    { encoding: "utf8" },
  );
  const pythonUserBase = userBase.trim();
  const { stdout: output } = await execFileAsync(
    python,
    ["-m", "backend.e2e_fixture", "all-kinds", world.packagePath],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        HOME: isolatedHome,
        NAVELSTAR_HOME: isolatedRunFolder,
        NAVELSTAR_CONFIG_HOME: world.configHome,
        NAVELSTAR_WORKS_HOME: world.dir,
        PYTHONUSERBASE: process.env.PYTHONUSERBASE ?? pythonUserBase,
      },
      encoding: "utf8",
    },
  );
  return JSON.parse(output) as FixtureResult;
}

async function readJson(world: World, route: string): Promise<unknown> {
  const response = await fetch(`${world.baseURL}/api${route}`);
  if (!response.ok) {
    throw new Error(`GET ${route} failed: ${response.status} ${await response.text()}`);
  }
  return response.json();
}

async function readWork(world: World): Promise<JsonObject> {
  return (await readJson(world, "/work")) as JsonObject;
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`all-kinds fixture item has invalid ${field}`);
  }
  return value;
}

async function changeItems(world: World, fixture: FixtureResult): Promise<ChangeItem[]> {
  const rawItems = await readJson(
    world,
    `/change-items?threadId=${encodeURIComponent(fixture.thread_id)}`,
  );
  if (!Array.isArray(rawItems)) throw new Error("GET /change-items did not return an array");
  return rawItems as ChangeItem[];
}

/** 这一条用例说的是清单里哪一条：同类、守则取第一版（不是「在此基础上修改」出来的第二版）、同类两条时按 `target.id`。 */
function itemOf(proposal: ProposalCase, entry: ChangeItem): boolean {
  if (entry.kind !== proposal.kind) return false;
  if (proposal.kind === "writing.rule.add" && entry.derivedFromItemId != null) return false;
  return proposal.targetId === undefined || entry.target["id"] === proposal.targetId;
}

async function visibleTitle(
  world: World,
  fixture: FixtureResult,
  proposal: ProposalCase,
  work: JsonObject,
): Promise<string | RegExp> {
  if (proposal.title !== undefined) return proposal.title;
  const item = (await changeItems(world, fixture)).find((entry) => itemOf(proposal, entry));
  if (item === undefined) throw new Error(`fixture has no ${proposal.kind} item`);

  const chapters = Array.isArray(work["chapters"]) ? (work["chapters"] as JsonObject[]) : [];
  if (proposal.kind === "chapter.merge") {
    const ids = strings(item.payload["chapterIds"], "chapterIds");
    // 卡上一章叫「第3章 青绫纸」（`ChapterNow.label`）：第几章是按全书叙事顺序排出来的，这里不另算一遍，只认「第N章 名字」。
    const names = ids.map((id) => {
      const chapter = chapters.find((entry) => entry["id"] === id);
      const title = typeof chapter?.["title"] === "string" ? chapter["title"] : id;
      return `第\\d+章 ${escapeRegExp(title)}`;
    });
    return new RegExp(`^${names.join("、")}$`);
  }
  /*
    提议卡 fe-newkinds 那几类的标题名（`changeList.ts` 的 `KIND_NAMES`）：章纲修改是那一章的「第N章 名字」；卷纲修改、卷移动是
    卷名；故事线移动是线名；两类改名是「旧名 → 新名」（旧名取提议那一刻的，夹具提议之后没人动过，就是现名）。
  */
  const lines = Array.isArray(work["lines"]) ? (work["lines"] as JsonObject[]) : [];
  const volumes = Array.isArray(work["volumes"]) ? (work["volumes"] as JsonObject[]) : [];
  const titleIn = (rows: JsonObject[], id: unknown): string => {
    const row = rows.find((entry) => entry["id"] === id);
    return typeof row?.["title"] === "string" ? row["title"] : String(id);
  };
  if (proposal.kind === "chapter.outline") {
    return new RegExp(`^第\\d+章 ${escapeRegExp(titleIn(chapters, item.target["chapter_id"]))}$`);
  }
  if (proposal.kind === "volume.outline") return titleIn(volumes, item.target["volume_id"]);
  if (proposal.kind === "volume.move") return titleIn(volumes, item.payload["volumeId"]);
  if (proposal.kind === "volume.rename") {
    return `${titleIn(volumes, item.payload["volumeId"])} → ${String(item.payload["title"])}`;
  }
  if (proposal.kind === "story_line.move" || proposal.kind === "story_line.settings") return titleIn(lines, item.target["id"]);
  if (proposal.kind === "story_line.rename") {
    return `${titleIn(lines, item.target["id"])} → ${String(item.payload["title"])}`;
  }
  if (proposal.kind === "beat.merge") {
    const ids = strings(item.payload["beatIds"], "beatIds");
    const beats = chapters.flatMap((chapter) =>
      Array.isArray(chapter["beats"]) ? (chapter["beats"] as JsonObject[]) : [],
    );
    const names = ids.map((id) => {
      const beat = beats.find((entry) => entry["id"] === id);
      return typeof beat?.["title"] === "string" ? beat["title"] : id;
    });
    return names.join("、");
  }
  throw new Error(`${proposal.kind} has no visible-title rule`);
}

const CHAPTER_VERSION_ADVANCES = new Set(["chapter.split", "chapter.merge"]);

/**
 * 每次正向写与反向写都会推进包 `revision`，它是持久化代次，不是作者内容。
 * 实跑 401ed21 后只有拆章与合章无法恢复章 `version`：拆章保留章的正文正反各写一次，
 * version 从 0 到 2；合章保留章的正文写过一次，version 从 0 到 1，而插回的章仍是 0。
 * 所以只在这两类排除实体 `version`；拆/合节拍以及其余 12 类都逐字段比较 version。
 */
function comparableWork(value: unknown, kind: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => comparableWork(entry, kind));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as JsonObject)
      .filter(
        ([key]) =>
          key !== "revision" && !(key === "version" && CHAPTER_VERSION_ADVANCES.has(kind)),
      )
      .map(([key, child]) => [key, comparableWork(child, kind)]),
  );
}

/**
 * 去掉写入时刻那两格（`createdAt` / `updatedAt`）：撤回后再应用时重新建出来的那一行，时刻本来就是新的。
 *
 * 分类清单里每一行的 `id` 也不比（作者 10-06「分类清单自动跟着卡走」）：换分类换成一个清单里没有的名字，后端在同一个事务里**新建**那一行
 * （新铸一个 id）；撤回时它最后一张卡没了、模板空，又自动删掉。再应用一次建出来的是另一行——名字、类、模板、先后都一样，只有 id 是新的。
 */
function withoutWriteTimes(value: unknown): unknown {
  if (value !== null && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as JsonObject)["cardCategories"])) {
    const work = value as JsonObject;
    const categories = (work["cardCategories"] as JsonObject[]).map(({ id: _rebuilt, ...rest }) => rest);
    return withoutWriteTimesIn({ ...work, cardCategories: categories });
  }
  return withoutWriteTimesIn(value);
}

function withoutWriteTimesIn(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutWriteTimesIn);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as JsonObject)
      .filter(([key]) => key !== "createdAt" && key !== "updatedAt")
      .map(([key, child]) => [key, withoutWriteTimesIn(child)]),
  );
}

/**
 * 按「这一类 + 标题行」找卡。~~按「类名：标题名」那一整行找~~——作者 2026-09-23 那一版卡上标题行只写名字（类名由首行 badge 说），
 * 一轮三十类里名字会重（「第3章 青绫纸」既是拆章那一张、也是正文那几张），所以先按卡自己带的 `data-card-kind` 挑类，再认标题行。
 */
/**
 * 按「类 + 标题」找卡；标题重名（两条写作守则前 14 个字一样）时再按**卡外那段理由**认。~~按 `hasText` 认一串「T11 各类夹具守则」~~——
 * 那串字是理由和它后面那几个字碰巧挨在一起凑出来的，理由挪到卡外之后（作者 2026-09-23）就凑不上了。
 */
function cardByTitle(page: Page, kind: string, title: string | RegExp, rationale?: string) {
  const cards = page
    .locator(`li[data-card-kind="${kind}"]`)
    .filter({ has: page.locator("[data-card-title]").getByText(title, { exact: true }) });
  return rationale === undefined
    ? cards
    : cards.filter({ has: page.locator("[data-card-rationale]").getByText(rationale, { exact: true }) }).first();
}

async function openFixtureThread(page: Page): Promise<ReturnType<Page["getByRole"]>> {
  await page.goto("/");
  await railItem(page, "正文").click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar
    .getByRole("button", {
      name: /请依次提出二十九类写作改动，供逐类应用和撤回验收。/,
    })
    .click();
  return sidebar;
}

function assertClosedKindSets(fixture: FixtureResult): void {
  const contractKinds = proposalKindsFromContract();
  // 挪计划节点有两条（同层、跨线），闭集比的是类。
  const declaredKinds = [...new Set(PROPOSALS.map((entry) => entry.kind))].sort();
  const allKinds = [
    "beat.add", "beat.merge", "beat.move", "beat.range", "beat.remove", "beat.split",
    "card.add", "card.description", "card.existence", "card.fields", "chapter.add", "chapter.merge", "chapter.move",
    "chapter.remove", "chapter.rename", "chapter.split", "material.add", "material.edit",
    "plan.node.add", "plan.node.body", "plan.node.move", "plan.node.remove",
    "relation.add", "relation.remove", "text.insert", "text.replace", "time.point.add",
    "time.point.move", "time.point.remove", "time.point.rename", "writing.rule.add",
    // 提议卡 fe-newkinds 那十类。
    "chapter.outline", "story_line.add", "story_line.move", "story_line.remove", "story_line.rename",
    "volume.add", "volume.move", "volume.outline", "volume.remove", "volume.rename",
    // 对应正文那三类（2026-10-05）。
    "plan.node.ref.add", "plan.node.ref.remove", "plan.node.ref.update",
    // 改计划节点的标题 / 时间（作者 10-07）。
    "plan.node.fields",
    // 改设定卡的字段值（C2，作者 10-10）。
    "card.field_values",
    // 改故事线的作用描述 / 节点模板（C2 B 步）。
    "story_line.settings",
    // 笔记、笔记文件夹（G 单，作者 10-15）。
    "note.add", "note.edit", "note.move", "note.remove",
    "note.folder.add", "note.folder.move", "note.folder.remove", "note.folder.rename",
    // 设定卡的分类（作者 10-14）。
    "card_category.add", "card_category.move", "card_category.remove", "card_category.rename", "card_category.settings",
    // H 单（作者 10-15）。
    "material.move", "material.remove", "beat.fields", "time.folder.add", "time.folder.dissolve",
    // 删概念卡（E 单，作者 10-15）。
    "card.remove",
    // F 单（作者 10-15）。
    "writing.rule.edit", "writing.rule.remove", "work.title",
  ].sort();
  expect(declaredKinds).toEqual(contractKinds);
  expect([...new Set(fixture.items.map((item) => item.kind))].sort()).toEqual(allKinds);
  expect(fixture.items.filter((item) => item.kind === "writing.rule.add")).toHaveLength(2);
  const derived = fixture.items.find((item) => item.derivedFromItemId !== null && item.derivedFromItemId !== undefined);
  expect(derived?.kind).toBe("writing.rule.add");
  expect(fixture.items.every((item) => item.status === "pending")).toBe(true);
}

test("69 类样例闭集：55 类可应用", async ({ page, fixture }) => {
  assertClosedKindSets(fixture);
  const sidebar = await openFixtureThread(page);
  await expect(sidebar.getByText("这一条我暂时不认识", { exact: true })).toHaveCount(0);
  // 守则那一家两版收进一张卡组（作者 10-28 继续抽卡几版并行，单子 order-fe-reroll-version-deck）：卡组一次翻一版，按钮叫「应用本版」，另一版在翻页后面。
  const versionDeck = sidebar.locator("[data-version-deck]");
  await expect(versionDeck).toHaveCount(1);
  await expect(versionDeck.locator("[data-version-pager-label]")).toHaveText("版本 2 / 2");
  await expect(sidebar.getByRole("button", { name: /^应用(本版)?$/ })).toHaveCount(fixture.items.length - 1);
});

/**
 * 已经搬到后端采纳的那几类（采纳搬到后端第 1 批，`contracts/adopt-on-backend.json`，前后端共读的那份名单）：卡上「应用」「撤回」都调后端那一份
 * （`POST /change-items/adopt`、`POST /change-items/{id}/undo`），页面一笔 `DELETE`、一笔记账 `PATCH …/status`、`restore-removed`、`…/revert` 都不发。
 */
const ON_BACKEND = new Set(
  (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "contracts", "adopt-on-backend.json"), "utf8")) as { kinds: string[] }).kinds,
);

for (const proposal of PROPOSALS) {
  test(`${"name" in proposal ? proposal.name : proposal.kind}：应用后撤回，作品逐字段回到应用前；撤回后能再应用`, async ({ page, world, fixture }) => {
    test.setTimeout(90_000);
    assertClosedKindSets(fixture);
    const sidebar = await openFixtureThread(page);
    const requests: { method: string; path: string }[] = [];
    page.on("request", (request) => {
      requests.push({ method: request.method(), path: new URL(request.url()).pathname.replace(/^\/api/, "") });
    });

    const confirmations: string[] = [];
    const unexpectedConfirmations: string[] = [];
    const undoConfirmation = "撤回这一条？作品会改回采纳之前的样子。";
    page.on("dialog", async (dialog) => {
      const message = dialog.message();
      confirmations.push(message);
      const isUndo = message === undoConfirmation;
      const isChapterRemoval = proposal.kind === "chapter.remove" && !isUndo;
      if (!isUndo && !isChapterRemoval) unexpectedConfirmations.push(message);
      await dialog.accept();
    });

    const rawBefore = await readWork(world);
    const before = comparableWork(rawBefore, proposal.kind);
    const title = await visibleTitle(world, fixture, proposal, rawBefore);
    // 守则那一家有两版、收在一张卡组里：先翻到版本 1（这一条问的是第一版）。
    if (proposal.kind === "writing.rule.add") {
      await sidebar.locator("[data-version-deck]").getByRole("group", { name: "这一处的几个版本" }).getByRole("button", { name: "看版本 1" }).click();
    }
    const card = cardByTitle(
      page,
      proposal.kind,
      title,
      // 第一版（夹具里另有一条「在此基础上修改」出来的第二版，理由是「T11 同一处第二版」）。
      proposal.kind === "writing.rule.add" ? "T11 各类夹具" : undefined,
    );
    await expect(card, `${proposal.kind} 的卡片没有按可见标题出现`).toBeVisible();

    // 卡组里那一页叫「应用本版」（作者 10-28：~~应用这一版~~）。
    const apply = card.getByRole("button", { name: /^应用(本版)?$/ });
    await expect(apply, `${proposal.kind} 没有「应用」`).toBeVisible();
    await apply.click();
    // 卡头上那一颗（~~卡组那一页的抬头上另有一句「已采纳 · 最初那一版」~~，单子 order-fe-reroll-version-deck；fix1 拿掉了那一句，照旧认卡头那一颗）。
    const adopted = sidebar.locator("[data-settled-tag]").getByText("已采纳", { exact: true });
    await expect(adopted, `${proposal.kind} 没有采纳成功`).toBeVisible();

    // 收口后的卡按产品设计只留结论、不再留类别抬头；每个测试只操作一类，撤回按钮唯一。
    const undo = sidebar.getByRole("button", { name: "撤回", exact: true });
    await expect(undo, `${proposal.kind} 采纳后没有「撤回」`).toBeVisible();
    const applied = comparableWork(await readWork(world), proposal.kind);
    expect(applied, `${proposal.kind} 应用落地后作品没有变化`).not.toEqual(before);
    await undo.click();
    /*
      ~~撤回之后卡上是「已撤回」（终态）~~。作者 2026-09-23：「撤销后可以再应用，这个没关系的。」
      撤回 = 回到采纳之前：卡回到待处理，「应用」又在。
    */
    await expect(apply, `${proposal.kind} 撤回之后卡上没有回到可应用`).toBeVisible();
    await expect(sidebar.getByText("已撤回", { exact: true })).toHaveCount(0);

    const after = comparableWork(await readWork(world), proposal.kind);
    expect(after, `${proposal.kind} 撤回后 GET /api/work 没有回到应用前`).toEqual(before);
    const item = (await changeItems(world, fixture)).find((entry) => itemOf(proposal, entry));
    expect(item?.status, `${proposal.kind} 撤回后 change item 不是 pending`).toBe("pending");
    expect(confirmations.filter((message) => message === undoConfirmation)).toEqual([
      undoConfirmation,
    ]);

    // 再应用一次：同一张卡、同一颗按钮，作品回到第一次应用之后的样子。
    await apply.click();
    await expect(adopted, `${proposal.kind} 撤回之后再应用没有成功`).toBeVisible();
    const reapplied = comparableWork(await readWork(world), proposal.kind);
    // 再建出来的那一行（守则）带的是这一次的时刻，和第一次不同是对的：只这两格不比。
    expect(
      withoutWriteTimes(reapplied),
      `${proposal.kind} 撤回后再应用，作品和第一次应用之后不一样`,
    ).toEqual(withoutWriteTimes(applied));
    expect(unexpectedConfirmations, `${proposal.kind} 弹出了不该有的确认框`).toEqual([]);

    if (ON_BACKEND.has(proposal.kind)) {
      // 两次应用、一次撤回都走后端那一份；页面自己一笔删除、一笔记账、一笔复原都没发。
      const sent = (method: string, test: (path: string) => boolean) => requests.filter((one) => one.method === method && test(one.path));
      expect(sent("POST", (one) => one === "/change-items/adopt"), `${proposal.kind} 应用没有走后端`).toHaveLength(2);
      expect(sent("POST", (one) => /^\/change-items\/[^/]+\/undo$/.test(one)), `${proposal.kind} 撤回没有走后端`).toHaveLength(1);
      expect(sent("DELETE", () => true), `${proposal.kind} 页面自己发了删除`).toEqual([]);
      expect(sent("PATCH", (one) => one.endsWith("/status")), `${proposal.kind} 页面自己记了账`).toEqual([]);
      expect(
        requests.filter((one) => one.path.endsWith("/restore-removed") || one.path.endsWith("/revert")),
        `${proposal.kind} 页面自己复原 / 记撤回`,
      ).toEqual([]);
    }
  });
}
