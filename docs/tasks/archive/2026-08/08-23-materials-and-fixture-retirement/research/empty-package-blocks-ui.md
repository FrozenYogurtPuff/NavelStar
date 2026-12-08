# 空包打开后整页白屏

发现于 2026-08-25，波 4 前端实现线起 dev 实测时。**这是既有缺陷，不是本波引入的——但本波是第一次让它变得可达**：在后端的种子 CLI 出现之前，仓库里根本没有「空包」这种东西可开，所以没人撞到过。

协调端已裁定这条不在本 child 范围内（`prd.md` 的验收标准已相应收窄），本文是给下一条线的派工记录。

## 复现

后端半边在 `bb-be-w4-materials` 分支上（本次实测直接在那个 worktree 里起服务，没有合并）：

```bash
# 1. 建一个空包 —— 不带 --sample / --stress
cd <bb-be-w4-materials worktree>
python3 -m backend.seed /tmp/空包.navelstar
python3 -m backend /tmp/空包.navelstar --port 8137

# 2. 起前端，代理指向它
cd <bb-fe-w4-materials worktree>/frontend
VITE_API_TARGET=http://127.0.0.1:8137 npm run dev -- --port 32189 --strictPort
```

打开 `http://localhost:32189/`：**整页白屏**，`document.body.textContent` 为空。

后端本身没问题，包也是对的：

```
GET /work -> title=未命名 materials=0 chapters=0
```

浏览器控制台：

```
An error occurred in the <WriteSurface> component.
```

在 jsdom 里用同一份空 `Work` 直接渲染 `<SessionProvider work={empty}><VariantA /></SessionProvider>`，抛的是：

```
TypeError: Cannot read properties of undefined (reading 'id')
```

## 根因

`frontend/src/session.tsx:388-414`，七个初始选中 id 是 fixture 年代写死的常量：

| 行 | 状态 | 写死的值 |
| --- | --- | --- |
| `:388` | `chapterId` | `"c3"` |
| `:394` | `lineId` | `"l1"` |
| `:395` | `nodeId` | `"n3"` |
| `:398` | `relationId` | `"rel1"` |
| `:399` | `conceptId` | `"k1"` |
| `:400` | `materialId` | `"m2"` |
| `:414` | `candidateId` | `"v1"` |

这些 id 只在示例种子里存在。作品改成从包里读之后（波 1，design 3.4 阶段 0），它们就不再保证指向任何东西了；示例包里恰好还在，所以一直没暴露。

**第一个崩点**：`model.ts:17` 的 `chapterOf(work, id)` 是 `find(...) ?? work.chapters[0]`——空包里两者都没有，返回 `undefined`。`session.tsx:1409`（`useChapter`）随即读 `loadedChapter.id`，抛 TypeError。`WriteSurface`（`variants/VariantAWrite.tsx:44`）是第一个调 `useChapter` 的组件，所以错误报在它身上。

## 影响面

| 页 | 空包下 |
| --- | --- |
| 创作 | **崩**（首次渲染即 TypeError，整棵树白屏） |
| 故事计划 | 同类问题：`lineId` / `nodeId` 指向不存在的对象 |
| 时间轴 | 同类问题 |
| 世界观 · 设定 | 已有 `EmptySettingPane`，且 `concept` 已按 `Concept \| undefined` 处理 |
| 世界观 · 资料 | **不受影响**，波 4 已补 `EmptyMaterialPane`，且无卡时「删除资料」按钮不渲染（`materials.test.tsx`「资料 · a package with none」两条） |

因为创作页是初始 surface，白屏发生在任何人有机会切页之前。

## 修法建议

1. **七个默认值改成「取第一个，没有就 null」**。`chapterId` / `lineId` / `conceptId` / `materialId` / `candidateId` 目前是 `string`（非空），要么改成 `string | null`，要么保留 `""` 作为「没有」的哨兵——两条路都会波及读它们的组件，选哪条要一次定死，不要每页各发明一次。
2. **`chapterOf` 之类的「找不到就给第一个」函数要能诚实地返回「没有」**，而不是把 `undefined` 当成 `Chapter` 递出去（`model.ts:17` 现在的返回类型是 `Chapter`，实际可能是 `undefined`——类型在这里说了谎）。
3. **创作 / 计划 / 时间轴三页各补空态**，形态照 `EmptySettingPane` / `EmptyMaterialPane`：一句话说明这里还没有东西，加一个新建入口。
4. **补一批空作品测试**：四个 surface 各渲染一次空 `Work`，断言不抛且出现对应空态。波 4 的 `materials.test.tsx`「资料 · a package with none」可以照抄形状。

## 不要顺手做的

- 不要用 error boundary 或「空作品壳」把白屏挡掉了事。协调端 2026-08-25 明确否掉了这条：一个「能打开但每页一句话」的壳，会让下一个人以为空包已经支持了，然后在上面继续盖东西——比明确的「还不支持」更难发现。
