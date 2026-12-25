# NPC 义体与 BodyRig 挂点系统对齐改造计划

> **v1.5.4 发布说明**：下文记录的是改造前的排查与当时的修正。现行规则见[义体玩法](./cyberware-gameplay.md)：保留 NPC 的具体装备与左右侧装配，不再要求补齐供电、承重锚点，也不再计算同类信号干扰。人物卡和剧本校验检查挂点、基座、上游损伤和开局可用性。
- **状态**：已完成
- **日期**：2026-12-25
- **范围**：
  - 规则层：`packages/core/src/systems/cyberware/telemetry/index.ts`
  - 数据层：`packages/content/src/npcs.ts`、`npcsExtra.ts`、`npcsWave2.ts`、`everydayLife.ts`、`edgerunnersNpcs.ts`
  - 校验层：`tools/check-data.ts`

## 一、体检发现的结构性问题（全量 117 名 NPC / 210 件义体）

1. **运行信号自干扰 Bug（规则层）**
   - `deriveRigHazards` 对 `interferenceGroup === "foot_tread"` 未排除同型号双脚对称装配，导致 `oda`、`weyland`、`alex`（以及玩家双脚装猞猁爪）误报「运行信号干扰（猞猁爪 与 猞猁爪）」。
2. **开局供电超载（10 名 NPC 义体默认离线）**
   - `oda` (12/6)、`hansen` (12/8)、`melissa-rory` (10/6)、`er-kiwi` (10/6)、`er-lucy` (9/6)、`chester-bennett` (9/8)、`alex` (9/8)、`sasquatch` (8/6)、`saburo` (8/6)、`hanako` (7/6)。
3. **开局力学锚点缺失（13 名战斗 NPC 触发危险告警）**
   - 缺肩部锚点：`sasquatch`、`oda`、`melissa-rory`、`er-lucy`、`er-rebecca`。
   - 缺骨盆锚点：`oda`、`reed`、`er-rebecca`。
   - 缺地面锚定腿：`rita-wheeler`、`sasquatch`、`oda`、`ozob`、`coach-fred`、`chester-bennett`、`melissa-rory`、`placide`、`er-lucy`、`er-maine`、`er-dorio`、`er-rebecca`。
4. **全员未使用精确挂点（0 / 117 `cyberwareMounts`）**
   - 露西的 `monowire` 被默认双臂展开；曼因未按左炮右拳装配；亚当·重锤在 `dragoon-fbc-chassis` 下仍保留通用 `prosthetic-legs`；大量 NPC 被迫双侧对称装眼/装臂平白翻倍耗电。
5. **高度同质化（116 / 210 件新版义体 0 人使用）**
   - 8 大原型（液冷排热阀、肋骨防爆架、小腿快拔暗格、神经缓冲桥接器、臂武元素快拆改件、背部双副臂、尾椎机械尾、工业 FBC）以及狂暴脊柱、副心脏、活血泵、专精岐路司义眼均无人使用。

## 二、改造清单

- [x] 修复 `packages/core/src/systems/cyberware/telemetry/index.ts`：`foot_tread` 同型号双侧装脚不再触发自干扰告警（不同型号同时启用仍告警）；单分子线免除 `upper_heavy` / `ground_anchor` 误报，螳螂刀免除 `ground_anchor` 误报（大猩猩臂与重炮仍严格校验地面锚定）。
- [x] 修复全部 19 名存在离线/隐患/自干扰的 NPC（补齐 `subdermal-power-cell`、`chrome-compressor`、`newton-module`、`shoulder-anchor-brace`、`pelvic-skeleton-anchor`、`anchor-hydraulic-legs` 与精确 `cyberwareMounts` 非对称装配），并清理 `smasher` 冗余 `prosthetic-legs`、`hansen` 冗余 `prosthetic-arms`。
- [x] 按角色人设引入精确 `cyberwareMounts`（0 → 17 名 NPC）与闲置的新系统义体原型（已覆盖义体型号 94 → 111 件，仅留 `tailbone_appendage` 与 `fbc_industrial_chassis` 避免违背原作人设），同时严守零植入原作设定与 `NPC_CHROME_MAX=18` 上限。
- [x] 在 `tools/check-data.ts` 新增全量（含剧本 NPC）BodyRig 健康校验：禁止开局离线休眠、禁止运行自干扰/冲突、禁止 `structural` 锚点缺失与 `cascade` 瘫痪。
- [x] 复跑全量体检脚本：`offlineNpcs: 10 → 0`、`interferenceNpcs: 3 → 0`、`problemNpcs: 0`、`hazardNpcs: 19 → 1`（仅保留符合丽贝卡原作设定的 `ground_anchor` 提示），已通过 `pnpm check` 终检收口。
