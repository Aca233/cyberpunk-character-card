# 赛博朋克义体体系与挂点制动态解剖树（BodyRig）重构实施方案

> 状态：已完成实现、旧架构清理与视觉验收（2026-12-24：Phase 1–4、机制闭环修复、纵向解剖树重构与旧 v2 架构清理均已落地并通过类型检查、Biome、数据校验、生产构建与 Playwright 实测）

---

## 一、核心目标与仓库边界对齐

严格落地 Frozen v1.0 的**挂点制动态解剖树（`BodyRig`）+ 三层解耦目录 + 现实物理因果驱动**，同时与本仓库现有架构无缝衔接，避免双真相源：

| 协作域                    | 本仓库现有权威职责                                                                                                                                | 与 `BodyRig` 的衔接方式                                                                                                                                                  |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`cyberware`（本模块）** | `BodyRig` 解剖树、挂点空间/层位、供电与配电模式、力学锚点隐患派生、局部热区与自动降温、三阶战损/暗伤/固件、诊所库存与手术、AI 简报 `projector.ts` | 作为所有角色（玩家、同伴、关键 NPC）躯体改造的唯一事实源                                                                                                                 |
| **`health`**              | 伤口、断肢（`lostLimbs`）、术后恢复期（`recovery`）                                                                                               | `BodyNode.tissueState === "amputated"` 与 `health.lostLimbs` 双向同步；术后愈合复用游戏时间自动清除，不造双份伤口账本                                                    |
| **`humanity`**            | 赛博精神病四阶状态与压制剂药效                                                                                                                    | `BodyRig` 通过 `humanity.sync` 输出物理诱因（FBC 感官剥离、痛觉阻断解离、过载故障），不重复维护第二套精神状态机                                                          |
| **`hacking`**             | 潜网深度、快速破解、敌我 ICE                                                                                                                      | 直接查询 `BodyRig` 在线接入仓、`networkMode`（`air_gapped` 物理断网）与 `focusMode`                                                                                      |
| **`narrator`**            | `planner → narrate → extract`（`NarrativeChangeSet`）                                                                                             | `projector.ts` 编译《躯体工况简报》注入状态栏；原子增量 `BodyPatch` 直接接入 `extract-wire.ts` / `narrative-people.ts`，取消过时的 `judge.ts` 假设与运行时 `legacyIdMap` |

---

## 二、核心数据结构与物理机制（Frozen v1.0 对齐版）

### 1. 解剖节点树（`BodyRig`）

- **根节点**：`head_brain`（大脑 / FBC 生物舱）。
  - 子树：`left_eye`、`right_eye`、`face_sense`、`spine` → `torso`（`left_arm` / `right_arm`）+ `pelvis`（`left_leg` / `right_leg` + 动态 `tail`）+ 动态 `extra_arm_l/r`。
- **组织五态**：`organic | augmented | replaced | fbc | amputated`。
- **挂点（`MountPoint`）**：`kind: "exclusive" | "layer" | "bay" | "aux"` × `operation: "surgical" | "modular"`；支持 `spawnsMounts`、`spawnsNodes`、`replacesNodes`、`spawnedByItemId` 自动回收。
- **隐式骨整合基座**：四肢节点 `hasOsseointegrationBase`，首次截肢换机械肢走大手术并置位，后续同部位升级降级为短工期接口校准。

### 2. 五大物理机制（全部本地确定性纯函数计算）

1. **力学双规则**：上肢校验 `shoulder_anchor → torso.skeleton → spine`，下肢校验 `pelvis.pelvic_skeleton → spine`；缺锚允许强装，实时派生自伤隐患（补齐锚点自动消失）；重发力校验地面反作用力锚定。
2. **供电与模式**：整数 `powerDraw: 0 | 1 | 2 | 3`；原生肉身默认 `6`（可扩至 `8–10`），FBC 默认 `12`（可扩至 `16`）；超限不拦手术，超出项强制 `offline`；支持配电方案切换 + `focusMode: "physical" | "netrunning"`。
3. **局部热区**：`core / arm_l / arm_r / leg_l / leg_r / extra`，四档 `normal → warm → overheated → throttled`，脱战/短休自动降温；FBC/外置背架支持冷却液泄热。
4. **电子战三档抗性与物理断网**：无源物理件免疫、低电控吃强 EMP、高集成电子件畏 EMP 与黑入；支持 `air_gapped` 物理断网（免疫远程黑入，失去智能武器网络联动与视野共享）。
5. **三阶战损与接口出血**：`intact / degraded / disabled / destroyed` + 父损子停级联 + 战地土法急救 `juryRigged` + 肉身接合端出血 vs FBC 无出血。

### 3. 三层解耦目录与 187 件清洗

1. **`Archetype`（规则层）**：~40 个常规物理原型 + 5 个万能兜底原型（`exotic_appendage` / `exotic_payload` / `exotic_sensory` / `exotic_chassis` / `exotic_cosmetic`）。
2. **`CatalogModel`（商品层）**：清洗现有 187 件——将 12 个手臂元素换皮拆为 3 个 `modular` 武器改件（热能/电磁/化学），物理化重塑动作游戏技能词条，采用工业规格 `civilian / commercial / military` 替代网游稀有度；一并收录夜之城亲密/感官与生活外观件。
3. **`InstalledItem`（实例层）**：记录 `provenance`（`factory / salvaged / custom_mod`）、`firmware`（`stock / jailbroken / corp_locked`）、`integrity` 与可翻牌排雷的 `defects[]`。
4. **四道防膨胀护栏**：自创底线钳制（Clamp）、实时派生消除幽灵隐患、诊所持久化 `stock[]` + 确定性周期补货、原子 `BodyPatch` 校验落库。

---

## 三、四阶段工程落地路线（每阶段独立通过 `pnpm check`）

### Phase 1 · 挂点内核与物理遥测引擎（`packages/core/src/systems/cyberware/`）

- 新建子模块目录：
  - `catalog/archetypes.ts`：定义 40 个常规原型 + 5 个万能兜底原型 schema 与数据；
  - `anatomy/`：`BodyRig` / `BodyNode` / `MountPoint` / `InstalledItem` Schema、标准人类/FBC 蓝图生成、挂点校验、`spawnsMounts`/`spawnsNodes`/`replacesNodes`、骨整合升级、父损子停级联、父节点整换迁移、FBC 换壳三态分流；
  - `telemetry/`：力学锚点隐患实时派生、供电额度与配电方案切换（`offline` 熔断）、6 热区状态与自动降温、电子战三档抗性、三阶战损与 `juryRigged`；
  - `projector.ts`：编译面向 `planner / narrate / extract` 的《躯体工况简报》（显式左右侧能力、社会可见度、活跃风险与强制底线、热区、愈合与感官滤镜）。

### Phase 2 · 187 件目录清洗、预设角色与 74 原作 NPC 迁移（`packages/content/`）

- 清洗 `packages/content/src/cyberware.ts` 为 `CatalogModel`（合并 12 元素臂为 3 个 `modular` 武器改件、去动作词条、补全 `archetypeId` / `grade` / `powerDraw` / `volumeCost` / `carrierScope` 等）；
- 同步迁移 `packages/content/src/characters.ts`（6 名预设角色）、`packages/content/src/npcs.ts`（74 名原作 NPC）与 `packages/content/src/ripperdocs.ts`（19 家诊所持久化货架）；
- 更新 `tools/check-data.ts` 校验所有原型引用、挂点合法性与角色初始 `BodyRig` 完整性。

### Phase 3 · 诊所引擎、同伴统一、自创编译与 `narrator` 闭环（`packages/core/` + `packages/runtime/`）

- 诊所手术台支持：三色术前预演（绿合规 / 黄强装隐患 / 红冲突与旧件处置）、拆机分级（保留/回收/报废）、父节点子件移植、FBC 换壳三态分流、黑市二手件付费排雷、确定性周期补货；
- 玩家与同伴（NPC）统一使用 `BodyRig` 与同一套诊所 Policy；
- 接入 `BodyPatch` 原子事件到 `NarrativeChangeSet` / `extract-wire.ts` / `narrative-people.ts`，补齐自然语言手术核销与连开/热区/战损同步；
- 实现自创/魔改义体 LLM 编译器（`/api/characters/generate-cyberware`）+ 原型最低容积/供电 Clamp 护栏 + 诊所现捏现装。

### Phase 4 · 义体医生诊断终端 UI 与视觉自检（`apps/web/`）

- **躯体诊断总览**（P 面板）：深炭灰医疗黑底 + 顶部三合一遥测栏（基座/供电与配电切换/异常摘要）+ 中央三图层可交互解剖图（解剖替换 / 热力 / 护甲，原生渲染动态派生节点）+ 右侧层级挂载树与隐患抽屉 + AI 简报透视窗；
- **诊所手术台**（`Ripperdoc.tsx`）：货架/自带件与解剖图双栏对照、本地毫秒级三色预演、二手排雷、同伴切换完全对齐、定制现捏入口；
- **创角向导**（`CharacterCreator.tsx`）：选基座与出身 → 点选部位挂点改装 → 确认《初始躯体工况简报》；
- 通过 `pnpm check`、`pnpm build` 与 Playwright 桌面/移动端渲染截图视觉自检。

---

## 四、机制体检与 8 项闭环缺陷修复（2026-12-24 已完成验收）

1. **双侧/多节点义体装 1 侧后不再锁定「已装机」**：`Ripperdoc.tsx` 通过 `mountPlanFor` 对比 `rig.items` 与 `allowedNodes`，已装部分节点时显示 `已装 X/Y`、自动切到下一个空闲侧（如 `左上肢 ✓` → `右上肢`），并在 `packages/content/src/ripperdocs.ts` 为所有双侧义体设置默认 `initialStock: 2`（单次就诊可配齐左右侧）。
2. **禁止旧路径覆盖整棵 `BodyRig`**：`packages/core/src/systems/cyberware/apply.ts` 与 `packages/core/src/narrator/narrative-people.ts` 改为增量 `installOnRig` / `removeFromRig` / `integrity` 同步（保留热区、工况、暗伤、配电方案、`air_gapped` 与骨整合状态）；玩家在诊所点击「装上」统一走 `onRigInstall`。
3. **打通 AI 叙事 `BodyPatch` 原子落库与双向断肢同步**：在 `narrative-schema.ts`、`extract-wire.ts`、`narrative-people.ts` 与 `body-rig.ts` / `engine.ts` 中接入 `body.bodyPatches`（含 `amputate`），实现 `BodyNode.tissueState === "amputated"` 与 `health.lostLimbs` 双向同步。
4. **诊所「身上已装」与解剖树实例 1:1 对齐**：`Ripperdoc.tsx` 直接以 `rig.items` 渲染每个独立物理实例（左眼/右眼/左臂/右臂各自可独立拆修或无菌留包）。
5. **FBC 全身义体机架不再抢占 `spine_core`**：在 `blueprint.ts` 的 `torso` 上新增专属 `chassis_frame`（全机械机架底盘）挂点，`rig-ops.ts`、`sync.ts`、`apply.ts` 统一将 FBC 底盘装入 `chassis_frame`，释放 `spine_core` 供斯安威斯坦/狂暴共存。
6. **修正免疫抑制自动泵错配供电扩容**：将 `auto-suppressant-injector` 在 `packages/content/src/cyberware.ts` 与 `anatomy/sync.ts` 从 `organ_power_cell` 更正为 `organ_circulatory`，消除原生肉身无端获得 +2 供电上限的问题（恢复准确基线 `6/6`）。
7. **对齐 AI 规则提示词到 `BodyRig` 物理法则**：重写 `packages/core/src/systems/cyberware/prompt.ts` 的裁判与叙事规则，明确离线不可用、力学锚点反冲、热区节流、物理断网与战地土法急救限制，并引导输出 `body.bodyPatches`。
8. **补齐自带零件诊所直接卖出**：在 `workshop-schema.ts`、`actions.ts`、`rig-ops.ts` 与 `Ripperdoc.tsx` 新增 `sellPart` 动作与 `卖出（+€$ X）` 按钮，完好件按折抵价、受损件按 40% 折价回流诊所库存。

> 验收结果：全仓 `pnpm typecheck`、`pnpm check-data`、`pnpm --filter @cp/web build` 及涉及 40+ 文件 `biome check` 全部零报错；Playwright 真实交互全流程实测通过（`6/6` 供电基线、`身上已装 11` 对齐、双侧肩胛锚座连续装入 `已装 1/2 → 已装满` 且双侧隐患清零、左眼独立无菌拆下留包而右眼完好、自带零件直接卖出入账）。

---

## 五、二轮深度机制复查与纵向中枢干线解剖树重构（2026-12-24 已完成验收）

### 机制补漏（6 项）

1. **骇入系统接入 `BodyRig` 在线与物理断网校验**：`packages/core/src/systems/hacking/view.ts`、`status.ts` 与 `packages/core/src/narrator/narrative-netspace.ts` 读取 `BodyRig` 的 `isItemEffective` 与 `networkMode === "air_gapped"`，接入仓休眠/热降频/物理断网时明确阻断无线快速破解与潜网接入。
2. **义眼光学扫描状态与供电同步**：`packages/core/src/systems/cyberware/status.ts` 按 `isItemEffective` 判定在线义眼，避免休眠义眼仍在状态栏提示“光学扫描就绪”。
3. **主驱爆发校验在线与热保护**：`packages/core/src/systems/cyberware/apply.ts` 的 `applyBoost` 校验 `BodyRig` 对应斯安威斯坦/狂暴是否在线且未热降频。
4. **诊所维修与战损同步 `BodyRig` 完整度与配电**：`packages/core/src/systems/cyberware/service.ts`（`finishService` repair）与 `packages/core/src/application/operations/cyberware.ts`（`cyberware.damage`）修复/损坏后同步更新 `rig.items` 并调用 `rebalancePower`。
5. **消除开局预设义体误触发 7 天术后愈合期与同节点重复愈合条**：`packages/core/src/systems/cyberware/apply.ts` 区分开局预装（`surgeryNow = 0`）与真实手术（`surgeryNow = now`），`engine.ts` 的 `installOnRig` 合并同节点愈合工况、`convertRigToFbc` 仅在 `now > 0` 写入 FBC 适应期。
6. **修正义体终端接入仓按钮原型判断**：`BodyRigTerminal.tsx` 改判 `cyberdeck_core` / `cyberdeck_military`。

### 树状图 UI 重构（纵向中枢干线解剖树）

- 废弃旧的 4 排横向组织架构图（卡片被挤成 130px 截断、上下半身空间错位、原生部位误用暗红），改为**纵向中枢干线人体解剖树**（`大脑中枢 [ROOT]` → 颅面/脊柱 → 躯干/骨盆 → 双臂/双腿及动态派生节点）。
- 采用**单行优先紧凑排布**，全身 11 节点在一屏内完整呈现，节点内直接嵌出所有已装义体全名胶囊（实图图标 + 完整中文名 + 功耗 `⚡` + `休眠`/`损毁` 标 + `↳+N口` 派生子挂点标）；理清四色语义（冷灰=原生安全、赛博青=在线运行、霓虹红=隐患/战损、赛博黄=当前选中与祖先传导链路）。
- 通过 `pnpm typecheck`、`pnpm check-data`、`pnpm --filter @cp/web build` 及 Playwright 桌面（1440×900）与移动端（390×844）截图自检。

---

## 六、旧机制与旧架构清理（2026-12-24 已完成）

- **彻底移除旧 v2「三段式神经承载 / hardCap 硬顶 / 过渡 section」体系**：
  - 删除 `packages/core/src/systems/cyberware/schema.ts` 中的 `cyberwareLoadProfile`、`effectiveCyberwareLoad`、`DUAL_CORE_LOAD_PENALTY`、`CyberwareLoadProfile`、`CYBERWARE_SECTION_IDS`、`SECTION_LABELS`、`cyberwareSectionOf` 与 `checkCyberwareInstall` 中的 `capacityFull` 硬顶拦截；
  - 清理 `packages/core/src/systems/cyberware/view.ts` 与 `ripperdoc.ts` 中的 `section` / `sectionLabel` / `effectiveLoad` 死字段；
  - `packages/core/src/narrator/pipeline/router.ts`、`prompts/context.ts`、`narrative-people.ts` 与 `systems/cyberware/service.ts` 全部切换为读取真实 `BodyRig` 供电、热区、危急隐患与 FBC 机架状态，彻底消除旧“神经承载超线 X/50”口径。
- **清理前端死组件与旧 v2 创角/自建表单**：
  - 删除零引用的 `NeuralLoadBar`（`CyberDoll.tsx`）；
  - 用 `boardRigSummary`（`creator.ts`）取代 `boardLoadProfile`，创角与 NPC 装备面板全面展示真实 `BodyRig` 供电与隐患摘要，并清理残留的「核心主位 / 扩展与外观 / 三段神经承载」旧文案；
  - `CustomCyberwareForm.tsx` 移除旧「稀有度 + 神经承载 0–18 滑块」，改为 `挂载解剖部位 + 工业规格（民用/商用/军用）+ 供电消耗（0/1/2/3）+ 挂点容积`；
  - 彻底移除旧静态人像 `CyberBodySilhouette` 与创角/NPC 面板中的旧两排分类条（「主干与核心部件 / 外围与功能模块」与 `0/4 · 0/3 · 0/5 · 0/4` 扩展区格数上限），统一替换为交互式 **`BodyRigMiniTree` 迷你挂点树** + **9 大 `BodyRig` 解剖部位导航**（`大脑中枢 / 义眼 / 耳颌面容 / 脊柱中枢 / 躯干脏器 / 上肢与手掌 / 骨盆枢纽 / 下肢与足底 / FBC 底盘`）+ 工业规格筛选；
  - 删除已被取代的旧草案 `docs/plans/cyberware-v3-simplification.md`。

## 七、真·挂点改装台与精确节点持久化（已完成）

- **精确解剖节点与挂点开局持久化（`packages/core`）**：
  - `StartCyberwareSchema`（`board.ts`）与 `BoardStartSchema`（`save.ts`）新增精确 `nodeId` / `mountId`（及 `cyberwareMounts`），`normalizeBoard` 切换为在实时 `BodyRig` 解剖树上按「机架 → 锚点 → 派生父件 → 普通件 → 子挂点改件」顺序统一校验物理约束；
  - `buildRigFromInstalled`（`anatomy/sync.ts`）、`boardStart`（`character.ts`）、`game.ts`（开局指令父件先于子件排序）与 `install()`（`apply.ts`）全面支持左右独立装配（如左眼热成像 + 右眼原生、左臂大猩猩手臂 + 热能改件、右臂保留原生或装工程臂）以及在动态派生节点（`extra_arm_l/r`、`tail`）上的精确挂载并完整保留进新存档。
- **角色卡 & NPC 真·挂点改装台（`CyberDoll.tsx` / `CreatorSteps.tsx` / `CharacterCreator.tsx` / `NpcGearPanel.tsx`）**：
  - 左侧 `BodyRigMiniTree` 升级为精确单节点选择（`left_arm`、`right_arm`、`left_eye`、`right_eye`、`extra_arm_l`、`tail` 等独立可选，并标示 `+N口` 派生子挂点与祖先链路高亮）；
  - 右侧顶部常驻「选中节点实时挂点槽位树」：直观展示该节点所有真实 `MountPoint`（独占/表层/模块舱容积条/手术与快拆标签），已装父件下直接缩进长出动态派生子挂点（`↳ 前臂内置武器舱 0/2`、`↳ 臂武元素/功能改件口 0/1`）与派生新部位跳转按钮（`↳ 派生新部位：左副臂 →`），结构缺锚点隐患提供一键跳转补装；
  - 右侧底部货架严格按当前选中 `(nodeId, mountId)` 过滤并实时调用 `previewInstallOnRig` 三色预演（未装机械臂前绝不显示子挂点改件，支持单侧独立装配与一键 `双侧同装` 快捷按钮，卸除父件自动联动卸除子挂点/派生部位组件）。
- **义体医生诊所挂点优先视图（`Ripperdoc.tsx`）**：
  - 在诊所内点选任意解剖部位时，货架上方直接呈现「实时节点与挂点槽位条」（如 `左上肢 | 右上肢` 切页 + 全部基础/派生 `↳` 挂点及容积与已装件读数），点击任意挂点立即精确过滤该挂点可装货源。
