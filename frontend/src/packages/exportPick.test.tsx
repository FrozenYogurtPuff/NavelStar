import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rememberPackageGeneration } from "../api/client";
import { PackagePanel } from "./PackagePanel";
import {
  CHOOSE_LABEL,
  EXPORT_ACTION,
  EXPORT_PICK_CONFIRM,
  formatBytes,
  IMPORT_ACTION,
  MODEL_SETTINGS_ADD,
  MODEL_SETTINGS_SKIP,
  MODEL_SETTINGS_SKIPPED,
  TRANSFER_TITLE,
} from "./transfer";

vi.mock("./download", () => ({ saveBlob: vi.fn() }));

/**
 * 导出作品包勾选带哪几样、导入时问要不要加包里的模型设置（EXP-BATCH15 单 34，作者 11-10 批；合同 `contracts/export-pick.json`）。
 *
 * 只问面板这一层：框里每一勾长什么样、发出去的是哪几格、导入那一问什么时候出来、答完交给上一层的是哪一句。zip 里真的有没有那一样、
 * 档案真的加没加（不覆盖已有的），问的是真后端，在 e2e `export-pick.spec.ts`。测试里的密钥一律是假的（这里根本不经手密钥：后端只回个数）。
 */

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PARTS = {
  parts: [
    { key: "core", bytes: 2_000_000, required: true, defaultIncluded: true },
    { key: "collab", bytes: 340_000, required: false, defaultIncluded: true },
    { key: "deletedCollab", bytes: 12_000, required: false, defaultIncluded: false },
    { key: "history", bytes: 6_400_000, required: false, defaultIncluded: true },
    { key: "index", bytes: 900_000, required: false, defaultIncluded: true },
    { key: "modelSettings", bytes: 2_000, required: false, defaultIncluded: false },
  ],
  modelSettings: { profiles: 2, withKey: 2 },
};

type Answers = {
  parts?: () => Response;
  imported?: () => Response;
  added?: () => Response;
};

function stubBackend(answers: Answers = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const call: Call = {
        method: (init?.method ?? "GET").toUpperCase(),
        url,
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      };
      calls.push(call);
      const path = url.split("?")[0];
      if (call.method === "GET" && path.endsWith("/packages")) return json(200, { packages: ["巡夜录.navelstar"] });
      if (call.method === "GET" && path.endsWith("/packages/export/parts")) return (answers.parts ?? (() => json(200, PARTS)))();
      if (call.method === "GET" && path.endsWith("/packages/export")) {
        // body 用字符串：jsdom 的 `Blob` Node 的 `Response` 不认（构造时抛，fetch 就成了「连不上」）。
        return new Response("PK", { status: 200, headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="xunyelu.zip"' } });
      }
      if (call.method === "POST" && path.endsWith("/packages/import/model-settings")) {
        return (answers.added ?? (() => json(200, { added: 2, renamed: 1, choices: ["agent"] })))();
      }
      if (call.method === "POST" && path.endsWith("/packages/import")) {
        return (answers.imported ?? (() => json(200, { imported: true, modelSettings: { profiles: 2, withKey: 1, token: "tok-fake-1" } })))();
      }
      if (call.method === "GET" && path.endsWith("/settings/model")) return json(200, {});
      throw new Error(`没有预料到的请求 ${call.method} ${url}`);
    }),
  );
  return calls;
}

type Props = ComponentProps<typeof PackagePanel>;

function openPanel() {
  const onImported = vi.fn();
  const onClose = vi.fn();
  const props: Props = {
    workTitle: "巡夜录",
    currentPackage: "巡夜录.navelstar",
    saveStatus: "idle",
    flushAllWrites: () => {},
    settleWrites: () => null,
    retryWrite: null,
    onClose,
    onImported,
    onSwitched: () => {},
  };
  render(<PackagePanel {...props} />);
  return { onImported, onClose, panel: screen.getByRole("dialog", { name: TRANSFER_TITLE }) };
}

beforeEach(() => {
  rememberPackageGeneration(null);
});

async function openExport(panel: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(panel).getByRole("button", { name: EXPORT_ACTION }));
  return within(panel).findByRole("dialog", { name: EXPORT_ACTION });
}

const box = (dialog: HTMLElement, name: string) => within(dialog).getByRole("checkbox", { name }) as HTMLInputElement;
const row = (dialog: HTMLElement, key: string) => dialog.querySelector<HTMLElement>(`[data-export-part="${key}"]`)!;
const exportCalls = (calls: Call[]) => calls.filter((one) => one.url.split("?")[0].endsWith("/packages/export"));

describe("大小怎么写", () => {
  it("KB / MB / GB；不到 1 KB（含 0：协作对话按页量出来的差）写「不到 1 KB」", () => {
    expect(formatBytes(0)).toBe("不到 1 KB");
    expect(formatBytes(1023)).toBe("不到 1 KB");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(340_000)).toBe("332 KB");
    expect(formatBytes(6_400_000)).toBe("6.1 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3 GB");
  });
});

describe("导出：勾选带哪几样", () => {
  it("每一样一行、旁边写多大；缺省照后端；正文和设定勾着灰着；模型设置写几个档案、含 API 密钥；没有「不带密钥」那一类话", async () => {
    stubBackend();
    const { panel } = openPanel();
    const dialog = await openExport(panel);
    await waitFor(() => expect(row(dialog, "history").querySelector("[data-export-size]")).toHaveTextContent("6.1 MB"));
    expect([...dialog.querySelectorAll<HTMLElement>("[data-export-part]")].map((one) => one.dataset.exportPart)).toEqual([
      "core",
      "collab",
      "deletedCollab",
      "history",
      "index",
      "modelSettings",
    ]);
    expect(box(dialog, "正文和设定")).toBeChecked();
    expect(box(dialog, "正文和设定")).toBeDisabled();
    expect(box(dialog, "包含协作对话")).toBeChecked();
    expect(box(dialog, "包含已删除的协作对话")).not.toBeChecked();
    expect(box(dialog, "包含历史版本")).toBeChecked();
    expect(box(dialog, "包含索引")).toBeChecked();
    expect(box(dialog, "包含模型设置")).not.toBeChecked();
    expect(row(dialog, "collab").querySelector("[data-export-size]")).toHaveTextContent("332 KB");
    expect(row(dialog, "index")).toHaveTextContent("不带的话，对方打开以后要重新索引，花对方的额度");
    expect(row(dialog, "modelSettings")).toHaveTextContent("这台电脑上的 2 个档案，含 API 密钥");
    expect(dialog.textContent ?? "").not.toMatch(/不带.{0,6}密钥|永远/);
  });

  it("去掉的那一勾发 false、勾上的发 true，每一格都发；去掉协作对话，已删除那一勾跟着灰、发 false", async () => {
    const calls = stubBackend();
    const { panel } = openPanel();
    const dialog = await openExport(panel);
    await waitFor(() => expect(row(dialog, "history").querySelector("[data-export-size]")).not.toBeNull());
    fireEvent.click(box(dialog, "包含已删除的协作对话"));
    fireEvent.click(box(dialog, "包含历史版本"));
    fireEvent.click(box(dialog, "包含模型设置"));
    expect(box(dialog, "包含已删除的协作对话")).toBeChecked();
    fireEvent.click(box(dialog, "包含协作对话"));
    expect(box(dialog, "包含已删除的协作对话")).not.toBeChecked();
    expect(box(dialog, "包含已删除的协作对话")).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: EXPORT_PICK_CONFIRM }));
    await waitFor(() => expect(exportCalls(calls)).toHaveLength(1));
    const sent = new URL(exportCalls(calls)[0].url, "http://test.local").searchParams;
    expect(Object.fromEntries(sent)).toEqual({ collab: "false", deletedCollab: "false", history: "false", index: "true", modelSettings: "true" });
    await waitFor(() => expect(within(panel).queryByRole("dialog", { name: EXPORT_ACTION })).toBeNull());
    expect(within(panel).getByRole("status")).toHaveTextContent("xunyelu.zip");
  });

  it("不动任何一勾直接导出：发的就是后端那份缺省（每一格都发）", async () => {
    const calls = stubBackend();
    const { panel } = openPanel();
    const dialog = await openExport(panel);
    await waitFor(() => expect(row(dialog, "history").querySelector("[data-export-size]")).not.toBeNull());
    fireEvent.click(within(dialog).getByRole("button", { name: EXPORT_PICK_CONFIRM }));
    await waitFor(() => expect(exportCalls(calls)).toHaveLength(1));
    expect(Object.fromEntries(new URL(exportCalls(calls)[0].url, "http://test.local").searchParams)).toEqual({
      collab: "true",
      deletedCollab: "false",
      history: "true",
      index: "true",
      modelSettings: "false",
    });
  });

  it("每一样多大读不回来：照样能勾、能导，缺省照合同，说一句", async () => {
    const calls = stubBackend({ parts: () => json(500, { detail: "量不出来" }) });
    const { panel } = openPanel();
    const dialog = await openExport(panel);
    await waitFor(() => expect(dialog).toHaveTextContent("没能读到每一样多大"));
    expect(dialog.querySelector("[data-export-size]")).toBeNull();
    expect(box(dialog, "包含协作对话")).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: EXPORT_PICK_CONFIRM }));
    await waitFor(() => expect(exportCalls(calls)).toHaveLength(1));
  });

  it("这台电脑上一档都没有：模型设置那一勾灰着，说一句", async () => {
    stubBackend({ parts: () => json(200, { ...PARTS, modelSettings: { profiles: 0, withKey: 0 } }) });
    const { panel } = openPanel();
    const dialog = await openExport(panel);
    await waitFor(() => expect(row(dialog, "modelSettings")).toHaveTextContent("这台电脑上还没有模型档案"));
    expect(box(dialog, "包含模型设置")).toBeDisabled();
  });

  it("「取消」收起框，什么都不导", async () => {
    const calls = stubBackend();
    const { panel } = openPanel();
    const dialog = await openExport(panel);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(within(panel).queryByRole("dialog", { name: EXPORT_ACTION })).toBeNull();
    expect(exportCalls(calls)).toHaveLength(0);
  });
});

async function importChosen(panel: HTMLElement) {
  fireEvent.change(within(panel).getByLabelText(CHOOSE_LABEL), { target: { files: [new File(["PK"], "另一台.zip", { type: "application/zip" })] } });
  fireEvent.click(within(panel).getByRole("button", { name: IMPORT_ACTION }));
  const confirm = await within(panel).findByRole("dialog", { name: "导入确认" });
  fireEvent.click(within(confirm).getByRole("button", { name: "导入" }));
}

const addCalls = (calls: Call[]) => calls.filter((one) => one.url.endsWith("/packages/import/model-settings"));

describe("导入：包里带着模型设置，先问，点了才加", () => {
  it("问那一句：几个档案、几个含 API 密钥；问着的时候还没交给上一层", async () => {
    const calls = stubBackend();
    const { panel, onImported } = openPanel();
    await importChosen(panel);
    const ask = await within(panel).findByRole("dialog", { name: "包里的模型设置" });
    expect(ask).toHaveTextContent("这个作品包里带着模型设置（2 个档案，其中 1 个含 API 密钥）。要不要把包里的模型设置加到这台电脑上？");
    expect(ask).toHaveTextContent("加进来不会覆盖这台电脑上已有的档案");
    expect(onImported).not.toHaveBeenCalled();
    expect(addCalls(calls)).toHaveLength(0);
  });

  it("「不加」：不发加的那一条；交给上一层的是导入那一句 + 没加", async () => {
    const calls = stubBackend();
    const { panel, onImported } = openPanel();
    await importChosen(panel);
    const ask = await within(panel).findByRole("dialog", { name: "包里的模型设置" });
    fireEvent.click(within(ask).getByRole("button", { name: MODEL_SETTINGS_SKIP }));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported.mock.calls[0][0]).toMatch(/^已经导入这个作品包。.*包里的模型设置没有加到这台电脑上。$/);
    expect(addCalls(calls)).toHaveLength(0);
  });

  it("「加进来」：拿领取码发一次；照实说加了几个、几个换了 id、补上了哪个选择；答完才交给上一层", async () => {
    const calls = stubBackend();
    const { panel, onImported } = openPanel();
    await importChosen(panel);
    const ask = await within(panel).findByRole("dialog", { name: "包里的模型设置" });
    fireEvent.click(within(ask).getByRole("button", { name: MODEL_SETTINGS_ADD }));
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(addCalls(calls).map((one) => one.body)).toEqual([{ token: "tok-fake-1" }]);
    expect(onImported.mock.calls[0][0]).toContain(
      "把包里的 2 个模型档案加到了这台电脑上，其中 1 个和这台电脑上已有的档案撞了 id，换了一个新 id 加进来（已有的一个没动）；这台电脑上原来没选的对话模型，用上了包里选的那一个。",
    );
  });

  it("问着的时候关面板：算不加，照样交给上一层（应用要换成新那一部）", async () => {
    const calls = stubBackend();
    const { panel, onImported, onClose } = openPanel();
    await importChosen(panel);
    await within(panel).findByRole("dialog", { name: "包里的模型设置" });
    fireEvent.click(within(panel).getByRole("button", { name: `关闭${TRANSFER_TITLE}` }));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(onImported.mock.calls[0][0]).toContain(MODEL_SETTINGS_SKIPPED);
    expect(onClose).not.toHaveBeenCalled();
    expect(addCalls(calls)).toHaveLength(0);
  });

  it("领取码过期（404）：说后端那一句，照样交给上一层", async () => {
    stubBackend({ added: () => json(404, { error: "model_settings_expired", detail: "包里的模型设置已经过期了，重新导入一次再加" }) });
    const { panel, onImported } = openPanel();
    await importChosen(panel);
    const ask = await within(panel).findByRole("dialog", { name: "包里的模型设置" });
    fireEvent.click(within(ask).getByRole("button", { name: MODEL_SETTINGS_ADD }));
    await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
    expect(onImported.mock.calls[0][0]).toContain("没能加包里的模型设置：包里的模型设置已经过期了，重新导入一次再加。这台电脑上的模型设置没有变。");
  });

  it("包里没带模型设置（`modelSettings: null`，老回包没有这一格也一样）：不问，直接交出去", async () => {
    for (const body of [{ imported: true, modelSettings: null }, { imported: true }]) {
      stubBackend({ imported: () => json(200, body) });
      const { panel, onImported } = openPanel();
      await importChosen(panel);
      await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
      expect(within(panel).queryByRole("dialog", { name: "包里的模型设置" })).toBeNull();
      expect(onImported.mock.calls[0][0]).not.toContain("模型设置");
      cleanup();
    }
  });
});
