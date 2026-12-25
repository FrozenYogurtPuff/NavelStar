import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PACKAGE_GENERATION_HEADER, rememberPackageGeneration } from "../api/client";
import { storedThreadWithProposals } from "../test-setup";
import { BACKUP_ROOT_LABEL, GENERAL_SETTINGS_TITLE, INDEX_BOOK_BOUND_ON_HOME } from "../settings/panel";
import {
  BACKUP_FOLDER_MISSING,
  BACKUP_UNSET_ACTION,
  BACKUP_UNSET_ACTION_LABEL,
  BACKUP_UNSET_NOTICE,
  BOOK_UNREADABLE,
} from "./bookshelf";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import {
  CREATE_ACTION,
  CREATE_LABEL,
  displayPackageName,
  EXIT_ACTION,
  EXIT_BLOCKED,
  EXIT_SAVING,
  HOME_SETTINGS_LABEL,
  HOME_TITLE,
  NEW_WORK_LABEL,
  packageNameProblem,
  RETRY_SAVE_ACTION,
  ROSTER_LABEL,
  rosterEmptySentence,
  SAMPLE_BOOK_LABEL,
  SWITCH_ACTION,
  SWITCH_BLOCKED,
  WORKS_ROOT_BACK_TO_DATA,
} from "./library";
import { TRANSFER_TITLE } from "./transfer";
import { railButton } from "../variants/railTestKit";

/**
 * 作品选择主页 +「退出作品」（作者 2026-09-12）：
 *
 * > 「启动时默认加载上次选择，但也可以选择退出回到主页的作品选择界面。若未保存完成的作品退出时
 * > 会loading等待保存完成后退出到主界面。」
 *
 * 这里走的是**真的载入那一条路**（`SessionProvider` 不给 `work`，由 `LoadedSessionProvider` 去
 * 读 `/work`），桩是一个很小的后端：它记着「现在开着哪一部」，和 133-BE 的契约一样——
 *
 * - 一部都没开着，`GET /work` 回 409 `{"error":"no_package_selected",...}`；
 * - `POST /packages/select` 换掉「现在开着」（真后端顺带记下 `lastPackage`）；
 * - `GET /packages` 回 `{packages, current}`。
 *
 * 另外认一条 `PUT /api/settings`，body 里带 `lastPackage: null` 就把「现在开着」清掉——**这一条
 * 前端不该发**，桩认它只是为了让「退出时顺手清了上次那本」这种写法在「刷新之后回不回得去」上
 * 也红，而不只红在「不许发写入」那一句上。
 */

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const OTHER = "第二部.navelstar";
/** 后端没设备份文件夹时 `GET /settings/backup-root` 回的（`settings.backup_root_setting`）。 */
const BACKUP_UNSET = { backupRoot: "", effective: "", exists: false };
/** 示例书在盘上的名字（后端 `sample_book.py`：种子的书名 + 后缀）。 */
const SAMPLE = "巡夜录.navelstar";
const GENERATION = "7";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function stubBackend(start: {
  current: string | null;
  /** 那一笔设定卡改动回什么。缺省落库成功。设定卡标题失败是**回滚**的——没有可重发的。 */
  onPatch?: () => Response | Promise<Response>;
  /** 正文那一笔（`PUT /chapters/{id}/text`）回什么。缺省落库成功。正文失败是 **keep**——留着等重发。 */
  onText?: () => Response | Promise<Response>;
  /** `GET /packages` 的 `details`（136-BE 给书架的每本概况）。不给就不带这个键——136-BE 之前的样子。 */
  details?: unknown[];
  /** 作品文件夹里有哪几部。缺省两部。 */
  packages?: string[];
  /** `GET /settings/works-root` 回什么。缺省：没填过、用 data、文件夹在。 */
  worksRoot?: Record<string, unknown>;
  /**
   * 「改回用 data」（`PUT /settings/works-root` 传空）之后书单是哪几部；回的那一份是「用 data、文件夹在、data 里这几本」。
   * `onClear` 给了就由它回（拿来造存不上）。
   */
  dataPackages?: string[];
  onClear?: () => Response;
  /** 「打开示例书」（`POST /packages/sample`）回什么。缺省照后端：书单里还没有《巡夜录》就加进去、回 `created: true`，有了回 `false`。 */
  onSample?: () => Response;
  /**
   * `GET /settings/backup-root` 回什么（SHELFSEARCHBOLD 第 1 条）。缺省照后端没设的样子：原文空、`effective` 空、`exists: false`。
   * `PUT` 存下作者填的：非空就是「设了、在」，空就回到没设。给 `"fail"` 就回 500（读不回来）。
   */
  backupRoot?: Record<string, unknown> | "fail";
}) {
  const state = {
    current: start.current,
    packages: start.packages ?? [work.packageName, OTHER],
    worksRoot: start.worksRoot ?? {
      worksRoot: "",
      effective: "/Users/x/NavelStar/data",
      source: "default",
      exists: true,
      defaultPackageCount: (start.packages ?? [work.packageName, OTHER]).length,
    },
    backupRoot: start.backupRoot ?? BACKUP_UNSET,
  };
  let revision = work.revision;
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ method, url, body });
      const path = url.split("?")[0];
      if (method === "GET" && path === "/api/work") {
        if (state.current === null) {
          return json(409, { error: "no_package_selected", detail: "还没有选择作品" });
        }
        return json(
          200,
          { ...work, packageName: state.current },
          { [PACKAGE_GENERATION_HEADER]: GENERATION },
        );
      }
      if (method === "GET" && path === "/api/packages") {
        return json(200, {
          packages: state.packages,
          current: state.current,
          ...(start.details === undefined ? {} : { details: start.details }),
        });
      }
      if (method === "POST" && path === "/api/packages/select") {
        state.current = String(body?.name ?? "");
        return json(200, { name: state.current, generation: Number(GENERATION) });
      }
      if (method === "POST" && path === "/api/packages") {
        return json(200, { name: `${String(body?.name ?? "")}.navelstar` });
      }
      if (method === "POST" && path === "/api/packages/sample") {
        if (start.onSample !== undefined) return start.onSample();
        const created = !state.packages.includes(SAMPLE);
        if (created) state.packages = [...state.packages, SAMPLE];
        return json(200, { name: SAMPLE, created });
      }
      if (method === "GET" && path === "/api/settings/works-root") return json(200, state.worksRoot);
      if (method === "GET" && path === "/api/settings/backup-root") {
        return state.backupRoot === "fail" ? json(500, { error: "boom", detail: "读不出来" }) : json(200, state.backupRoot);
      }
      if (method === "PUT" && path === "/api/settings/backup-root") {
        const typed = String(body?.backupRoot ?? "");
        state.backupRoot = typed.trim() === "" ? BACKUP_UNSET : { backupRoot: typed, effective: typed, exists: true };
        return json(200, state.backupRoot);
      }
      if (method === "PUT" && path === "/api/settings/works-root") {
        if (start.onClear !== undefined) return start.onClear();
        if (body?.worksRoot === "") {
          state.packages = start.dataPackages ?? [];
          state.worksRoot = {
            worksRoot: "",
            effective: "/Users/x/NavelStar/data",
            source: "default",
            exists: true,
            defaultPackageCount: state.packages.length,
          };
        }
        return json(200, state.worksRoot);
      }
      if (method === "PUT" && path === "/api/settings") {
        if (body !== null && "lastPackage" in body) {
          state.current = (body.lastPackage as string | null) ?? null;
        }
        return json(200, {});
      }
      if (method === "GET" && path.endsWith("/history")) return json(200, []);
      // 协作那一格一打开就发的模型探测：空请求体的 `POST /agent/chat`。回 400 = 「配过了」
      // （同 `VariantAWrite.test.tsx` 的 `stubChangeList` 缺省）。
      if (method === "POST" && path === "/api/agent/chat" && body === null) return json(400, {});
      if (method === "PATCH" && path.startsWith("/api/concepts/")) {
        return await (start.onPatch ?? (() => json(200, { revision: work.revision + 1 })))();
      }
      if (method === "PUT" && /^\/api\/chapters\/[^/]+\/text$/.test(path)) {
        return await (start.onText ?? (() => json(200, { revision: (revision += 1) })))();
      }
      // 创作页那一格对话开口要读的两样，形状照 `VariantAWrite.test.tsx` 的 `stubChangeList`。
      if (path.startsWith("/api/agent/threads/")) return json(200, storedThreadWithProposals([]));
      if (path.includes("/change-sets") || path.includes("/items")) return json(200, []);
      // 其余照 `stubChangeList` 的兜底回一个 revision：这几条问的不是它们。
      revision += 1;
      return json(200, { revision });
    }),
  );
  return { calls, state };
}

afterEach(() => {
  // 代次是模块级的，活得比一条测试长（同 `entry.test.tsx`）。
  rememberPackageGeneration(null);
});

/**
 * 真的载入那一条路：不给 `work`。缺省停在世界观页——那一页一打开就有一张设定卡可改（设定卡失败是回滚
 * 的）；要一笔失败后还等着重发的，就去创作页改正文（正文失败是 keep）。
 */
function openApp(surface: "world" | "write" = "world") {
  return render(
    <SessionProvider initialSurface={surface}>
      <VariantA />
    </SessionProvider>,
  );
}

const home = () => screen.queryByText(HOME_TITLE);
/** 进了那一本：世界观页正中那张卡的标题框在。 */
const cardTitle = () => screen.findByLabelText("设定标题");
/**
 * 会改后端状态的那几类请求：动作品、切作品、改设置。协作那一格载入后自己排时间发的模型探测
 * （空请求体的 `POST /agent/chat`）不算——它什么都不写，也不是退出发的。
 */
const isWrite = (call: Call) =>
  call.method !== "GET" && !(call.url.endsWith("/agent/chat") && call.body === null);
const selects = (calls: Call[]) =>
  calls.filter((call) => call.method === "POST" && call.url.endsWith("/packages/select"));

const textPuts = (calls: Call[]) =>
  calls.filter(
    (call) => call.method === "PUT" && /^\/api\/chapters\/[^/]+\/text$/.test(call.url.split("?")[0]),
  );

/** 在正文末尾添一句，走作者打字那条路（`input`）。 */
async function typeIntoManuscript(extra: string) {
  const editor = await screen.findByRole("textbox", { name: "章节正文" });
  editor.textContent = `${editor.textContent ?? ""}${extra}`;
  fireEvent.input(editor);
}

/** 被拦下时那一句所在的那一格（屏幕上可能同时还有失败横条那一格 `alert`）。 */
async function blockedNotice(message: string): Promise<HTMLElement> {
  const text = await screen.findByText(message);
  const box = text.closest<HTMLElement>('[role="alert"]');
  if (box === null) throw new Error(`「${message}」不在一个 alert 里`);
  return box;
}

const diskFull = () => json(500, { error: "disk_full", detail: "磁盘满了" });

/** 点书架最后一格那本空书，等起名小窗开出来，交回小窗里那一格名字框。 */
async function openNewWorkDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: NEW_WORK_LABEL }));
  const dialog = await screen.findByRole("dialog", { name: NEW_WORK_LABEL });
  return within(dialog).getByLabelText(CREATE_LABEL);
}

/** 书架上每一本书的封面底色，按书架上的顺序。 */
function coverTones(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-cover-tone]")).map(
    (cover) => cover.dataset.coverTone ?? "",
  );
}

/**
 * ~~从作品菜单里点「退出作品」~~——菜单里那一项作者 2026-09-14 删了，顶栏左边那颗「回到书架」是唯一
 * 入口，走的是同一个 `beginExit`。所以下面「退出作品」那一族问的事一件没变，只换了按哪一颗。
 */
async function exitToShelf() {
  fireEvent.click(
    railButton("回到书架"),
  );
}

describe("启动", () => {
  it("后端一部都没开着（409 no_package_selected）：是作品选择主页，不是报错页", async () => {
    stubBackend({ current: null });
    openApp();

    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    const roster = await screen.findByRole("list", { name: ROSTER_LABEL });
    expect(
      within(roster).getByRole("button", { name: displayPackageName(work.packageName) }),
    ).toBeInTheDocument();
    expect(within(roster).getByRole("button", { name: "第二部" })).toBeInTheDocument();
    // 报错页那颗「重试」和它那几句说明都不在。
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    // 标题下面那一行说明作者 2026-09-12 说「删除」——书架本身已经说明了点书就打开。标题照留。
    expect(screen.getByRole("heading", { name: HOME_TITLE })).toBeInTheDocument();
    expect(screen.queryByText("点一本就打开它。")).toBeNull();
    expect(screen.queryByText("这本书是用更新的版本保存的，请先更新程序。")).toBeNull();
  });

  it("后端开着一部：直接进去，不经过主页，也不替它 select", async () => {
    const { calls } = stubBackend({ current: work.packageName });
    openApp();

    expect(await cardTitle()).toBeInTheDocument();
    expect(home()).toBeNull();
    expect(selects(calls)).toEqual([]);
  });
});

describe("主页上点一本", () => {
  it("先 select、后端点了头才进；进去读的那一次 /work 排在 select 后面，读回来的就是那一本", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    fireEvent.click(await screen.findByRole("button", { name: "第二部" }));
    expect(await cardTitle()).toBeInTheDocument();

    expect(selects(calls)).toHaveLength(1);
    expect(selects(calls)[0].body).toEqual({ name: OTHER });
    const selectAt = calls.indexOf(selects(calls)[0]);
    const lastWorkAt = calls.map((call) => `${call.method} ${call.url}`).lastIndexOf("GET /api/work");
    expect(lastWorkAt).toBeGreaterThan(selectAt);
    expect(home()).toBeNull();
  });
});

/**
 * ~~主页上的新建：页面上那一格名字框~~ 2026-09-12 起主页是书架（136），新建是书架最后一格那本空书，点开
 * 一个起名小窗（`NewPackageDialog`：外壳和「+ 新增卷」同一份，校验是 `packageNameProblem`）。问的事一个
 * 没变：名字有毛病按不动、说的是那一句；没毛病就建好直接打开。
 */
describe("主页上的新建：书架最后一格，和「作品包」对话框同一套名字校验", () => {
  it("名字有毛病时按不动，当场说的就是 packageNameProblem 那一句，回车也不算，一个请求都不发", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    const field = await openNewWorkDialog();
    fireEvent.change(field, { target: { value: "上卷/下卷" } });
    const create = screen.getByRole("button", { name: CREATE_ACTION });

    expect(create).toBeDisabled();
    // 尺是 `library.ts` 那一个函数本身，不抄它的字。
    expect(screen.getByText(packageNameProblem("上卷/下卷") ?? "")).toBeInTheDocument();
    fireEvent.click(create);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("名字没毛病：回车就建、建好就打开——select 的是后端回来那个带后缀的名字", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    const field = await openNewWorkDialog();
    fireEvent.change(field, { target: { value: "第三部" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await cardTitle()).toBeInTheDocument();

    const created = calls.filter((call) => call.method === "POST" && call.url.endsWith("/api/packages"));
    expect(created.map((call) => call.body)).toEqual([{ name: "第三部" }]);
    expect(selects(calls).map((call) => call.body)).toEqual([{ name: "第三部.navelstar" }]);
  });
});

/**
 * 「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：书架上「新建作品」左边一格。后端造一本《巡夜录》（已经有了就回那一本），前端照「新建作品」那样
 * 拿回来的名字 select、进去。真后端那一半（造在哪、不覆盖、409）在 pytest `test_sample_book_and_changelog.py`，这里钉前端点了发什么、按什么次序。
 */
describe("打开示例书", () => {
  const samplePosts = (calls: Call[]) => calls.filter((call) => call.method === "POST" && call.url === "/api/packages/sample");

  it("点了：先 POST /packages/sample，再 select 后端回来的那个名字，进到那一本；不走新建那一条", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    fireEvent.click(await screen.findByRole("button", { name: SAMPLE_BOOK_LABEL }));
    expect(await cardTitle()).toBeInTheDocument();
    expect(samplePosts(calls)).toHaveLength(1);
    expect(selects(calls).map((call) => call.body)).toEqual([{ name: SAMPLE }]);
    // 次序：造（或拿到）那一本在前，select 在后。
    expect(calls.indexOf(samplePosts(calls)[0])).toBeLessThan(calls.indexOf(selects(calls)[0]));
    expect(calls.filter((call) => call.method === "POST" && call.url === "/api/packages")).toEqual([]);
  });

  it("已经有了（后端回 created: false）：照样打开那一本", async () => {
    const { calls } = stubBackend({ current: null, packages: [work.packageName, SAMPLE] });
    openApp();

    fireEvent.click(await screen.findByRole("button", { name: SAMPLE_BOOK_LABEL }));
    expect(await cardTitle()).toBeInTheDocument();
    expect(selects(calls).map((call) => call.body)).toEqual([{ name: SAMPLE }]);
  });

  it("没造成（作品文件夹这一刻没了，后端 409 works_root_missing）：说后端那句、不 select、留在书架上", async () => {
    const detail = "作品文件夹 /Volumes/旧U盘/data 找不到了。请前往「设置 · 作品文件夹」换一个已有的文件夹，或者改回用 data，再打开示例书。";
    const { calls } = stubBackend({
      current: null,
      onSample: () => json(409, { error: "works_root_missing", detail }),
    });
    openApp();

    fireEvent.click(await screen.findByRole("button", { name: SAMPLE_BOOK_LABEL }));
    expect(await screen.findByText(`打开示例书失败：${detail}`)).toBeInTheDocument();
    expect(selects(calls)).toEqual([]);
    expect(home()).toBeInTheDocument();
  });
});

/**
 * 书架（作者 2026-09-12：「换成一个轻度拟物的书架，上面的作品就是书，然后书架最后一个空元素是添加
 * 按钮，点击可以新建作品。」）。长相由浏览器看；这里钉的是它**说什么、在哪、点了做什么**。
 */
describe("书架", () => {
  it("每一本书都在，可访问名里有书名；最后一格是「新建作品」，它前面一格是「打开示例书」", async () => {
    stubBackend({ current: null });
    openApp();

    const shelf = await screen.findByRole("list", { name: ROSTER_LABEL });
    const items = await within(shelf).findAllByRole("listitem");
    // ~~3 格（两本书 + 新建）~~：EXP-BATCH46 第 2 条加了「打开示例书」那一格。
    expect(items).toHaveLength(4);
    expect(within(items[items.length - 2]).getByRole("button", { name: SAMPLE_BOOK_LABEL })).toBeInTheDocument();
    // 每本书的格子里两颗按钮：打开书那一颗（可访问名以书名开头）、封面右上角「⋯」（「「书名」的更多操作」，RESTORE）。
    expect(within(items[0]).getByRole("button", { name: new RegExp(`^${displayPackageName(work.packageName)}`) })).toBeInTheDocument();
    expect(within(items[1]).getByRole("button", { name: /^第二部/ })).toBeInTheDocument();
    expect(within(items[0]).getByRole("button", { name: `「${displayPackageName(work.packageName)}」的更多操作` })).toBeInTheDocument();
    // 新建那一格永远是最后一格。
    expect(within(items[items.length - 1]).getByRole("button", { name: NEW_WORK_LABEL })).toBeInTheDocument();
  });

  it("有概况时，书下面是「N 章 · M 字」和「x 天前改过」，可访问名里也有；封面上印的是作品的书名", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    stubBackend({
      current: null,
      details: [
        { name: work.packageName, title: "巡夜录·卷一", chapterCount: 15, wordCount: 1234, updatedAt: twoDaysAgo },
        // 坏掉的那一本（136-BE 的形状）：书名是名字去掉后缀，章数、字数、时间都是 null。
        { name: OTHER, title: "第二部", chapterCount: null, wordCount: null, updatedAt: null },
      ],
    });
    openApp();

    expect(
      await screen.findByRole("button", { name: "巡夜录·卷一，15 章 · 1234 字，2 天前改过" }),
    ).toBeInTheDocument();
    // 坏掉的那一本照样在书架上；下面那一行说「读不出」，不画成空白；读不到时间，那一行就不说。
    expect(screen.getByRole("button", { name: `第二部，${BOOK_UNREADABLE}` })).toBeInTheDocument();
  });

  it("起名小窗：空名按不下去；Esc 取消，什么都不发", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    const field = await openNewWorkDialog();
    expect(screen.getByRole("button", { name: CREATE_ACTION })).toBeDisabled();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: NEW_WORK_LABEL })).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  /**
   * 作者 2026-09-12 对着主页上那颗「⚙ 项目设置」：「这个不应该是项目设置，应该是通用的吧？修改为设置
   * 即可」。只改主页这一颗；空名单那句指路话跟着指去「设置」——主页上没有叫「项目设置」的东西了。
   */
  it("主页上那颗叫「设置」，不叫「项目设置」；名单空时那句话指去的也是「设置」", async () => {
    stubBackend({ current: null, packages: [] });
    openApp();

    expect(await screen.findByRole("button", { name: HOME_SETTINGS_LABEL })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "项目设置" })).toBeNull();
    expect(await screen.findByText(rosterEmptySentence(HOME_SETTINGS_LABEL))).toBeInTheDocument();
    // 空书架上仍然有新建那一格。
    expect(screen.getByRole("button", { name: NEW_WORK_LABEL })).toBeInTheDocument();

    // 137：从主页打开的框也叫「设置」；跟某一本书绑定的那几块不在，换成一句什么时候能看（~~向量检索那一节的 `BOOK_BOUND_ON_HOME`~~：
    // 那一节第 2f 步删了，跟书走的只剩索引层的进度和翻看）。
    fireEvent.click(screen.getByRole("button", { name: HOME_SETTINGS_LABEL }));
    const dialog = await screen.findByRole("dialog", { name: GENERAL_SETTINGS_TITLE });
    fireEvent.click(within(dialog).getByRole("button", { name: "模型" }));
    expect(await within(dialog).findByText(INDEX_BOOK_BOUND_ON_HOME)).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("嵌入模型")).toBeNull();
  });

  /**
   * 封面颜色认的是**这一本书**（包名），不是书名——调度端写的是「从书名稳定地算出来」，这里改了一处：
   * 书名作者随时会改，按它算，改一次名封面就换一次颜色，作者会以为那是另一本。
   *
   * 两个书名是挑过的：按 `coverTone` 的算法，「夜巡录」和「改过的书名」落在两种不同的颜色上——拿书名
   * 去算的话，这一条一定红（挑两个碰巧同色的名字，这一条就测不到它要测的东西）。
   */
  it("作者改了书名，封面不换色：颜色认的是包名", async () => {
    const detail = (title: string) => [
      { name: work.packageName, title, chapterCount: 1, wordCount: 1, updatedAt: null },
    ];
    stubBackend({ current: null, details: detail("夜巡录") });
    const first = openApp();
    await screen.findByRole("button", { name: /^夜巡录/ });
    const before = coverTones();
    first.unmount();

    stubBackend({ current: null, details: detail("改过的书名") });
    openApp();
    await screen.findByRole("button", { name: /^改过的书名/ });
    expect(coverTones()).toEqual(before);
  });

  it("封面颜色稳定：同一本书渲染两次，颜色一模一样（钉住「别用随机数」）", async () => {
    stubBackend({ current: null });
    const first = openApp();
    await screen.findByRole("list", { name: ROSTER_LABEL });
    const before = coverTones();
    expect(before).toHaveLength(2);
    first.unmount();

    openApp();
    await screen.findByRole("list", { name: ROSTER_LABEL });
    expect(coverTones()).toEqual(before);
  });
});

/**
 * 没设备份文件夹时书架上整体说一句（SHELFSEARCHBOLD 第 1 条，作者 12-09 批）。三种状态各一条：没设说、设了不说、找不到不说（每本书下面照旧
 * 「备份文件夹找不到」）；空书架没设也说；读不回来不说；后面那颗「设置」开的是设置框「作品文件夹」那一页、光标在备份文件夹的路径框里，存好关框这句就没了。
 *
 * 那句话逐字写在这儿（`NOTICE`），不只拿常量比：常量被改空、改丢一半，「在不在」那几条照样过。
 */
describe("书架上「未设置备份文件夹」那一句", () => {
  const NOTICE = "未设置备份文件夹。设置后，作品有改动时自动备份。";
  const notice = () => screen.queryByText(NOTICE, { exact: false });
  const action = () => screen.queryByRole("button", { name: BACKUP_UNSET_ACTION_LABEL });
  const done = new Date(Date.now() - 3_600_000).toISOString();
  const details = (backup: Record<string, unknown>) => [
    { name: work.packageName, title: "巡夜录", chapterCount: 15, wordCount: 1234, updatedAt: done, backup },
    { name: OTHER, title: "第二部", chapterCount: 3, wordCount: 99, updatedAt: done, backup },
  ];
  /** 书架画出来、两本书都在（概况读回来了）。 */
  async function shelfReady() {
    const shelf = await screen.findByRole("list", { name: ROSTER_LABEL });
    await within(shelf).findByRole("button", { name: /^巡夜录/ });
    return shelf;
  }
  /** 那一次 `GET /settings/backup-root` 回来了：这之后不出那句才算「不说」，不是「还没读回来」。 */
  async function backupRootRead(calls: Call[]) {
    await waitFor(() => expect(calls.some((call) => call.method === "GET" && call.url === "/api/settings/backup-root")).toBe(true));
    await act(async () => {
      await Promise.resolve();
    });
  }

  it("没设：书架上说一句（只说一遍，不在每本书下面各说），后面一颗「设置」；书下面没有备份那一行", async () => {
    expect(BACKUP_UNSET_NOTICE).toBe(NOTICE);
    stubBackend({ current: null, details: details({ state: "off" }) });
    openApp();

    const shelf = await shelfReady();
    expect(await screen.findAllByText(NOTICE, { exact: false })).toHaveLength(1);
    // 在书架那张名单外面（整体一句），不在哪一本书的格子里。
    expect(shelf).not.toContainElement(notice());
    const button = action();
    expect(button).not.toBeNull();
    expect(button).toHaveTextContent(BACKUP_UNSET_ACTION);
    // 看得见的字包在读屏名字里；和右上角那颗「设置」不同名。
    expect(BACKUP_UNSET_ACTION_LABEL).toContain(BACKUP_UNSET_ACTION);
    expect(screen.getAllByRole("button", { name: HOME_SETTINGS_LABEL })).toHaveLength(1);
    expect(document.querySelectorAll("[data-book-backup]")).toHaveLength(0);
    // 不弹框、不拦打开书。
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(shelf).getByRole("button", { name: /^巡夜录/ })).toBeEnabled();
  });

  it("设了、文件夹在：不说；书下面是「上次备份」", async () => {
    const { calls } = stubBackend({
      current: null,
      details: details({ state: "done", at: done }),
      backupRoot: { backupRoot: "/Volumes/备份盘/NavelStar", effective: "/Volumes/备份盘/NavelStar", exists: true },
    });
    openApp();

    await shelfReady();
    await backupRootRead(calls);
    expect(notice()).toBeNull();
    expect(action()).toBeNull();
    const lines = Array.from(document.querySelectorAll("[data-book-backup]")).map((line) => line.textContent);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/^上次备份：/);
  });

  it("最近一次没备成：书下面那一行照实说原因，超宽截断、悬停看全（BACKUP2 第 5 条）；不弹框、照样能打开", async () => {
    const { calls } = stubBackend({
      current: null,
      details: details({ state: "done", at: done, failure: "备份文件夹所在的磁盘空间不足。", failedAt: done }),
      backupRoot: { backupRoot: "/Volumes/备份盘/NavelStar", effective: "/Volumes/备份盘/NavelStar", exists: true },
    });
    openApp();

    await shelfReady();
    await backupRootRead(calls);
    const lines = Array.from(document.querySelectorAll<HTMLElement>("[data-book-backup]"));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.textContent).toMatch(/^上次备份：/u);
    // 另起一行（书下面那一栏只有封面宽，接在同一行后面会整个被截掉）。
    const failures = Array.from(document.querySelectorAll<HTMLElement>("[data-book-backup-failure]"));
    expect(failures).toHaveLength(2);
    for (const line of failures) {
      expect(line.textContent).toBe("之后备份失败：备份文件夹所在的磁盘空间不足");
      expect(line.title).toBe(line.textContent);
      expect(line.className).toContain("truncate");
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("设了但找不到：不说这一句；每本书下面照旧「备份文件夹找不到」", async () => {
    const { calls } = stubBackend({
      current: null,
      details: details({ state: "missing" }),
      backupRoot: { backupRoot: "/Volumes/拔掉的盘/备份", effective: "/Volumes/拔掉的盘/备份", exists: false },
    });
    openApp();

    await shelfReady();
    await backupRootRead(calls);
    expect(notice()).toBeNull();
    expect(action()).toBeNull();
    expect(Array.from(document.querySelectorAll("[data-book-backup]")).map((line) => line.textContent)).toEqual([
      BACKUP_FOLDER_MISSING,
      BACKUP_FOLDER_MISSING,
    ]);
    expect(BACKUP_FOLDER_MISSING).toBe("备份文件夹找不到");
  });

  it("书架上一本书都没有：没设也照样说", async () => {
    stubBackend({ current: null, packages: [] });
    openApp();

    expect(await screen.findByText(rosterEmptySentence(HOME_SETTINGS_LABEL))).toBeInTheDocument();
    expect(await screen.findByText(NOTICE, { exact: false })).toBeInTheDocument();
    expect(action()).not.toBeNull();
  });

  it("读不回来（500）：不说——不知道就不提醒", async () => {
    const { calls } = stubBackend({ current: null, details: details({ state: "off" }), backupRoot: "fail" });
    openApp();

    await shelfReady();
    await backupRootRead(calls);
    expect(notice()).toBeNull();
  });

  it("点「设置」：开设置框落在「作品文件夹」，光标在备份文件夹的路径框里；填好保存、关框，这一句就没了", async () => {
    const { calls } = stubBackend({ current: null, details: details({ state: "off" }) });
    openApp();

    await shelfReady();
    fireEvent.click(await screen.findByRole("button", { name: BACKUP_UNSET_ACTION_LABEL }));
    const dialog = await screen.findByRole("dialog", { name: GENERAL_SETTINGS_TITLE });
    expect(within(dialog).getByRole("button", { name: "作品文件夹" })).toHaveAttribute("aria-current", "page");
    const path = await within(dialog).findByRole("textbox", { name: BACKUP_ROOT_LABEL });
    await waitFor(() => expect(document.activeElement).toBe(path));

    fireEvent.change(path, { target: { value: "/Volumes/备份盘/NavelStar" } });
    fireEvent.click(within(dialog.querySelector<HTMLElement>("[data-backup-root]")!).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("已保存。")).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "PUT" && call.url === "/api/settings/backup-root")).toEqual([
      { method: "PUT", url: "/api/settings/backup-root", body: { backupRoot: "/Volumes/备份盘/NavelStar" } },
    ]);
    // 框还开着时那一句还在（关框才再读一次）。
    expect(notice()).not.toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: `关闭${GENERAL_SETTINGS_TITLE}` }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(action()).toBeNull();
  });

  it("右上角那颗「设置」开的框不落到备份文件夹：光标不在那个路径框里", async () => {
    stubBackend({ current: null, details: details({ state: "off" }) });
    openApp();

    await shelfReady();
    fireEvent.click(screen.getByRole("button", { name: HOME_SETTINGS_LABEL }));
    const dialog = await screen.findByRole("dialog", { name: GENERAL_SETTINGS_TITLE });
    const path = await within(dialog).findByRole("textbox", { name: BACKUP_ROOT_LABEL });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).not.toBe(path);
  });
});

/**
 * 作品文件夹找不到了（作者朋友 10-11 换版本）：旧设置里的作品文件夹是一条绝对路径，跟着 data 复制到新版，指的地方没了，
 * 书单一本都没有——书其实在新版的 data 里。选书那一页得明说，并且由作者点了才改设置。
 *
 * 断言里的话是逐字写出来的，不从 `worksRootGone` 拿：把那句话拿掉或者说丢一半，这几条要红。
 */
describe("作品文件夹找不到了", () => {
  const GONE = "/Volumes/旧U盘/NavelStar/data";
  const gone = (source: string, defaultPackageCount: number) => ({
    worksRoot: GONE,
    effective: GONE,
    source,
    exists: false,
    defaultPackageCount,
  });
  const generic = () => screen.queryByText(rosterEmptySentence(HOME_SETTINGS_LABEL));
  const newWork = () => screen.getByRole("button", { name: NEW_WORK_LABEL });
  const sampleBook = () => screen.getByRole("button", { name: SAMPLE_BOOK_LABEL });
  /** 「新建作品」那一格点不动时底下那句（CONTROL 10-11）。逐字写在这儿。 */
  const BLOCKED_SETTINGS = "作品文件夹找不到了，请改回用 data 或前往设置换一个，才能新建。";
  const BLOCKED_ENV = "作品文件夹找不到了，先把它建好，才能新建。";
  /**
   * 新建点不动：灰着、说为什么、点了不开起名小窗、也不发 `POST /packages`。「打开示例书」同样点不动（EXP-BATCH46 第 2 条，后端同样拒），
   * 为什么是同一句（只在新建底下印一遍，示例书那一格拿它当描述），点了也不发 `POST /packages/sample`。
   */
  function expectCreateBlocked(reason: string, calls: Call[]) {
    expect(newWork()).toBeDisabled();
    expect(newWork()).toHaveAccessibleDescription(reason);
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getAllByText(reason)).toHaveLength(1);
    fireEvent.click(newWork());
    expect(screen.queryByRole("dialog", { name: NEW_WORK_LABEL })).toBeNull();
    expect(calls.filter((call) => call.method === "POST" && call.url === "/api/packages")).toEqual([]);
    expect(sampleBook()).toBeDisabled();
    expect(sampleBook()).toHaveAccessibleDescription(reason);
    fireEvent.click(sampleBook());
    expect(calls.filter((call) => call.method === "POST" && call.url === "/api/packages/sample")).toEqual([]);
  }

  it("data 里有两本：说出路径找不到、问要不要改回用 data；点了才发一次 PUT 传空，书单出来", async () => {
    const { calls } = stubBackend({
      current: null,
      packages: [],
      worksRoot: gone("settings", 2),
      dataPackages: [work.packageName, OTHER],
    });
    openApp();

    expect(
      await screen.findByText(`作品文件夹 ${GONE} 找不到了。这台电脑上 data 里有 2 本书，要改回用 data 吗？`),
    ).toBeInTheDocument();
    // 原因已经说了，泛泛那句不再一起出来；书架上只有「打开示例书」「新建作品」那两格（~~只有新建那一格~~，EXP-BATCH46 第 2 条）。
    expect(generic()).toBeNull();
    const roster = screen.getByRole("list", { name: ROSTER_LABEL });
    expect(within(roster).getAllByRole("listitem")).toHaveLength(2);
    // 新建点不动（不许在那条旧路径上把文件夹建出来，CONTROL 10-11）。
    expectCreateBlocked(BLOCKED_SETTINGS, calls);
    // 只说，不替作者改：点之前一笔写入都没有。
    expect(calls.filter(isWrite)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: WORKS_ROOT_BACK_TO_DATA }));

    expect(
      await within(roster).findByRole("button", { name: displayPackageName(work.packageName) }),
    ).toBeInTheDocument();
    expect(within(roster).getByRole("button", { name: "第二部" })).toBeInTheDocument();
    expect(screen.queryByText(/找不到了/)).toBeNull();
    expect(screen.queryByRole("button", { name: WORKS_ROOT_BACK_TO_DATA })).toBeNull();
    expect(calls.filter(isWrite).map((call) => [call.method, call.url, call.body])).toEqual([
      ["PUT", "/api/settings/works-root", { worksRoot: "" }],
    ]);
    // 改回之后新建照常：点得动、没有那句、点了开起名小窗。「打开示例书」也点得动了。
    expect(newWork()).toBeEnabled();
    expect(newWork()).not.toHaveAccessibleDescription();
    expect(sampleBook()).toBeEnabled();
    expect(sampleBook()).not.toHaveAccessibleDescription();
    expect(screen.queryByText(BLOCKED_SETTINGS)).toBeNull();
    fireEvent.click(newWork());
    expect(await screen.findByRole("dialog", { name: NEW_WORK_LABEL })).toBeInTheDocument();
  });

  it("data 里没有书：只说找不到，不问、没有按钮；新建也点不动", async () => {
    const { calls } = stubBackend({ current: null, packages: [], worksRoot: gone("settings", 0) });
    openApp();

    expect(await screen.findByText(`作品文件夹 ${GONE} 找不到了。`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: WORKS_ROOT_BACK_TO_DATA })).toBeNull();
    expect(generic()).toBeNull();
    expectCreateBlocked(BLOCKED_SETTINGS, calls);
  });

  it("是环境变量指的：删设置里那一项也不生效，只说找不到；新建点不动，说要先把它建好", async () => {
    const { calls } = stubBackend({ current: null, packages: [], worksRoot: gone("env", 2) });
    openApp();

    expect(await screen.findByText(`作品文件夹 ${GONE} 找不到了。`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: WORKS_ROOT_BACK_TO_DATA })).toBeNull();
    expectCreateBlocked(BLOCKED_ENV, calls);
  });

  /**
   * CONTROL 10-11：默认的 data 不在不是「找不到了」，是还没建过——新建会把它建出来（09-02 设计 §8.1）。所以不说找不到、
   * 新建照常，书架上是平常那句泛泛的话。
   */
  it("默认的 data 不在：不说找不到，新建照常能点", async () => {
    stubBackend({
      current: null,
      packages: [],
      worksRoot: { worksRoot: "", effective: "/Users/x/NavelStar/data", source: "default", exists: false, defaultPackageCount: 0 },
    });
    openApp();

    expect(await screen.findByText(rosterEmptySentence(HOME_SETTINGS_LABEL))).toBeInTheDocument();
    expect(screen.queryByText(/找不到了/)).toBeNull();
    expect(newWork()).toBeEnabled();
    fireEvent.click(newWork());
    expect(await screen.findByRole("dialog", { name: NEW_WORK_LABEL })).toBeInTheDocument();
  });

  it("改回去没存上：说为什么，那句话和按钮都还在", async () => {
    stubBackend({
      current: null,
      packages: [],
      worksRoot: gone("settings", 2),
      onClear: () => json(500, { error: "disk_full", detail: "磁盘满了" }),
    });
    openApp();

    fireEvent.click(await screen.findByRole("button", { name: WORKS_ROOT_BACK_TO_DATA }));

    expect(await screen.findByText("没能改回用 data：磁盘满了")).toBeInTheDocument();
    expect(screen.getByText(/^作品文件夹 .* 找不到了。这台电脑上 data 里有 2 本书/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: WORKS_ROOT_BACK_TO_DATA })).toBeEnabled();
    expect(newWork()).toBeDisabled();
  });
});

describe("退出作品", () => {
  it("没有待写入：直接回主页，一笔写入都不发（不 select、不动 lastPackage）", async () => {
    const { calls } = stubBackend({ current: work.packageName });
    openApp();
    await cardTitle();
    const before = calls.length;

    await exitToShelf();

    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    expect(calls.slice(before).filter(isWrite)).toEqual([]);
  });

  /**
   * 作者 2026-09-14：「TopBar 左侧那个图标删掉，换成一个退出按钮（← 一类的图标），点了回到书架。」
   * 走的是菜单里那一项同一个 `beginExit`（等保存那几条下面用菜单那条路钉着，这里只钉「这一颗也通」）。
   * 同一处还钉「书名底下那一行包名没了」（作者同一天：「下面那行「xxx.navelstar」删掉」）。
   */
  // ~~顶栏左边那颗~~：作者 11-14 批的左侧导航拆了顶栏，「回到书架」是图标栏最上面那一项（同一个 `beginExit`），书名挪到列表栏最上面那一行。
  it("图标栏最上面那颗「回到书架」是唯一的退出入口：直接回主页；书名那一行不印包名", async () => {
    stubBackend({ current: work.packageName });
    openApp();
    await cardTitle();
    const titleRow = document.querySelector<HTMLElement>("[data-book-title-row]")!;
    expect(within(titleRow).queryByText(work.packageName)).toBeNull();
    // 「更多」（~~作品菜单~~）里没有「退出作品」（作者 2026-09-14：「「回到书架」按钮就是它的唯一入口」）。
    fireEvent.click(railButton("更多"));
    expect(screen.queryByRole("button", { name: EXIT_ACTION })).toBeNull();

    fireEvent.click(railButton("回到书架"));

    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
  });

  it("退出之后刷新页面：打开的还是刚才那一本（后端的 lastPackage 没被清）", async () => {
    stubBackend({ current: work.packageName });
    const view = openApp();
    await cardTitle();
    await exitToShelf();
    await screen.findByText(HOME_TITLE);

    // 刷新：整棵树卸掉重挂，从头读一次 /work。
    view.unmount();
    openApp();

    expect(await cardTitle()).toBeInTheDocument();
    expect(home()).toBeNull();
  });

  it("正在保存：先盖一层「正在保存…」，那一笔落了地才回主页", async () => {
    const landed = deferred<Response>();
    const { calls } = stubBackend({ current: work.packageName, onPatch: () => landed.promise });
    openApp();
    fireEvent.change(await cardTitle(), { target: { value: "沈砚之" } });

    await exitToShelf();

    // 退出那一下把合并器推了出去：那一笔已经在飞，还没回来。
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(screen.getByText(EXIT_SAVING)).toBeInTheDocument();
    expect(home()).toBeNull();

    await act(async () => {
      landed.resolve(json(200, { revision: work.revision + 1 }));
    });
    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(EXIT_SAVING)).toBeNull();
  });

  it("保存失败：停下，留在这本书里，现成的保存失败横条还在，另说一句为什么没退", async () => {
    stubBackend({
      current: work.packageName,
      onPatch: () => json(500, { error: "disk_full", detail: "磁盘满了" }),
    });
    openApp();
    // 换分类那一笔（立刻发、失败回滚）。~~改设定卡标题~~：卡名 NOWRITE 返工 3（12-25）起走合并器、存不上是 keep（留着等重发），keep 那一种是下一条。
    await cardTitle();
    fireEvent.change(screen.getByLabelText("分类"), { target: { value: "另起的分类" } });
    fireEvent.keyDown(screen.getByLabelText("分类"), { key: "Enter" });

    await exitToShelf();

    expect(await screen.findByText(EXIT_BLOCKED)).toBeInTheDocument();
    expect(home()).toBeNull();
    expect(screen.getByLabelText("设定标题")).toBeInTheDocument();
    // 现成那条横条（`VariantA` 的 `WriteErrorNotice`）仍在屏幕上，它说清退回了什么。
    expect(document.getElementById("write-error-notice")).not.toBeNull();
    // 换分类失败是回滚：没有可重发的，这一句里也就没有「重试保存」。
    expect(screen.queryByRole("button", { name: RETRY_SAVE_ACTION })).toBeNull();

    // 135：那一笔已经退回、作者也看见那句话了——再按一次就走，不关在书里（见 `leaveGate`）。
    await exitToShelf();
    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
  });

  /**
   * 135：正文失败是 keep——那几个字还在屏幕上、等着重发。这时停下，句子里自带一颗「重试保存」，走的是
   * 会话上那一个 `retryWrite`（按了，那一笔真的再发一次）；存好了那一句自己消失，**不自动接着退出**。
   */
  it("途中存失败、那几个字还等着重发：停下，给「重试保存」；重试存好了也不自动走", async () => {
    // 一直失败，直到作者按「重试保存」为止。**不按次数数**：防抖那 300ms 可能先到点、先失败一次，
    // 满负载下「只让第一次失败」会让离开那一下的重发恰好成了成功的那一次——那样就测不到被拦下。
    const disk = { full: true };
    const { calls } = stubBackend({
      current: work.packageName,
      onText: () => (disk.full ? diskFull() : json(200, { revision: work.revision + 1 })),
    });
    openApp("write");
    await typeIntoManuscript("又添了一句。");

    await exitToShelf();

    const blocked = await blockedNotice(EXIT_BLOCKED);
    expect(home()).toBeNull();
    disk.full = false;
    const before = textPuts(calls).length;
    fireEvent.click(within(blocked).getByRole("button", { name: RETRY_SAVE_ACTION }));

    await waitFor(() => expect(textPuts(calls).length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByText(EXIT_BLOCKED)).toBeNull());
    expect(home()).toBeNull();

    await exitToShelf();
    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
  });

  /**
   * 调度端 135 报的那个死角，量下来的样子：
   *
   * - 作者**先**点掉失败横条上的「知道了」、**再**退出——走不到死角：正文失败是 keep，那一笔还压在合并器
   *   里，退出那一下的 `flushAllWrites()` 就是重发（`flush` 与 `retry` 是同一个函数），又失败了，横条连同
   *   它那颗「重试保存」重新挂出来。
   * - 真正会只剩一颗的是这一幕：**被拦下之后**，作者去点掉了横条上的「知道了」。这时被拦下那一句里的
   *   「重试保存」就是他手边唯一一颗，按下去重发的还是同一笔。
   */
  it("被拦下之后作者点掉了失败横条：那一句里的「重试保存」是唯一一颗，按它重发的是同一笔，也不自动走", async () => {
    const { calls } = stubBackend({ current: work.packageName, onText: diskFull });
    openApp("write");
    await typeIntoManuscript("又添了一句。");

    await exitToShelf();
    const blocked = await blockedNotice(EXIT_BLOCKED);

    const banner = document.getElementById("write-error-notice");
    if (banner === null) throw new Error("失败横条应该在屏幕上");
    fireEvent.click(within(banner).getByRole("button", { name: "知道了" }));
    expect(document.getElementById("write-error-notice")).toBeNull();

    expect(screen.getAllByRole("button", { name: RETRY_SAVE_ACTION })).toHaveLength(1);
    const before = textPuts(calls).length;
    fireEvent.click(within(blocked).getByRole("button", { name: RETRY_SAVE_ACTION }));

    await waitFor(() => expect(textPuts(calls).length).toBe(before + 1));
    expect(home()).toBeNull();
  });
});

describe("在「作品包」里切到另一部（135：和退出一样，等存完再走）", () => {
  it("存失败被拦下时，那句话里的「重试保存」接的就是会话上那一个 retryWrite；不自动接着切", async () => {
    // 一直失败，直到作者按「重试保存」为止。**不按次数数**：防抖那 300ms 可能先到点、先失败一次，
    // 满负载下「只让第一次失败」会让离开那一下的重发恰好成了成功的那一次——那样就测不到被拦下。
    const disk = { full: true };
    const { calls } = stubBackend({
      current: work.packageName,
      onText: () => (disk.full ? diskFull() : json(200, { revision: work.revision + 1 })),
    });
    openApp("write");
    await typeIntoManuscript("又添了一句。");

    fireEvent.click(railButton("更多"));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(TRANSFER_TITLE) }));
    const panel = await screen.findByRole("dialog", { name: TRANSFER_TITLE });
    fireEvent.click(await within(panel).findByRole("radio", { name: "第二部" }));
    fireEvent.click(within(panel).getByRole("button", { name: SWITCH_ACTION }));
    const confirm = await screen.findByRole("dialog", { name: "切换确认" });
    fireEvent.click(within(confirm).getByRole("button", { name: SWITCH_ACTION }));

    const blocked = await blockedNotice(SWITCH_BLOCKED);
    expect(selects(calls)).toEqual([]);
    disk.full = false;
    const before = textPuts(calls).length;
    fireEvent.click(within(blocked).getByRole("button", { name: RETRY_SAVE_ACTION }));

    await waitFor(() => expect(textPuts(calls).length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByText(SWITCH_BLOCKED)).toBeNull());
    expect(selects(calls)).toEqual([]);
  });
});
