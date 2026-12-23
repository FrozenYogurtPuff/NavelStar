import {
  alignBeatRangesToParagraphs,
  defaultBeatColor,
  manuscriptCharacterCount,
} from "./manuscript";
import type {
  Beat,
  CardCategory,
  Chapter,
  Material,
  PlanNode,
  StoryLine,
  TextRef,
  Volume,
  Work,
} from "./types";

/**
 * The sample book as it was hand-written: array order stands in for
 * `position`, beat ranges are hand-picked character offsets, and a beat's
 * colour and tail-following are not written down at all.
 *
 * `normalize` below turns that into a real `Work`. It runs the same
 * conversion the session used to run at load time — that pass was always a
 * fixture-era one (parent design 1.3), and now that the backend stores
 * positions explicitly and stores beat ranges already paragraph-aligned, the
 * read path must not run it. So it lives here, with the data that needs it.
 */
type SeedBeat = { id: string; title: string; start: number; end: number };

/** `outline` 省略即空串——「还没写」，多数章确实还没写，不必逐条写一行 `outline: ""`。 */
type SeedChapter = Omit<
  Chapter,
  "position" | "version" | "wordCount" | "beats" | "outline" | "status"
> & { beats: SeedBeat[]; outline?: string; status?: Chapter["status"] };

type SeedWork = Omit<
  Work,
  "revision" | "volumes" | "chapters" | "lines" | "nodes" | "materials" | "writingRules"
> & {
  volumes: (Omit<Volume, "position" | "outline"> & { outline?: string })[];
  chapters: SeedChapter[];
  /** 作用描述、节点模板（C2 B 步）可省：省了就是空的（样例书里的线都没写）。 */
  lines: (Omit<StoryLine, "position" | "description" | "fields"> & Partial<Pick<StoryLine, "description" | "fields">>)[];
  nodes: (Omit<PlanNode, "textRefs" | "fieldValues"> & {
    textRefs: Omit<TextRef, "position">[];
    /** 字段值（C2 B 步）可省：省了就是一格都没填。 */
    fieldValues?: PlanNode["fieldValues"];
  })[];
  materials: Omit<Material, "position">[];
  writingRules: Work["writingRules"];
};


const chapter3 = `雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。

信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。

「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」

「报。」沈砚把信收进袖里，「先报火班，再报我。」

伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。沈砚没有立刻回值房。他在想那张纸——以及纸背后那个人为什么此刻才肯让他看见。

巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。

可火光已经亮了。`;

/** 样例书的分类清单：四张概念卡上用到的四个分类（照迁移的规矩：卡上已有的分类名全部进清单），模板都空着。关系卡都未分类。 */
const SEED_CATEGORIES: CardCategory[] = [
  { id: "cat-person", kind: "concept", name: "人物", template: "", position: 0, description: "", fields: [] },
  { id: "cat-faction", kind: "concept", name: "势力", template: "", position: 1, description: "", fields: [] },
  { id: "cat-object", kind: "concept", name: "物件", template: "", position: 2, description: "", fields: [] },
  { id: "cat-place", kind: "concept", name: "地点", template: "", position: 3, description: "", fields: [] },
];

const seed: SeedWork = {
  cardCategories: SEED_CATEGORIES,
  notes: [],
  noteFolders: [],
  writingRules: [],
  locks: [],
  title: "巡夜录",
  packageName: "巡夜录.navelstar",
  volumes: [
    {
      id: "v1",
      title: "卷一 · 青绫",
      // 两行：创作页那棵树只取第一行做小字预览，一行的卷纲验不出「只取第一行」。
      outline: "青绫纸这条线从入司铺到认纸，收在南衙认账。\n沈砚从查案的人变成被查的人。",
    },
    { id: "v2", title: "卷二 · 未名" },
  ],
  chapters: [
    {
      id: "c1",
      volumeId: "v1",
      title: "入司",
      timePointId: "t1",
      outline: "沈砚入巡夜司，第一次摸到青绫纸。",
      beats: [
        { id: "b1", title: "夜试", start: 0, end: 40 },
        { id: "b2", title: "名册", start: 40, end: 80 },
      ],
      text: "沈砚入司的那个晚上没有月亮。",
    },
    {
      id: "c2",
      volumeId: "v1",
      title: "名册",
      timePointId: "t2",
      beats: [{ id: "b3", title: "旧档", start: 0, end: 50 }],
      text: "名册上第三十七行被墨点过。",
    },
    {
      id: "c3",
      volumeId: "v1",
      title: "青绫纸",
      timePointId: "t3",
      beats: [
        { id: "b4", title: "雨停", start: 0, end: 28 },
        { id: "b5", title: "未拆的信", start: 28, end: 96 },
        { id: "b6", title: "南市火光", start: 96, end: 220 },
      ],
      text: chapter3,
    },
    {
      id: "c4",
      volumeId: "v1",
      title: "南市",
      timePointId: null,
      beats: [],
      text: "",
    },
    {
      id: "c5",
      volumeId: "v1",
      title: "火班",
      timePointId: null,
      beats: [],
      text: "",
    },
    {
      id: "c6",
      volumeId: "v1",
      title: "对质",
      timePointId: null,
      beats: [],
      text: "",
    },
    {
      id: "c7",
      volumeId: "v2",
      title: "旧档重启",
      timePointId: null,
      beats: [],
      text: "",
    },
    {
      id: "c8",
      volumeId: "v2",
      title: "认纸",
      timePointId: null,
      beats: [],
      text: "",
    },
  ],
  // 时间轴是一棵文件夹树，先后就是它摊平的样子——从上往下读即故事顺序。
  // 一个文件夹装的就是它的子项，因此「分组里的时刻必然挨着」是结构自带的，
  // 不需要另设规则去校验，也不可能表达出跳着装的分组。
  timeNodes: [
    { id: "sf1", parentId: null, position: 0, kind: "folder", title: "入司之前", description: "沈砚还不在巡夜司的那些年。" },
    { id: "t0", parentId: "sf1", position: 0, kind: "point", title: "三年前", description: "北衙抄档。此时沈砚还不在巡夜司。" },

    { id: "sf2", parentId: null, position: 1, kind: "folder", title: "卷一 · 青绫", description: "从入司到结案前夜。" },
    { id: "t1", parentId: "sf2", position: 0, kind: "point", title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" },
    { id: "t2", parentId: "sf2", position: 1, kind: "point", title: "名册被点", description: "他看见被墨点过的第三十七行，尚不知其人。" },

    // 文件夹里可以再套文件夹，也可以和时间点交错。
    { id: "sf3", parentId: "sf2", position: 2, kind: "folder", title: "青绫案发", description: "界限被试探之后的三个时刻。" },
    { id: "t3", parentId: "sf3", position: 0, kind: "point", title: "青绫抵司", description: "北衙旧纸出现在他手里。界限被第一次试探。" },
    { id: "t4", parentId: "sf3", position: 1, kind: "point", title: "南市火后", description: "火不是意外。信与火指向同一处。" },
    { id: "t5", parentId: "sf3", position: 2, kind: "point", title: "结案前夜", description: "该问的都问过了，只剩谁先开口。" },

    // 空文件夹：先占位，之后再往里拖。区间存储做不到这一点。
    { id: "sf4", parentId: null, position: 2, kind: "folder", title: "卷二 · 未名", description: "还没想好。" },
  ],
  lines: [
    { id: "l1", title: "主线", color: "#b45309" },
    { id: "l2", title: "北衙旧案", color: "#0f766e" },
  ],
  nodes: [
    // 三层嵌套：n1 -> n2 -> n7。中间层 n2 自身有正文和一处对应正文，
    // 它不是空壳——分解之后仍然是一条可编辑的安排。
    {
      id: "n1",
      lineId: "l1",
      parentId: null,
      position: 0,
      title: "沈砚入巡夜司",
      body: "以夜试入职，不提北衙旧事。",
      textRefs: [
        { id: "ref-n1-1", from: { chapterId: "c1", beatId: null }, to: { chapterId: "c1", beatId: null }, timePointId: null },
      ],
      timePointId: "t1",
    },
    {
      id: "n2",
      lineId: "l1",
      parentId: "n1",
      position: 0,
      title: "名册第三十七行",
      body: "让读者先看见墨点，不解释是谁。这一段本身要写足，不只是一个分组。",
      textRefs: [
        { id: "ref-n2-1", from: { chapterId: "c2", beatId: null }, to: { chapterId: "c2", beatId: null }, timePointId: null },
      ],
      timePointId: "t2",
    },
    {
      id: "n7",
      lineId: "l1",
      parentId: "n2",
      position: 0,
      title: "墨点是谁点的",
      body: "第三层：只留下痕迹，不给出手的人。",
      textRefs: [
        { id: "ref-n7-1", from: { chapterId: "c2", beatId: "b3" }, to: { chapterId: "c2", beatId: "b3" }, timePointId: null },
      ],
      timePointId: null,
    },
    {
      id: "n3",
      lineId: "l1",
      parentId: null,
      position: 1,
      title: "青绫私信",
      body: "信只露纸，不露字。沈砚因纸识人。",
      textRefs: [
        { id: "ref-n3-1", from: { chapterId: "c3", beatId: null }, to: { chapterId: "c3", beatId: null }, timePointId: null },
      ],
      timePointId: "t3",
    },
    {
      id: "n4",
      lineId: "l1",
      parentId: "n3",
      position: 0,
      title: "南市放火",
      body: "火班先到，巡夜司后到。沈砚必须越界。",
      textRefs: [
        { id: "ref-n4-1", from: { chapterId: "c4", beatId: null }, to: { chapterId: "c4", beatId: null }, timePointId: null },
      ],
      timePointId: "t4",
    },
    // 未落笔的节点：没有任何对应正文，但必须能排进故事时间。
    // 若对应时间只能存在对应正文上，大纲阶段就无法排先后。
    {
      id: "n6",
      lineId: "l1",
      parentId: null,
      position: 2,
      title: "当众揭穿",
      body: "还没写到。放在结案前夜之后。",
      textRefs: [],
      timePointId: "t5",
    },
    {
      id: "n5",
      lineId: "l2",
      parentId: null,
      position: 0,
      title: "北衙抄档旧事",
      body: "三年前他不该摸到那批青绫纸。",
      textRefs: [
        { id: "ref-n5-1", from: { chapterId: "c3", beatId: "b5" }, to: { chapterId: "c3", beatId: "b5" }, timePointId: "t0" },
      ],
      timePointId: "t0",
    },
    // 多处对应正文：一个核心诡计在五个互不相邻的地方被使用。
    // 五处的故事时间各不相同，所以每处各自带 timePointId——
    // 这正是节点级单一对应时间表达不了的情况。
    {
      id: "n8",
      lineId: "l2",
      parentId: null,
      position: 1,
      title: "核心诡计 · 青绫辨伪",
      body: "同一手法要用五次，读者第五次才该看懂。",
      textRefs: [
        { id: "ref-n8-1", from: { chapterId: "c1", beatId: "b2" }, to: { chapterId: "c1", beatId: "b2" }, timePointId: "t1" },
        { id: "ref-n8-2", from: { chapterId: "c2", beatId: "b3" }, to: { chapterId: "c2", beatId: "b3" }, timePointId: "t2" },
        { id: "ref-n8-3", from: { chapterId: "c3", beatId: null }, to: { chapterId: "c4", beatId: null }, timePointId: "t3" },
        { id: "ref-n8-4", from: { chapterId: "c6", beatId: null }, to: { chapterId: "c6", beatId: null }, timePointId: "t4" },
        { id: "ref-n8-5", from: { chapterId: "c8", beatId: null }, to: { chapterId: "c8", beatId: null }, timePointId: null },
      ],
      timePointId: "t5",
    },
  ],
  concepts: [
    {
      aliases: [],
      fieldValues: {},
      id: "k1",
      title: "沈砚",
      type: "人物",
      description: "巡夜司夜官。三年前曾在北衙抄档，对外从不提起。",
      snapshots: {
        t3: "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
      },
      existsFrom: null,
      existsUntil: null,
    },
    {
      aliases: [],
      fieldValues: {},
      id: "k2",
      title: "巡夜司",
      type: "势力",
      description: "南衙下属，掌夜巡与火盗，明文不查文官私信。",
      snapshots: {},
      existsFrom: null,
      existsUntil: null,
    },
    {
      aliases: [],
      fieldValues: {},
      id: "k3",
      title: "青绫纸",
      type: "物件",
      description: "北衙内库用纸，浆色难仿。",
      snapshots: {
        t3: "一封未拆的信，角已湿。出现在沈砚值夜时。",
      },
      existsFrom: null,
      existsUntil: null,
    },
    {
      aliases: [],
      fieldValues: {},
      id: "k4",
      title: "北衙",
      type: "地点",
      description: "文官档案所在。与南衙、巡夜司有心照不宣的界限。",
      snapshots: {},
      existsFrom: null,
      existsUntil: null,
    },
    // 存在区间：写第一、二章时这个人还没出现，不该被当作既有事实注入。
    {
      aliases: [],
      fieldValues: {},
      id: "k5",
      title: "程录事",
      type: "人物",
      description: "北衙录事。名册第三十七行的墨点出自他手。",
      snapshots: {},
      existsFrom: "t3",
      existsUntil: null,
    },
  ],
  // 关系卡与概念卡共用同一套时态机制：初始描述、时点快照、存在区间。
  // 界面在 P4，这里只落数据形状。
  relations: [
    {
      aliases: [],
      fieldValues: {},
      id: "rel1",
      aId: "k1",
      bId: "k5",
      // 作者 10-06：线上的字（`value`）和分类（`type`）分开。迁移照 spec 把旧 `type` 搬进 `value`、`type` 置空（未分类）。
      type: "",
      value: "怀疑",
      directed: true,
      description: "沈砚只见过墨点，还不知道有这个人。",
      snapshots: {
        t3: "沈砚由纸推出北衙内库，开始怀疑有人在名册上留了记号。",
        t5: "两人已当面交过手，沈砚确定是他，但拿不出能呈堂的东西。",
      },
      existsFrom: "t3",
      existsUntil: null,
    },
    {
      aliases: [],
      fieldValues: {},
      id: "rel2",
      aId: "k1",
      bId: "k2",
      type: "",
      value: "隶属",
      directed: true,
      description: "沈砚是巡夜司夜官，受其旧例约束。",
      snapshots: {},
      existsFrom: "t1",
      existsUntil: null,
    },
  ],
  /*
    设定卡的分类清单（作者 10-06，`spec-card-categories.md`）。照迁移的规矩：卡上已有的分类名全部补进清单，模板空。概念卡四个分类按
    卡上第一次出现的先后；两条关系迁移后都是未分类，关系那一份是空的。
  */
  materials: [
    {
      id: "m1",
      title: "唐代巡夜职掌摘录",
      useWhen: "写值夜程序、报火旧例",
      body: "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。文官私第，非诏不得入。",
    },
    {
      id: "m2",
      title: "青绫与笺纸笔记",
      useWhen: "写纸色、封缄、辨伪",
      body: "青绫纸多用于内库档册与密笺。浆色偏青灰，潮后更显。市面仿纸偏白，易辨。",
    },
  ],
  revisions: [
    { id: "r1", at: "昨天 21:14", source: "写作", summary: "写下开篇廊下", bookmark: null },
    { id: "r2", at: "昨天 22:03", source: "写作", summary: "补伍长对话", bookmark: null },
    {
      id: "r3",
      at: "今天 11:20",
      source: "采纳候选",
      summary: "改「铜铃声」一段",
      bookmark: "雨后初定",
    },
    { id: "r4", at: "今天 14:02", source: "写作", summary: "加入越界一句", bookmark: null },
  ],
  context: [
    {
      id: "x1",
      kind: "focus",
      title: "当前选区",
      excerpt: "他本不该认得，可三年前他在北衙抄档时摸过同样的一批。",
      included: true,
    },
    {
      id: "x2",
      kind: "neighbor",
      title: "邻近正文",
      excerpt: "信是用旧年的青绫纸封的。这种纸只在北衙内库里有……",
      included: true,
    },
    {
      id: "x3",
      kind: "setting",
      title: "沈砚 · 青绫抵司",
      excerpt: "已认出青绫纸来自北衙内库，仍未拆信。",
      included: true,
    },
    {
      id: "x4",
      kind: "material",
      title: "青绫与笺纸笔记",
      excerpt: "浆色偏青灰，潮后更显。市面仿纸偏白。",
      included: true,
    },
    {
      id: "x5",
      kind: "plan",
      title: "青绫私信",
      excerpt: "信只露纸，不露字。沈砚因纸识人。",
      included: true,
    },
    {
      id: "x6",
      kind: "retrieval",
      title: "入司",
      excerpt: "沈砚入司的那个晚上没有月亮。",
      included: false,
    },
  ],
  candidates: [
    {
      id: "v1",
      label: "第一版",
      text: "他本不该认得这纸。三年前在北衙抄档，他摸过同样的一批，当时只当是库房的气味，如今却成了把柄。",
    },
    {
      id: "v2",
      label: "第二版",
      text: "这种纸他不该认得。可手指一触浆色，北衙库房的潮气就回来了——那是三年前不该留下的记忆。",
    },
  ],
  analysis: [
    {
      id: "a1",
      title: "越界尚未付代价",
      body: "沈砚已决定「再报我」，等于跨过巡夜司不查私信的界限，后文需要让这个决定碰到阻力。",
      evidence: "正文「先报火班，再报我」· 设定「巡夜司」· 计划「南市放火」",
    },
    {
      id: "a2",
      title: "信与火的关系只被暗示",
      body: "读者能感到两件事同一夜发生，还不知道是否同一只手。若第四章立刻揭穿，前三章的纸面张力会提前泄掉。",
      evidence: "正文末段 · 计划「青绫私信」",
    },
  ],
  thread: [
    {
      id: "e1",
      role: "author",
      kind: "note",
      text: "这一段我想让读者明白：他认得纸，但不拆信。别写成回忆杀。",
    },
    {
      id: "e2",
      role: "assistant",
      kind: "candidate",
      text: "给出两版纯正文，都只写「因纸而记起」，不写当年抄档的情节。",
    },
    {
      id: "e3",
      role: "assistant",
      kind: "analysis",
      text: "越界已经发生在决定里，不必在本章把火的主使说破。",
    },
  ],
};

/**
 * Place every beat in its chapter's text. Lifted verbatim out of
 * `SessionProvider`: align to paragraph boundaries, then let the last beat run
 * to the end of the chapter so that typing extends it.
 */
function placeBeats(text: string, beats: readonly SeedBeat[]): Beat[] {
  const aligned = alignBeatRangesToParagraphs(text, beats);
  const lastBeat = beats.at(-1);
  // 末尾那个节拍**如果安放得下**就一路跑到正文末尾，好让接着写的字延长它。
  // 安放不下的（种子给的范围整个落在正文之外）就保持 `null`：拿上一个节拍的
  // 结尾替它编一个起点出来，等于替作者安放了一个他没安放过的节拍。
  const lastStart =
    lastBeat === undefined ? undefined : aligned[lastBeat.id]?.start;
  if (lastBeat !== undefined && lastStart !== undefined) {
    aligned[lastBeat.id] =
      text.length > lastStart ? { start: lastStart, end: text.length } : null;
  }
  const placed = beats.map((beat, position) => ({
    id: beat.id,
    position,
    title: beat.title,
    range: aligned[beat.id] ?? null,
    color: defaultBeatColor(position),
    tailFollowing: false,
  }));
  /**
   * **跟着文末长的是最后一个安放好的节拍，不是位置上的最后一个。**
   *
   * 原来写的是 `position === beats.length - 1`，只看位置不看有没有 range。一个
   * `range` 为 `null` 的节拍拿到这面旗，就会在作者打字时凭空长出位置（见
   * `session.tsx` `setDraftText` 里同一条判据）。旗子给不出去时也不要往回收：
   * 谁都不跟随的话，作者接着写的字一个节拍都不认领。
   */
  const follower = placed.filter((beat) => beat.range !== null).at(-1);
  if (follower !== undefined) follower.tailFollowing = true;
  return placed;
}

function normalize(source: SeedWork): Work {
  // Chapter positions restart inside each volume, matching what the backend
  // stores; volume-less chapters are their own run.
  const taken = new Map<string | null, number>();
  const chapterPosition = new Map<string, number>();
  source.chapters.forEach((chapter) => {
    const next = taken.get(chapter.volumeId) ?? 0;
    chapterPosition.set(chapter.id, next);
    taken.set(chapter.volumeId, next + 1);
  });

  return {
    ...source,
    revision: 0,
    volumes: source.volumes.map((volume, position) => ({
      ...volume,
      position,
      outline: volume.outline ?? "",
    })),
    chapters: source.chapters.map((chapter) => ({
      ...chapter,
      position: chapterPosition.get(chapter.id) ?? 0,
      version: 0,
      outline: chapter.outline ?? "",
      status: chapter.status ?? "draft",
      // Derived, exactly as the server derives it —— 就是「exactly」这个词今天才真的
      // 成立：服务端的 `manuscript_character_count`（`backend/text_metrics.py`）不算
      // 空白，而这里原来写的是 `chapter.text.length`，把换行和空格也数进去了。那把尺
      // 的空白类和 ECMAScript 的 `\s` 一字不差，所以直接借用前端同一个实现。
      wordCount: manuscriptCharacterCount(chapter.text, 0, chapter.text.length),
      beats: placeBeats(chapter.text, chapter.beats),
    })),
    lines: source.lines.map((line, position) => ({ description: "", fields: [], ...line, position })),
    nodes: source.nodes.map((node) => ({
      fieldValues: {},
      ...node,
      textRefs: node.textRefs.map((ref, position) => ({ ...ref, position })),
    })),
    materials: source.materials.map((material, position) => ({
      ...material,
      position,
    })),
    writingRules: source.writingRules,
  };
}

export const work: Work = normalize(seed);

/**
 * 空作品包——`python3 -m backend.seed <路径>` 不带 `--sample` 造出来的那个，
 * 也就是作者新建的第一个包。
 *
 * 它曾经会让界面当场白屏：写死的 "c3" 在这里查不到，展开一个 undefined 就崩。
 * 「没有选中」现在是各页都渲染得出来的合法状态。放在这里而不是某个测试文件里，
 * 是因为空包的行为横跨 session 和两个界面文件，三处问的是同一个包。
 */
export const emptyWork: Work = {
  title: "还没起名",
  packageName: "untitled",
  revision: 1,
  volumes: [],
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  cardCategories: [],
  materials: [],
  notes: [],
  noteFolders: [],
  writingRules: [],
  locks: [],
  revisions: [],
  context: [],
  candidates: [],
  analysis: [],
  thread: [],
};

export const kindLabel: Record<Work["context"][number]["kind"], string> = {
  focus: "焦点",
  neighbor: "邻近",
  retrieval: "全书",
  setting: "设定",
  material: "参考资料",
  plan: "计划",
};
