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

const imported: Fetched<PackageImported> = { ok: true, value: { imported: true } };

describe("导入前那句安全网", () => {
  /**
   * **这一条是这个文件里最要紧的一条。**
   *
   * 作者读到「历史版本里那条『导入前』」之后，真的会去列表里找那一行。那一行的字
   * 是 `versions.ts` 出的，这句话的字是 `transfer.ts` 出的——如果两边各写各的，改
   * 掉其中一处，界面上就出现了一句指着不存在的东西的话，而且**两边单独看都是对的**。
   * 所以这里不写死「导入前」三个字，而是问 `versionTitle` 要。
   */
  it("认的那个名字，就是历史版本列表里真的会显示的那一个", () => {
    const shownInTheList = versionTitle({
      id: "v1",
      createdAt: "2026-09-05T02:00:00Z",
      label: "",
      packageTitle: "巡夜录",
      source: "before-import",
    });

    expect(IMPORT_SAFETY_NET).toContain(shownInTheList);
    // 而且要说清楚去哪儿找它。
    expect(IMPORT_SAFETY_NET).toContain(HISTORY_TITLE);
  });

  it("说的是导入之前就会存下来，不是导入之后", () => {
    expect(IMPORT_SAFETY_NET).toContain("导入之前");
  });
});

describe("覆盖警告", () => {
  it("说明白了会覆盖现在这部作品", () => {
    expect(IMPORT_OVERWRITE_WARNING).toContain("覆盖");
    expect(IMPORT_OVERWRITE_WARNING).toContain("现在这部作品");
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
    expect(message).toContain("没能导出");
    expect(message).toContain("作品没有变");
  });
});

describe("importOutcomeMessage", () => {
  it("成功时告诉作者去哪儿撤销", () => {
    const message = importOutcomeMessage(imported);
    expect(message).toContain(HISTORY_TITLE);
    expect(message).toContain("可以再撤销回去");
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
    expect(message).toContain("连不上本机服务");
    expect(message).not.toContain("Failed to fetch");
  });

  it("没名字的 HTTP 错误带上状态码", () => {
    const message = importOutcomeMessage(
      failed<PackageImported>({ kind: "http_500", detail: "Internal Server Error" }),
    );
    expect(message).toContain("500");
    expect(message).toContain("Internal Server Error");
  });

  /**
   * 失败那句**不许**出现「作品一个字都没动」：`_replace_portable_files` 换到一半
   * 出错时只是尽力把旧字节写回去，尽力不是保证，而这一层分不出是哪一种失败。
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
