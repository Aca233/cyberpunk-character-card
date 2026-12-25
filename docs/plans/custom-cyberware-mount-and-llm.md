# 自创义体 LLM 生成与自定义挂点（含骨盆枢纽全槽位）改造计划

- 状态：`已完成`
- 日期：`2026-12-25`

## 根因与需求拆解

1. **骨盆枢纽（`pelvis`）槽位与全挂点无法自定义**：
   - `CustomCyberwareForm.tsx` 仍停留在旧版 12 项 `category` 下拉框，完全没有「骨盆枢纽」分组，也无法指定任意节点的具体挂点（如 `pelvic_skeleton`、`intimate_front`、`intimate_mod`、`tailbone_anchor`、`subdermal`、`skin`、`aux`，或 `chip_slots`、`rib_frame`、`back_frame`、`forearm_weapon_bay`、`weapon_mod`、`tail_tip` 等）。
   - `CreatorSteps.tsx` 打开自创表单时未传入当前选中的 `nodeId` / `mountId`，保存时也会覆盖自定义挂点。
   - `archetypes.ts` 缺少 `intimate_mod`、`tail_tip`、`sole_mod` 的派生挂点原型，且 `skin_armor_chrome` 与 `subdermal_shielding` 未包含 `pelvis`。
   - `creator.ts` 的 `mergeLocalCustomCyberware` 与 `exportLocalWorkshopPack` 漏传了 `archetypeId`、`grade`、`powerDraw`、`volumeCost`、`nodeId`、`mountId`，导致保存的自创义体（含 AI 生成件）重新加载后挂点信息丢失。
2. **自创义体支持自定义挂点全链路落地**：
   - 在 `CyberwareDefSchema`、`StartCyberwareSchema`、`InstallSpec`、`engine.ts`、`sync.ts`、`board.ts`、`ripperdoc.ts`、`rig-ops.ts` 与 `CreatorSteps.tsx` 全链路透传并校验自定义 `allowedNodes` 与 `mountId`，使任意自创义体都能精确挂载到玩家选择的部位与挂点槽位（并支持入局、黑市流通与创意工坊导出）。
3. **自建义体 LLM 生成强化**：
   - 升级 `packages/core/src/authoring/cyberware.ts`：向提示词提供全量 BodyRig 解剖部位与挂点清单（明确包含骨盆枢纽全部挂点与派生口），支持「按当前锁定挂点生成」与「由 AI 自动匹配最合适挂点」两种模式；同时修复 `gradeToRarity` bug 并补充图标 `art` 选择。
   - 升级 `CustomCyberwareForm.tsx`：提供与自建武器/物品一致的醒目 AI 灵感生成区（多行输入框 + 挂点锁定开关 + 生成后自动回填部位/挂点/原型/参数与状态提示），并在货架按钮明确标注 `＋ 自创 / AI 生成义体`。

## 实施清单

- [x] `packages/core`：补齐 `intimate_mod_addon`、`tail_tip_mod`、`sole_mod_addon` 原型及 `pelvis` 表皮/皮下支持；导出统一 `BODY_MOUNT_CATALOG` 挂点目录；在 schema / engine / sync / board / ripperdoc / rig-ops 中打通自定义 `mountId` 与 `allowedNodes`。
- [x] `packages/core/src/authoring/cyberware.ts` & `packages/runtime` & `client.ts`：增强 `generateCyberwareDraft`，支持传 `targetNodeId` / `targetMountId` / `lockMount`，输出精确 `nodeId` / `mountId` / `allowedNodes` / `art`。
- [x] `apps/web`：重写 `CustomCyberwareForm.tsx` 为「AI 灵感生成 + 解剖部位/具体挂点/机制原型自定义选择」表单；修复 `creator.ts`、`CreatorSteps.tsx` 与 `WorkshopPublishModal.tsx` 的字段透传与挂点匹配。
- [x] 全量验收：`pnpm check && pnpm build` + 浏览器实测骨盆枢纽各槽位自定义、自定义挂点装配与 AI 生成界面视觉检查。
