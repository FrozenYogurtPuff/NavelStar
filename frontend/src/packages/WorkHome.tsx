import { useState } from "react";
import { createPackage, selectPackage } from "../api/writes";
import { SettingsModal } from "../settings/SettingsModal";
import { SETTINGS_TITLE } from "../settings/panel";
import { Glyph } from "../ui";
import { GatePanel } from "../WorkGate";
import {
  createFailureMessage,
  HOME_EXPLANATION,
  HOME_TITLE,
  openFailureMessage,
  packageNameProblem,
} from "./library";
import { CreatePackageField, RosterList, useRoster } from "./PackageRoster";

/**
 * 作品选择主页（作者 2026-09-12）：
 *
 * > 「现在建立作品文件夹，就在开发目录的 ./data folder 下。把《巡夜录》样例作品包放置其下，
 * > 启动时默认加载上次选择，但也可以选择退出回到主页的作品选择界面。」
 *
 * 落到这一页的只有两条路（都在 `session.tsx` 的 `LoadedSessionProvider` 里接）：
 *
 * 1. 启动时后端一部都没开着——`GET /work` 回 409 `no_package_selected`（`api/client.ts`）；
 * 2. 作者从作品菜单里「退出作品」，而且写入链已经见底（`library.ts` 的 `exitGate`）。
 *
 * 名单、新建、名字校验用的是 `PackageRoster.tsx` 里和「作品包」对话框同一份的那三样，不另写。
 *
 * **打开一部就是 `POST /packages/select`，后端点了头才进**：进去之后读的 `GET /work` 问的是
 * 「后端现在开着哪一部」，不先 `select` 就进，读回来的是后端手上那一部（或者又是一个 409），
 * 不是作者点的那一部。`select` 顺带让后端记下 `lastPackage`（133-BE），下次启动直接打开它。
 *
 * **这一页不碰 `lastPackage`**：退出回到这里是前端的事，后端那个记号不清——所以作者退出之后
 * 刷新页面，打开的还是刚才那一部（作者：「启动时默认加载上次选择」）。
 */
export function WorkHome({ onOpened }: { onOpened: () => void }) {
  const [notice, setNotice] = useState<string | null>(null);
  const { roster, reload } = useRoster(setNotice);
  const [opening, setOpening] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const busy = opening !== null || creating;

  const openPackage = async (name: string) => {
    setOpening(name);
    setNotice(null);
    const result = await selectPackage(name);
    if (!result.ok) {
      setOpening(null);
      setNotice(openFailureMessage(result));
      return;
    }
    onOpened();
  };

  const runCreate = async () => {
    // 同 `PackagePanel`：**原样送出去，不 trim**；毛病由 `packageNameProblem` 当场说。
    if (packageNameProblem(newName) !== null || busy) return;
    setCreating(true);
    const result = await createPackage(newName);
    setCreating(false);
    if (!result.ok) {
      setNotice(createFailureMessage(result));
      return;
    }
    setNewName("");
    // 建完直接打开，打开的是**后端回来的那个名字**（带后缀），不是作者打的那个。
    await openPackage(result.value.name);
  };

  return (
    <GatePanel title={HOME_TITLE}>
      <p className="mt-2 text-[13px] leading-6 text-[#6b6058]">{HOME_EXPLANATION}</p>

      <RosterList
        mode="open"
        roster={roster}
        opening={opening}
        disabled={busy}
        onOpen={(name) => void openPackage(name)}
      />

      <CreatePackageField
        value={newName}
        onChange={setNewName}
        busy={busy}
        creating={creating}
        onCreate={() => void runCreate()}
      />

      {/*
        空名单那句（`ROSTER_EMPTY`）让作者去「项目设置」里的「作品文件夹」看看——在这一页上
        得真有一条路过去，否则那是一句指向到不了的地方的话。所以这颗常驻，直接落在那一格；
        关框之后名单再读一次（作者可能刚改了文件夹）。
      */}
      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        className="mt-5 flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
      >
        <Glyph name="settings" />
        {SETTINGS_TITLE}
      </button>

      {notice !== null && (
        <p
          role="status"
          className="mt-4 rounded-lg bg-[#f0ece6] px-3 py-2 text-[13px] leading-6 text-[#5c554e]"
        >
          {notice}
        </p>
      )}

      {settingsOpen && (
        <SettingsModal
          initialCategory="works"
          onClose={() => {
            setSettingsOpen(false);
            reload();
          }}
        />
      )}
    </GatePanel>
  );
}
