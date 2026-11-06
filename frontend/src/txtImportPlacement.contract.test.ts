import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 test_txt_import_placement_contract.py 读的是同一个文件。
import contractRaw from "../../contracts/txt-import-placement.json?raw";
import { previewManuscript, type ManuscriptPreview } from "./api/writes";
import { skippedVolumesSentence } from "./txtImport";

/**
 * TXT / Word 导入预览里「这一次不建的卷」（EXP-BATCH3 单 8 · T2 前端那一半）：**拿合同里写的名字、句子去打真代码**——真的发预览那一条
 * （方法、路径照合同），真的过回包校验（`skippedVolumes` 每一条的几格照合同，少哪一格都当整份读不懂），真的拼屏幕上那一句。
 *
 * 成对：只动合同（改一格名字 / 一句里一个字）只红在这里；只动代码（`writes.ts` 认的那几格、`txtImport.ts` 那两句）这里和
 * `txtImport.test.tsx`「判据七」一起红。
 */

type Contract = {
  preview: { method: string; path: string; response: string[]; skippedVolume: string[] };
  sentence: { allLoose: string; mixed: string };
};

const contract = JSON.parse(contractRaw) as Contract;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 发一次预览，回 `body`；交回发出去的那一条和读出来的结果。 */
async function previewWith(body: unknown) {
  const sent: { method: string; url: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      sent.push({ method: (init?.method ?? "GET").toUpperCase(), url: String(input) });
      return json(200, body);
    }),
  );
  const result = await previewManuscript({ text: "第一卷 新卷\n第三章 新三\n新正文三。", filename: "新稿.txt", overrides: {} });
  return { sent, result };
}

/** 合同 `preview.skippedVolume` 那几格，按名字填一个像样的值；合同改了名字，这里填出来的就是代码不认的那一格。 */
const SAMPLE: Record<string, unknown> = { line: 1, title: "第一卷 新卷" };
const entryOf = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, SAMPLE[key] ?? "合同里新起的一格"]));

const chapter = (title: string) => ({ title, firstLine: "新正文。", wordCount: 4, line: 2, volumeIndex: null });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("导入预览里这一次不建的卷（contracts/txt-import-placement.json）", () => {
  it("预览那一条的方法、路径照合同，回包认得合同列的每一格（skippedVolumes 在里面）", async () => {
    expect(contract.preview.response).toContain("skippedVolumes");
    const body = Object.fromEntries(
      contract.preview.response.map((key) => [key, key === "textHash" ? "h" : key === "skippedVolumes" ? [entryOf(contract.preview.skippedVolume)] : []]),
    );
    const { sent, result } = await previewWith(body);
    expect(sent).toEqual([{ method: contract.preview.method.toUpperCase(), url: `/api${contract.preview.path}` }]);
    expect(result.ok, result.ok ? "" : result.failure.detail).toBe(true);
    if (result.ok) expect(result.value.skippedVolumes).toEqual([entryOf(contract.preview.skippedVolume)]);
  });

  it("skippedVolumes 的一条少了合同里的哪一格，都当整份读不懂（不悄悄少说几卷）", async () => {
    for (const missing of contract.preview.skippedVolume) {
      const entry = entryOf(contract.preview.skippedVolume.filter((key) => key !== missing));
      const { result } = await previewWith({ volumes: [], chapters: [], rejected: [], skippedVolumes: [entry] });
      expect([missing, result.ok]).toEqual([missing, false]);
    }
  });

  it("屏幕上那一句照合同 sentence：书里一卷都没有用 allLoose，有卷用 mixed；{volumes} 是跳过了几卷，{chapters} 是这一次几章（屏幕上句末补一个句号）", () => {
    const preview: ManuscriptPreview = {
      volumes: [],
      chapters: [chapter("新三"), chapter("新四"), chapter("新五")],
      rejected: [],
      skippedVolumes: [
        { line: 1, title: "第一卷 新卷" },
        { line: 9, title: "第二卷 又一卷" },
      ],
    };
    const filled = (template: string) => `${template.replace("{volumes}", "2").replace("{chapters}", "3")}。`;
    expect(skippedVolumesSentence(preview, false)).toBe(filled(contract.sentence.allLoose));
    expect(skippedVolumesSentence(preview, true)).toBe(filled(contract.sentence.mixed));
  });
});
