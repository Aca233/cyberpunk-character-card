# 退回上回合与重新发送功能设计计划

- **状态**：已完成（静态检查与生产构建通过）
- **日期**：2026-12-17

## 背景与现状分析

经排查现有代码，后端与日志层已具备基于 `VoidRecord` 的非破坏性撤回（`POST /api/saves/:id/undo`）与重发（`POST /api/saves/:id/regenerate`）能力，但在实际游玩中存在以下核心缺口：
1. **入口高度隐蔽，移动端完全不可达**：现有「删楼」「重新生成」仅藏在每轮底部的 `.turnMeta` 中，默认 `opacity: 0`，只有桌面端悬停到回合正文上才显现；底部输入栏 `InputBar` 与死亡/断点提示区均没有直观入口，且文案不统一。
2. **回退触发错误的反向状态通知**：执行退回或重发导致 `view.totalTurns < prev.totalTurns` 时，`StoryScreen` 仍会执行 `diffViews(prev, view)` 以及委托/宿敌结算检查，弹出诸如「欧元 +xxx」「伤势缓解」等误导性反向通知。
3. **重发失败/中断会丢失原输入**：`regenerate` 先将上回合标为作废再发起 `submitStory`，若后续生成报错、被拦截或被玩家主动停止，输入框仍为空，玩家原输入丢失。
4. **并发竞态与残留状态**：
   - `undoTurn` / `regenerate` 缺少进行中互斥锁，连点会触发 409 冲突；且未等待进行中的 `readPhoneFeed` 落盘，容易拿到过期 `baseVersion`。
   - `undoTurn` 成功后未清理 `useStory` 中残留的 `failure` / `generationSteps` / `text` / `thought`。
   - `packages/runtime/src/game.ts` 中 `regenerate` 未拦截 `ended` 封存存档，0 轮退回提示不够清晰。
   - 角色死亡时后端 `undoTurn` 本就允许退回致命回合，但前端死亡提示条只有「从场景开头重来」，没有提供「退回上回合」。

## 实施方案

### 1. Runtime 校验补齐（`packages/runtime/src/game.ts`）

- `regenerate` 补齐 `ended && !death` 拦截，统一返回明确中文 409 提示。
- `undoTurn` 在有效回合为空时明确提示「还没有可以退回的回合」（409），指定 `fromSeq` 未命中时保持 404。

### 2. 前端状态与可靠链路（`store.ts` & `StoryScreen.tsx`）

- `useStory` 新增 `clearTransient()`：在 `idle` 态清空残留的 `failure`、`pending`、`text`、`thought`、`generationSteps`，在退回成功后调用。
- `StoryScreen` 增加 `turnAction: "undo" | "resend" | null` 与互斥 ref，防止重复提交；提交前等待 `saveContext.readingPromise` 并读取最新 `version`。
- 增加回退抑制标记（`suppressDiffRef`）并结合 `view.totalTurns < prev.totalTurns` 跳过回退帧的 `diffViews` 与结算弹窗；退回成功后弹出清晰的中文 info 通知（例如「已退回上回合，原输入已填回输入框」）。
- `regenerate` 作废成功后、重新提交前，若当前输入框草稿为空，则先将原输入写入草稿：提交成功时 `completeSavedTurn` 会自动清空草稿；若生成失败/拦截/停止，原输入安全保留在输入框中可随时修改或再次发送。

### 3. 可见交互入口与统一样式（`InputBar.tsx`、`StoryLog.tsx`、`story.module.css`）

- **底部输入栏 `InputBar`**：在 `.composerFooter` 增加常驻可见的「退回上回合」与「重新发送」按钮（带简洁线条图标与原地二次确认 `确认退回 / 确认重发` + `取消`，4.5s 自动复位，防误触且不打断排版）；有未入账界面操作时在 tooltip 注明将一并退回。
- **回合列表 `StoryLog`**：
  - 最新一轮的 `.turnMeta` 默认常驻柔和显示（`data-latest`），悬停/聚焦高亮；触屏设备（`@media (hover: none)`）始终可见。
  - 文案统一：最新一轮为「重新发送」「退回上回合」，更早轮次为「退回至此之前」；与 `turnAction` 状态联动防并发。
- **异常/特殊状态衔接**：
  - 死亡提示条（`view.death`）在存在可退回回合且无断点时提供「退回上回合」入口。
  - 未完成断点条（`activeCheckpoint`）补充「重新发送」（丢弃断点从头重发）入口。
  - 失败/停止提示条在无断点时按钮文案统一为「重新发送」。

## 验证计划

1. 运行 `pnpm check`（typecheck + lint + check-data）与 `pnpm build`。
2. 启动本地预览并用 Playwright 在桌面端（1440×900）和窄屏移动端（390×844）实际渲染，验证按钮排布、二次确认态、退回上回合、重新发送与视觉对比度，查看真实截图确认无溢出或遮挡。
