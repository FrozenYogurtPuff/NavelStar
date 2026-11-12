import { describe, expect, it } from "vitest";
import type { Fetched, PackageArtifact, PackageImported, WriteFailure } from "../api/writes";
import { HISTORY_TITLE, versionTitle } from "../history/versions";
import {
  canImport,
  EXPORT_ACTION,
  exportOutcomeMessage,
  IMPORT_ACTION,
  IMPORT_OVERWRITE_WARNING,
  IMPORT_SAFETY_NET,
  importChoiceLabel,
  importConfirmPrompt,
  importOutcomeMessage,
  TRANSFER_TITLE,
} from "./transfer";

/**
 * 判断层的测试。每一条都要能红——写完把被守的行为逐条改坏跑过一遍。
 */

const failed = <T,>(failure: WriteFailure): Fetched<T> => ({ ok: false, failure });

const exported = (filename: string): Fetched<PackageArtifact> => ({
  ok: true,
  value: { blob: new Blob(["zip"]), filename },
});

const imported: Fetched<PackageImported> = { ok: true, value: { imported: true, modelSettings: null } };

/** 旧包那条自动存档点在历史版本列表里显示成的那个名字——现在它不在列表里了。 */
const beforeImportRow = versionTitle({
  id: "v1",
  createdAt: "2026-09-05T02:00:00Z",
  label: "",
  packageTitle: "巡夜录",
  source: "before-import",
});

describe("导入之前那句「旧的那部去哪儿了」", () => {
  /**
   * **这一条是这个文件里最要紧的一条。**
   *
   * 它守的是一句**曾经骗过人的话**。旧版这里写的是「导入之前会自动存一个可以回去的
   * 点：历史版本里那条『导入前』」——作者读完真的会去列表里找那一行，而按作者这次的
   * 裁决，那一行跟着旧包整个进了备份目录，列表里一条都不剩。
   *
   * 所以这一条同时问正反两面：新句子说没说清备份在文件夹里的哪儿（正），以及旧那句
   * 有没有被谁悄悄挪回来（反）。**反的那半是这一条真正的价值**：正的那半只要有人重
   * 写句子就会跟着改，反的那半是唯一一道拦着旧承诺回来的闸。
   *
   * 反面认的是「「导入前」」那个带角括号的名字，而且从 `versionTitle` 问来、不写死：
   * 理由和旧版一样——两边各写各的，改了一处，屏幕上就出现一句指着不存在的东西的话，
   * 而两边单独看都是对的。
   */
  it("说的是备份留在文件夹里，不是历史版本里那条「导入前」", () => {
    expect(IMPORT_SAFETY_NET).toContain("备份");
    expect(IMPORT_SAFETY_NET).toContain("同一个文件夹");
    // 「_backup」这几个字是作者去文件夹里认那个目录的唯一凭据，得写出来给他看。
    // 这里**故意写死**，不去问 `transfer.ts` 那个常量要：这一行钉的是它和后端
    // `_backup_path` 对不对得上，而后端那个名字前端 import 不到。
    expect(IMPORT_SAFETY_NET).toContain("_backup");

    expect(IMPORT_SAFETY_NET).not.toContain(`「${beforeImportRow}」`);
    expect(IMPORT_SAFETY_NET).not.toContain("可以回去的点");
  });

  it("说清导入之后历史版本列表里就全是新包的了", () => {
    expect(IMPORT_SAFETY_NET).toContain(HISTORY_TITLE);
    expect(IMPORT_SAFETY_NET).toContain("导入之后");
    expect(IMPORT_SAFETY_NET).toContain("新包");
  });

  it("说的是导入之前就留下备份，不是导入之后", () => {
    expect(IMPORT_SAFETY_NET).toContain("导入之前");
  });

  /**
   * 四件事里的**最后一件**：留不留、留在哪儿、留完之后应用里还剩什么，前面三条都
   * 钉了；这一条钉「**怎么拿回来**」。少了它，前三条全绿的句子仍然可以是「你的作品
   * 在那个目录里，祝你好运」——作者知道东西在哪，不知道该拿它怎么办。
   *
   * 认的是这层意思，不是某一种措辞：同一句话里既说了「名字」又说了「改回」。「把名字
   * 改回原来的」「把它的名字改回去」「名字改回原名」都算过，重写句子不会误伤；`[^。]`
   * 挡住跨句凑数——上一句里的「名字是原名后面多一截」不能替这一句作数。
   */
  it("说清怎么把旧的那部拿回来：把那个目录的名字改回去", () => {
    expect(IMPORT_SAFETY_NET).toMatch(/名字[^。]*改回/);
  });
});

describe("覆盖警告", () => {
  it("说明白了会覆盖现在这部作品，历史版本也一起换", () => {
    expect(IMPORT_OVERWRITE_WARNING).toContain("覆盖");
    expect(IMPORT_OVERWRITE_WARNING).toContain("现在这部作品");
    // 作者这次裁决的核心就在这半句：换掉的不只是正文和卡片，还有他自己攒的还原点。
    expect(IMPORT_OVERWRITE_WARNING).toContain(HISTORY_TITLE);
  });
});

describe("importConfirmPrompt", () => {
  it("同时点名要导入的文件和要被覆盖的作品", () => {
    const prompt = importConfirmPrompt("巡夜录.zip", "青绫记");
    expect(prompt).toContain("巡夜录.zip");
    expect(prompt).toContain("青绫记");
    expect(prompt).toContain("覆盖");
  });

  it("作品还没起名的时候不塞一对空书名号", () => {
    const prompt = importConfirmPrompt("巡夜录.zip", "   ");
    expect(prompt).not.toContain("《》");
    expect(prompt).toContain("巡夜录.zip");
  });
});

describe("canImport", () => {
  const file = new File(["zip"], "巡夜录.zip");

  it("没选文件不能导入", () => {
    expect(canImport(null, false)).toBe(false);
  });

  it("正在跑的时候不能再按一次", () => {
    expect(canImport(file, true)).toBe(false);
  });

  it("选了文件、又没在跑，才能导入", () => {
    expect(canImport(file, false)).toBe(true);
  });
});

describe("importChoiceLabel", () => {
  it("没选文件也要说话——否则那颗灰着的按钮没有理由", () => {
    expect(importChoiceLabel(null)).toContain("还没有选");
  });

  it("选了就把文件名说出来", () => {
    expect(importChoiceLabel(new File(["zip"], "巡夜录.zip"))).toContain("巡夜录.zip");
  });
});

describe("exportOutcomeMessage", () => {
  it("成功时说出存下来的文件名", () => {
    expect(exportOutcomeMessage(exported("巡夜录.zip"))).toContain("巡夜录.zip");
  });

  it("失败时说作品没有变——导出确实一个字都不会动", () => {
    const message = exportOutcomeMessage(
      failed<PackageArtifact>({ kind: "invalid_package", detail: "导出产物打包失败" }),
    );
    expect(message).toContain("导出失败");
    expect(message).toContain("作品未改动");
  });
});

describe("importOutcomeMessage", () => {
  /**
   * 这一句是作者**已经按下去之后**才看到的，说错了他没有第二次机会——旧那句「可以
   * 再撤销回去」是在他动完手之后骗他：那条路从这一刻起就不在应用里了。
   */
  it("成功时告诉作者旧的那部去哪儿找", () => {
    const message = importOutcomeMessage(imported);
    expect(message).toContain("备份");
    expect(message).toContain("同一个文件夹");
    expect(message).toContain("_backup");

    expect(message).not.toContain("可以再撤销回去");
    expect(message).not.toContain(`「${beforeImportRow}」`);
  });

  /**
   * 和确认框那句同一件事，但这一句更要命：确认框那句作者还能反悔，这一句是他**已经
   * 按下去之后**才看到的。只告诉他旧的那部在哪个目录、不告诉他把名字改回去就能用，
   * 等于把人领到门口就走。
   */
  it("成功那句也说清怎么把它拿回来", () => {
    expect(importOutcomeMessage(imported)).toMatch(/名字[^。]*改回/);
  });

  /**
   * **判据 4。** 后端那几句中文说的是「这个包哪里不对」，而作者手上就是那个文件。
   * 吞成一句「导入失败」，等于把唯一一条他能照着做点什么的信息扔掉。
   */
  it("422 的 detail 原样出现在句子里", () => {
    const message = importOutcomeMessage(
      failed<PackageImported>({
        kind: "invalid_package",
        detail: "导入产物缺少 work.sqlite3",
      }),
    );
    expect(message).toContain("导入产物缺少 work.sqlite3");
  });

  it("连不上服务时说的是本机服务，不是转述一句 fetch 的英文", () => {
    const message = importOutcomeMessage(
      failed<PackageImported>({ kind: "unreachable", detail: "Failed to fetch" }),
    );
    expect(message).toContain("无法连接本机服务");
    expect(message).not.toContain("Failed to fetch");
  });

  it("没名字的 HTTP 错误带上状态码", () => {
    const message = importOutcomeMessage(
      failed<PackageImported>({ kind: "http_500", detail: "Internal Server Error" }),
    );
    expect(message).toContain("500");
    // 单 copy-pass A 段补 2：英文 detail 不上屏（~~原样带上「Internal Server Error」~~），说带码的通用一句。
    expect(message).toBe("导入失败：请求失败（500），请重试。");
  });

  /**
   * 失败那句**不许**出现「作品一个字都没动」：后端把旧包整个目录改名挪走、再把新包
   * 铺到原路径上，中途出错才回头把备份改名改回去——**而改回去这一步自己也是一次改
   * 名，它自己也可能失败**，这一层分不出是哪一种失败。机制换了，规矩没换。
   */
  it("失败时不承诺作品没被动过", () => {
    const message = importOutcomeMessage(
      failed<PackageImported>({ kind: "invalid_package", detail: "导入产物覆盖失败" }),
    );
    expect(message).not.toContain("没动");
    expect(message).not.toContain("没有变");
  });
});

describe("措辞", () => {
  it("两颗按钮分得开：一颗导出，一颗覆盖", () => {
    expect(EXPORT_ACTION).not.toBe(IMPORT_ACTION);
    expect(IMPORT_ACTION).toContain("覆盖");
  });

  it("面板名字和入口共用同一份", () => {
    expect(TRANSFER_TITLE).toContain("导入");
    expect(TRANSFER_TITLE).toContain("导出");
  });
});
