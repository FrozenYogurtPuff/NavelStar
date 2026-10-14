import { describe, expect, it } from "vitest";
import {
  diffChars,
  diffLayout,
  diffParagraphs,
  diffShape,
  diffText,
  laidParts,
  peekParts,
  foldUnchanged,
  isLongChange,
  longChangeSummary,
  PEEK_FOLD_AFTER_ONE_LINE,
  previewPieces,
  splitClauses,
  STACK_CHANGED_RATIO,
  STACK_HUNKS_ALWAYS,
  STACK_MAX_AVG_GAP,
  STACK_MIN_HUNKS,
  type DiffPart,
  type DiffPiece,
} from "./diff";

/*
 * 改动卡的两条判据：逐字还是上下对照、多长算长改动。用例从协作侧栏原型 D 那两份测试搬来（作者在原型上
 * 看过这些判据），原型里读 fixture 的那几条改成直接给原文 / 改后。
 *
 * 逐字 / 对照那三条判据各有一条「只有它成立」的用例：另外两条用 `diffShape` 的数明确算成不成立。这样把哪一个
 * 阈值改错，红的就是那一条——而不是被另一条判据顺手接住、照样绿。
 *
 * 长改动的界线写的是作者批的那两个数（200 字、12 行），不是常量名：常量改错了，这里就对不上、就红——拿常量
 * 名写，改错的常量会带着测试一起挪，照样绿。
 */

const same = (text: string): DiffPart => ({ text, kind: "same" });
const removed = (text: string): DiffPart => ({ text, kind: "removed" });
const added = (text: string): DiffPart => ({ text, kind: "added" });

function average(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** 这么多个互不相同的字（码点），拿来凑长度。 */
const run = (count: number, from = 0x4e00) =>
  Array.from({ length: count }, (_, index) => String.fromCodePoint(from + index)).join("");

const textOf = (pieces: readonly DiffPiece[]) => pieces.map((piece) => piece.text).join("");

describe("改动卡：逐字还是上下对照", () => {
  it("作者给的反例 → 上下对照", () => {
    const parts = diffChars("北衙与南衙心照谁都不宣的界限", "两衙之间谁都不提的那条线");
    const shape = diffShape(parts);
    // 4 处改动，夹缝「衙」「谁都不」「的」。
    expect(shape.hunks).toBe(4);
    expect(shape.gaps).toEqual([1, 3, 1]);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("只换一个词 → 逐字", () => {
    expect(diffLayout(diffChars("伍长应声下去。", "伍长应声退下。"))).toBe("inline");
  });

  it("两处改动隔得很远 → 逐字", () => {
    const before = "沈砚说：今夜的雨一直没有停，廊下的灯也没有人去点，巡夜司里安静得只剩下铜铃。";
    const after = before.replace("沈砚", "伍长").replace("铜铃", "风铃");
    const parts = diffChars(before, after);
    expect(diffShape(parts).hunks).toBe(2);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("改掉一半以上 → 上下对照（只有判据二成立）", () => {
    const parts = [removed("今天天气"), added("明日"), same("很好的"), removed("日子"), added("恐有大雨将至")];
    const shape = diffShape(parts);
    expect(shape.hunks).toBeLessThan(STACK_MIN_HUNKS); // 判据一不成立
    expect(shape.hunks).toBeLessThan(STACK_HUNKS_ALWAYS); // 判据三不成立
    expect(shape.changed).toBeGreaterThan(shape.total * STACK_CHANGED_RATIO);
    expect(diffLayout(parts)).toBe("stacked");
  });

  /**
   * 判据二的界线：「超过一半」。上面那条改掉七成，阈值挪到六成照样绿，问不到界线在哪；这一对只有一处改动
   * （判据一、三都不成立），字数写死：保留 4 字，总字数 = 2 × 4 + 改动字数。
   */
  it("改动正好一半 → 逐字；多一个字 → 上下对照", () => {
    const half = diffShape([same("两衙之间"), removed("甲乙丙丁"), added("戊己庚辛")]);
    expect([half.hunks, half.changed, half.total]).toEqual([1, 8, 16]);
    expect(diffLayout([same("两衙之间"), removed("甲乙丙丁"), added("戊己庚辛")])).toBe("inline");

    const overHalf = [same("两衙之间"), removed("甲乙丙丁"), added("戊己庚辛壬")];
    const over = diffShape(overHalf);
    expect([over.hunks, over.changed, over.total]).toEqual([1, 9, 17]);
    expect(diffLayout(overHalf)).toBe("stacked");
  });

  /**
   * 纯追加、纯删除一律逐字（CONTROL 2026-09-14 定、同日修正）：只有一种颜色，「原文 + 一块绿」一眼就看得
   * 懂。这两条特意挑了新增 / 删掉的字**超过一半**的：不先把纯追加 / 纯删除放过去，判据二就会把它们翻成对照。
   */
  it("纯追加一大段 → 逐字", () => {
    const parts = diffChars("火班先到", "火班先到，水车轧过青石，一路响到巷口");
    const shape = diffShape(parts);
    expect(shape.removed).toBe(0);
    expect(shape.changed).toBeGreaterThan(shape.total * STACK_CHANGED_RATIO);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("纯删除一大段 → 逐字", () => {
    // 删掉的字要**超过总字数的一半**（这里 14 / 22），不然判据二本来就不成立，这一条问不到「纯删除放过去」。
    const parts = diffChars("火班先到，水车轧过青石，一路响到巷口", "火班先到");
    const shape = diffShape(parts);
    expect(shape.added).toBe(0);
    expect(shape.changed).toBeGreaterThan(shape.total * STACK_CHANGED_RATIO);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("几处零散的纯插入挤在一起 → 还是逐字（「一律」连判据一也不看）", () => {
    // 形状跟下面「只有判据一成立」那条一样，只是没有删：逐字显示就是改后的句子加三小块绿，照着读就是一句话。
    const parts = [
      same("开头很长的一段保留"),
      added("甲"),
      same("两字"),
      added("丙"),
      same("三个"),
      added("戊"),
      same("结尾也很长的一段"),
    ];
    const shape = diffShape(parts);
    expect(shape.hunks).toBeGreaterThanOrEqual(STACK_MIN_HUNKS);
    expect(average(shape.gaps)).toBeLessThan(STACK_MAX_AVG_GAP); // 判据一的形状成立
    expect(shape.removed).toBe(0);
    expect(diffLayout(parts)).toBe("inline");
  });

  it("整句换掉 → 上下对照（只有一处改动，但既删又增）", () => {
    // 两句一个字都对不上，`diffChars` 给的是一整块删紧接一整块增：只有一处改动。被推翻的第一版拿「改动处
    // ≥ 2」挡纯追加，把这一句也挡在了逐字（CONTROL 2026-09-14 修正）。
    const parts = diffChars("北衙今晚无人值守", "巡夜司灯火通明");
    const shape = diffShape(parts);
    expect(shape.hunks).toBe(1);
    expect(shape.removed).toBeGreaterThan(0);
    expect(shape.added).toBeGreaterThan(0);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("三处挤在一起、改得不多 → 上下对照（只有判据一成立）", () => {
    const parts = [
      same("开头很长的一段保留"),
      removed("甲"),
      added("乙"),
      same("两字"),
      removed("丙"),
      added("丁"),
      same("三个"),
      removed("戊"),
      added("己"),
      same("结尾也很长的一段"),
    ];
    const shape = diffShape(parts);
    expect(shape.hunks).toBe(3);
    expect(average(shape.gaps)).toBeLessThan(STACK_MAX_AVG_GAP);
    expect(shape.changed).toBeLessThanOrEqual(shape.total * STACK_CHANGED_RATIO); // 判据二不成立
    expect(shape.hunks).toBeLessThan(STACK_HUNKS_ALWAYS); // 判据三不成立
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("六处改动、夹缝都够宽 → 上下对照（只有判据三成立）", () => {
    const parts: DiffPart[] = [same("开头")];
    for (let index = 0; index < 6; index += 1) {
      if (index > 0) parts.push(same("中间四字"));
      parts.push(removed("甲"), added("乙"));
    }
    parts.push(same("结尾"));
    const shape = diffShape(parts);
    expect(shape.hunks).toBe(6);
    expect(average(shape.gaps)).toBeGreaterThanOrEqual(STACK_MAX_AVG_GAP); // 判据一不成立
    expect(shape.changed).toBeLessThanOrEqual(shape.total * STACK_CHANGED_RATIO); // 判据二不成立
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("三处改动但夹缝都宽、改得也少 → 逐字", () => {
    const parts = [
      same("开头"),
      removed("甲"),
      added("乙"),
      same("这里隔着很多个字"),
      removed("丙"),
      added("丁"),
      same("这里也隔着很多字"),
      removed("戊"),
      added("己"),
      same("结尾"),
    ];
    expect(diffLayout(parts)).toBe("inline");
  });

  it("原文和改后一样 → 逐字", () => {
    expect(diffLayout(diffChars("一字不改", "一字不改"))).toBe("inline");
  });

  it("两头的保留字不算夹缝", () => {
    const shape = diffShape([same("前面"), removed("甲"), added("乙"), same("后面")]);
    expect(shape.gaps).toEqual([]);
  });
});

describe("多长算长改动", () => {
  it("改动 201 字，排出来只有 3 行 → 长", () => {
    expect(isLongChange({ changed: 201, lines: 3 })).toBe(true);
  });

  it("改动正好 200 字 → 不长（界线本身不算）", () => {
    expect(isLongChange({ changed: 200, lines: 3 })).toBe(false);
  });

  it("改得少，但排出来 13 行 → 长", () => {
    expect(isLongChange({ changed: 20, lines: 13 })).toBe(true);
  });

  it("排出来正好 12 行 → 不长（界线本身不算）", () => {
    expect(isLongChange({ changed: 20, lines: 12 })).toBe(false);
  });

  it("排出来 11 行 → 不长：没有「只限高」的中间档（CONTROL 2026-09-14）", () => {
    expect(isLongChange({ changed: 20, lines: 11 })).toBe(false);
  });
});

describe("逐字模式只留改动附近", () => {
  it("纯追加、原文很长：原文收起来，只留紧挨着续写的 12 个字", () => {
    const original = run(60);
    const pieces = foldUnchanged([same(original), added("续写的一段")]);
    expect(pieces).toEqual([
      { kind: "folded", text: original.slice(0, 48), chars: 48 },
      { kind: "same", text: original.slice(48) },
      { kind: "added", text: "续写的一段" },
    ]);
  });

  it("结尾那段没改的：只留开头 12 个字", () => {
    const tail = run(60);
    const pieces = foldUnchanged([removed("甲"), added("乙"), same(tail)]);
    expect(pieces.slice(2)).toEqual([
      { kind: "same", text: tail.slice(0, 12) },
      { kind: "folded", text: tail.slice(12), chars: 48 },
    ]);
  });

  it("夹在两处改动中间的：两边各留 12 个字", () => {
    const middle = run(60);
    const pieces = foldUnchanged([removed("甲"), same(middle), added("乙")]);
    expect(pieces).toEqual([
      { kind: "removed", text: "甲" },
      { kind: "same", text: middle.slice(0, 12) },
      { kind: "folded", text: middle.slice(12, 48), chars: 36 },
      { kind: "same", text: middle.slice(48) },
      { kind: "added", text: "乙" },
    ]);
  });

  it("留完上下文还藏得下 20 字才收，19 字不收", () => {
    const fold = foldUnchanged([removed("甲"), same(run(12 + 20 + 12)), added("乙")]);
    expect(fold.some((piece) => piece.kind === "folded")).toBe(true);
    const keep = foldUnchanged([removed("甲"), same(run(12 + 19 + 12)), added("乙")]);
    expect(keep.some((piece) => piece.kind === "folded")).toBe(false);
  });

  it("收起来再拼回去，和原来一字不差（按码点切，不切坏生僻字）", () => {
    const parts = [same(run(40, 0x20000)), removed("甲"), added("乙"), same(run(50, 0x20100))];
    const pieces = foldUnchanged(parts);
    expect(pieces.some((piece) => piece.kind === "folded")).toBe(true);
    expect(textOf(pieces)).toBe(textOf(parts));
  });

  it("一处都没改的 → 原样", () => {
    const parts = [same(run(80))];
    expect(foldUnchanged(parts)).toEqual(parts);
  });
});

describe("长改动的卡顶上那一行", () => {
  it("改动字数 · 原文字数 → 修改后字数", () => {
    expect(longChangeSummary(run(480), run(610), 523)).toBe("改动 523 字 · 原文 480 字 → 修改后 610 字");
  });

  it("新建的没有原文，只说新增多少", () => {
    expect(longChangeSummary(null, run(35), 35)).toBe("新增 35 字");
  });
});

/*
 * 原型 D 的样例里、作者在原型上看过的那几张卡，原文 / 改后原样抄在这里，守的是「这几张卡在正式界面上还是
 * 作者看过的那个样子」。
 */
const WHOLE_SENTENCE = {
  before: "沈砚心里一遍遍问自己：该不该拆？",
  after: "他把青绫纸翻过来，又翻回去，指腹压着封口没动。",
};

const LONG_REWRITE = {
  before:
    "雨是后半夜停的。先是檐角的水线断了，接着瓦沟里的水声也稀了下去，一滴，隔很久，又一滴，落在廊下那口积了半缸雨水的石缸里，声音圆而钝，像有人在很远的地方敲一只空碗。巡夜司的廊子很长，从东头的签房一直通到西头的档房，中间隔着七根柱子，每根柱子上挂一盏风灯，灯罩是入秋才新糊的纸，被雨气洇得发软，光也跟着软下来，只照得见柱脚那一小片青砖，再往外就是黑的。院子里的积水映着一点灯影，谁走过去都会把它踩碎，可今夜没有人走过去，签房里的人都睡了，只剩档房还亮着一盏灯。铜铃是在这时候响的。那串铃挂在档房的门楣上，平日里只有风大的时候才动，今夜一丝风也没有，它却自己响了两声，很轻，停一停，又响了一声，像是有人在门里头轻轻碰了它一下。沈砚没有回头。他站在第四根柱子和第五根柱子之间，背对着院子，面朝档房那扇关着的门，手里捏着那封信。信封是青绫纸的，角上已经湿了一块，颜色比别处深。他没有去擦，也没有把它收进袖子里，就那样拿着，好像拿的不是一封信，而是一件迟早要交还给谁的东西。他站的地方正好是两盏灯都照不到的空当，影子落在身后，拖得很长，一直拖到廊沿外面的雨水里。他就这样站了很久，久到石缸里的水声又滴了七八下，久到档房门楣上的铜铃不再响了，久到签房那边换班的伍长咳嗽了一声又走远，他才把信翻过来，看了一眼封口，又翻回去。",
  after:
    "雨是后半夜停的。瓦沟里的水声稀下去，一滴，隔很久，又一滴，落进廊下的石缸，像有人在很远的地方敲一只空碗。七盏风灯新糊了纸，被雨气洇得发软，只照得见柱脚那一小片青砖。档房门楣上的铜铃响了两声，停一停，又响了一声——今夜一丝风也没有。沈砚没有回头。他站在两盏灯都照不到的空当里，背对着院子，手里那封信是青绫纸的，角上湿了一块。签房那边换班的伍长咳嗽了一声，又走远了。他把信翻过来，看了一眼封口，又翻回去。",
};

const SOUTH_MARKET =
  "南市那头的火是从一家纸铺烧起来的。火班到的时候，铺面已经塌了半边，剩下的半边还在烧，火舌从窗棂里一股一股往外舔，把对街的墙照得通红。围观的人站得很远，有人在喊水，有人在喊邻家的名字，更多的人什么也不喊，只是看。沈砚到的时候，水车刚轧过青石，一路响到巷口。他在巷口停下来，没有再往前走。";

const LONG_CONTINUATION = {
  before: SOUTH_MARKET,
  after: `${SOUTH_MARKET}火是天快亮时才压住的。纸铺只剩一副焦黑的架子，地上的灰积了一寸来厚，风一过就卷起一层，扑在脸上还是热的。沈砚蹲下去，用刀鞘拨开灰堆的边，底下压着一角没有烧透的纸，颜色发青，边上有一道细细的暗纹。他见过这种纹路，就在他袖子里那封信的封口上。他没有把那角纸捡起来，只看了一会儿，又用刀鞘把灰拨回去，盖住了。身后伍长问他看见了什么。他站起来，拍掉衣摆上的灰，说没什么，是纸铺的纸。伍长没有再问。两个人一前一后往巷口走，天边这时才透出一点灰白，谁也没有回头去看那堆灰。`,
};

describe("原型样例里作者看过的那几张卡", () => {
  it("整句换掉那一张：只有一处改动，自动对照", () => {
    const parts = diffChars(WHOLE_SENTENCE.before, WHOLE_SENTENCE.after);
    expect(diffShape(parts).hunks).toBe(1);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("500 多字的重写：光看字数就是长改动，自动对照", () => {
    expect([...LONG_REWRITE.before].length).toBeGreaterThan(500);
    const parts = diffChars(LONG_REWRITE.before, LONG_REWRITE.after);
    expect(isLongChange({ changed: diffShape(parts).changed, lines: 0 })).toBe(true);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("大段续写：纯追加、逐字，也是长改动，原文收成「…未改 N 字…」", () => {
    const parts = diffChars(LONG_CONTINUATION.before, LONG_CONTINUATION.after);
    const shape = diffShape(parts);
    expect(shape.removed).toBe(0);
    expect(isLongChange({ changed: shape.changed, lines: 0 })).toBe(true);
    expect(diffLayout(parts)).toBe("inline");
    expect(foldUnchanged(parts)[0]?.kind).toBe("folded");
  });
});

/*
 * 列表那一行一两行的预览画 diff 时的窗口（CONTROL 10-05：章纲预览、节点正文预览要画）。预览只露一两行，看得见的那一行必须是改动那一行。
 */
describe("一行预览的窗口", () => {
  /**
   * 摆出来的样子：收起来的那几块连着画成一个「…」；改了的换行照 `markNewlines` 打一枚「↵」——加上的后面真换行，删掉的不换行。
   */
  const shown = (pieces: readonly DiffPiece[]) =>
    pieces
      .map((one) => {
        if (one.kind === "folded") return "…";
        if (one.kind === "added") return one.text.replaceAll("\n", "↵\n");
        if (one.kind === "removed") return one.text.replaceAll("\n", "↵");
        return one.text;
      })
      .join("")
      .replace(/…+/g, "…");
  /** 第一行：预览只露这一行时作者看得见的那一截。 */
  const firstLine = (pieces: readonly DiffPiece[]) => shown(pieces).split("\n")[0];

  it("改动落在第三行：前两行收成「…」，改动那一行顶到第一行", () => {
    const pieces = previewPieces(diffChars("入司。\n夜试。\n名册上少了一行。", "入司。\n夜试。\n名册上多了一行。"));
    expect(pieces[0]?.kind).toBe("folded");
    // 删掉的「少」在前、加上的「多」在后（`diffChars` 的摆法）。
    expect(firstLine(pieces)).toBe("…名册上少多了一行。");
  });

  it("在末尾另起一行写一句：看得见的是加上的那句，不是上一行行末一枚「↵」", () => {
    const pieces = previewPieces(diffChars("沈砚入巡夜司，第一次摸到青绫纸。", "沈砚入巡夜司，第一次摸到青绫纸。\n夜试那晚，名册上少了一行。"));
    expect(firstLine(pieces)).toBe("…夜试那晚，名册上少了一行。");
    expect(pieces.find((one) => one.kind === "added")?.text).toBe("夜试那晚，名册上少了一行。");
  });

  it("改动就在第一行：一个字都不收", () => {
    const parts = diffChars("以夜试入职，不提北衙旧事。", "以夜试入职，先查青绫纸。");
    expect(previewPieces(parts)).toEqual(parts);
  });

  it("只删一处换行（两段并成一段）：窗口停在被并的那一行，红「↵」看得见", () => {
    const pieces = previewPieces(diffChars("入司。\n夜试。\n名册。", "入司。\n夜试。名册。"));
    expect(firstLine(pieces)).toBe("…夜试。↵名册。");
    expect(pieces.some((one) => one.kind === "removed" && one.text === "\n")).toBe(true);
  });

  it("删掉的换行不另起一行：它前面那一截不收", () => {
    // 删了第一处换行、又改了第二行的字：改动那一行（屏幕上）从「入司。」起——删掉的换行在屏幕上不换行。
    const pieces = previewPieces(diffChars("入司。\n夜试。", "入司。夜考。"));
    expect(pieces[0]?.kind).not.toBe("folded");
  });

  it("那一行太长：照卡片预览的口子，从改动所在那一句起", () => {
    const before = "第一行。\n这一行很长，前面一句写了二十多个字的铺垫，铺得很开。后面这一句改了。";
    const pieces = previewPieces(diffChars(before, before.replace("改了", "换了")));
    expect(firstLine(pieces).startsWith("…后面这一句")).toBe(true);
  });

  /*
    只露一行的那一格（计划页左栏节点那一行，10-05）：那一行约 13 个字，按两行的口子（改动前留到 20 个字）摆的话，「以夜试入职，」后面
    先是删掉的六个字，加上的那一截落到第二行、被行数限制剪掉。一行的口子：改动前不超过 `PEEK_FOLD_AFTER_ONE_LINE` 个字。
  */
  it("只露一行：改动前超过 4 个字就收，从改动所在那一分句起——删掉的、加上的都在第一行的前十来个字里", () => {
    const parts = diffChars("以夜试入职，不提北衙旧事。", "以夜试入职，先查青绫纸。");
    const pieces = previewPieces(parts, PEEK_FOLD_AFTER_ONE_LINE);
    expect(pieces[0]).toEqual({ kind: "folded", text: "以夜试入职，", chars: 6 });
    const line = firstLine(pieces);
    expect(line).toBe("…不提北衙旧事先查青绫纸。");
    expect(line.indexOf("先查")).toBeLessThan(13);
  });

  it("只露一行：改动前不超过 4 个字就不收", () => {
    const parts = diffChars("入职，不提北衙旧事。", "入职，先查青绫纸。");
    expect(previewPieces(parts, PEEK_FOLD_AFTER_ONE_LINE)).toEqual(parts);
  });

  it("只露一行、改动前一个句读都没有：只留改动前 4 个字（不是两行那一套的 12 个）", () => {
    const before = "沈砚入巡夜司那一夜第一次摸到青绫纸";
    const pieces = previewPieces(diffChars(before, `${before}的边`), PEEK_FOLD_AFTER_ONE_LINE);
    expect(firstLine(pieces)).toBe("…到青绫纸的边");
  });

  it("不传就是两行那一套，一个字都不变（改动就在第一行：不收；没有句读：留 12 个字）", () => {
    const parts = diffChars("以夜试入职，不提北衙旧事。", "以夜试入职，先查青绫纸。");
    expect(previewPieces(parts)).toEqual(parts);
    const before = "沈砚入巡夜司那一夜第一次摸到青绫纸又在纸背上看见一枚墨点没有说破";
    expect(firstLine(previewPieces(diffChars(before, `${before}也没有走`)))).toBe(`…${before.slice(-12)}也没有走`);
  });
});

/*
 * 按段（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加一段的形式。」）、按句（10-07：
 * 「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）。
 *
 * 一篇四段：第一段没动、第二段只换一个词、第三段第二句是作者 09-14 那个反例（第一句没动）、第四段纯追加一大截。按句判是「逐字、
 * 逐字、第三段只有第二句先红后绿、逐字」；整篇判一次是七处改动、一个答案，四段同一个样子；整段判一次第三段是整段对照。
 */
describe("按段：一段一段排，段里改得碎的那一句先红后绿", () => {
  const P1 = "雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。";
  const P2_BEFORE = "伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。";
  const P2_AFTER = "伍长应声退下。廊下只剩雨后的滴水和远处隐约的铜铃声。";
  const P3_HEAD = "巡夜司不查文官私信。";
  const P3_BEFORE = `${P3_HEAD}这是北衙与南衙心照谁都不宣的界限。`;
  const P3_AFTER = `${P3_HEAD}这是两衙之间谁都不提的那条线。`;
  const P4_BEFORE = "他点头。";
  const P4_AFTER = "他点头，转身走进了雨里，再也没有回头看一眼。";
  const BEFORE = [P1, P2_BEFORE, P3_BEFORE, P4_BEFORE].join("\n");
  const AFTER = [P1, P2_AFTER, P3_AFTER, P4_AFTER].join("\n");

  const sideText = (parts: readonly DiffPart[], keep: "removed" | "added") =>
    parts
      .filter((part) => part.kind === "same" || part.kind === keep)
      .map((part) => part.text)
      .join("");

  it("改得碎的只有第三段第二句；只换一个词的逐字，纯追加的逐字，没动的逐字", () => {
    const paragraphs = diffParagraphs(diffText(BEFORE, AFTER));
    expect(paragraphs.map((one) => one.layout)).toEqual(["inline", "inline", "inline", "inline"]);
    expect(paragraphs.map((one) => one.runs.map((run) => run.layout))).toEqual([
      ["inline"],
      ["inline"],
      ["inline", "stacked"],
      ["inline"],
    ]);
    // 一段对一段：每一段的原文、改后就是那一段（段没有串）。
    expect(paragraphs.map((one) => sideText(one.parts, "removed"))).toEqual([P1, P2_BEFORE, P3_BEFORE, P4_BEFORE]);
    expect(paragraphs.map((one) => sideText(one.parts, "added"))).toEqual([P1, P2_AFTER, P3_AFTER, P4_AFTER]);
    // 第三段：第一句没动，照原样；第二句还是作者那个反例的形状：四处改动，夹缝「衙」「谁都不」「的」。
    const [kept, broken] = paragraphs[2].runs;
    expect(kept.parts).toEqual([same(P3_HEAD)]);
    expect(diffShape(broken.parts).gaps).toEqual([1, 3, 1]);
    // 第四段要是不先放过纯追加，判据二会把它翻成对照：加上的字超过一半。
    const appended = diffShape(paragraphs[3].parts);
    expect(appended.removed).toBe(0);
    expect(appended.changed).toBeGreaterThan(appended.total * STACK_CHANGED_RATIO);
  });

  it("整篇判一次、整段判一次都给不出这个答案", () => {
    // 这一条不测产品，说明上面那一条为什么问得到「按句」：整篇一份的形状、第三段整段一份的形状，都不是第三段第二句那一份。
    const whole = diffShape(diffText(BEFORE, AFTER));
    const third = diffParagraphs(diffText(BEFORE, AFTER))[2];
    expect(whole.hunks).toBeGreaterThan(diffShape(third.runs[1].parts).hunks);
    expect(diffLayout(third.parts)).toBe("stacked"); // 按段判那时候：第三段整段对照
  });

  it("排出来：第三段第一句逐字，第二句原句一整块紧跟改后一整块，就地在段里（不是整段那种）；段与段之间一个没动的换行", () => {
    const laid = laidParts(diffParagraphs(diffText(BEFORE, AFTER)));
    const before = laid.findIndex((part) => part.side === "before");
    expect(laid[before]).toEqual({ text: "这是北衙与南衙心照谁都不宣的界限。", kind: "removed", side: "before", block: false });
    expect(laid[before + 1]).toEqual({ text: "这是两衙之间谁都不提的那条线。", kind: "added", side: "after", block: false });
    expect(laid.filter((part) => part.side !== null)).toHaveLength(2);
    // 那一句前面紧挨着的是这一段没动的第一句，后面是段末那个没动的换行。
    expect(laid[before - 1]).toMatchObject({ kind: "same", side: null, block: false });
    expect(laid[before - 1].text.endsWith(`\n${P3_HEAD}`)).toBe(true);
    expect(laid[before + 2].text.startsWith("\n")).toBe(true);
    // 逐字那几段照旧是一串片段：第二段那一处「下去 → 退下」还在，第四段加上的那一截还在。
    expect(laid.some((part) => part.side === null && part.kind === "removed" && part.text === "去")).toBe(true);
    expect(laid.some((part) => part.side === null && part.kind === "added" && part.text.startsWith("，转身"))).toBe(true);
  });

  it("两行的预览：先红后绿那一句只留改后、加上的字照标，删掉的一个字都不在", () => {
    const peek = peekParts(diffParagraphs(diffText(BEFORE, AFTER)));
    expect(sideText(peek, "added")).toBe(AFTER);
    const removedText = peek.filter((part) => part.kind === "removed").map((part) => part.text);
    expect(removedText).toEqual(["去"]); // 只剩第二段那一处逐字的
  });

  it("加上的换行照旧在段里：拆一段不切段、不对照，那一处还是一个加上的换行", () => {
    const parts = diffText(P1, P1.replace("才停。", "才停。\n"));
    expect(parts).toEqual([
      { text: "雨落到第三更才停。", kind: "same" },
      { text: "\n", kind: "added" },
      { text: "沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。", kind: "same" },
    ]);
    expect(diffParagraphs(parts).map((one) => one.layout)).toEqual(["inline"]);
  });
});

/*
 * 按句（作者 2026-10-07：「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）。一句一句用的都是改动卡那一套判据（`diffLayout`），
 * 碎的两对句子：作者 09-14 那个反例，和「夜漏尽街使巡行。」→「夜尽时街使巡城。」（三处改动、夹缝 1 字和 3 字，平均不到 4）。~~「夜漏尽，
 * 街使巡行。」~~：作者 2026-10-14 起按半句切，有那个逗号就成了两截、各自逐字，见 `BROKEN_TOO` 上那一段。
 */
describe("按句：只有改得碎的那一句（挨着的几句并成一块）先红后绿", () => {
  const CALM = "雨落到第三更才停。";
  const ONE_WORD = ["伍长应声下去。", "伍长应声退下。"] as const;
  const BROKEN = ["这是北衙与南衙心照谁都不宣的界限。", "这是两衙之间谁都不提的那条线。"] as const;
  /*
    ~~「夜漏尽，街使巡行。」→「夜尽时，街使巡城。」~~：作者 2026-10-14 起按半句切，逗号两边各只改一两个字、各自逐字，这一对不再碎。这一组问
    的是「碎的句怎么并、怎么排」，换成一句就是一截的写法（去掉那个逗号），照旧碎。
  */
  const BROKEN_TOO = ["夜漏尽街使巡行。", "夜尽时街使巡城。"] as const;
  const TAIL = "他点头，转身走进了雨里。";

  const stackedSides = (before: string, after: string) =>
    laidParts(diffParagraphs(diffText(before, after)))
      .filter((part) => part.side !== null)
      .map((part) => [part.side, part.text, part.block]);

  it("两对碎句各自先判一遍：确实都碎（不碎的那一对逐字）", () => {
    expect(diffLayout(diffChars(...BROKEN))).toBe("stacked");
    expect(diffLayout(diffChars(...BROKEN_TOO))).toBe("stacked");
    expect(diffLayout(diffChars(...ONE_WORD))).toBe("inline");
  });

  it("长段里只有一句改得碎：只有那一句是「红整句 + 绿整句」，别的句逐字", () => {
    const before = [CALM, ONE_WORD[0], BROKEN[0], TAIL].join("");
    const after = [CALM, ONE_WORD[1], BROKEN[1], TAIL].join("");
    expect(stackedSides(before, after)).toEqual([
      ["before", BROKEN[0], false],
      ["after", BROKEN[1], false],
    ]);
    const laid = laidParts(diffParagraphs(diffText(before, after)));
    // 前面那一句只换一个词：逐字的一红一绿，不在那一块里；后面那一句没动。
    expect(laid.filter((part) => part.side === null && part.kind !== "same").map((part) => part.text)).toEqual(["退", "去"]);
    expect(laid[laid.length - 1]).toEqual({ text: TAIL, kind: "same", side: null, block: false });
    expect(laid.map((part) => (part.kind === "added" ? "" : part.text)).join("")).toBe(before);
    expect(laid.map((part) => (part.kind === "removed" ? "" : part.text)).join("")).toBe(after);
  });

  it("两句挨着都碎：合成一块——一段红（两句原文）、一段绿（两句改后），不红绿红绿地交替", () => {
    const before = [CALM, BROKEN_TOO[0], BROKEN[0], TAIL].join("");
    const after = [CALM, BROKEN_TOO[1], BROKEN[1], TAIL].join("");
    expect(stackedSides(before, after)).toEqual([
      ["before", BROKEN_TOO[0] + BROKEN[0], false],
      ["after", BROKEN_TOO[1] + BROKEN[1], false],
    ]);
  });

  it("一句用半角叹号收尾、只那一句碎：只那一句先红后绿，后面那一句不跟着并进去", () => {
    // 半角「!」「?」也算句末（中文里有人打半角）。不算的话那一句和后面那一句连成一句，后面那一句会跟着进那一块红绿。
    const shout = [BROKEN[0].replace("。", "!"), BROKEN[1].replace("。", "!")] as const;
    expect(diffLayout(diffChars(...shout))).toBe("stacked");
    const before = [CALM, shout[0], TAIL].join("");
    const after = [CALM, shout[1], TAIL].join("");
    expect(stackedSides(before, after)).toEqual([
      ["before", shout[0], false],
      ["after", shout[1], false],
    ]);
    expect(laidParts(diffParagraphs(diffText(before, after))).at(-1)).toEqual({ text: TAIL, kind: "same", side: null, block: false });
  });

  it("两句碎、中间隔着一句没动的：各是一块，不并", () => {
    const before = [BROKEN_TOO[0], CALM, BROKEN[0]].join("");
    const after = [BROKEN_TOO[1], CALM, BROKEN[1]].join("");
    expect(stackedSides(before, after)).toEqual([
      ["before", BROKEN_TOO[0], false],
      ["after", BROKEN_TOO[1], false],
      ["before", BROKEN[0], false],
      ["after", BROKEN[1], false],
    ]);
  });

  it("整段每一句都碎（合成的那一块就是整段）：照旧整段原文在上、改后在下", () => {
    const before = BROKEN_TOO[0] + BROKEN[0];
    const after = BROKEN_TOO[1] + BROKEN[1];
    const [paragraph] = diffParagraphs(diffText(`${CALM}\n${before}`, `${CALM}\n${after}`)).slice(1);
    expect(paragraph.layout).toBe("stacked");
    expect(stackedSides(`${CALM}\n${before}`, `${CALM}\n${after}`)).toEqual([
      ["before", before, true],
      ["after", after, true],
    ]);
    // 一句一段的也一样：那一句就是整段。
    expect(stackedSides(BROKEN[0], BROKEN[1])).toEqual([
      ["before", BROKEN[0], true],
      ["after", BROKEN[1], true],
    ]);
  });

  it("纯追加、纯删除的句：逐字（只有一种颜色），不进先红后绿那一块", () => {
    const appended = diffParagraphs(diffText(CALM, CALM + TAIL));
    expect(appended.map((one) => one.runs.map((run) => run.layout))).toEqual([["inline"]]);
    const deleted = diffParagraphs(diffText(CALM + TAIL, CALM));
    expect(deleted.map((one) => one.runs.map((run) => run.layout))).toEqual([["inline"]]);
    // 段里另有一句碎：追加的那一句照旧逐字的绿，那一块只有碎的那一句。
    const before = [CALM, BROKEN[0]].join("");
    const after = [CALM, BROKEN[1], TAIL].join("");
    expect(stackedSides(before, after)).toEqual([
      ["before", BROKEN[0], false],
      ["after", BROKEN[1], false],
    ]);
    expect(laidParts(diffParagraphs(diffText(before, after))).at(-1)).toEqual({ text: TAIL, kind: "added", side: null, block: false });
  });

  it("句子对齐：中间插一句新的、删掉一句旧的不错位——别的句照样对上，新句整句绿、旧句整句红", () => {
    const NEW = "火光从南市那边一路烧过来。";
    const OLD = "廊下只剩雨后的滴水。";
    // 插在两句没动的中间、删掉两句没动中间的那一句：另一处那一句碎的照样只有它自己先红后绿。
    const before = [CALM, OLD, TAIL, BROKEN[0]].join("");
    const after = [CALM, TAIL, NEW, BROKEN[1]].join("");
    expect(stackedSides(before, after)).toEqual([
      ["before", BROKEN[0], false],
      ["after", BROKEN[1], false],
    ]);
    const laid = laidParts(diffParagraphs(diffText(before, after)));
    expect(laid.filter((part) => part.side === null && part.kind !== "same")).toEqual([
      { text: OLD, kind: "removed", side: null, block: false },
      { text: NEW, kind: "added", side: null, block: false },
    ]);
    expect(laid.filter((part) => part.kind === "same").map((part) => part.text)).toEqual([CALM, TAIL]);
  });

  it("句子对齐：新句紧挨着改碎的那一句插进来、旧句紧挨着它删掉，也不并进那一块", () => {
    const NEW = "火光从南市那边一路烧过来。";
    const OLD = "廊下只剩雨后的滴水。";
    // 那一对碎句共有的字（「这是」「衙」「谁都不」「的」「。」）比和新句、旧句的都多：按句配对配得上它们俩。
    expect(stackedSides([CALM, BROKEN[0], TAIL].join(""), [CALM, NEW, BROKEN[1], TAIL].join(""))).toEqual([
      ["before", BROKEN[0], false],
      ["after", BROKEN[1], false],
    ]);
    expect(stackedSides([CALM, OLD, BROKEN[0], TAIL].join(""), [CALM, BROKEN[1], TAIL].join(""))).toEqual([
      ["before", BROKEN[0], false],
      ["after", BROKEN[1], false],
    ]);
    const inserted = laidParts(diffParagraphs(diffText([CALM, BROKEN[0]].join(""), [CALM, BROKEN[1], NEW].join(""))));
    expect(inserted.at(-1)).toEqual({ text: NEW, kind: "added", side: null, block: false });
  });

  it("整句换成一句毫不相干的：照改动卡那条判据（整句换掉 → 对照）先红后绿，挨着那一句碎就并成一块", () => {
    const NEW = "火光从南市那边一路烧过来。";
    const OLD = "廊下只剩雨后的滴水。";
    expect(stackedSides([CALM, OLD, BROKEN[0]].join(""), [CALM, NEW, BROKEN[1]].join(""))).toEqual([
      ["before", OLD + BROKEN[0], false],
      ["after", NEW + BROKEN[1], false],
    ]);
  });

  it("挨着改碎那一句的一句只改了两个字：两句各自判，碎的那一句照样先红后绿（整截连起来比会被冲淡成逐字）", () => {
    const before = [CALM, "他一直没声张。", "他没声张。", TAIL].join("");
    const after = [CALM, "他始终没声张。", "他拍案而起。", TAIL].join("");
    // 整截连起来比：两处改动、夹缝五个字、改掉的不到一半——逐字。
    expect(diffLayout(diffChars("他一直没声张。他没声张。", "他始终没声张。他拍案而起。"))).toBe("inline");
    expect(stackedSides(before, after)).toEqual([
      ["before", "他没声张。", false],
      ["after", "他拍案而起。", false],
    ]);
    const inline = laidParts(diffParagraphs(diffText(before, after))).filter((part) => part.side === null && part.kind !== "same");
    expect(inline.map((part) => part.text)).toEqual(["一直", "始终"]);
  });

  it("整段重写（两句改成一句、共有的字寥寥）：整段先红后绿，不拆成「删一句 + 一对」", () => {
    const before = "巡夜司夜官。三年前曾在北衙抄档，对外从不提起。";
    const after = "闸前的第一条提议。";
    expect(stackedSides(before, after)).toEqual([
      ["before", before, true],
      ["after", after, true],
    ]);
    // 段里另有一句没动：那两句并成一块，就地先红后绿，前面那一句照原样。
    expect(stackedSides(CALM + before, CALM + after)).toEqual([
      ["before", before, false],
      ["after", after, false],
    ]);
  });

  it("一句拆成两句（逗号改句号）：连起来比只是改了一个标点，逐字，不先红后绿", () => {
    const before = `${CALM}沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。`;
    const after = `${CALM}沈砚站在巡夜司廊下。手里那封未拆的信已经被潮气浸透一角。`;
    const [paragraph] = diffParagraphs(diffText(before, after));
    expect(paragraph.runs.map((run) => run.layout)).toEqual(["inline"]);
    expect(paragraph.parts.filter((part) => part.kind !== "same").map((part) => part.text)).toEqual(["，", "。"]);
  });
});

/*
  ~~按句切（`splitSentences`）~~ → 按半句切（`splitClauses`，作者 2026-10-14：「粒度缩小到一句话或半句话。可以用逗号、分号、句号、问号、叹号、
  破折号等进行分割」）。下面前五条是原来那一组，切法不变的照旧；多了「：」那两句改了期望，见各自那一条。
*/
describe("按半句切（splitClauses）", () => {
  it("句末标点连写的算一个：「……」「！？」「。。」", () => {
    expect(splitClauses("他没动……她也没动。真的？！好。。走")).toEqual(["他没动……", "她也没动。", "真的？！", "好。。", "走"]);
  });

  it("半角「!」「?」各算句末，连写的算一个", () => {
    expect(splitClauses("走!他没动?真的?!好!!再说")).toEqual(["走!", "他没动?", "真的?!", "好!!", "再说"]);
    // 半角和全角混着连写也算一个；收尾引号照样归前一句。~~「她问：「真的？!」」一句~~：「：」也切了（作者 2026-10-14）。
    expect(splitClauses("「走!」她问：「真的？!」好")).toEqual(["「走!」", "她问：", "「真的？!」", "好"]);
  });

  it("收尾引号 / 括号归前一句，不是下一句的开头", () => {
    // ~~「他喊：「走！」」一句~~：「：」也切了（作者 2026-10-14）。括号里以句号收的那一句，括号收住就是这一截的末尾。
    expect(splitClauses("他喊：「走！」她没动。（这是第二回。）『好。』")).toEqual([
      "他喊：",
      "「走！」",
      "她没动。",
      "（这是第二回。）",
      "『好。』",
    ]);
    expect(splitClauses("“走。”他说。‘嗯？’【注。】")).toEqual(["“走。”", "他说。", "‘嗯？’", "【注。】"]);
  });

  it("段尾没有句末标点的那一截也算一句；换行自成一截；接回去一字不差", () => {
    expect(splitClauses("雨停了。沈砚站在廊下")).toEqual(["雨停了。", "沈砚站在廊下"]);
    expect(splitClauses("雨停了。\n沈砚站在廊下")).toEqual(["雨停了。", "\n", "沈砚站在廊下"]);
    const text = "他喊：「走！！」她没动……\n好吧𠀀。尾巴";
    expect(splitClauses(text).join("")).toBe(text);
    expect(splitClauses("")).toEqual([]);
  });

  it("按码点切：生僻字不被切坏", () => {
    expect(splitClauses("𠀀𠀁。𠀂")).toEqual(["𠀀𠀁。", "𠀂"]);
  });

  it("「，」「；」「：」后面也切；连着的标点算一个，收尾引号照旧归前一截", () => {
    expect(splitClauses("雨停了，沈砚站在廊下；手里一封信：未拆。")).toEqual(["雨停了，", "沈砚站在廊下；", "手里一封信：", "未拆。"]);
    expect(splitClauses("他说：“走，快走；”她没动")).toEqual(["他说：", "“走，", "快走；”", "她没动"]);
  });

  it("「、」不切：它分的是并列的词，比半句还细", () => {
    expect(splitClauses("签字有时盖印、有时画只狗，没人知道。")).toEqual(["签字有时盖印、有时画只狗，", "没人知道。"]);
  });

  it("破折号：「——」连写算一个，单个「—」也切；跟着别的标点连写的也并进去", () => {
    expect(splitClauses("早就看透了一切——阿青的方案都批了")).toEqual(["早就看透了一切——", "阿青的方案都批了"]);
    expect(splitClauses("他停了一下—又走了")).toEqual(["他停了一下—", "又走了"]);
    expect(splitClauses("看透了——，阿青")).toEqual(["看透了——，", "阿青"]);
  });

  it("括号里面不切：整个括号跟着它所在的那一截；括号里的引号也跟着括号不切；引号在括号外照旧切", () => {
    expect(splitClauses("开会永远走题（“饺子皮先放哪边？”“方案像信，不能报账。”），签字有时盖印。")).toEqual([
      "开会永远走题（“饺子皮先放哪边？”“方案像信，不能报账。”），",
      "签字有时盖印。",
    ]);
    // 每一种括号都算；套着的也是一整个。
    for (const [open, shut] of [["（", "）"], ["(", ")"], ["【", "】"], ["《", "》"], ["〔", "〕"], ["〈", "〉"]]) {
      expect(splitClauses(`甲${open}乙，丙${shut}丁，戊`)).toEqual([`甲${open}乙，丙${shut}丁，`, "戊"]);
    }
    expect(splitClauses("甲（乙《丙，丁》，戊）己，庚")).toEqual(["甲（乙《丙，丁》，戊）己，", "庚"]);
    // 引号不是括号：对白里面照旧切。
    expect(splitClauses("他说：“走，快走。”")).toEqual(["他说：", "“走，", "快走。”"]);
  });

  it("括号没配上（只有开、没有收）：当它不是括号，后面照旧切，不让后面整段都切不开", () => {
    expect(splitClauses("四十出头（名字未定，外勤组组长，男。开会永远走题，签字。")).toEqual([
      "四十出头（名字未定，",
      "外勤组组长，",
      "男。",
      "开会永远走题，",
      "签字。",
    ]);
    // 没人要的收括号也当普通字；中间夹着没收的开括号不挡外面那一对（「【」没配上，「（……）」照旧一整个）。
    expect(splitClauses("甲）乙，丙")).toEqual(["甲）乙，", "丙"]);
    expect(splitClauses("甲（乙【丙，丁）戊，己")).toEqual(["甲（乙【丙，丁）戊，", "己"]);
    // 不跨段：这一段没收的括号不会到下一段才收。
    expect(splitClauses("甲（乙，\n丙）丁，戊")).toEqual(["甲（乙，", "\n", "丙）丁，", "戊"]);
  });
});

/**
 * 作者 2026-10-14 那张卷纲截图的样子（CONTROL 拿结构相同的自造文字在 main 上复现过，不是作者书里的字）：AI 把后面三句并成一句、中间改成分号，
 * 括号里那一段对白删掉。~~按句切~~时两边按句对不上，整截判成碎、先红后绿；括号里的「？」「。」也被当成句末切开了。
 */
describe("按半句：括号里面不切、整个括号一截删（作者 2026-10-14）", () => {
  const BEFORE =
    "【组长】：外勤组组长，男，四十出头（名字未定）。开会永远走题（“你知道饺子皮先放哪一边吗？”“方案写得像信，信是不能报账的哦。”），签字有时盖印、有时画只狗。没人知道他是真迷糊、在装傻，还是早就看透了一切——阿青的假方案每一份都批了，但退回来的每一份都夹一张便条，看着像随手乱写，回头想想又像在提醒他。本卷不揭底。另：会议室的钥匙只有他有。";
  const AFTER =
    "【组长】：外勤组组长，男，四十出头（名字未定）。开会永远走题，签字有时盖印、有时画只狗；退回的每一份方案都夹一张便条，回头想想像在提醒阿青。会议室的钥匙只有他有。";
  const BRACKET = "（“你知道饺子皮先放哪一边吗？”“方案写得像信，信是不能报账的哦。”）";
  /** 排出来的每一块：`[种类, 哪一边（逐字的是 null）, 字]`。 */
  const laid = () =>
    laidParts(diffParagraphs(diffText(BEFORE, AFTER))).map((part) => [part.kind, part.side, part.text] as const);

  it("排出来逐块是这样：括号一整截只红；「。」→「；」就地改；三截只红；「回头想想~~又~~像在提醒~~他~~阿青。」就地改", () => {
    expect(laid()).toEqual([
      ["same", null, "【组长】：外勤组组长，男，四十出头（名字未定）。开会永远走题"],
      ["removed", null, BRACKET],
      ["same", null, "，签字有时盖印、有时画只狗"],
      ["removed", null, "。"],
      ["added", null, "；"],
      ["removed", null, "没人知道他是真迷糊、在装傻，还是早就看透了一切——阿青的假方案每一份都批了，"],
      /*
        这一对照现在的阈值还是先红后绿：「但退回来的每一份都夹一张便条，」→「退回的每一份方案都夹一张便条，」3 处改动、夹缝平均 3 字（不到
        `STACK_MAX_AVG_GAP` 的 4）。这是阈值的事，不是切分的事（单子：不为它动阈值）。
      */
      ["removed", "before", "但退回来的每一份都夹一张便条，"],
      ["added", "after", "退回的每一份方案都夹一张便条，"],
      ["removed", null, "看着像随手乱写，"],
      ["same", null, "回头想想"],
      ["removed", null, "又"],
      ["same", null, "像在提醒"],
      ["removed", null, "他"],
      ["added", null, "阿青"],
      ["same", null, "。"],
      ["removed", null, "本卷不揭底。另："],
      ["same", null, "会议室的钥匙只有他有。"],
    ]);
  });

  it("括号那一截：一整块删除，中间不夹一个没动的逗号；也不在先红后绿那一对块里", () => {
    const parts = laid();
    const at = parts.findIndex(([, , text]) => text.includes("饺子皮"));
    // 变异点：括号里面照切 / 比字不先按括号对，这里成了「~~（“…像信~~，~~信是…），~~」：括号被拆成两块、中间夹一个 same 的「，」。
    expect(parts[at]).toEqual(["removed", null, BRACKET]);
    expect(parts.filter(([, , text]) => text.includes("饺子皮") || text.includes("报账"))).toHaveLength(1);
  });

  it("两边照旧一字不差：没动的 + 删掉的 = 原文，没动的 + 加上的 = 改后", () => {
    const parts = laid();
    expect(parts.filter(([kind]) => kind !== "added").map(([, , text]) => text).join("")).toBe(BEFORE);
    expect(parts.filter(([kind]) => kind !== "removed").map(([, , text]) => text).join("")).toBe(AFTER);
  });

  it("一段里只删了这个括号（一句都不碎、整段逐字，画的是段那一层的片段）：也是一整截删除", () => {
    const before = "开会永远走题（“方案写得像信，信是不能报账的哦。”），签字有时盖印、有时画只狗。";
    const after = "开会永远走题，签字有时盖印、有时画只狗。";
    expect(laidParts(diffParagraphs(diffText(before, after))).map((part) => [part.kind, part.text])).toEqual([
      ["same", "开会永远走题"],
      ["removed", "（“方案写得像信，信是不能报账的哦。”）"],
      ["same", "，签字有时盖印、有时画只狗。"],
    ]);
  });

  it("括号里面改了字：照旧逐字只标改的那几个字（先按括号对上不对的那一块，里面再逐字比）", () => {
    expect(diffText("四十出头（名字未定），男。", "四十出头（名字已定），男。")).toEqual([
      same("四十出头（名字"),
      removed("未"),
      added("已"),
      same("定），男。"),
    ]);
  });
});

describe("先按段对齐、再逐字（diffText）", () => {
  it("一章过 4000 字改一个字：只标那一个字，不再整章红删、整章绿增", () => {
    // 作者那本书一章中位数将近六千字：整章一份 diffChars 过 4000² 就整章放弃。
    const paragraph = (at: number) => `第${at}段。${run(60, 0x4e00 + at * 64)}`;
    const lines = Array.from({ length: 80 }, (_, at) => paragraph(at));
    const before = lines.join("\n");
    const after = [...lines.slice(0, 40), lines[40].replace("第40段", "第四十段"), ...lines.slice(41)].join("\n");
    expect(before.length * after.length).toBeGreaterThan(4000 * 4000);
    expect(diffChars(before, after)).toEqual([removed(before), added(after)]); // 从前的样子
    const parts = diffText(before, after);
    expect(parts.filter((part) => part.kind === "removed").map((part) => part.text)).toEqual(["40"]);
    expect(parts.filter((part) => part.kind === "added").map((part) => part.text)).toEqual(["四十"]);
    expect(sideTextOf(parts, "removed")).toBe(before);
    expect(sideTextOf(parts, "added")).toBe(after);
  });

  it("一段话（没有换行）：和 diffChars 一模一样", () => {
    expect(diffText("北衙与南衙心照谁都不宣的界限", "两衙之间谁都不提的那条线")).toEqual(
      diffChars("北衙与南衙心照谁都不宣的界限", "两衙之间谁都不提的那条线"),
    );
  });

  it("中间插一整段：那一段整段绿、自成一段，前后的段没动", () => {
    const before = "甲段原文。\n乙段原文。\n丙段。";
    const after = "甲段原文。\n火光从南市那边一路烧过来，照得廊下雪亮。\n乙段原文。\n丙段。";
    const parts = diffText(before, after);
    expect(parts).toEqual([
      same("甲段原文。\n"),
      added("火光从南市那边一路烧过来，照得廊下雪亮。\n"),
      same("乙段原文。\n丙段。"),
    ]);
    // 插的那一段自成一段（它和后面那一段没有对应关系，并在一起判会连累后面那一段）。
    const paragraphs = diffParagraphs(parts);
    expect(paragraphs.map((one) => sideTextOf(one.parts, "added"))).toEqual([
      "甲段原文。",
      "火光从南市那边一路烧过来，照得廊下雪亮。\n",
      "乙段原文。",
      "丙段。",
    ]);
    expect(paragraphs.map((one) => one.layout)).toEqual(["inline", "inline", "inline", "inline"]);
    expect(laidParts(paragraphs).map((part) => part.text).join("")).toBe(after);
  });

  it("删掉一整段：那一段整段红、自成一段", () => {
    const before = "甲段原文。\n这一段整段不要了，连同句号。\n乙段原文。";
    const after = "甲段原文。\n乙段原文。";
    const paragraphs = diffParagraphs(diffText(before, after));
    expect(paragraphs.map((one) => one.parts)).toEqual([
      [same("甲段原文。")],
      [removed("这一段整段不要了，连同句号。\n")],
      [same("乙段原文。")],
    ]);
    expect(paragraphs.map((one) => one.breakAfter)).toEqual([true, false, false]);
  });

  it("拆一段、并两段：一个加上 / 删掉的换行，别的字一个没动", () => {
    const one = "雨落到第三更才停。沈砚站在巡夜司廊下。";
    const two = "雨落到第三更才停。\n沈砚站在巡夜司廊下。";
    expect(diffText(`甲。\n${one}\n乙。`, `甲。\n${two}\n乙。`)).toEqual([
      same("甲。\n雨落到第三更才停。"),
      added("\n"),
      same("沈砚站在巡夜司廊下。\n乙。"),
    ]);
    expect(diffText(`甲。\n${two}\n乙。`, `甲。\n${one}\n乙。`)).toEqual([
      same("甲。\n雨落到第三更才停。"),
      removed("\n"),
      same("沈砚站在巡夜司廊下。\n乙。"),
    ]);
  });

  it("两头一样：一段 same；都空：一段都没有", () => {
    expect(diffText("甲\n乙", "甲\n乙")).toEqual([same("甲\n乙")]);
    expect(diffText("", "")).toEqual([]);
    expect(diffText("", "甲\n乙")).toEqual([added("甲\n乙")]);
    expect(diffText("甲\n乙", "")).toEqual([removed("甲\n乙")]);
  });
});

function sideTextOf(parts: readonly DiffPart[], keep: "removed" | "added"): string {
  return parts
    .filter((part) => part.kind === "same" || part.kind === keep)
    .map((part) => part.text)
    .join("");
}
