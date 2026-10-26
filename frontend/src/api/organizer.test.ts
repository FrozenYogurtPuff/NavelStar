import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchBookMap,
  fetchIndexedName,
  fetchIndexedNames,
  fetchLedgerThreads,
  fetchOrganizerChapters,
  fetchOrganizerStatus,
  parseBookMap,
  parseIndexedNameDetail,
  parseIndexedNameList,
  parseLedgerThreadList,
  parseOrganizerChapters,
  parseOrganizerStatus,
  pauseOrganizer,
  rebuildOrganizer,
  resumeOrganizer,
} from "./organizer";

/*
  索引（organizer）那五条接口的解析。回包例子**照 be 1a 报告第二节那几份真回包抄**（一本四章的小书，第四章是空章；青绫纸那一章 401 停下）：
  解析器认得真回包，缺一格、错一格就具名拒绝，不凑一份出来。
*/

/** `GET /organizer/status`：名册改过、青绫纸 401 停下之后那一份。 */
const STATUS = {
  modelConfigured: true,
  modelStatus: { usable: true, reason: null },
  paused: false,
  running: true,
  blocked: {
    code: "provider_auth",
    message:
      "服务商拒绝了索引请求：密钥可能不对、过期，或这个模型没开通。去「项目设置 · 模型」看一眼索引模型。索引先停下了，改了索引模型的设置或者点「继续」，再接着来。",
  },
  retryInSeconds: null,
  reason:
    "服务商拒绝了索引请求：密钥可能不对、过期，或这个模型没开通。去「项目设置 · 模型」看一眼索引模型。索引先停下了，改了索引模型的设置或者点「继续」，再接着来。",
  chapters: 4,
  done: 1,
  stale: 1,
  pending: 1,
  failed: 0,
  empty: 1,
  progress: "已索引 1 / 3 章",
  current: null,
  pendingChars: 85,
  lastError: {
    chapterId: "01JCH000000000000000000003",
    title: "青绫纸",
    code: "provider_auth",
    message: "服务商拒绝了索引请求：密钥可能不对、过期，或这个模型没开通。去「项目设置 · 模型」看一眼索引模型。",
    detail: "error=ModelHTTPError status=401 at=backend/organizer.py:456 _ask detail=invalid api key …",
    at: "2026-10-25T17:28:55+00:00",
  },
  // 第 2b 步（be）加的两格：形状照 be 2b 报告里那份真回包，值照这本书推（第 1 章记了、名册改过，账停在它那里；四章不分卷，地图一段）。
  threads: {
    through: { chapterNumber: 1, chapterId: "01JCH000000000000000000001", title: "入司" },
    stoppedAt: { chapterNumber: 2, chapterId: "01JCH000000000000000000002", title: "名册", reason: "index_not_ready" },
    open: 1,
    resolved: 0,
    progress: "账记到第 1 章",
    lastError: null,
  },
  map: { done: 0, stale: 0, pending: 1, total: 1, progress: "地图做了 0 / 1 段" },
};

/** `GET /organizer/chapters?from=1&to=4`：已索引 / 过期 / 待索引（带一次错）/ 空章各一章。 */
const CHAPTERS = {
  total: 4,
  first: 1,
  last: 4,
  chapters: [
    {
      index: 1,
      chapterId: "01JCH000000000000000000001",
      title: "入司",
      state: "done",
      working: false,
      paragraphCount: 3,
      summary: "沈砚在无月之夜进入巡夜司，门房给他一盏灯并叮嘱灯灭就回来；他发现灯罩上有一道裂纹。",
      keyEvents: [
        { fromParagraph: 1, toParagraph: 2, text: "沈砚入巡夜司，门房递灯并叮嘱" },
        { fromParagraph: 3, toParagraph: 3, text: "沈砚发现灯罩有裂纹" },
      ],
      names: [
        { name: "沈砚", kind: "人物" },
        { name: "巡夜司", kind: "其他" },
      ],
      opened: [{ text: "灯罩上的裂纹", paragraph: 3 }],
      resolved: [],
      model: "p1:tidy-mini",
      builtAt: "2026-10-25T17:28:55+00:00",
      error: null,
    },
    {
      index: 2,
      chapterId: "01JCH000000000000000000002",
      title: "名册",
      state: "stale",
      working: false,
      paragraphCount: 3,
      summary: "名册第三十七行被墨点过，沈砚追问无人回答；天亮时被遮住的名字自己显出来，是林照。",
      keyEvents: [
        { fromParagraph: 1, toParagraph: 2, text: "沈砚发现名册第三十七行被墨点过，追问无人答" },
        { fromParagraph: 3, toParagraph: 3, text: "天亮时那一行显出名字：林照" },
      ],
      names: [
        { name: "沈砚", kind: "人物" },
        { name: "林照", kind: "人物" },
        { name: "名册", kind: "物品" },
      ],
      opened: [{ text: "谁点了第三十七行", paragraph: 2 }],
      resolved: [{ text: "被遮住的名字是林照", paragraph: 3 }],
      model: "p1:tidy-mini",
      builtAt: "2026-10-25T17:28:55+00:00",
      error: null,
    },
    {
      index: 3,
      chapterId: "01JCH000000000000000000003",
      title: "青绫纸",
      state: "pending",
      working: false,
      paragraphCount: null,
      summary: null,
      keyEvents: [],
      names: [],
      opened: [],
      resolved: [],
      model: null,
      builtAt: null,
      error: {
        code: "provider_auth",
        message: "服务商拒绝了索引请求：密钥可能不对、过期，或这个模型没开通。去「项目设置 · 模型」看一眼索引模型。",
        detail: "error=ModelHTTPError status=401 at=backend/organizer.py:456 _ask detail=invalid api key …",
        at: "2026-10-25T17:28:55+00:00",
        attempts: 1,
      },
    },
    {
      index: 4,
      chapterId: "01JCH000000000000000000004",
      title: "南市",
      state: "empty",
      working: false,
      paragraphCount: null,
      summary: null,
      keyEvents: [],
      names: [],
      opened: [],
      resolved: [],
      model: null,
      builtAt: null,
      error: null,
    },
  ],
};

type Json = Record<string, unknown>;

function without(source: Json, key: string): Json {
  const copy = { ...source };
  delete copy[key];
  return copy;
}

describe("进度（`GET /organizer/status` 和三条动作的回包）", () => {
  it("真回包原样认下来：十八格一格不少、一格不改", () => {
    expect(parseOrganizerStatus(STATUS)).toEqual(STATUS);
  });

  it("还没指定索引模型那一份（`current` / `blocked` / `lastError` 都是 `null`）也认", () => {
    const fresh = {
      ...STATUS,
      modelConfigured: false,
      modelStatus: { usable: false, reason: "还没指定索引模型" },
      running: false,
      blocked: null,
      reason: "还没指定索引模型",
      done: 0,
      stale: 0,
      pending: 3,
      progress: "已索引 0 / 3 章",
      pendingChars: 125,
      lastError: null,
    };
    expect(parseOrganizerStatus(fresh)).toEqual(fresh);
  });

  it("账记完了（`stoppedAt` 是 `null`）、上一回记账出过错的那一份也认", () => {
    const done = {
      ...STATUS,
      threads: {
        through: { chapterNumber: 3, chapterId: "01JCH000000000000000000003", title: "青绫纸" },
        stoppedAt: null,
        open: 2,
        resolved: 1,
        progress: "账记到第 3 章",
        lastError: {
          code: "provider_unavailable",
          message: "服务商那边出错或超时了，过一会儿自动再试。",
          detail: "error=ModelHTTPError status=503 at=…",
          at: "2026-10-26T01:00:00+00:00",
          attempts: 1,
        },
      },
    };
    expect(parseOrganizerStatus(done)).toEqual(done);
  });

  it.each(Object.keys(STATUS))("缺了「%s」整份拒绝（`null` 的那几格也一样：缺了不猜成 `null`）", (key) => {
    expect(parseOrganizerStatus(without(STATUS, key))).toBeNull();
  });

  it.each([
    ["章数是负的", { pending: -1 }],
    ["章数不是整数", { done: 1.5 }],
    ["字数是字符串", { pendingChars: "85" }],
    ["进度那一句是空的", { progress: "" }],
    ["暂停不是布尔", { paused: "false" }],
    ["正在索引的那一章缺章号", { current: { chapterId: "c1", title: "入司" } }],
    ["停下那一格缺人话", { blocked: { code: "provider_auth" } }],
    ["最近一次错误缺原文", { lastError: { ...STATUS.lastError, detail: undefined } }],
    ["退避秒数是负的", { retryInSeconds: -3 }],
    ["modelStatus.usable 不是布尔", { modelStatus: { usable: 1, reason: null } }],
    ["账停下的原因认不得", { threads: { ...STATUS.threads, stoppedAt: { ...STATUS.threads.stoppedAt, reason: "skipped" } } }],
    ["账记到的那一章缺章号", { threads: { ...STATUS.threads, through: { chapterId: "01JCH000000000000000000001", title: "入司" } } }],
    ["账那一句是空的", { threads: { ...STATUS.threads, progress: "" } }],
    ["账上一回出的错缺次数", { threads: { ...STATUS.threads, lastError: { code: "bad_output", message: "索引模型交回的格式不对。", detail: "x", at: null } } }],
    ["账上一回出的错缺人话", { threads: { ...STATUS.threads, lastError: { code: "bad_output", detail: "x", at: null, attempts: 1 } } }],
    ["地图段数是负的", { map: { ...STATUS.map, done: -1 } }],
    ["地图缺共几段", { map: { done: 0, stale: 0, pending: 1, progress: "地图做了 0 / 1 段" } }],
  ])("%s：整份拒绝", (_name, change) => {
    expect(parseOrganizerStatus({ ...STATUS, ...change })).toBeNull();
  });
});

describe("索引层（`GET /organizer/chapters`）", () => {
  it("真回包原样认下来：四种状态各一章", () => {
    expect(parseOrganizerChapters(CHAPTERS)).toEqual(CHAPTERS);
  });

  const chapter = (change: Json) => ({ ...CHAPTERS, chapters: [{ ...CHAPTERS.chapters[0], ...change }] });

  it.each([
    ["认不出的状态", { state: "organizing" }],
    ["认不出的名字种类（后端存之前已经归成「其他」，再出现就是回包坏了）", { names: [{ name: "沈砚", kind: "角色" }] }],
    ["关键事件的段号是 0", { keyEvents: [{ fromParagraph: 0, toParagraph: 1, text: "x" }] }],
    ["关键事件缺一句话", { keyEvents: [{ fromParagraph: 1, toParagraph: 2 }] }],
    ["埋下的事缺段号", { opened: [{ text: "灯罩上的裂纹" }] }],
    ["摘要是数字", { summary: 3 }],
    ["章 id 是空的", { chapterId: "" }],
    ["错的那一格缺次数", { error: { code: "x", message: "y", detail: "z", at: null } }],
  ])("%s：整份拒绝，不挑认得的凑一页", (_name, change) => {
    expect(parseOrganizerChapters(chapter(change))).toBeNull();
  });

  it.each(Object.keys(CHAPTERS.chapters[0]))("一章缺了「%s」整份拒绝", (key) => {
    expect(parseOrganizerChapters({ ...CHAPTERS, chapters: [without(CHAPTERS.chapters[0], key)] })).toBeNull();
  });
});

describe("请求：走哪条路、什么方法", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stub(body: unknown, status = 200) {
    const calls: [string, string][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push([init?.method ?? "GET", String(input)]);
        return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      }),
    );
    return calls;
  }

  it("读进度、暂停、继续、全部重建：一条 GET、三条 POST，都回进度", async () => {
    const calls = stub(STATUS);
    for (const run of [fetchOrganizerStatus, pauseOrganizer, resumeOrganizer, rebuildOrganizer]) {
      const result = await run();
      expect(result.ok && result.status.progress).toBe("已索引 1 / 3 章");
    }
    expect(calls).toEqual([
      ["GET", "/api/organizer/status"],
      ["POST", "/api/organizer/pause"],
      ["POST", "/api/organizer/resume"],
      ["POST", "/api/organizer/rebuild"],
    ]);
  });

  it("一页章：带 from / to（1 起、含两头）", async () => {
    const calls = stub(CHAPTERS);
    const result = await fetchOrganizerChapters(51, 100);
    expect(result.ok && result.page.total).toBe(4);
    expect(calls).toEqual([["GET", "/api/organizer/chapters?from=51&to=100"]]);
  });

  it("回包不是那个形状：具名的一句，不是凑一份", async () => {
    stub({ ...STATUS, progress: undefined });
    expect(await fetchOrganizerStatus()).toEqual({
      ok: false,
      failure: { kind: "invalid_response", detail: "GET /organizer/status 的响应不是索引进度的形状。" },
    });
    stub({ total: 4 });
    expect(await fetchOrganizerChapters(1, 50)).toEqual({
      ok: false,
      failure: { kind: "invalid_response", detail: "GET /organizer/chapters 的响应不是索引层的形状。" },
    });
  });
});

/*
  ── 名字、伏笔（未回收事项账）、全书地图（第 2d 步）──回包照真回包：伏笔、地图照 be 2b 报告第四节 / 2b-3 报告第六节，名字照 `schema.ts` 的
  `IndexedNameList` / `IndexedNameDetail`。认得真回包；缺一格、两格对不上就整份拒绝。
*/

const LEDGER_PLACE = { chapterNumber: 1, chapterId: "c1", title: "雨夜", paragraphNo: 2 };

const THREADS_ALL = {
  recordedThrough: { chapterNumber: 4, chapterId: "c4", title: "拆信" },
  stoppedAt: null,
  progress: "账记到第 4 章",
  asOf: { chapterNumber: 4, chapterId: "c4", title: "拆信" },
  status: "all",
  openCount: 1,
  resolvedCount: 1,
  total: 2,
  offset: 0,
  limit: 50,
  threads: [
    { id: "t1", text: "沈砚没拆的那封信是谁写的", state: "resolved", opened: LEDGER_PLACE,
      resolved: { chapterNumber: 4, chapterId: "c4", title: "拆信", paragraphNo: 2 } },
    { id: "t2", text: "名册上第三十七行被谁墨点过", state: "open", opened: { chapterNumber: 2, chapterId: "c2", title: "名册", paragraphNo: 1 }, resolved: null },
  ],
};

const MAP_WITH_ERROR = {
  segments: [
    { id: "v1:all", number: 1, volumeId: "v1", volumeTitle: "卷一 雨夜", fromChapter: 1, toChapter: 2, chapterCount: 2, state: "pending", summary: null,
      cut: false, builtAt: null,
      error: { code: "unknown", message: "做这一段地图时出错了。", detail: "error=RuntimeError status=- at=backend/organizer.py:666 _map_step detail=upstream exploded",
        at: "2026-10-26T03:45:52+00:00", attempts: 1 } },
    { id: "-:0", number: 2, volumeId: null, volumeTitle: null, fromChapter: 3, toChapter: 4, chapterCount: 2, state: "pending", summary: null, cut: false,
      builtAt: null, error: null },
  ],
  done: 0, stale: 0, pending: 2, total: 2, omitted: 0, totalChars: 41, maxChars: 6000, progress: "地图做了 0 / 2 段",
};

const NAME = { id: "n1", canonical: "沈砚", aliases: ["沈砚", "沈大人"], kind: "人物", cardId: "k1", count: 2, chapterCount: 1,
  first: LEDGER_PLACE, last: { ...LEDGER_PLACE, paragraphNo: 5 } };

describe("名字、伏笔、全书地图（第 2d 步）", () => {
  it("真回包原样认下来", () => {
    expect(parseLedgerThreadList(THREADS_ALL)).toEqual(THREADS_ALL);
    expect(parseBookMap(MAP_WITH_ERROR)).toEqual(MAP_WITH_ERROR);
    expect(parseIndexedNameList({ total: 1, offset: 0, limit: 50, names: [NAME] })).toEqual({ total: 1, offset: 0, limit: 50, names: [NAME] });
    const detail = { ...NAME, offset: 0, limit: 50, occurrences: [{ ...LEDGER_PLACE, excerpt: "沈砚入司的那个晚上没有月亮。" }] };
    expect(parseIndexedNameDetail(detail)).toEqual(detail);
  });

  it("缺一格、两格对不上：整份拒绝，不凑一份", () => {
    // 回收了却没有回收处、开着却有回收处：替后端圆不了。
    expect(parseLedgerThreadList({ ...THREADS_ALL, threads: [{ ...THREADS_ALL.threads[0], resolved: null }] })).toBeNull();
    expect(parseLedgerThreadList({ ...THREADS_ALL, threads: [{ ...THREADS_ALL.threads[1], resolved: LEDGER_PLACE }] })).toBeNull();
    const { progress: _progress, ...noProgress } = THREADS_ALL;
    expect(parseLedgerThreadList(noProgress)).toBeNull();
    // 出错格少了那句人话（be 2b-3 加的 `message`）。
    const { message: _message, ...noMessage } = MAP_WITH_ERROR.segments[0].error as Record<string, unknown>;
    expect(parseBookMap({ ...MAP_WITH_ERROR, segments: [{ ...MAP_WITH_ERROR.segments[0], error: noMessage }] })).toBeNull();
    expect(parseBookMap({ ...MAP_WITH_ERROR, segments: [{ ...MAP_WITH_ERROR.segments[1], state: "made" }] })).toBeNull();
    // `first` 缺了不猜成 `null`（那是替后端说「一处都没出现过」）。
    const { first: _first, ...noFirst } = NAME;
    expect(parseIndexedNameList({ total: 1, offset: 0, limit: 50, names: [noFirst] })).toBeNull();
    expect(parseIndexedNameList({ total: 1, offset: 0, limit: 50, names: [{ ...NAME, kind: "神兽" }] })).toBeNull();
  });

  it("请求：四条都是 GET，参数照传（空的、`null` 的不带）；不是那个形状是具名的一句", async () => {
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ method: (init?.method ?? "GET").toUpperCase(), url });
        const body = url.includes("/threads") ? THREADS_ALL : url.includes("/map") ? MAP_WITH_ERROR : url.includes("/names/") ? { nope: true } : { total: 0, offset: 0, limit: 50, names: [] };
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    expect((await fetchIndexedNames({ kind: "人物", q: " 沈 ", offset: 0, limit: 50 })).ok).toBe(true);
    expect(await fetchIndexedName("n/1", { offset: 50, limit: 50 })).toEqual({
      ok: false, failure: { kind: "invalid_response", detail: "GET /organizer/names/n%2F1 的响应不是名字的形状。" },
    });
    expect((await fetchLedgerThreads({ status: "resolved", before: null, offset: 0, limit: 50 })).ok).toBe(true);
    expect((await fetchLedgerThreads({ status: "open", before: 3, offset: 50, limit: 50 })).ok).toBe(true);
    expect((await fetchBookMap()).ok).toBe(true);
    expect(calls).toEqual([
      { method: "GET", url: `/api/organizer/names?kind=${encodeURIComponent("人物")}&q=${encodeURIComponent("沈")}&offset=0&limit=50` },
      { method: "GET", url: "/api/organizer/names/n%2F1?offset=50&limit=50" },
      { method: "GET", url: "/api/organizer/threads?status=resolved&offset=0&limit=50" },
      { method: "GET", url: "/api/organizer/threads?status=open&before=3&offset=50&limit=50" },
      { method: "GET", url: "/api/organizer/map" },
    ]);
  });
});
