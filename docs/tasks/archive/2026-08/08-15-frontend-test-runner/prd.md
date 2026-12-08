# 前端测试运行器

轻量任务，PRD-only。

## Goal

给 `frontend/` 装上测试运行器，使 `08-15-story-structure-unification` 任务树里的纯函数（`narrativeIndex`、`derivedTextRefs`、`currentStoryTime`、`project`）和后续的组件交互能被自动验证，不再依赖一次性脚本。

## Requirements

- 使用 **vitest**，与现有 Vite 7 / React 19 / TypeScript 5.9 工具链一致，不引入第二套构建配置。
- 配置 jsdom 环境与 `@testing-library/react`，使后续 P1–P4 的组件测试有落点。
- `npm run test` 进入 watch，`npm run test:run` 单次运行（供 CI 与验收使用）。
- 测试文件与被测文件同目录、以 `.test.ts` / `.test.tsx` 结尾，不另建 `__tests__` 目录树。
- 附一份**真实可跑的样例测试**覆盖现有 `model.ts` 的纯函数，证明运行器可用，而不是空壳配置。
- `tsc --noEmit` 必须把测试文件一并纳入且通过。
- 不改动现有运行时代码的行为。

## Acceptance Criteria

- [ ] `npm run test:run` 在 `frontend/` 下成功执行并输出通过的用例。
- [ ] 样例测试覆盖 `model.ts` 中至少三个纯函数，且包含边界用例（而不是只断言 happy path）。
- [ ] 组件测试环境可用：存在一个渲染真实组件并断言输出的用例。
- [ ] `npm run typecheck` 通过，且测试文件在其覆盖范围内。
- [ ] `npm run build` 不受影响，产物中不包含测试文件。
- [ ] `package.json` 中新增依赖均为 `devDependencies`。

## Out of Scope

- CI 流水线配置
- 覆盖率门槛
- E2E / 浏览器自动化（浏览器回归仍为人工）
- 为现有原型代码补齐历史测试债
