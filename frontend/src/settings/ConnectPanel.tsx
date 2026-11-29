import { useEffect, useState, type ReactNode } from "react";
import { connectionUrl, fetchMcpConnection, rotateMcpKey, setMcpConfirmElicit, type McpConnectionInfo } from "../api/mcpConnection";
import { fetchWorksRoot } from "../api/settings";
import { CopyButton } from "../CopyButton";
import {
  claudeCommand,
  claudeSettingsJson,
  codexPermissionsToml,
  codexServerToml,
  geminiCommand,
  geminiPolicyToml,
  guardedFolders,
} from "./mcpConnect";

/**
 * 设置「在 AI 工具里连接」（MCP 第一步 1b，单子第 4 条；设计 docs/ai-decide/design-mcp.md 第一节、原则 P2、第十三节第 5 条）：在 Claude Code / Codex / Gemini CLI
 * 里连这本书要照抄的东西——地址、连接钥匙（看、复制、换一把）、各家的连接命令和「不许读写书和设置」的权限配置，**照这台电脑的真实路径**拼（`mcpConnect.ts`）。
 * 哪一种配置在哪个系统上管不住照实写（设计 P2 那张表）。字照常见软件的说法（作者 11-11）。
 *
 * 地址变了提醒（设计第一节「端口万一换了，那一页提醒『AI 工具那边要改地址』」）：这台电脑上次在这一页看到的地址记在 localStorage（`LAST_URL_KEY`），这一次不一样
 * 就提醒一句，点「知道了」记下新的。
 */

export const LAST_URL_KEY = "navelstar.mcp.lastUrl.v1";

type Load = { state: "loading" } | { state: "failed"; detail: string } | { state: "ready"; info: McpConnectionInfo; worksRoot: string | null };

const CODE = "block max-h-72 overflow-auto whitespace-pre rounded-lg border border-(color:--c-e1d8ce) bg-(color:--c-faf8f4) px-3 py-2 font-mono text-[12px] leading-5 text-(color:--c-3f3934)";
const BUTTON =
  "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-3f3934) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-default disabled:opacity-50";
const NOTE = "text-[12px] leading-5 text-(color:--c-8d8277)";

function readLastUrl(): string | null {
  try {
    return window.localStorage.getItem(LAST_URL_KEY);
  } catch {
    return null;
  }
}

function writeLastUrl(url: string): void {
  try {
    window.localStorage.setItem(LAST_URL_KEY, url);
  } catch {
    // 存不了（隐私模式）就每次都不提醒：提醒是附带的。
  }
}

/** 一段照抄的字：右上角一颗复制。`file`：这段放进哪个文件（写在上面一行）。 */
function Snippet({ text, label, file }: { text: string; label: string; file?: string }) {
  return (
    <div className="mt-1.5" data-connect-snippet={label}>
      {file !== undefined && (
        <p className={NOTE}>
          放进 <code className="font-mono text-(color:--c-5c554e)">{file}</code>
        </p>
      )}
      <div className="relative mt-1">
        <code data-connect-code="" className={`${CODE} pr-10`}>{text}</code>
        <CopyButton text={() => text} label={`复制${label}`} className="absolute right-1 top-1" />
      </div>
    </div>
  );
}

function Block({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section data-connect-client={testId} className="border-t border-(color:--c-e1d8ce) pt-4">
      <h3 className="text-[13px] font-medium text-(color:--c-3f3934)">{title}</h3>
      <div className="mt-1 space-y-3">{children}</div>
    </section>
  );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[12px] font-medium text-(color:--c-5c554e)">{title}</div>
      {children}
    </div>
  );
}

export function ConnectPanel() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [shown, setShown] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [savingConfirm, setSavingConfirm] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [lastUrl, setLastUrl] = useState<string | null>(() => readLastUrl());

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchMcpConnection(), fetchWorksRoot()]).then(([connection, works]) => {
      if (!alive) return;
      if (!connection.ok) {
        setLoad({ state: "failed", detail: connection.failure.detail });
        return;
      }
      setLoad({ state: "ready", info: connection.value, worksRoot: works.ok ? works.worksRoot.effective : null });
    });
    return () => {
      alive = false;
    };
  }, []);

  const url = load.state === "ready" ? connectionUrl(load.info) : null;
  // 头一次来这一页：直接记下，不提醒（没有「原来的」可比）。
  useEffect(() => {
    if (url !== null && lastUrl === null) {
      writeLastUrl(url);
      setLastUrl(url);
    }
  }, [url, lastUrl]);

  if (load.state === "loading") return <p className={NOTE}>正在读取…</p>;
  if (load.state === "failed") return <p role="status" className="text-[13px] text-(color:--c-5c554e)">读取失败：{load.detail}</p>;

  const { info, worksRoot } = load;
  const connection = { url: url as string, key: info.key };
  const folders = info.dataDir == null ? [] : guardedFolders(info.dataDir, worksRoot);
  const moved = lastUrl !== null && lastUrl !== url;

  const rotate = async () => {
    setRotating(true);
    setRotateError(null);
    const answer = await rotateMcpKey();
    setRotating(false);
    setConfirming(false);
    if (!answer.ok) {
      setRotateError(answer.failure.detail);
      return;
    }
    setLoad({ state: "ready", info: answer.value, worksRoot });
    setShown(true);
  };

  const confirmElicit = info.confirmElicit === true;

  const toggleConfirmElicit = async (next: boolean) => {
    if (savingConfirm) return;
    setSavingConfirm(true);
    setConfirmError(null);
    const answer = await setMcpConfirmElicit(next);
    setSavingConfirm(false);
    if (!answer.ok) {
      setConfirmError(answer.failure.detail);
      return;
    }
    setLoad({ state: "ready", info: answer.value, worksRoot });
  };

  return (
    <div className="flex flex-col gap-4" data-connect-panel="">
      <p className="text-[12px] leading-5 text-(color:--c-8d8277)">
        在 Claude Code、Codex、Gemini CLI 或 Antigravity 里连接 NavelStar，就能用它们读这本书、提修改建议、按你的话采纳。它们做的每一步都会实时出现在协作栏里，提议照常由你应用或放弃。
      </p>

      {moved && (
        <div role="status" data-connect-moved="" className="rounded-lg border border-(color:--c-ecd8bd) bg-(color:--c-fbf0d9) px-3 py-2 text-[12px] leading-5 text-(color:--c-8b5716)">
          地址变了（原来是 {lastUrl}）。已经配置过的 AI 工具要改成下面的新地址。
          <button
            type="button"
            className="ml-2 underline underline-offset-2"
            onClick={() => {
              writeLastUrl(connection.url);
              setLastUrl(connection.url);
            }}
          >
            知道了
          </button>
        </div>
      )}

      <section className="space-y-3">
        <div>
          <div className="mb-1 text-[13px] font-medium text-(color:--c-3f3934)">地址</div>
          <div className="flex items-center gap-2">
            <code data-connect-url="" className="min-w-0 flex-1 truncate rounded-lg border border-(color:--c-e1d8ce) bg-(color:--c-faf8f4) px-3 py-1.5 font-mono text-[12px] text-(color:--c-3f3934)">
              {connection.url}
            </code>
            <CopyButton text={() => connection.url} label="复制地址" />
          </div>
        </div>
        <div>
          <div className="mb-1 text-[13px] font-medium text-(color:--c-3f3934)">连接钥匙</div>
          <div className="flex flex-wrap items-center gap-2">
            <code data-connect-key="" className="min-w-0 flex-1 truncate rounded-lg border border-(color:--c-e1d8ce) bg-(color:--c-faf8f4) px-3 py-1.5 font-mono text-[12px] text-(color:--c-3f3934)">
              {shown ? info.key : "•".repeat(24)}
            </code>
            <CopyButton text={() => info.key} label="复制连接钥匙" />
            <button type="button" className={BUTTON} onClick={() => setShown(!shown)}>
              {shown ? "隐藏" : "显示"}
            </button>
            <button type="button" className={BUTTON} disabled={confirming || rotating} onClick={() => setConfirming(true)}>
              换一把
            </button>
          </div>
          <p className={`mt-1 ${NOTE}`}>只有带着这把钥匙的 AI 工具连得进来。不要发给别人。</p>
          {confirming && (
            <div role="alertdialog" aria-label="换一把连接钥匙" data-connect-rotate="" className="mt-2 rounded-lg border border-(color:--c-e1d8ce) bg-white px-3 py-2">
              <p className="text-[12px] leading-5 text-(color:--c-3f3934)">换一把新钥匙？已经连接的 AI 工具会马上断开，需要用新钥匙重新配置。</p>
              <div className="mt-2 flex gap-2">
                <button type="button" className={BUTTON} disabled={rotating} onClick={() => void rotate()}>
                  {rotating ? "正在更换…" : "确认更换"}
                </button>
                <button type="button" className={BUTTON} disabled={rotating} onClick={() => setConfirming(false)}>
                  取消
                </button>
              </div>
            </div>
          )}
          {rotateError !== null && (
            <p role="status" className="mt-1 text-[12px] leading-5 text-(color:--c-9a5a00)">
              更换失败：{rotateError}
            </p>
          )}
        </div>
      </section>

      <section data-connect-confirm-setting="" className="border-t border-(color:--c-e1d8ce) pt-4">
        <h3 className="text-[13px] font-medium text-(color:--c-3f3934)">采纳与交接单确认</h3>
        <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 text-[13px] font-medium text-(color:--c-3f3934)">
          <input
            type="checkbox"
            data-connect-confirm-elicit=""
            checked={confirmElicit}
            disabled={savingConfirm}
            onChange={(event) => void toggleConfirmElicit(event.target.checked)}
            className="h-3.5 w-3.5 cursor-pointer accent-(color:--c-b87819) disabled:cursor-default"
          />
          <span>采纳和批准交接单前要求外部 AI 工具弹框确认</span>
        </label>
        <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-81766d)">
          默认关闭：外部 AI 工具按你本轮原话直接采纳或批准交接单（仍受只读锁定、章节锁与原文冲突检查保护，且可随时在网页撤回）。如在支持弹框的客户端（如 Claude Code、Codex）里希望多一道确认，可勾选此项；不弹框的客户端（如 Antigravity 命令行）勾选后可能自动拒绝。
        </p>
        {confirmError !== null && (
          <p role="status" data-connect-confirm-error="" className="mt-1.5 text-[12px] leading-5 text-(color:--c-9a5a00)">
            保存失败：{confirmError}
          </p>
        )}
      </section>

      <section data-connect-workspace="" className="border-t border-(color:--c-e1d8ce) pt-4">
        <h3 className="text-[13px] font-medium text-(color:--c-3f3934)">先准备一个专门的文件夹</h3>
        <p className={`mt-1 ${NOTE}`}>
          在一个新建的空文件夹里打开 AI 工具，不要在 NavelStar 的程序文件夹、书所在的文件夹或开发仓库里打开。这些工具自带的读写文件功能默认只在当前文件夹里转，这样能先挡掉大部分误改。
        </p>
        <Snippet text={"mkdir -p ~/NavelStar-AI && cd ~/NavelStar-AI"} label="建文件夹的命令" />
        {folders.length > 0 && (
          <p className={`mt-2 ${NOTE}`} data-connect-guarded="">
            下面的权限配置会挡住这{folders.length === 1 ? "个" : "几个"}文件夹（书和设置，设置里有服务商的 API Key）：
            {folders.map((folder) => (
              <code key={folder} className="ml-1 font-mono text-(color:--c-5c554e)">
                {folder}
              </code>
            ))}
          </p>
        )}
      </section>

      <Block title="Claude Code" testId="claude">
        <Step title="连接（在上面那个文件夹里运行）">
          <Snippet text={claudeCommand(connection)} label="Claude Code 的连接命令" />
        </Step>
        {folders.length > 0 && (
          <Step title="不让它读写书和设置">
            <Snippet text={claudeSettingsJson(folders)} label="Claude Code 的权限配置" file=".claude/settings.json（建在上面那个文件夹里）" />
          </Step>
        )}
        <p className={NOTE}>
          拒绝规则挡得住它自己的读写和 cat、sed 这类命令，挡不住自己打开文件的脚本（比如 Python、sqlite3）；沙箱由系统强制执行，在 macOS、Linux 和 WSL2 上有效，Windows
          上没有沙箱，只剩拒绝规则。开着沙箱时它也连不上本机端口，不能绕过 MCP 直接调用网页接口。
        </p>
      </Block>

      <Block title="Codex" testId="codex">
        <Step title="连接">
          <Snippet text={codexServerToml(connection)} label="Codex 的连接配置" file="~/.codex/config.toml" />
        </Step>
        {folders.length > 0 && (
          <Step title="不让它读写书和设置">
            <Snippet text={codexPermissionsToml(folders)} label="Codex 的权限配置" file="~/.codex/config.toml（同一个文件）" />
          </Step>
        )}
        <p className={NOTE}>
          权限由系统强制执行，在 macOS、Linux、Windows 上都有效；默认不能联网。工具超时设成 600 秒：如开启了上方确认框，等待你点击确认的时间算在超时里，默认的 60
          秒不够。
        </p>
      </Block>

      <Block title="Gemini CLI" testId="gemini">
        <Step title="连接（在上面那个文件夹里运行）">
          <Snippet text={geminiCommand(connection)} label="Gemini CLI 的连接命令" />
        </Step>
        {folders.length > 0 && (
          <Step title="不让它读写书和设置">
            <Snippet text={geminiPolicyToml(folders)} label="Gemini CLI 的拒绝规则" file="~/.gemini/policies/navelstar.toml" />
          </Step>
        )}
        <p className={NOTE}>
          要先把这个文件夹设为信任，否则 Gemini CLI 不连接。它不支持 NavelStar 的确认框（即便开启上方确认框也会跳过），采纳、照交接单开写之前由它自己问你是否允许调用这个工具；上面这个文件让这两下每次都问。拒绝规则按字面匹配路径，换一种写法的脚本挡不住；默认沙箱允许联网，挡不住直接调用网页接口——这一条由
          NavelStar 自己拒绝。
        </p>
      </Block>

      <p className={`border-t border-(color:--c-e1d8ce) pt-4 ${NOTE}`}>
        这些配置都由你那边的 AI 工具执行，你随时可以自己放宽（比如关掉沙箱）。无论怎么配，AI 工具通过 MCP 做的修改都要经过 NavelStar 的检查：锁定的内容、只读模式、没读过的段落都改不了。
      </p>
    </div>
  );
}
