# NPC 系统全面审查修复计划

- 状态：已完成（一轮 5 阶段与二轮 31 项跨系统修复全部验收通过）
- 创建时间：2026-12-16
- 更新时间：2026-12-16

## 目标

修复本次全链路审查中发现的 NPC 系统全部问题，覆盖 `packages/core`、`packages/runtime`、`packages/content`、`tools` 与 `apps/web`，并通过 `pnpm check`、`pnpm check-assets` 与 `pnpm build` 验收。

## 阶段一：核心与叙事管线修复（`packages/core`）

- [x] `narrator/narrative-change-set.ts` / `narrative-people.ts` / `narrative-schema.ts`
  - 转场同步调用 `syncFollowingAfterTravel`（同步未显式指定位置的随行同行者、昏迷/濒死自动解除随行、未记位置已见人物固定于离开地点）。
  - 离屏死亡在主回合被得知后正确公开（`known` 支持 `death?: boolean`；`set.alive === false` / `condition === "dead"` 同步确认 `offscreenDeath.knownAt`）。
  - 补全主回合 `NarrativeChangeSet` 对 NPC 核心能力的写入入口：`ledgerAdd` / `ledgerSettle`、`creates("tie")`（含双向写入与正文证据防剧透）、`scanned`（义眼扫描快照）、`behavior`（行为芯片四态/日志）、NPC 神经症状（`creates("symptom")` 支持 `owner`，`removals("symptom")` 跨玩家与 NPC 唯一移除）。
  - `applyPeople` / `applyBody` 加固：更新 `doing` 推入 `timeline`；更新 `cyberware` 校验 `checkCyberwareInstall`、去重并关闭被拆行为芯片；保护 `canon` 原作卡核心字段与已死不可复活；NPC 致命伤自动置 `dying`、擦伤默认设 `healsAt`、推进 `nextInjuryId`；`updates("injury")` 支持 `owner` 消歧避免跨人重名 `ni1` 报错。
- [x] 防剧透投影修复
  - `systems/npc/view.ts`：向 `bodyView` 传入 `{ ...n, alive: !deathKnown(n) }`，禁止未知离屏死亡在档案显示「死亡」。
  - `systems/jobs/view.ts`：`fixers[].alive` 改用 `!deathKnown(card)`，`location` 改用 `lastKnownLocation`（未见面回退 `home`）。
  - `systems/factions/view.ts`：`keyNpcs` 仅纳入已照面、已有听说记录或引荐人，未照面隐藏真实 `role` 与 `wingName`。
- [x] 核心规则与 Schema 修复
  - `narrator/pipeline/prepare-equipment.ts` & `router.ts`：未定型旧识识别覆盖 `role` / `look` / `voice` 的 `NPC_UNDECIDED_PREFIX`。
  - `systems/npc/body.ts`：`npcChrome(install)` 替换全部物理互斥冲突件后再按 `checkCyberwareInstall` 校验空间上限与神经承载。
  - `systems/cyberware/actions.ts`：同伴义体上限对齐 `NPC_CHROME_MAX`（14）。
  - `narrator/interpretNpc.ts`：保留 `existing.body.itemDefs` / `cyberwareDefs`；非真人或未成年时清除旧真人 `portraitId`。
  - `core/src/game.ts`：原作 NPC 覆写以完整 `overridden` 卡面为准（允许清空可选字段），并合并 `seedPeople` 的 `itemDefs` / `cyberwareDefs` 至 `setupContext`。
  - `schemas/character.ts` & `systems/character/schema.ts`：`replacesNpcId` 上限扩至 64；`isCustomAcquaintance` 与 `boardPeople` 兼容无前缀自建 NPC；`pruneAcquaintances` 清理已卸载工坊目录旧识。
  - `schemas/workshop.ts`：`workshopPackIssues` 计入内嵌 `itemDefs`/`cyberwareDefs` 并校验 `faction`/`home`/`hangouts` 与角色卡引用；`namespaceWorkshopPack` 同步改写内嵌定义 id 且不给原作旧识误打 `packId`。

## 阶段二：运行时与创意工坊修复（`packages/runtime`）

- [x] `runtime/src/game.ts`：建档合并全局自定义 NPC/覆写时按 `BOARD_PEOPLE_MAX = 60` 安全上限防 500、角色专属覆写优先不被尾截、全局完整自建卡补齐未定型旧识空壳、`SaveMetaSchema.safeParse` 提前拦截；`restart()` 优先从 0 号快照重算场景起点。
- [x] `runtime/src/workshop-content.ts`：`workshopCatalog` 传入 `locations` 与 `factions`；`requiredPackIds()` 补扫 `npcOverrides`、`customNpcs`（及其装备/义体）与 `replacesNpcId`。
- [x] `runtime/src/routes/characters.ts`：`GET /api/characters/board` 补发 `portraitId` 与 `pronoun`；`readCard` 透传 `replacesNpcId` 给 `requiredPackIds`。
- [x] `runtime/src/routes/workshop.ts`：`packSummary` 补齐 `acquaintances` 计数。

## 阶段三：内容数据与校验脚本修复（`packages/content` & `tools`）

- [x] `packages/content/src/merchant-sites.ts`：修正 `wbr_jpn_ripperdoc_01` → `wbr_jpn_ripdoc_01`；指头哥诊所 `wbr_jpn_netrunner_02` 关联 `jig-jig-street` 入口；神宫寺 `cct_dtn_cloth_01` 绑定 `keeperNpc: "zane-jagger"`；导出 `POI_SHOP_META` 与 `POI_RIPPERDOC_META`。
- [x] `packages/content/src/npcsWave2.ts` / `npcTies.ts` / `npcs.ts`：统一乔斯与瑞弗的兄妹关系；修正「金龟子」→「神宫寺」；移除 7 位 Wave2 NPC `alias === name` 冗余；统一克里「武侍乐队」译名与 `npcs.ts` 注释。
- [x] `tools/check-data.ts`：启用 `NpcCardSchema.strict()`，补齐 `npcTies`、`hangouts`、`vMaleNpcVariant`、`everydayLife`、`bodyProblems()`、`alias !== name`、跨卡重名、`keeperNpc`/`POI_RIPPERDOC_META`/`POI_SHOP_META` 存在性与静态肖像完整性校验。

## 阶段四：前端 UI 与交互修复（`apps/web`）

- [x] `StoryScreen.tsx`：修 `chromeSummary` `[object Object]` 渲染；`scanAllPresent` 加并发防重入锁；移除 `useMemo` 模块级写副作用；按完好义眼透传 `onScan` 与可报错 `onSetRelation`。
- [x] `NpcCreatorWorkbench.tsx` / `NpcGearPanel.tsx` / `CreatorSteps.tsx`：保存与 AI 润色保留 `itemDefs`/`cyberwareDefs`；AI 润色过滤空串并带入 `ageText`/`samplesText`；规范化非法旧识 id；补台词超限校验提示、未知势力/常驻地保留选项、全卸义体清空 `armSides`、装备满格拦截与退出脏确认。
- [x] `CreatorLife.tsx` / `NpcRosterPanel.tsx` / `CharactersScreen.tsx` / `creator.ts`：修复 `resetCanonOverride` / `toggleVGender(false)` 同步清理全局覆写与计数一致；本地 NPC/覆写按上限截断；删自建 NPC 二次确认；修复筛选空态自动回退与异步加载竞态/脏确认。
- [x] `Profile.tsx` / `Phone.tsx` / `FactionsPanel.tsx` / `Shop.tsx` / `Ripperdoc.tsx` / `story/view.ts` / `speechActors.ts` / `PeoplePanel.tsx` / `Corners.tsx` / `client.ts` / `MainMenu.tsx`：补齐扫描/关系编辑/互动/同伴 `n.here` 前置条件与关系编辑失败保草稿；Lightbox 生图遵守 `npc.met`；`FactionsPanel` 未照面防剧透；`Phone` 支持 `blocked` 态；`npcWoundSummary` 对齐 core 伤势文案；`speechActors` 忽略大小写并识别主角；补齐各头像入口的 `pronoun`/`portraitId`/`context`。

## 阶段五：全量验证与收口

- [x] `pnpm check`（5 包 `typecheck` + `biome check` + 增强版 `check-data`）通过。
- [x] `pnpm check-assets` 与 `pnpm build` 通过。
- [x] 计划文档已同步更新收口。


## 二轮审查修复（31 项跨系统与同类隐患）

### 阶段 A：防剧透与未扫描泄漏（7 项）

- [x] 宿敌离屏死亡防剧透：`operations/nemesis.ts` / `systems/nemesis/apply.ts` / `view.ts` / `threats.ts`
- [x] 商店与义体医生离屏死亡防剧透：`operations/inventory.ts` / `systems/inventory/merchants.ts` / `trade.ts` / `shops.ts` / `operations/cyberware.ts` / `systems/cyberware/ripperdoc.ts` / `quote.ts`
- [x] 委托中间人/团队成员离屏死亡防剧透：`operations/jobs.ts` / `systems/jobs/view.ts` / `objectives.ts`
- [x] 势力 `wingNote` 与首领接任离屏死亡防剧透：`systems/factions/apply.ts` / `view.ts`
- [x] 全息电话离屏伤情与玩偶芯片状态防泄漏：`phone-chat.ts`
- [x] 战斗视图未扫描同伴义体防泄漏：`systems/combat/view.ts`
- [x] 悬赏猎人离屏死亡防剧透：`operations/heat.ts` / `systems/heat/view.ts` / `threats.ts`

### 阶段 B：主回合 `NarrativeChangeSet` 管线与一轮新字段闭环（9 项）

- [x] `narrator/prompts/extract.ts`：补全 `EXTRACT_STAGE` 提示词对一轮新增字段的抽取说明
- [x] `narrative-draft.ts` / `narrative-schema.ts` / `narrative-people.ts`：修复多 NPC 同名伤势 `ni1` 的 `groupUpdates` 归并冲突与 `removals` 归属消歧
- [x] `narrative-change-set.ts` / `extract-settlement.ts` / `narrative-people.ts`：`creates("tie")` 传入真实正文检验 `evidence`
- [x] `narrative-people.ts`：`ledgerSettle` 先于 `ledgerAdd` 执行，避免 `#序号` 漂移
- [x] `narrative-people.ts`：`condition` / `alive` 判定提前至 `doing` / `behavior` / `scanned` 之前
- [x] `narrative-change-set.ts` / `narrative-people.ts`：`hasWorkingOptics` 读取当回合最新义眼与健康状态并与 `applyBody` 顺序对齐
- [x] `narrative-schema.ts` / `narrative-people.ts`：`behavior` 支持数组批量步骤
- [x] `narrative-assets.ts`：唯一物与 `npc.body.gear` 双向同步（新建/转手/移除）
- [x] `narrative-society.ts`：`applyCombat` 与 `applyPeople` 双向同步及已死/随行守卫

### 阶段 C：跨系统状态同步与遗留字段（8 项）

- [x] `systems/inventory/mood.ts` & `systems/cyberware/service.ts`：修复 `inv.worn` → `inv.clothing` 与 `serviceWorld` 注入 `inventory`
- [x] `systems/cyberware/actions.ts` / `workshop-schema.ts` / `operations/cyberware.ts`：同伴装义体禁战时、传 `data`、用 `NPC_CHROME_MAX` 先替换互斥件再校验、实际扣诊所库存并对齐手术时长
- [x] `systems/combat/apply.ts` / `view.ts` / `actions.ts` / `operations/combat.ts`：旧战斗路径与 NPC 双向同步及拾取守卫
- [x] `systems/inventory/actions.ts`：`useFieldAid` 过滤已自然愈合的擦伤
- [x] `systems/inventory/actions.ts` / `trade.ts` / `apply.ts` & `systems/npc/body.ts`：同伴买速骇跳过主角去重、`item lose recipient` 校验同地存活、`npcGear(add)` 禁给死人加装备
- [x] `systems/travel/apply.ts` / `vehicles.ts`：出行人数排除昏迷/濒死/未照面随行者
- [x] `phone-chat.ts` & `operations/phone.ts`：主角昏迷/玩偶芯片态禁发消息、`step3` 失败不吞错、接听死人未接来电自动收口为 `missed`
- [x] `systems/memory/actions.ts`：硬编码 `120` 改用 `NPC_NOTE_CHARS`

### 阶段 D：离屏模拟、生图上下文、工坊打包与前端小项（5 项）

- [x] `narrator/offscreen-trigger.ts`：修复 `presentNpcs(before, after)` 场景起点与存活/随行语义
- [x] `narrator/offscreen-trigger.ts` & `offscreen-pulse.ts`：重大后果与世界脉冲识别 `narrative.update` / `narrative.create`
- [x] `narrator/offscreen-social.ts`：排除昏迷/濒死/玩偶态，补齐中间人声望封锁、屏蔽联系人与死人关系守卫
- [x] `image-context.ts` / `narrator/imagePrompt.ts` / `pipeline/extract-settlement.ts`：生图伤口/称呼/占位词清理与 `withOnsiteMeetings` 地点标准化
- [x] `apps/web/src/features/workshop/WorkshopPublishModal.tsx` / `core/src/authoring/workshop-pack.ts` / `apps/web/src/features/story/Shop.tsx`：打包内嵌定义并剥离本地图、AI 生成包保留 `bio`/净化 `body` 与 `faction`、Shop 背包上限改用 `NPC_GEAR_MAX`

### 阶段 E：二轮验证与收口

- [x] `pnpm exec biome check --write` 格式化修改文件
- [x] `pnpm check && pnpm check-assets && pnpm build` 全量通过
- [x] 更新本计划文档状态为全部完成
