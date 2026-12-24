# 物品机制完整重构方案：单一事实源、双轨合流与数据驱动

日期：2026-12-24 · 状态：已完成（Phase 1–4 落地；组件拆分与静态/离线核验通过，视觉截图验收待并行工作区收口后按需补跑） · 对齐基准：[全游戏重构方案](game-rebuild-2026-12-23.md)

## 0. 背景与重构目标

当前物品系统并非功能不足，而是快速迭代后沉淀出三类结构性问题：
1. **双轨结算撕裂**：UI 按钮走 `inventoryOperations`（[operations/inventory.ts](../../packages/core/src/application/operations/inventory.ts)），自由剧情走分桶抽取 `ExtractWireDoc → NarrativeChangeSet`（[extract-wire.ts](../../packages/core/src/narrator/extract-wire.ts) → [narrative-assets.ts](../../packages/core/src/narrator/narrative-assets.ts)）。结果是武器改装/枪匠、按次拆封补给、快速破解入库、商店多件/卖货/议价、经营与订货在叙事轨不同程度失效或冲突；NPC 装备在 `inv.placed(kind: "npc")` 与 `npc.body.gear` 间相互打架。
2. **多处规则漂移与确定性 Bug**：高安保区风衣掩枪查了不存在的 `"风衣暗袋"` 标签；负重漏算穿戴重甲和快捷栏手雷、取物漏传损坏义体；治疗品在前端旧 HP 上限、`actions.ts` 和 `health/apply.ts` 三处口径打架；商店枪匠预览在前端硬编码把制退器当消音器；同伴交接读了不存在的 `shards.slotted`；穿搭方案 ID 删除后碰撞；同事务目录未合并 `draft.objects`。
3. **硬编码与历史残留**：消耗品、现场急救、战术工具大量硬编码具体物品 ID，与工坊/自建物品割裂；已废弃的拆解 `parts` 仍残留在抽取契约和路由中；前端 `InventoryPage.tsx`（3,533 行）与 `Shop.tsx`（2,345 行）承接了过多领域计算。

> **勘误记录**：此前初步排查时仅检索了 `packages/content/src/shops.ts`，实际上其余 115 家 POI 商店已在 [merchant-sites.ts](../../packages/content/src/merchant-sites.ts) 统一生成了区域 `supply` 供货合同。因此商店侧的真正缺口不是静态货源缺失，而是**叙事轨无法落账经营/订货、核销过于僵硬，以及回收口径不统一**。

### 核心设计原则

- **一份资产真源**：每件物品在任意时刻只有一个权威归属位置，杜绝两张表同时记归属。
- **双轨共用领域规则**：叙事抽取只产出结构化变化提案，具体物化拆封、装卸改装、快破入库、消耗品生效、商店库存变动一律复用 `systems/inventory` 纯领域函数，不在 `narrative-assets.ts` 重写第二套。
- **数据驱动优先**：消耗品效果、现场急救能力、战术工具草稿、隐蔽度与声学特征全部收敛到 `ItemDefSchema`，让内置物品、自建物品、工坊包享受同等机制。
- **不增加常驻提示词开销**：新增叙事协议字段严格按域/按场景路由注入，遵循 [prompt-and-cache](../../.claude/skills/prompt-and-cache/SKILL.md) 单一规则来源与按需分层原则。
- **只保留最新结构**：遵循仓库约定，不堆叠多版本兼容层；但存档保存、读档、JSON 导出/导入重放必须闭环，遇到旧格式或损坏数据时给出明确中文报错。

### 非目标

- 不引入重量小数、格子拼图背包或独立弹药计数。
- 不改变纯浏览器静态应用与 `packages/core` / `packages/content` 纯逻辑边界。
- 不新增自动化单元测试框架或 `*.test.ts`；验证依赖 `pnpm check`、现有 eval 与浏览器实测。

---

## 1. 数据模型重构（Single Source of Truth）

### 1.1 收口 `InventoryState` 结构

定位：[packages/core/src/systems/inventory/schema.ts](../../packages/core/src/systems/inventory/schema.ts)、[packages/core/src/domains/operation-state.ts](../../packages/core/src/domains/operation-state.ts)。

| 字段                            | 现状问题                                                                          | 重构方案                                                                                                                                                                                                       |
| ------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parts`                         | 方案 A 已废弃，但仍暴露于 `extract-wire`、`narrative-schema`、`auxiliary-context` | **彻底移除** `InventoryState.parts`、`PartsCommandSchema`、`partsRules` 及抽取协议中的 `equipment.parts / partsDelta`；`extract-fields.ts` 的 `parts` 路由关键词仅绑定 `cyberware.parts`（义体拆件），不再混用 |
| `placed`                        | `kind` 含 `"npc"`，与 `npc.body.gear` 形成双真源与幽灵残留                        | `PlacedKindSchema` 收口为 `z.enum(["home", "vehicle", "place"])`；交给人物的物品**唯一归属** `npc.body.gear` + `objects[id].holder = npc.id`                                                                   |
| `nextChipSeq` / `nextOutfitSeq` | 芯片序号靠 `while` 从 1 扫，穿搭 ID 靠 `length + 1` 拼接会碰撞                    | 新增单调自增整数 `nextChipSeq: number` 与 `nextOutfitSeq: number`（默认 `1`），与 `nextWeaponSeq` / `nextSupplyInstanceSeq` 统一                                                                               |
| `objects`                       | 已有 `kind: "story" \| "customized" \| "supply"`                                  | 明确补充 `"chip"` 或沿用 `"story"` + `baseId` 标识芯片独立载体；统一约束：凡进入 `objects` 的独立实物在任何容器中的数量必为 `1`，不可堆叠复制                                                                  |

### 1.2 统一物理归属（Custody）模型

整理所有实体的单一权威归属表：

| 物品所在处           | 堆叠目录品（不在 `objects`）                                                      | 独立实物（在 `objects`）                                                                                     |
| -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 玩家背包             | `inventory.backpack[id] = N`                                                      | `backpack[id] = 1` 且 `objects[id].holder === "player"`                                                      |
| 玩家穿戴             | `inventory.clothing[slot] = id`                                                   | `clothing[slot] = id` 且 `objects[id].holder === "player"`                                                   |
| 玩家快捷栏           | `inventory[slot] = { id, charges, max }`（未拆封满次）                            | `inventory[slot] = { id, charges, max }` 且 `objects[id].holder === "player"`（拆封后自动物化为 `supply:*`） |
| 玩家住所/车辆/场景   | `inventory.placed` 中 `{ kind: "home"\|"vehicle"\|"place", target, item, count }` | 同左（`count === 1`）且 `objects[id].holder === "${kind}:${target}"`                                         |
| NPC 随身持有         | `npc.body.gear` 包含 `id`                                                         | `npc.body.gear` 包含 `id` 且 `objects[id].holder === npc.id`（**不再写入 `inv.placed`**）                    |
| 商店在库             | `merchants[shopId].stock[id] = N`                                                 | `merchants[shopId].stock[id] = 1` 且 `objects[id].holder === "shop:${shopId}"`                               |
| 装在武器上的独立配件 | N/A（量产配件仅记入 `weaponState.mods[slot]`）                                    | 挂在宿主 `weaponState.mods[slot]`，`holder` / `location` 由 `syncWeaponModCustody` 跟随宿主同步              |
| 已耗尽/销毁          | 从来源扣减                                                                        | `objects[id].holder === "consumed"`（禁止重新取得或留置）                                                    |

**连锁改动点**：
- [shared/containers.ts](../../packages/core/src/shared/containers.ts)：`ContainerKind` 收口为 `"home" | "vehicle" | "place"`；`containerItemUsage` 不再从 `inv.placed` 找 `kind === "npc"`。
- [systems/safehouse/apply.ts](../../packages/core/src/systems/safehouse/apply.ts)：`itemPlace` 不再接受 NPC 作为 `placed` 容器；若要交给人物，走 NPC 装备交接（或 `item(lose, recipient)`），保持“容器存取”与“人物交接”边界清晰。
- [narrator/narrative-assets.ts](../../packages/core/src/narrator/narrative-assets.ts)：`custody` 遇到 NPC 时返回 `{ holder: npc.id, location: npc.location, npcOwner: npc.id }`，**只同步 `npc.body.gear`，绝不往 `inv.placed` 塞记录**。
- [systems/safehouse/view.ts](../../packages/core/src/systems/safehouse/view.ts) 与 `InventoryPage.tsx`：“别处留置”视图的“他人保管”分组改为从 `npc.body.gear` 中筛选 `objects[id]`（或标记过曾由玩家交出的物件）动态投影，彻底消除取回后幽灵残留。

### 1.3 数据驱动 `ItemDefSchema`（消灭硬编码物品 ID）

定位：[packages/core/src/systems/inventory/schema.ts](../../packages/core/src/systems/inventory/schema.ts)、[packages/content/src/items.ts](../../packages/content/src/items.ts)、[packages/core/src/authoring/equipment.ts](../../packages/core/src/authoring/equipment.ts)。

新增两个声明式可选字段：

```ts
/** 消耗品或现场急救品的结构化效果；由代码统一结算，不再按物品 ID 硬编码。 */
export const ConsumableEffectSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("rest"),
    mode: z.enum(["stim", "relief"]),
    minutes: z.number().int().min(0).max(60).default(0),
    note: z.string().trim().min(1).max(80).optional(),
  }),
  z.strictObject({
    type: z.literal("drug"),
    drug: z.enum(["black-lace", "adrenaline-shot", "health-booster", "glitter"]),
  }),
  z.strictObject({
    type: z.literal("field-aid"),
    /** 可处理的未治创伤档位：绷带包 ["graze"]，止血凝露 ["graze", "heavy"] */
    tiers: z.array(z.enum(["graze", "heavy"])).min(1),
    allowCompanion: z.boolean().default(true),
  }),
  z.strictObject({
    type: z.literal("flavor"),
    note: z.string().trim().min(1).max(120),
  }),
]);

/** 随身工具/消耗品在面板上的情境行动草稿（取代前端 TACTICAL_TOOL_DRAFTS 硬编码表）。 */
export const ItemActionHintSchema = z.strictObject({
  label: z.string().trim().min(1).max(20),
  draft: z.string().trim().min(1).max(160),
});
```

在 `ItemDefSchema` 上增加：
- `consumableEffect?: ConsumableEffect`（仅允许 `consumable` / `misc`，配合 `superRefine` 校验）
- `actionHint?: ItemActionHint`（任意随身非穿戴物品可选）

**迁移映射**：
- `nicola` / `coffee` → `consumableEffect: { type: "rest", mode: "stim", minutes: 0 }`
- `hawtdawg` → `consumableEffect: { type: "flavor", note: "垫了垫肚子，稳住气力" }`
- `synth-cigs` / `real-liquor` → `consumableEffect: { type: "flavor", ... }`
- `black-lace` / `adrenaline-shot` / `health-booster` / `glitter` → `consumableEffect: { type: "drug", drug: ... }`
- `med-kit` → `consumableEffect: { type: "field-aid", tiers: ["graze"], allowCompanion: true }`
- `hemostatic-gel` → `consumableEffect: { type: "field-aid", tiers: ["graze", "heavy"], allowCompanion: true }`
- 12 种战术工具（`signal-jammer`、`thermal-monocular` 等）→ 迁入 `packages/content/src/items.ts` 的 `actionHint`，删除前端 `InventoryPage.tsx` 的 `TACTICAL_TOOL_DRAFTS`。
- `CustomItemForm.tsx` 与 `authoring/equipment.ts` 同步开放 `consumableEffect`（简化下拉项）与 `actionHint`，使工坊自建道具自动获得面板直用与草稿支持。

---

## 2. 核心领域规则统一（消灭所有已知逻辑 Bug）

### 2.1 统一携带负担、大件上限与高安保区遮掩

1. **修复高安保区风衣掩枪失效**：
   - [systems/inventory/status.ts](../../packages/core/src/systems/inventory/status.ts#L86)：将 `inv.clothing.some((c) => c.effectTags.includes("风衣暗袋"))` 替换为 `inv.gearEffects.concealsCoatWeapon`。
2. **修复 `loadoutSummary` 漏算穿戴护甲与快捷栏**：
   - [systems/inventory/schema.ts](../../packages/core/src/systems/inventory/schema.ts#L1335-L1385)：`loadoutSummary` 的负担统计改为遍历**全部随身实物**：
     - `backpack` 中的所有物品；
     - `clothing` 中当前穿着的护甲/重装（按 `itemCarryUnits` 计入，重甲 3、防弹 2、常服 0）；
     - `healing` / `grenade` 快捷栏中剩余次数 > 0 的补给（手雷 1）。
   - 同时保留“穿着服装提供的 `carryBonus` 计入 `carryMax`”机制，使防弹战术背心（自带 `carryBonus`）和纯重甲的物理权衡真实成立。
3. **提供单一负重查询入口 `playerLoadout(world, data)`**：
   - 统一封装读取 `cyberware.installed` 并**强制过滤 `broken === true`** 的承重义体，供 `inventoryView`、[safehouse/apply.ts](../../packages/core/src/systems/safehouse/apply.ts#L339) 及所有状态投影复用，根治 `safehouse` 漏传 `brokenChrome` 的问题。
4. **对齐硬超载边界**：
   - 维持“随身大件软超载（影响疾跑/潜行/攀爬叙事，不自动删物品）”原则；但将极端物理上限 `carryMax + 8` 封装为共享校验 `exceedsExtremeCarryLimit(world, data, incomingItems)`，或放宽容器取回至与购买/拾取同一口径（例如仅在超出 `carryMax + 8` 时对新增净增负担给出统一阻断提示，且允许取出轻量 0 单位物品及取回后换装）。

### 2.2 统一治疗品与现场急救的准入判定

新增纯函数 `evaluateHealingUse(world, data, itemId)` 与 `evaluateFieldAidUse(world, data, itemId, targetNpc?)`，导出供以下三方共同消费：
1. `inventoryView`（向前端下发每个治疗品/急救品的 `{ usable: boolean, blockedReason: string | null }`）；
2. `inventoryActions.useHealing` & `useFieldAid`（[systems/inventory/actions.ts](../../packages/core/src/systems/inventory/actions.ts)）；
3. `applyHeal`（[systems/health/apply.ts](../../packages/core/src/systems/health/apply.ts)）。

**统一判定口径**：
- 战斗中：禁止 UI 直接点击，提示在行动中结合掩护描述。
- 濒死（`dying`）或死亡（`dead`）：禁止自行注射，需他人或创伤小组抢救。
- 倒地（`down`）：仅 `healPercent >= 70`（`trauma` 档，如倾力治 3 型）允许自救稳住体征恢复 `up`；低阶药剂给出明确提示。
- 正常（`up`）：
  - 无伤势 → 拦截“当前没有需要急救处理的伤势”；
  - 已镇痛（`painSuppressed`）→ 若存在未处理的 `heavy` / `lethal` 伤且药剂属于 `heavy` / `trauma` 档（可提供稳伤防恶化窗口），**放行**；仅剩擦伤或已稳住时拦截。
- **前端 `InventoryPage.tsx` 彻底删除旧 HP `ceiling`（29%/100%）计算**，直接消费 `view.inventory.details[id].useBlocked`。

### 2.3 统一已插神经槽芯片守卫

- 在 [systems/shards/apply.ts](../../packages/core/src/systems/shards/apply.ts) 导出纯函数 `isChipSlotted(shardsState, carrierId): boolean`（正确检查 `state.slots.some((s) => s.carrier === carrierId)`）。
- 在四处统一调用拦截，避免误读不存在的 `shards.slotted` 或静默拔槽：
  1. `npcExchangeGear`（[systems/npc/actions.ts](../../packages/core/src/systems/npc/actions.ts#L114)）
  2. `quoteTrade(sell)`（[systems/inventory/trade.ts](../../packages/core/src/systems/inventory/trade.ts)）
  3. `placeItem(leave)`（[systems/safehouse/actions.ts](../../packages/core/src/systems/safehouse/actions.ts)）
  4. `InventoryPage.tsx` 按钮禁用提示

### 2.4 枪匠改装预览单一计算源

- 在 [systems/inventory/gunsmith.ts](../../packages/core/src/systems/inventory/gunsmith.ts) 新增纯函数 `previewGunsmithImpact(weaponDef, ws, request, catalog)`，直接复用 `effectiveConcealment`、`effectiveWeaponNoise`（准确识别 `silencer: false` 的制退器）和 `weaponGrantsSmartLink`。
- 在 [systems/inventory/shops.ts](../../packages/core/src/systems/inventory/shops.ts) 的 `projectGunsmithShop` 中，为每个 `option` / `detach` / `smartLinkConvert` 直接投影 `preview: { concealment, noise, grantsSmartLink }`。
- 彻底删除 [apps/web/src/features/story/Shop.tsx](../../apps/web/src/features/story/Shop.tsx#L96-L148) 里的本地 `previewGunsmithImpact`、`modConcealmentShift`、`baseConcealmentRank`。

### 2.5 其他确定性修复

- **同事务目录一致**：[operations/inventory.ts](../../packages/core/src/application/operations/inventory.ts) 中 `item`、`inventory.spend`、`inventory.place` 统一使用 `itemCatalog(withWorldObjects(ctx.data, draft.objects))`。
- **穿搭方案 ID 单调递增**：`applyOutfitPreset` 改用 `outfit-${draft.nextOutfitSeq++}`，彻底避免删后重名。
- **商店回收品类与无价商品展示**：
  - 修正 [trade.ts](../../packages/core/src/systems/inventory/trade.ts#L179) 中 `gun / melee` 商店回收规则：不再默认收普通服装，仅收 `weapon` / `mod` / `grenade` / `misc` 以及具备 `protection` 的战术护甲。
  - 无价商品（`price === undefined`）在 [shops.ts](../../packages/core/src/systems/inventory/shops.ts#L369) 投影 `price: null` 而非 `0`，前端展示“议价/非卖”而非误导性的 `0 €`。
- **非战斗常规消耗品面板直用**：在 `inventoryActions` 新增 `useConsumable` action，非战斗下允许直接饮用/食用/注射带 `consumableEffect`（`rest` / `drug` / `flavor`）的物品，并复用同一份 `applyConsumableEffect` 引擎；`useFieldAid` 从硬编码 `z.enum(["med-kit", "hemostatic-gel"])` 改为校验 `def.consumableEffect?.type === "field-aid"`。

---

## 3. 双轨结算合流（叙事抽取与领域规则对齐）

遵循 [全游戏重构方案 §5](game-rebuild-2026-12-23.md)：“正文描述发生了什么，抽取只提出变化，领域规则决定哪些变化能写进存档”。

### 3.1 扩展窄协议 `ItemsBucketSchema`（按需注入，不膨胀常驻 token）

定位：[packages/core/src/narrator/extract-wire.ts](../../packages/core/src/narrator/extract-wire.ts)、[packages/core/src/narrator/prompts/extract-fields.ts](../../packages/core/src/narrator/prompts/extract-fields.ts)、[packages/core/src/narrator/narrative-schema.ts](../../packages/core/src/narrator/narrative-schema.ts)。

在 `ItemsBucketSchema` 中做“一删四补”，且全部受 `selectExtractFields` 按需裁剪：
1. **删除**：`equipment.parts`、`equipment.partsDelta`。
2. **新增 `supplyUses`（常规 `items` 域即含，极轻量）**：

   ```ts
   supplyUses: z.array(z.strictObject({
     slot: z.enum(["healing", "grenade"]),
     item: id.optional().describe("若未使用当前快捷栏而是直接拆用背包里的同品类补给，填物品 id"),
     uses: z.number().int().min(1).max(5).default(1),
     evidence,
   })).optional()
   ```

   - 落账时在 `applyAssets` **直接调用 `inventory/apply.ts` 的 `spend`**（必要时先 `equipQuick` 切换目标补给，再按 `uses` 循环扣次，自动触发 `materializeSupply` 生成 `supply:*` 独立实物并在归零时置 `consumed`）。
3. **新增 `consumptions`（当正文/输入涉及饮食、药物、急救时按需注入）**：

   ```ts
   consumptions: z.array(z.strictObject({
     item: id,
     count: z.number().int().min(1).max(5).default(1),
     targetNpc: person.optional().describe("替同伴现场急救时填对方 id"),
     evidence,
   })).optional()
   ```

   - 落账时复用 `applyConsumableEffect`，统一扣减背包并联动 `world.rest` / `world.drug` / `health.treat` / `npcHeal`，不再需要抽取模型手工去猜 `body.rest.blackLace` / `caffeine` 和扣 `holdings` 两头对账。
4. **新增 `weaponMods` / `gunsmith`（仅当 `gunsmith` 路由命中或正文出现改装/配件关键词时注入）**：

   ```ts
   weaponMods: z.array(z.strictObject({
     action: z.enum(["attach", "detach"]),
     weapon: id,
     mod: id,
     evidence,
   })).optional(),
   gunsmith: z.array(z.strictObject({
     shop: id,
     action: z.enum(["install", "detach", "convert"]),
     weapon: id,
     mod: id.optional(),
     slot: ModSlotSchema.optional(),
     source: z.enum(["shelf", "backpack"]).optional(),
     lock: z.boolean().optional(),
     conversion: z.enum(["smart-link", "precision-lock"]).optional(),
     evidence,
   })).optional(),
   ```

   - `weaponMods` 落账直接调用 `applyMod`；`gunsmith` 落账直接调用 `applyGunsmith` 的状态迁移逻辑（跳过 `money` emit，由现金依赖组核销实付金额与工时）。
5. **新增 `merchantOps`（仅当 `merchant` 路由命中且正文涉及关门/接替/订货时注入）**：
   - `shopBusiness` 与 `shopOrder` 透传给 `applyShopBusiness` / `applyShopOrder`，让 [operations/inventory.ts](../../packages/core/src/application/operations/inventory.ts#L240-L253) 已经写给模型的 `merchant` 规则真正可落地。

### 3.2 补齐叙事轨后置联动

1. **自动补快捷栏**：在 `applyAssets` 的 `applySlots` 收尾时，若某治疗品/手雷本轮净增加且对应快捷栏为空（且抽取未显式 `clearQuick`），调用 `autoQuick` 自动放入快捷栏，与 UI 轨完全一致。
2. **快速破解芯片自动入库**：
   - 当叙事轨为玩家新增 `def.quickhackId` 物品（无论是 `holdings +1` 还是经过商店购买）：
     - 若玩家尚未拥有该快速破解：不留在普通背包，改为写入 `inv.claimedQuickhacks`，并在 `derivePostCommitSignals`（[narrative-change-set.ts](../../packages/core/src/narrator/narrative-change-set.ts#L280)）对比 `beforeInv.claimedQuickhacks` 与 `afterInv.claimedQuickhacks` 变化发出 `inventory.quickhack` 信号，由 `hacking` 统一收录并按空槽自动插装。
     - 若玩家已拥有该快速破解且是从商店重复购买：在 `verifyShop` 明确报错拦截。

### 3.3 重构 `verifyShop` 与 `verifyItems`（消除过脆误报）

定位：[packages/core/src/narrator/narrative-coverage.ts](../../packages/core/src/narrator/narrative-coverage.ts)。
1. **升级 `verifyShop` 支持完整自由交易场景**：
   - 支持单轮向同一家店**批量买入多件/多种物品**与**向商店卖出物品**（不再写死 `size === 1 && count === 1 && paid.length === 1`）。
   - 核销自由对话成交价时：
     - 若正文无议价/折扣描写，按 `quoteTrade` 精确核对总价；
     - 若正文含明确折扣、抹零、还价、小费或打包价引文，传入 `narrated: true` 允许按正文实付总额核销（设合理护栏：如单笔实际折让不低于店价的 50% 或有店主明确让价引文，防止幻觉 1 欧元买传说枪）。
   - 卖出给商店时同步更新 `merchant.stock[item] += count`，独立物件更新 `holder = shop:<id>` 并解除玩家持用。
   - 若涉及 `shop.supply`，同步触发 `collectOrderedItem` 与 `replenishAfterSale`，让自由对话买光货架同样触发真实补货物流。
2. **加固 `verifyItems` 减少文学化描写误报**：
   - 将 `supplyUses` 与 `consumptions` 纳入合法消耗来源，不再要求每一口药/每一颗雷都必须触发 `holdings` 整盒扣减或命中窄 `loss` 动词。
   - 扩展消耗/投掷/转交语义匹配（纳入“吞下/灌下/拉环/甩出/掷出/推给/留给/塞到”等自然动作），并优先以模型提供的逐字 `evidence` 在定稿中的存在性 + 主体/对象核对为准，而非仅靠单一正则猜全句。

---

## 4. 前端 UI 拆分与薄化

定位：[apps/web/src/features/story/InventoryPage.tsx](../../apps/web/src/features/story/InventoryPage.tsx)（3,533 行）、[apps/web/src/features/story/Shop.tsx](../../apps/web/src/features/story/Shop.tsx)（2,345 行）。

### 原则：前端零领域计算

- 按钮是否可点、禁用原因、治疗准入、芯片插槽拦截、枪匠改装后隐蔽度/声学/联锁预览、消耗品直用与草稿文案，**全部由 `inventoryView` / `shopsView` 计算下发**，前端只做展示和触发 action。

### 组件拆分结构

| 原文件              | 拆分后子模块                                  | 职责                                                     |
| ------------------- | --------------------------------------------- | -------------------------------------------------------- |
| `InventoryPage.tsx` | `inventory/InventoryPage.tsx`（壳，≤ 400 行） | 顶层筛选/搜索/快捷键与位置切换协调                       |
|                     | `inventory/InventoryEntryList.tsx`            | 随身/容器/别处统一列表项与品质色条                       |
|                     | `inventory/InventoryDetailPane.tsx`           | 右侧详情卡、武器改装槽位、芯片操作、直用/草稿/存取动作区 |
|                     | `inventory/WardrobePanel.tsx`                 | 6 格穿搭人形槽与一键穿搭方案 CRUD                        |
|                     | `inventory/CompanionAndLootView.tsx`          | 同行同伴装备双栏交接 + 战后战利品拾取                    |
| `Shop.tsx`          | `shop/Shop.tsx`（壳，≤ 350 行）               | 买/卖/枪匠三页签与店主信息头                             |
|                     | `shop/ShopCatalogList.tsx`                    | 货架网格/列表与回收列表                                  |
|                     | `shop/GunsmithWorkbench.tsx`                  | 枪匠改装槽位、智能联锁与后端直出 `preview` 对比弹窗      |

---

## 5. 分阶段实施计划与文件清单

按“先止血、再统一数据、再合流双轨、最后拆前端”的顺序分 4 个原子阶段提交，每阶段完成后必须通过 `pnpm check`。

### Phase 1：确定性 Bug 止血与共用事实函数（零存档结构变更）— ✅ 已完成

- [x] `packages/core/src/systems/inventory/status.ts`：修复 `"风衣暗袋"` → `inv.gearEffects.concealsCoatWeapon`。
- [x] `packages/core/src/systems/inventory/schema.ts` + `view.ts` + `systems/safehouse/apply.ts`：
  - `loadoutSummary` 计入穿戴护甲与快捷栏补给；
  - 抽出 `playerLoadout(world, data)`，补齐 `safehouse` 缺失的 `brokenChrome` 过滤。
- [x] `packages/core/src/systems/health/apply.ts` + `systems/inventory/actions.ts` + `view.ts` + `apps/web/src/features/story/InventoryPage.tsx`：
  - 抽出 `evaluateHealingUse` / `evaluateFieldAidUse`；
  - 放通 `down` 状态下 `trauma` 档高阶药剂自救与已镇痛重伤稳伤；
  - 删除 `InventoryPage.tsx` 旧 HP `ceiling` 拦截。
- [x] `packages/core/src/systems/shards/schema.ts` + `systems/npc/actions.ts` + `systems/inventory/trade.ts` + `systems/safehouse/actions.ts`：
  - 抽出 `isChipSlotted`，统一拦截已插槽芯片的转交、出售与存箱。
- [x] `packages/core/src/systems/inventory/gunsmith.ts` + `shops.ts` + `apps/web/src/features/story/Shop.tsx`：
  - 枪匠改装预览迁回 `gunsmith.ts` / `shopsView`，删除前端硬编码 `previewGunsmithImpact`。
- [x] `packages/core/src/application/operations/inventory.ts` + `systems/inventory/trade.ts`：
  - 统一同事务 `itemCatalog(withWorldObjects(ctx.data, draft.objects))`；
  - 修正武器店回收服装口径与无价商品 `price: null` 投影。

### Phase 2：归属模型收口、数据驱动 `ItemDef` 与清理 `parts` 残留 — ✅ 已完成

- [x] `packages/core/src/systems/inventory/schema.ts` + `apply.ts` + `domains/operation-state.ts`：
  - 移除 `InventoryState.parts`、`PartsCommandSchema`、`partsRules`；
  - 新增 `nextChipSeq`、`nextOutfitSeq`，修复穿搭 ID 碰撞；
  - `PlacedKindSchema` 移除 `"npc"`；
  - 新增 `ConsumableEffectSchema`、`ItemActionHintSchema`。
- [x] `packages/core/src/shared/containers.ts` + `systems/safehouse/apply.ts` + `systems/safehouse/view.ts` + `narrator/narrative-assets.ts` + `domains/assets.ts`：
  - 消除 `inv.placed(kind: "npc")`，NPC 持有物品统一以 `npc.body.gear` + `objects[id].holder` 为单一真源。
- [x] `packages/content/src/items.ts` + `packages/core/src/authoring/equipment.ts` + `apps/web/src/features/story/InventoryPage.tsx` + `StoryInventory.tsx`：
  - 将硬编码饮料/食物/药物/急救包/12 种战术工具全部迁为声明式 `consumableEffect` 与 `actionHint`；
  - `inventoryActions` 新增 `useConsumable`，`useFieldAid` 改为按 `consumableEffect.type === "field-aid"` 匹配。
- [x] `packages/core/src/actions.ts` + `ui-actions.ts` + `domains/schema.ts`：最新 schema 校验收口完成，旧格式存档自动由严格 schema 拒绝报错。

### Phase 3：叙事轨与领域规则合流 — ✅ 已完成

- [x] `packages/core/src/narrator/extract-wire.ts` + `narrative-schema.ts` + `prompts/extract-fields.ts` + `prompts/extract.ts`：
  - 删除 `equipment.parts / partsDelta`，修正 `extract-fields.ts` 的 `parts` 路由只针对义体拆件；
  - 按需扩展 `supplyUses`、`consumptions`、`weaponMods`、`gunsmith`、`merchantOps`。
- [x] `packages/core/src/narrator/narrative-assets.ts` + `narrative-change-set.ts`：
  - `supplyUses` 复用 `spend`（含 `materializeSupply`）；
  - `consumptions` 复用 `applyConsumableEffect`；
  - `weaponMods` / `gunsmith` / `merchantOps` 复用对应领域 `apply*` 函数；
  - 补齐 `autoQuick` 与 `claimedQuickhacks → inventory.quickhack` 信号同步。
- [x] `packages/core/src/narrator/narrative-coverage.ts`：
  - 重构 `verifyShop` 支持多件/多品买卖、议价核销与供货单触发；
  - 升级 `verifyItems` 纳入 `supplyUses` / `consumptions` 与更稳健的证据核对。

### Phase 4：前端组件拆分与交互验收 — ✅ 已完成（组件拆分与静态验收）

- [x] 按 §4 拆分 `InventoryPage.tsx`（3,533 行 → 1,442 行，拆出 `inventory/{types,WardrobePanel,CompanionAndLootView,InventoryEntryList,InventoryDetailPane}`）与 `Shop.tsx`（2,345 行 → 1,457 行，拆出 `shop/{ShopCatalogCard,GunsmithWorkbench}`），前端零硬编码领域计算。
- [ ] 参照 `.claude/skills/ui-visual-verify/SKILL.md` 做桌面（1440×900）与窄屏（390×844）视觉验收（本次 Phase 4 为纯组件结构拆分，未改动 CSS Module 与 DOM 结构；当前工作区存在另一并行会话未收口的 `cyberware` 改动，待其收口后可统一跑端到端视觉截图）。

---

## 6. 验收矩阵

每次阶段收口必须满足：
1. **静态与数据检查**：`pnpm check`（`typecheck && lint && check-data`）零错误；`pnpm build` 通过。
2. **协议与离线评测**：`pnpm eval --offline` 模块路由零误匹配；确认常驻提示词 token 体积不升反降（移除 `parts` 且新增字段仅按需入桶）。
3. **关键玩家场景闭环（浏览器 / 核心函数实测）**：
   - **高安保区掩枪**：穿 `long-trenchcoat`（`concealsCoatWeapon: true`）携带 `saratoga` 进入市中心，【当前状态】不再误报暴露。
   - **穿戴与负重**：穿上重甲（3 单位）或装备手雷（1 单位）时 `carryUnits` 保持计入；打坏钛金骨骼后从安全屋取大件按未加成上限校验。
   - **治疗准入**：角色 `down` 状态携带倾力治 3 型可在面板自救；已镇痛且有未处理重伤时可用高阶药剂稳伤；擦伤时用 `med-kit`、重伤时用 `hemostatic-gel` 与自建急救道具均正常生效。
   - **神经芯片守卫**：芯片插在神经槽时，面板的“交给同伴 / 卖给商店 / 存入后备箱”统一阻止并提示先拔槽。
   - **枪匠预览与叙事改装**：安装制退器 `militech-heavy-brake` 预览声学仍为 `loud`（响亮），而非误显“已消音”；自由对话找威尔逊装消音器后 `weaponState`、现金、货架库存同步落账。
   - **叙事补给拆封与快破入库**：自由对话中扔 1 颗全新破片手雷，生成 `supply:frag-grenade:1` 且 `charges: 1/2`；自由对话中向洋子买快速破解芯片，芯片直接进入接入仓芯片库且 `claimedQuickhacks` 防重购。
   - **叙事多件/卖货/议价**：在威尔逊枪店自由输入一次买 2 瓶可乐或 1 枪 1 配件，或卖出背包旧枪，或讲价抹零成交，均正常落账且重放一致。
   - **同伴交接无幽灵**：剧情转交独立武器给同伴后，在面板点击“取回”，武器回到玩家背包且“别处留置”与 `npc.body.gear` 均无残留。
   - **存档闭环**：上述全部变更执行导出 JSON → 导入新档 → 刷新重放，世界状态与投影完全一致。
