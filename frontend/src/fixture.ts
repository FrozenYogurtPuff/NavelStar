import type { Work } from "./types";

const chapter3 = `雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。

信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。

「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」

「报。」沈砚把信收进袖里，「先报火班，再报我。」

伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。沈砚没有立刻回值房。他在想那张纸——以及纸背后那个人为什么此刻才肯让他看见。

巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。

可火光已经亮了。`;

export const work: Work = {
  title: "巡夜录",
  packageName: "巡夜录.navelstar",
  volumes: [
    { id: "v1", title: "卷一 · 青绫" },
    { id: "v2", title: "卷二 · 未名" },
  ],
  chapters: [
    {
      id: "c1",
      volumeId: "v1",
      title: "第一章 入司",
      wordCount: 2840,
      timePointId: "t1",
      beats: [
        { id: "b1", title: "夜试", start: 0, end: 40 },
        { id: "b2", title: "名册", start: 40, end: 80 },
      ],
      text: "沈砚入司的那个晚上没有月亮。",
    },
    {
      id: "c2",
      volumeId: "v1",
      title: "第二章 名册",
      wordCount: 3120,
      timePointId: "t2",
      beats: [{ id: "b3", title: "旧档", start: 0, end: 50 }],
      text: "名册上第三十七行被墨点过。",
    },
    {
      id: "c3",
      volumeId: "v1",
      title: "第三章 青绫纸",
      wordCount: 1860,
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
      title: "第四章 南市",
      wordCount: 0,
      timePointId: null,
      beats: [],
      text: "",
    },
  ],
  timePoints: [
    { id: "t1", title: "入司夜", description: "沈砚第一次值夜。世界按旧例运转。" },
    { id: "t2", title: "名册被点", description: "他看见被墨点过的第三十七行，尚不知其人。" },
    { id: "t3", title: "青绫抵司", description: "北衙旧纸出现在他手里。界限被第一次试探。" },
    { id: "t4", title: "南市火后", description: "火不是意外。信与火指向同一处。" },
  ],
  lines: [
    { id: "l1", title: "主线", color: "#b45309" },
    { id: "l2", title: "北衙旧案", color: "#0f766e" },
  ],
  nodes: [
    {
      id: "n1",
      lineId: "l1",
      parentId: null,
      title: "沈砚入巡夜司",
      body: "以夜试入职，不提北衙旧事。",
      chapterIds: ["c1"],
      timePointId: "t1",
    },
    {
      id: "n2",
      lineId: "l1",
      parentId: "n1",
      title: "名册第三十七行",
      body: "让读者先看见墨点，不解释是谁。",
      chapterIds: ["c2"],
      timePointId: "t2",
    },
    {
      id: "n3",
      lineId: "l1",
      parentId: null,
      title: "青绫私信",
      body: "信只露纸，不露字。沈砚因纸识人。",
      chapterIds: ["c3"],
      timePointId: "t3",
    },
    {
      id: "n4",
      lineId: "l1",
      parentId: "n3",
      title: "南市放火",
      body: "火班先到，巡夜司后到。沈砚必须越界。",
      chapterIds: ["c4"],
      timePointId: "t4",
    },
    {
      id: "n5",
      lineId: "l2",
      parentId: null,
      title: "北衙抄档旧事",
      body: "三年前他不该摸到那批青绫纸。",
      chapterIds: ["c3"],
      timePointId: "t2",
    },
  ],
  concepts: [
    {
      id: "k1",
      title: "沈砚",
      type: "人物",
      baseline: "巡夜司夜官。三年前曾在北衙抄档，对外从不提起。",
      snapshots: {
        t3: "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。",
      },
    },
    {
      id: "k2",
      title: "巡夜司",
      type: "势力",
      baseline: "南衙下属，掌夜巡与火盗，明文不查文官私信。",
      snapshots: {},
    },
    {
      id: "k3",
      title: "青绫纸",
      type: "物件",
      baseline: "北衙内库用纸，浆色难仿。",
      snapshots: {
        t3: "一封未拆的信，角已湿。出现在沈砚值夜时。",
      },
    },
    {
      id: "k4",
      title: "北衙",
      type: "地点",
      baseline: "文官档案所在。与南衙、巡夜司有心照不宣的界限。",
      snapshots: {},
    },
  ],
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
      title: "第一章 入司",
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

export const kindLabel: Record<Work["context"][number]["kind"], string> = {
  focus: "焦点",
  neighbor: "邻近",
  retrieval: "全书",
  setting: "设定",
  material: "资料",
  plan: "计划",
};
