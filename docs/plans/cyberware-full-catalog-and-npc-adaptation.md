# 全量义体与 NPC 适配 BodyRig 新义体机制计划

> 状态：已完成（2026-12-24）
> 目标：把 `packages/content/src/cyberware.ts` 中全部 205 件义体显式适配到 `BodyRig` 挂点制三层目录机制（补齐 `archetypeId`、`grade`、`powerDraw`、`volumeCost`、`visibility`），并让 NPC 系统（schema、装拆、提示词、扫描评估、视图与 UI）完整接入 `BodyRig`。

## 一、现状盘点

1. **义体目录（`packages/content/src/cyberware.ts`）**：
   - 适配前共 205 件义体，仅 25 件显式填写了 `archetypeId`，27 件有 `grade`，26 件有 `powerDraw`，9 件有 `volumeCost`，4 件有 `visibility`。
   - 其余条目依赖运行时隐式猜测，其中部分护甲/神经/隐蔽义体误落入 `cosmetic_aux`。
2. **NPC 系统（`packages/core/src/systems/npc/`）**：
   - 适配前仅存 `body.cyberware: string[]`，没有 `rig: BodyRig`。
   - `npcChrome`、`bodyLine`、`scanTacticalProfile`、`bodyView` 未接入 `BodyRig` 挂点树、机架形态、供电、联网模式（`air_gapped`）、热区与战损状态。

## 二、完成记录

### 阶段 1：全量 205 件义体显式适配（已完成）

- 为 `packages/content/src/cyberware.ts` 全部 205 件义体补齐 `archetypeId`（+180）、`grade`（+178）、`powerDraw`（+179）、`volumeCost`（+196）、`visibility`（+201），覆盖率达 **100%**。
- 修正 15 处易误判原型映射（如 `cogito-lattice`、`axolotl`、`defenzikov`、`nano-plating`、`proxishield`、`countershell`、`rangeguard`、`carapace`、`shock-n-awe`、`peripheral-inverse`、`personal-sound-silencer`、`drop-damper-legs`、`hidden-personal-link`、`militech-thermal-optics`、`arasaka-optics`）。
- 在 `tools/check-data.ts` 增加强制校验：每条义体必须具备合法 `archetypeId`、`grade`、`powerDraw`、`volumeCost`、`visibility`，且 `powerDraw >= arch.minPower`、`volumeCost >= arch.minVolume`。

### 阶段 2：NPC 核心系统接入 `BodyRig`（已完成）

- `packages/core/src/systems/npc/schema.ts`：新增 `NpcRigSummarySchema` 与 `Npc.rig?: BodyRig`（可选字段，兼容既有静态 NPC 与存档），并在 `vitals.scannedSnapshot` 支持可选 `rigSummary`。
- `packages/core/src/systems/npc/body.ts`：
  - 新增 `ensureNpcBodyRig`、`projectNpcCyberwareFromRig`、`summarizeNpcRig`。
  - `npcChrome` 安装/拆卸同步操作 `npc.rig`（支持 FBC 换壳、默认挂点装配、旧冲突件同步拆除与供电重平衡），并保持 `npc.body.cyberware` 同步。
  - `npcScan` 固化 `rigSummary` 快照。
  - `chromeDetails` 补充 `archetypeId`、`grade`、`gradeLabel`、`powerDraw`、`online`、`integrity`、`integrityLabel`、`nodes`。
  - `bodyLine`、`scanTacticalProfile`、`bodyView` 接入 `BodyRig` 机架、供电、`air_gapped` 断网、热区与战损/离线评估。
- `packages/core/src/systems/npc/apply.ts`：`npcUpdate` 变更 `body` 时同步重建 `npc.rig`。

### 阶段 3：UI 展示同步（已完成）

- `apps/web/src/features/story/Profile.tsx`：在 NPC 扫描视图新增「躯体工况」汇总行（机架、供电、休眠、断网、热区、战损），并在义体卡片元信息展示工业规格、供电消耗、离线休眠与战损标签。

### 阶段 4：验收结果

- 全仓 `pnpm typecheck`：5 个 workspace 包全部通过，零错误。
- `pnpm check-data`：通过（物品 283、义体 205、人物 103 全部通过新 `BodyRig` 字段与原型下限校验）。
- 本次改动文件 `biome check`：全部通过，零错误（全仓 `biome check .` 中剩余的 4 处格式报错位于工作区其他未触碰文件）。

### 阶段 5：补齐 32 名 NPC 缺失义体与 BodyRig 力学/供电件（已完成）

- 将 `NPC_CHROME_MAX` 从 14 提升至 18（[schema.ts](file:///c:/cyberpunk-character-card/packages/core/src/systems/npc/schema.ts)），为高改精英留出 `BodyRig` 力学锚点与供电储能位。
- 在 [npcs.ts](file:///c:/cyberpunk-character-card/packages/content/src/npcs.ts)、[npcsExtra.ts](file:///c:/cyberpunk-character-card/packages/content/src/npcsExtra.ts)、[npcsWave2.ts](file:///c:/cyberpunk-character-card/packages/content/src/npcsWave2.ts) 补齐 **32 名 NPC**：
  - 漩涡帮首领/骨干（`royce`、`dum-dum`、`brick`）换装标志性 `maelstrom-multi-optic` 多目面甲；
  - 补齐 `shoulder-anchor-brace`、`pelvic-skeleton-anchor`、`titanium-bones` 与 `subdermal-power-cell`（使 `BodyRig` 结构/供电隐患从 **23 人降至 11 人**，离线件 NPC 从 **17 人降至 7 人**）；
  - 补齐明显偏少的关键原作角色（`myers`、`saburo`、`hellman`、`elizabeth-peralez`、`hanako`、`yorinobu`、`regina`、`padre`、`pepe`）。
- 未触碰仍处于 49/50 人性上限边缘的三名角色（`sasquatch`、`oda`、`melissa-rory`），确保全员严格合法通过 `pnpm check-data`。
