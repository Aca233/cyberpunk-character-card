# 手动调整修复变量与跳过同步直接保存计划

- **状态**：已完成
- **日期**：2026-12-17

## 背景与目标

当 AI 状态同步阶段反复触发领域冲突并陷入自动校正/主模型兜底循环时，玩家既会快速消耗模型调用次数，又面临「继续重试仍报错」与「丢弃断点丢失整段已生成正文」的两难。

本功能从两条链路彻底解耦：
1. **跳过同步，直接保存正文（0 次模型调用）**：当未完成断点已保存生成正文（`narrated` / `extracted`）时，允许一键跳过自动状态同步，直接将正文写入正式回合日志并清除断点，让故事无缝继续。
2. **手动变量修复器（快捷表单 + 14 领域 JSON 直编）**：玩家可随时打开「手动调整 / 修复变量」面板直接修改常用状态（欧元、时间、地点、身体状态/清空伤势、清空神经症状、通缉热度、强制脱战）或编辑任意领域切片的原始 JSON；后端通过 `immer` 生成标准 `Patch`、经 `validateDomainWorld` 严格校验后以 `ActionRecord` 落盘，100% 兼容重放、快照、退回上回合与导入导出。

## 实施步骤

1. **Core 层**（`packages/core/src/domains/index.ts`、`packages/core/src/index.ts`）：新增 `applyManualWorldPatch`，支持安全修改 `world.time` 与任意 `DomainId` 切片，产出 Immer `patches` 并执行全量 `validateDomainWorld` 校验。
2. **Runtime 层**（`packages/runtime/src/game.ts`、`packages/runtime/src/routes/saves.ts`）：
   - `GET /api/saves/:id/world`：返回当前世界状态快照与版本。
   - `POST /api/saves/:id/manual-patch`：校验后写入 `ActionRecord` 并清除过期断点或保留安全边界。
   - `POST /api/saves/:id/checkpoint/commit-manual`：将已生成的断点正文直接保存为正式回合记录并清理断点。
3. **Web 前端**（`apps/web/src/api/client.ts`、`VariableRepairModal.tsx`、`StoryScreen.tsx`、`EscMenu.tsx`、`InputBar.tsx`）：
   - 实现 `VariableRepairModal`（快捷修复 + 高级 JSON 14 领域直编）。
   - 在 Esc 菜单、输入框底栏及报错/断点提示条接入「变量修复」与「跳过同步，直接保存」。
4. **验收**：运行 `pnpm check` 与 `pnpm build`。
