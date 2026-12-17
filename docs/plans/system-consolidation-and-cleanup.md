# 全仓系统去孤岛、消重复与架构收口总方案

- 状态：执行中（已完成 Phase 1，待进入 Phase 2）
- 创建时间：2026-12-17
- 覆盖范围：`packages/core`、`packages/content`、`packages/runtime`、`apps/web`、`tools`
- 前置约束：
  - 严守正文优先架构（[narrative-first-freeform-refactor.md](narrative-first-freeform-refactor.md)）与分桶稀疏抽取 + `<ledger>` 架构（[extract-stage-redesign.md](extract-stage-redesign.md)），**不恢复 Judge、不恢复繁琐前置报价审批、不破坏 OpenAI/Gemini/Anthropic 原生结构化输出与 KV 缓存分层**。
  - 严守 `AGENTS.md`（不保留过期多版本兼容层，旧格式/损坏数据明确报错；不引入测试框架；每阶段通过 `pnpm check`）与 `biome.json` / `tools/architecture-boundaries.ts` 边界。
  - 严格保留工作区已有未提交改动（`docs/plans/undo-and-resend-turn.md` 及对应 6 个代码文件），绝不覆盖。

---

## 一、目标架构原则

重构完成后，仓库内每一个现存系统都必须满足 4 条硬不变量：
1. **有活写入口**：能经由「正文 `<ledger>` → `ExtractWireDocSchema` → `NarrativeChangeSet`」、「UI 按钮」、「场外推演」或「确定性时钟」之一真实写入状态。
2. **有活读出口**：写入的状态真实服务于叙事上下文、前端 UI 或跨系统计算；无写死无读、无投影无人用。
3. **单源真理**：同一玩法概念全仓只存在一套状态结构、一套业务规则与一套 UI 主交互，不再“存储层合并、业务层双写”。
4. **分桶稀疏 + 零卡档**：新增的抽取写入域保持 `unions === 0`、可选稀疏，全部走 `runSoft` 单条容错降级进 `memory.anchors`，绝不因边缘字段回滚整轮。

---

## 二、全量系统去留决策总表（零模糊）

### A. 正式裁撤或吸收的 5 块历史包袱

| 对象                          | 处置                        | 理由与迁移去向                                                                                                                                                                                                                         |
| ----------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fallout`                     | **裁撤系统**                | 旧 `Judge`/`rulingFact` 时代的反重复惩罚计数器，已完全断电。仅保留 15 行静态 `consequenceSection(data)` 并入 `packages/core/src/narrator/examples.ts`（或 `prompts/context.ts`），删除 `systems/fallout/` 与 `operations/fallout.ts`。 |
| `notes`                       | **吸收进 `memory`**         | 底层本就同在 `memory.anchors`（仅 `visibility: "gm"` 区别），与 `memory.anchors` 的 `plan`/`promise`/`question` 直接重叠。删除 `systems/notes/`、`operations/notes.ts` 与 0 字节 `NotesPanel.tsx`。                                    |
| `tension`                     | **合并进 `tactical.sites`** | 与 `stealth` 重复维护同一地点的 4 档警戒/暴露状态且已断电。将 `tension` 有价值的「增援倒计时 / 现场损坏硬件」作为可选字段并入统一后的 `tactical.sites`，删除 `systems/tension/` 与 `operations/tension.ts`。                           |
| `commerce.quotes` / `parties` | **裁撤旧报价表单**          | 正文优先架构已废除“先存五元组报价、下轮凭 ID 成交”的官僚流程，询价与口头约定直接走 `memory.anchors(kind:"report"                                                                                                                       | "promise")`。删除 `quotes`/`parties`及无意义的`society.quotes` 更新分支；`bd-session`归回`braindance`；`commerce` 专注统一管理**商店 + 诊所经营、供货单与物流**。 |
| `logistics`                   | **吸收进 `commerce`**       | 本已持久化在 `commerce.logistics`，独立成系统只增加胶水与复制代码（`routeLocations` 写了两份）。并入 `systems/commerce/` 并提供前端/叙事可见的封路状态。                                                                               |

### B. 优雅接活的 10 块赛博朋克核心玩法

| 系统                                                                                         | 当前断点                                                                     | 接活方案（轻量、零卡档）                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **全局 18 个 `tick()`**                                                                      | `NarrativeDraft.commit()` 直接改 `world.time`，正常剧情回合从不触发 `tick()` | 拆出**安全确定性时钟 `advancePassiveClocks`**（仅推进自然痊愈、冷却、过期、警情刷新、房租/会籍到期、供货运输、接入仓散热、心事解锁、响铃超时，绝不逆转正文已定伤势或金钱），在 `applyNarrativeChangeSet` 时间推进后自动执行。                                                                   |
| **`hacking`**                                                                                | 仅 `deckLoad` 可用；黑入/潜网/散热/追踪全断电                                | 在 `ExtractWireDocSchema` 新增可选稀疏 `netspace.hacking`（`breach` / `dive` 起止 / `heatDelta` / `trace` / `effect`），配合 `passiveTick` 散热冷却，盘活 `CyberdeckPage`、`DeckQuickbar` 与 `DivePanel`。                                                                                      |
| **`shards`**                                                                                 | 仅 `readShards` 标空列表已读；芯片检视/解密/插槽/转录断电                    | 在 `netspace.shards` 补轻量写入（`read` 新建芯片正文、`chipAction` 检视/解密/插拔神经槽/提取欧元）；同时在 `InventoryPage` 为随身芯片补齐直接 UI 操作（检视/插拔神经槽）。                                                                                                                      |
| **`braindance`**                                                                             | 完全无写入；内容包与工坊超梦无法游玩                                         | 在 `netspace.braindance` 补轻量写入（`play` / `progress` / `scan` 线索 / `stop` / `record`），并移除 `commerce.sessions` 中重复的 `"bd-session"`。                                                                                                                                              |
| **`sidegigs`**                                                                               | 地图/追踪/新闻可见静态目录，无法报名结算                                     | 在 `society.sidegigs` 补轻量 `{ id, action: "enter" \| "win" \| "lose" \| "quit", vehicle? }`，复用 `applySidegig` 势力折扣、奖金、声望与时间联动。                                                                                                                                             |
| **`ncpd`**                                                                                   | 警情只靠罕见 `advanceTo` 刷出、永无法清剿；`objectives` 未挂载               | 接入 `advancePassiveClocks` 正常刷新/过期（改用 `districtLawFor` 排除太平洲/狗镇/恶土）；在 `society.ncpd` 补 `{ id, action: "clear" \| "drop" }`；挂载 `ncpdObjectives` 进统一待办。                                                                                                           |
| **`arcs`**                                                                                   | 场外能推进幕后心事，但玩家无法互动，UI 恒空                                  | 在 `society.arcs` 补轻量 `{ npc, concern, action: "tell" \| "join" \| "decline" \| "note" \| "resolve", note?, outcome? }`，打通「场外推演 ↔ 玩家介入 ↔ 待办/人物卡」闭环。                                                                                                                     |
| **`nemesis`**                                                                                | `combat.end` 仅写 `recent`，无法建宿敌                                       | 在 `society.nemesis` 与 `offscreen-social.ts` 接入宿敌升级/了结（仅针对 `recent` 或结仇存活具名 NPC），盘活宿敌卡、威胁条与 `Settlement.tsx` 结算弹窗。                                                                                                                                         |
| **`chronicle.arcs`**                                                                         | 仅结局按钮可用，章节履历恒空                                                 | 由 `offscreen-macro.ts`（或场景大收口）在重大篇章落幕时自动写入 `chronicle.arcs`，不增加主抽取负担，盘活 `ChroniclePanel`。                                                                                                                                                                     |
| **`combat.groundLoot` / `heat.warrant` / `psychosis` / `safehouse` / `factions.membership`** | 子功能断电                                                                   | `combat` 敌人倒地/死亡且有随身装备时确定性自动落入 `groundLoot`（零额外抽取字段，直接盘活摸尸按钮）；`body` 补 `psychosis` 发作/断片标记并广播 `humanity.changed`；`society` 补轻量 `warrant`/`home`/`membership` 字段；正文装拆义体自动触发 `humanity.sync`；委托结案自动发 `character.deed`。 |

---

## 三、分阶段实施路线图（6 个原子阶段）

每个阶段均可独立提交，且必须通过 `pnpm check`（`typecheck` + `lint` + `check-data`）与 `pnpm build`。

### Phase 1：止血修 Bug + 零风险死代码大清理（P0，已完成）

#### 1.1 立即修复 5 处已确认的实时 Bug / 逻辑缺陷

- [x] **修复 `cyberware` 领域越界 Bug**：[packages/core/src/domains/mapping.ts](../../packages/core/src/domains/mapping.ts) 第 449 行手写白名单漏掉 `recoveryUntil` / `recoveryNote`，改为直接由 `domainSchemas.cyberware.shape` 推导（避免未来再漂移）。
- [x] **修复 `ncpd` 太平洲规则不一致**：[packages/core/src/systems/ncpd/apply.ts](../../packages/core/src/systems/ncpd/apply.ts) 与 `schema.ts` 移除硬编码 `ALERT_EXCLUDED_DISTRICTS`，改用 `districtLawFor`（`securityTier === 0` 不刷 NCPD 警情，正确排除太平洲、狗镇、恶土）。
- [x] **修复 `packages/content/src/slices.ts` 数据键漂移**：统一 `"威斯布鲁克"` → `"威斯特布鲁克"`、`"沃森区"` → `"沃森"`、`"hands"` → `"mr-hands"`，同步清理 [packages/core/src/systems/jobs/prompt.ts](../../packages/core/src/systems/jobs/prompt.ts) 与 `npc/prompt.ts` 的别名补丁。
- [x] **修复 `threads/prompt.ts` 不可达分支**：[packages/core/src/systems/threads/prompt.ts](../../packages/core/src/systems/threads/prompt.ts) 第 140–150 行 `stages` 声明与 `ctx.stage === "extract"` 矛盾，按实际需求清理。
- [x] **挂载 `ncpdObjectives`**：将 [packages/core/src/systems/ncpd/objectives.ts](../../packages/core/src/systems/ncpd/objectives.ts) 接入 [packages/core/src/application/operations/ncpd.ts](../../packages/core/src/application/operations/ncpd.ts)。

#### 1.2 清理 0 调用死代码、死路由与空壳文件（~3,000+ 行）

- [x] **删除 9 个 0 字节墓碑文件**：
  - `packages/core/src/systems/inventory/interactions.ts`
  - `apps/web/src/features/characters/DraftAll.tsx`、`ProseField.tsx`
  - `apps/web/src/features/story/CheckBar.tsx`、`Closeup.tsx`、`GigsPanel.tsx`、`NotesPanel.tsx`
  - `apps/web/src/ui/HoldButton.tsx`、`holdbutton.module.css`
- [x] **删除前端孤立大组件与死分支**：
  - 删除 `apps/web/src/features/story/DeckSlotsModal.tsx`（383 行）与 `deck-slots.module.css`。
  - 清理 `apps/web/src/ui/Bar.tsx` + `bar.module.css`（`NeuralMock.tsx` 内联简洁进度条后移除）、`MessagesPage`（`NeuralPages.tsx`）中不可达的 `SubTabs`/`!hideTabs`/`onNews` 分支、`CyberdeckPage.tsx` 未使用的 `onActionDraft` prop。
- [x] **删除已废弃的角色 AI 成稿链路**：
  - 删除 `packages/core/src/narrator/prose.ts`（407 行）、`packages/runtime/src/routes/characters.ts` 中的 `POST /api/characters/prose` 与 `POST /api/characters/draft`，以及 `apps/web/src/api/client.ts` 中的 `streamProse`、`draftCharacter`、`streamEvents`。
- [x] **删除其余 4 个 0 调用后端路由**：
  - `GET /api/characters/:id`、`DELETE /api/images/:id`（含 `client.ts:deleteImage`）、`PUT /api/workshop/:id`（含 `client.ts:updateWorkshopPack`）、`GET /api/saves/:id/turns/:turnId/events`。
- [x] **删除旧服务端设定库 `lore.ts` 全链死管道**：
  - 将唯一活函数 `clipAt` 迁入 `packages/core/src/narrator/retrieve.ts`，删除 `packages/core/src/narrator/lore.ts`（316 行）及 `prepare-prompt.ts`、`checkpoint*.ts`、`game.ts`、`SettingsScreen.tsx` 中恒为 `undefined` 的 `lore`/`loreTrace`/`loreSection` 透传。
- [x] **删除旧事件/商户结算死子图与旧校验死代码**：
  - 更新 `tools/merchant-data.ts` 去除死 `applyEventCommands` / `purchaseQuote` 依赖，删除 `narrator/event-settlement.ts`、`merchant-settlement.ts`、`event-blocking.ts`、`observations.ts`、`core-commands.ts`；
  - 将 `narrator/stages.ts`（573 行）精简至仅保留 `MAX_RECALL` 与 `Memory`；
  - 精简 `narrator/validation.ts`（429 行 → 仅保留 `RepairBudget` 与常量），删除 `builder.ts` 0 调用的 `validate`/`validateBatch`；
  - 精简 `narrator/prompts/catalogs.ts`（302 行 → 仅保留 `extractCatalogData`）；
  - 删除 `scene.ts:closeupFor`、`offscreen-trigger.ts:offscreenDue` 及旧版 `hasMajorFallout` 死指令判断、`prompts/context.ts` 中 `jobTemplatesForExtract` / `catalogSection` / `includeNpcEquipment` 与 `systems/inventory/prompt.ts:catalogSection`。
- [x] **清除全仓已退役的 `"judge"` 阶段残留与幽灵路由**：
  - 移除 `PromptStage`/`SectionStage`/`TurnStage`/`GenerationStepSchema` 中的 `"judge"` 及各处死分支；
  - 精简 `narrator/pipeline/router.ts` 与 `ALWAYS_ON_MODULE_IDS` 中的幽灵 ID（`"merchant"`/`"chronicle"`）；
  - 移除 `operations/threads.ts` 无人消费的 `views.threads` 死投影并删除 `systems/threads/view.ts`。
- [x] **按 `AGENTS.md` 收口 `save-migration.ts` 旧版本兼容层**：
  - 移除 v1/v2 自动迁移转换逻辑及 `@cp/core` 内对应的 3 个旧迁移文件（`health-storage.ts`、`npc/migration.ts`、`threads/migration.ts`），保留 v3 严格校验、导出/导入与清晰中文版本报错。

---

### Phase 2：安全确定性时钟 + 跨系统信号闭环（P1 基础设施）

- [x] **在 `kernel/system.ts` 区分安全确定性时钟 `advancePassiveClocks`**：
  - 审核全部 18 个现有 `tick()` 实现，确认均为纯确定性时间演化（不凭空扣款或制造新伤）：
    - `health`（自然伤愈、止痛药失效）、`stealth`/`tension`（警戒与现场增援回落）、`heat`（星级消退与轻案归档）、`ncpd`（警情生成/过期）、`jobs`（逾期标记）、`safehouse`（超宽限期锁门）、`trauma`（会籍到期）、`inventory`/`cyberware`（供货运输推进与术后适应期到期）、`hacking`（自然散热与反追踪定时）、`nemesis`（`recent` 窗口过期）、`arcs`（心事解锁）、`phone`（来电超时）、`psychosis`（超长断片自动平复）、`factions`（地盘争夺冷却）、`threads`（死线程与冷却突发事清理）、`combat`（流言/录像/复仇计时）。
  - 在 `applyNarrativeChangeSet` 提交且 `settledWorld.time > world.time` 时，先广播后置信号再执行 `registry.advancePassiveClocks(settledWorld, world.time, applyCtx)` 并合入 `settledPatches`（传递确定性按 `turnId` 播种的 `rng` 以及 `inCombat`/`hideout` 事实；被动派生指令独立子事务提交，永不回滚玩家回合）。
- [x] **补全 `derivePostCommitSignals` 与确定性后置联动**：
  - 新增 `humanity.changed` 信号检测（症状或义体负荷变更时通知 `psychosis` 同步状态）。
  - 正文 `narrative-people.ts` 变更玩家已装义体后，按 `cyberwareLoadProfile` 确定性同步 `humanity.sync`（与诊所装拆保持一致）。
  - 正文 `narrative-society.ts` 高危委托干脆完成（`status: "clean"` 且 `risk >= 3`）时，确定性补记幂等 `character.deed` 声望事迹。
  - 正文 `narrative-society.ts` 开战新建对手自动补齐 `carry`/`carrySpecs`（具名 NPC 取随身装备、杂兵按确定性 RNG 抽装备），并在战斗结束时将 `dead`/`down` 对手残留物品落入 `combat.groundLoot`（立即盘活 UI 摸尸按钮）。
  - 清理 0 监听的孤立信号 `"health.treated"`（保留仍由交易/休整路径触发的 `"trade.medical"` / `"trade.fine"` / `"rest"` 直到 Phase 4 合并）。

---

### Phase 3：裁撤历史包袱 + 分桶协议接活 10 块核心玩法（P1 核心闭环）

- [x] **裁撤 4 个历史包袱**：
  - 删除 `systems/fallout/` & `operations/fallout.ts`（保留静态 `consequenceSection` / `ConsequenceTableSchema` 至 `narrator/consequence.ts`）；
  - 删除 `systems/notes/` & `operations/notes.ts`（GM/玩家长期备忘统一走 `memory.anchors`）；
  - 删除 `systems/tension/` & `operations/tension.ts`（现场增援倒计时与瘫痪硬件并入 `stealth.sites` / `tactical.sites`）；
  - 删除 `commerce.quotes` / `commerce.parties` 与 `society.quotes`（保留 `commerce.sessions` 仅用于 `adult-service` 在场服务，清理 `trade.ts`/`gunsmith.ts`/`cyberware` 中的死报价对账分支）。
- [x] **扩展 `ExtractWireDocSchema` 与 `NarrativeChangeSetSchema`（保持 `unions === 0`、稀疏可选、全走 `runSoft`）**：
  - 新增顶层可选 `netspace` 桶与专用结算模块 `narrator/narrative-netspace.ts`：
    - `hacking`: 攻破网络/目标立足点、持续效果、热负荷增量、潜网起止深入、追踪警报与新程序获取；
    - `shards`: 读取芯片正文进数据库、检视/解密/清毒/提款/插拔神经槽；
    - `braindance`: 播放/推进片段/三层线索扫描/暂停退出完成/现场录制；
  - 在 `society` 桶补齐稀疏可选字段：
    - `sidegigs`、`ncpd`、`arcs`、`nemeses`、`homes`、`factions`（成员入退/头衔/违纪）与 `heat`（通缉令与悬赏增消）；
  - 在 `body` 桶补齐可选 `psychosis`（发作/断片/压制剂/失控）与 `rest`（休整/黑蕾丝/咖啡因），在 `world.siteAlerts` 补齐现场增援与瘫痪硬件字段；
  - 同步更新 [prompts/narrate.ts](../../packages/core/src/narrator/prompts/narrate.ts) 的 `<ledger>` 引导、[prompts/extract.ts](../../packages/core/src/narrator/prompts/extract.ts) 与 [prompts/auxiliary-context.ts](../../packages/core/src/narrator/prompts/auxiliary-context.ts)（读写 100% 对齐）。
- [x] **场外推演补齐 `chronicle.arcs` 与 `nemesis`**：
  - `offscreen-macro.ts` 在重大阶段落幕时支持产出 `chronicle` 章节记录；
  - `offscreen-social.ts` 支持将 `nemesis.recent` 中结仇存活的具名对手升级为宿敌并推进其准备。
- [x] **补齐芯片便捷 UI 交互**：
  - 在 `systems/shards/actions.ts` 与 `apps/web/src/features/story/InventoryPage.tsx` / `StoryScreen.tsx` 为随身芯片补齐脱战直连检视查毒与插拔神经槽 UI 操作，形成“UI 快捷操作 + 正文自由互动”双通。
- [x] **协议体检**：运行 `pnpm check`（含 `tools/protocol-integrity.ts` 与 `architecture-boundaries.ts`）与 `pnpm build` 验证。

---

### Phase 4：领域与业务机制深度合并（34 子系统 → ~14 领域对齐架构）（P2）

> 目标：消除 14 持久化领域与 34 DTO 之间的 ~1,950 行桥接维护负担，根治跨系统复制代码与循环依赖迷你 Schema。
- [ ] **4.1 战术域 `tactical` 合并**：
  - 合并 `stealth` + `tension` → 单一 `tactical.sites`（4 档警戒 + 可选增援倒计时/瘫痪硬件），统一 `combat.start`/`combat.end` 与衰减逻辑；
  - 删除重复的 `combat(action: "treat" | "wound")` 代理指令。
- [ ] **4.2 身体与义体域 `body` + `cyberware` 归位**：
  - 将 `world` 中残留的 `caffeine*`、`adrenaline*`、`phasesAwake`/`awakeMinutes`/`rest*` 全部迁入 `body`（与 `blackLace*` 统一为 `body.substances` + `body.fatigue`，共用一套剂量窗口计算函数）；
  - 合并 `humanity` + `psychosis` → 单一 `body.neural` 模块（统一压制剂时间窗口，消除 `doses[]` 与 `immunosuppressantUntil` 双重判断）；
  - 将 `broken` 布尔值迁入 `cyberware.installed[]`（删除 `health.brokenChrome` 与循环绕路 `ChromeLimbsFactSchema`）；将 `recoveryUntil`/`recoveryNote` 迁入 `body.health`。
- [ ] **4.3 商业与物流域 `commerce` 大统一**：
  - 合并 `inventory` 的商店经营（`merchants`/`supplyOrders`/`nextSupply`）与 `cyberware` 的诊所经营（`clinics`/`supplies`/`services`/`debts`/`settled`）以及 `logistics` 到 `systems/commerce/`；
  - 抽取统一的 `MerchantRecord`、`SupplyOrder`（统一状态枚举 `pending | delayed | delivered | cancelled`）、`visibleClosureReason`、`merchantMoodLock`、`visitMerchantSites`、`withMerchantDefinitions`、`progressSupplyOrders`；
  - 合并 `systems/world/merchant-context.ts` 与 `narrator/merchant-context.ts` 为单一商家上下文模块，删除 `world` 内手写迷你 Schema；在前端/提示词增加封路可视化与摘要。
- [ ] **4.4 世界演化域 `worldSim` 合并**：
  - 合并 `city` + `threads` → 单一 `worldSim` 模块，彻底删除 `eventPins`、`city.event.release`、`projectedThreads`、FNV-1a `newsDigest`（为 `ThreadStep` 增加稳定 `id`）以及 `CityStateSchema` 顶层冗余诊断游标；
  - 合并 `combat.rumors` 进 `worldSim.rumors`，统一进入街头传闻频道与提示词；
  - 消除 `arcs` 在 `worldSim.eventFacts` 中的三重拷贝，改为仅按 ID 引用 `society.people[npc].personalArc`。
- [ ] **4.5 委托、网空与领域桥接层收口**：
  - 移除 `jobs.fixers` 独立状态表（直接从 `npc.npcs` + 角色标识派生）；
  - 合并 `shards` 4 个平行载体数组（`unlocked`/`inspected`/`cleansed`/`drained`）为单一 `carrierStates` 映射；
  - 停止持久化 `hacking.deck` 冗余缓存，统一使用共享纯函数 `intactDeckOf(cyberware, data)`；
  - 统一 `economy`/`combat`/`sidegigs` 重复的 4 档枚举 `TierSchema`；
  - 让合并后的 ~14 个领域操作模块直接读写规范领域切片，大幅裁减 `domains/mapping.ts`、`domains/validate.ts`、`domains/assets.ts` 的双向转换与手写白名单，删除全部 4 处循环依赖迷你 Schema（`jobs/side.ts`、`inventory/mood.ts`、`world/feed.ts`、`world/merchant-context.ts`）。

---

### Phase 5：运行时去重、`PlayerView` 瘦身与前端 UI 整理（P2）

- [ ] **Runtime Provider 与 Schema 工具去重**：
  - 抽取统一 `PROVIDER_DEFAULT_BASE`（7 处 → 1 处）至 `packages/runtime/src/providers/http.ts`；
  - 抽取共享 `createCooldownGate` 与 `withTimeoutSignal`（消除 `embedding.ts` 与 `rerank.ts` 逐行重复）；
  - 合并 3 处 JSON Schema 递归遍历器（`core/narrator/doc.ts`、`core/narrator/native-schema.ts`、`runtime/providers/json-schema.ts`）；
  - 清理 CLI 专用 `file-store.ts`/`fsutil.ts`/`llm.ts` 边界（确保浏览器端构建 0 `node:*` 污染）。
- [ ] **`PlayerView` 与 LLM `status` 解耦瘦身**：
  - `registry.project()` 保留给 `status` 所需的内部视图字段，但 `computePlayerView()` 只序列化前端真正消费的字段，停止每轮下发 20+ 个死字段（`perceived`、`offers.clutch`、`turns[].closeup`、`money.wealth`、`combat.dead/rumors/footage/last`、`memory.edits`、`heat.recent/decayIn/enforcement` 等）。
- [ ] **Web UI 常量/工具去重与面板收口**：
  - 前端统一直接导入 `@cp/core` 权威常量与函数（`workshopPackSummary`、`WEAPON_TYPE_LABELS`、`RARITY_LABELS`、`VEHICLE_CLASS_LABELS`、`RARITY_ORDER`、`EPITAPH_CHARS`、`normalizeDistrictId`），消灭所有重复定义（含 `rarityText` 与 `rarityLabelOf` 倒序不一致）；
  - 抽离前端公共工具模块 `apps/web/src/ui/utils.ts`（或按域拆分）：合并 `downloadJson`（5→1）、`formatBytes`（4→1）、`readFileAsDataUrl`（3→1）、`formatEddies`（3→1）、`isTyping`、`escapeRegExp`、`formatElapsed`、`overlaps`、`clamp01`、九宫格切片常量与 `thermalCellTone`；
  - 清理 `FactionsPanel.tsx` 中与 `TraumaMembership.tsx` / `TrackerPanel.tsx` / `Corners.tsx` 重复的大段只读文本（改为简洁状态摘要 + 快捷跳转）；将 10 行的 `Journal.tsx` 并入 `TrackerPanel.tsx` 或时间工具；重命名/收口 `EdgeDrawers.tsx`；
  - 执行 `.claude/skills/ui-visual-verify/SKILL.md` 的 Playwright 渲染截图自检，确保视觉与交互无回归。

---

### Phase 6：全链路回归验收（质量门禁）

- [ ] **静态与架构门禁**：`pnpm check`（`typecheck` + `lint` + `check-data`，含 `architecture-boundaries.ts` 与 `protocol-integrity.ts`）与 `pnpm build` 100% 通过。
- [ ] **存档与协议门禁**：验证新存档建档、保存、读档、JSON 导出/导入重放、断点恢复、旧版本存档明确中文报错；验证 `ExtractWireDocSchema` 在 OpenAI `strict: true` / Gemini 稀疏 / Anthropic 原生下的 schema 体积与 `unions === 0`。
- [ ] **玩法闭环抽检**：验证时间跨小时推进触发 `passiveTick`（伤愈、警情、房租、散热、供货）、黑客/芯片/超梦/拳赛赛车/NCPD/心事/宿敌/摸尸/履历均可真实读写并在界面与提示词正确呈现。
- [ ] **同步更新本计划文档状态**，按 Phase 做清晰原子提交。

---

## 四、执行前需确认的 3 个决策点（已附默认推荐）

1. **旧 v1/v2 存档迁移代码（`packages/runtime/src/save-migration.ts`）**：按 `AGENTS.md` 规定移除旧多版本兼容层，仅保留 v3 严格校验与清晰中文报错？（**推荐：移除**）
2. **10 块断电玩法的接活范围**：全部按上表接入轻量分桶/场外/确定性时钟，还是其中某些（例如 `braindance` 或 `sidegigs`）你更倾向直接裁撤以换取更轻的架构？（**推荐：按上表全接活，同时裁撤 `fallout`/`notes`/`tension`/`commerce.quotes`**）
3. **执行节奏**：按 Phase 1 → Phase 6 顺序推进，每完成一个 Phase 跑通 `pnpm check` 并向你汇报进度，还是希望先一口气连续做完 Phase 1–3 再统一验收？（**推荐：逐 Phase 推进并做阶段验收**）
