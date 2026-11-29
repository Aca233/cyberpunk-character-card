# 终极架构重塑方案（v2.0 One-Shot Clean Architecture）

> 目标：在**保留全部玩法深度、写作质量与可重放因果账本**的前提下，一次性清算 1.0 → 3.0 历史叠加遗留，建立**单真相源、契约隔离、低耦合高内聚、快慢分离、弱强模型通吃**的终态架构，避免未来再出现补丁叠补丁的架构腐化。

---

## 一、核心诊断：为什么必须“一劳永逸”地改？

当前代码库的核心能力极其扎实，但经过多轮功能堆叠，已经出现 **5 类结构性技术债**，彼此互相放大：
1. **领域切片碎片化（34 个系统 / 85 条模型指令 / 40,228 行）**
   - 同一个事实被裂成多套平行系统与双写同步：
     - 现场警戒：`stealth` (`sites[loc].level`) vs `tension` (`sites[loc].exposure`)
     - 玩家伤口：`health` (`wounds`/`damage`/`heal`) vs `combat` (`wounds`/`scars`/`combat.wound`/`combat.treat`)
     - 街头流言：`city.rumors` vs `combat.rumors`
     - 神经与精神：`humanity` vs `psychosis` + `world.blackLace*` + `economy.chromeCarePaidUntil`
     - 商业与供应链：`inventory.merchants/supplyOrders` vs `cyberware.clinics/supplies` + `commerce` + `logistics`
     - 局势与叙事线：`threads` ↔ `city.events`（双写）+ `nemesis` + `arcs` + `notes` + `chronicle` + `fallout` + `world.deadlines`
     - 执法体系：`heat` vs `ncpd`
     - NPC 碎片指令：单个 `npc` 系统暴露 **20 条平级模型指令**
   - 直接后果：`cyberware` 背了 **12 个 `dependsOn`**（为防循环依赖还写了 `withClinicOperations` 补丁）；`extract` 提示词被撑到 **30K+ token**。
2. **模型协议与内核指令强耦合（没有编译边界）**
   - 模型被迫直接手写底层 85 条原子 `Command`、手搓有向无环图 `events[].requires`、手背 283 物品 + 187 义体英文 slug ID；
   - 任何一次内核重构都会直接打破提示词与抽取格式，任何一次抽取小错都会导致整组事件回滚或 `unsettled`。
3. **半拉子历史死代码与门面混杂**
   - `packages/core/src/systems/dice/`（未注册的 1.0 残留目录）、`legends.ts`（0 字节空文件）、`state.ts`（从未入库且无 UI 消费的 `CareerState` / `EdgeLedgerState` 假壳，仅挂在调试接口）、`world.ts` 里的 `PhaseClock`/`phasesAwake` 残留、`turnlog.ts` 里的 `@deprecated voices`/`dice`/`check`/`resolves`、`withAllSlices` 里的旧版迁移钩子。
4. **超级巨无霸编排文件阻断并发演进**
   - `packages/core/src/narrator/turn.ts` 单文件 **3,404 行**（单个函数 2,300 行），`packages/runtime/src/game.ts` **2,272 行**；
   - 所有 7 个阶段被硬锁在一条同步链上，正文写完后还要干等 ④ 抽取 + ⑥ 场外推演 + ⑦ 场景摘要全部跑完才解锁输入。
5. **UI 投影层与内部 Slice 耦合度评估**
   - 好消息是：`apps/web` **0 处直接访问 `world.slices.*`**，全部通过 `PlayerView` 消费！这意味着我们可以**在保持 `PlayerView` 接口完全平稳（甚至更清晰）的前提下，彻底重组全部底层 Domain Slice，UI 几乎零破坏！**

---

## 二、五大架构铁律（一劳永逸的“防腐化宪法”）

以后任何新功能都必须遵守这 5 条硬约束，用 `biome.json` / TypeScript 类型 / 启动校验强制把关：
1. **铁律 1 — 唯一真相源（Single Source of Truth）**
   - 任何一类游戏事实（伤口、警戒、流言、商业库存、物理容器、截止期限、局势演进）全仓**只允许存在 1 个 Owner Domain**。禁止跨系统镜像副本与双写同步（例如 `threads` ↔ `city.events`）。
2. **铁律 2 — 四层严格解耦（Kernel / Domain / Compiler / Runtime）**
   - **Kernel**：纯事件溯源、拓扑结算、Patch 重放、只读视图/信号引擎。
   - **Domain（14 核心域）**：只管领域状态、硬规则校验、时间推进、玩家操作与视图投影；**绝对不出现任何 Prompt 拼接细节或 LLM JSON 解析逻辑**。
   - **Narrator & Compiler**：面向 LLM 暴露**稳定、高层、语义化的 `TurnDelta` 协议**（固定 Schema，100% 兼容原生 `responseSchema` / `strict`），由确定性 **Delta → Command 编译器 + 本地实体解析器** 翻译成内核原子指令，彻底切断“改内核 = 改提示词”的死循环。
   - **Runtime**：持久化、并发锁、后台微任务队列、多协议 Provider 适配与缓存管理。
3. **铁律 3 — 单向有向无环依赖（DAG 分层，杜绝 12 依赖怪物）**
   - 14 个域严格分为 4 个层级，**只允许高层依赖低层，严禁同层互咬或反向依赖**。
4. **铁律 4 — 快慢路径分离（Sync Critical Path vs Async World Loop）**
   - **同步关键路径**只做影响玩家眼前体验的事：`快/慢判断 → 事前硬预检 → 流式正文 → 极速语义抽取 → 原子落盘解锁输入`。
   - **异步世界循环**独立运行在 `commit` 之后：`场外双轨推演（共享世界脉动） + 场景归档摘要 + 向量预热`，使用乐观版本号 + 既有游标无锁合并，永不阻塞玩家对话。
5. **铁律 5 — 契约版本化与零旧债（Clean Break with Explicit Version）**
   - 存档与导出包引入显式 `schemaVersion: 2`；按 `AGENTS.md` 约束，不堆叠多版本兼容补丁，遇到不匹配版本或损坏数据给出清晰可读错误提示，保持代码库永远干净。

---

## 三、终态领域架构：14 个高内聚域（4 层严格 DAG）

将现有 34 个系统 + 散落门面彻底重组为 **14 个域**，分成 4 个单向依赖层级（每层仅可依赖其下层）：

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer 3 · 叙事与演化层（消费下层事实，不反向污染物理与账本）                  │
│   [12] worldSim   (原 threads + city + combat.rumors，统一局势/流言/新闻/游标)│
│   [13] phone      (全息通讯、短信/来电、多频道消息聚合与已读状态)              │
│   [14] memory     (原 memory + notes + chronicle + fallout + deadlines)     │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer 2 · 玩法与社会交互层（核心博弈与行动结算）                              │
│   [07] commerce   (原 commerce + logistics + 商店/诊所双套经营与补货单)        │
│   [08] jobs       (原 jobs + sidegigs，委托/小队分账/地下拳赛与街头赛车)       │
│   [09] tactical   (原 combat 精简版 + tension + stealth，警戒/战局/录像/掉落)  │
│   [10] netspace   (原 hacking + shards + braindance，潜网/神经芯片/超梦)       │
│   [11] law        (原 heat + ncpd，通缉/悬赏/证据/NCPD 街头警情)              │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer 1 · 实体与资产层（人、物、义体、势力）                                  │
│   [04] inventory  (原 inventory 精简版 + safehouse + travel，统一物理容器+载具)│
│   [05] cyberware  (原 cyberware 精简版，装拆/神经校准/加速；诊所剥离至commerce)│
│   [06] society    (原 npc + nemesis + arcs + factions，人物卡/宿敌/心事/势力)  │
├────────────────────────────────────────────────────────────────────────────┤
│ Layer 0 · 基础物理与主体层（零互相依赖，全系统地基）                          │
│   [01] world      (纯粹的时钟、休息疲劳、统一地点/地图、场景计数)              │
│   [02] character  (身份、钱包 economy、街头事迹、习惯、闪回)                  │
│   [03] body       (原 health + combat.wounds/scars + blackLace + humanity     │
│                    + psychosis + trauma，统一肉体伤势/药效/神经负载/创伤小组)   │
└────────────────────────────────────────────────────────────────────────────┘
```

### 关键合并亮点逐项确认

| 合并项                                        | 旧结构痛点                                                                                                                                | 新结构设计（单真相源）                                                                                                                                                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`body`（肉体与神经统一域）**                | 伤势裂在 `health`+`combat.wounds`，神经裂在 `humanity`+`psychosis`，黑蕾丝塞在 `world`，创伤小组独立                                      | 统一管理：① 身体创伤与永久疤痕（可选带 `combatSource` 案底）；② 药物代谢（黑蕾丝/压制剂耐受与戒断）；③ 神经排异、发作与记忆空白；④ 创伤小组会籍与救援。彻底废除 `combat.wound`/`combat.treat`。                                                                   |
| **`inventory`（统一物理容器域）**             | 物品在 `inventory`，住处留置在 `safehouse`，载具在 `travel`，散落义体零件在 `cyberware.parts`，三处各自维护 `home:/vehicle:/place:`       | 建立统一抽象 **`ContainerId = "player" \| "home:{id}" \| "vehicle:{id}" \| "site:{loc}" \| "npc:{id}"`**。武器、衣物、杂物、芯片载体、拆下来的义体零件全部进同一套物理容器模型；载具与安全屋自然成为带容量的物理实体。                                            |
| **`commerce`（全城统一商业与供应链）**        | `inventory` 和 `cyberware` 各复制了一套商家状态、库存、在途补货单，`logistics` 仅 127 行却被多方依赖，`cyberware` 膨胀至 12 个依赖        | 抽象统一的 `MerchantEntity`（`kind: "shop" \| "clinic" \| "gunsmith" \| "venue"`），统一管营业开关、在岗人员、库存、在途补货单、封路影响（原 `logistics`）、临时报价与服务会话。**`cyberware` 依赖数从 12 骤降至 4，彻底拔除 `withClinicOperations` 补丁！**      |
| **`society`（人物、关系、心事、宿敌与势力）** | `npc` 20 条指令；`nemesis` 和 `arcs` 100% 绑定 `npcId` 却独立成系统；`factions` 与 `npc` 强交叉                                           | `nemesis` 成为 NPC 卡的 `vendetta` 子对象；`arcs` 成为 NPC 卡的 `personalArc` 子对象；势力归属、地盘、声望与人物网络内聚在同一域（内部按文件模块化：`npc/`、`factions/`、`relations/`，单清晰 slice）。                                                           |
| **`tactical`（现场态势与交火域）**            | `stealth` 和 `tension` 各自维护一套 `sites[loc]` 四级暴露度；`combat` 塞了不属于自己的伤口和流言                                          | 彻底删除 `stealth`，唯一真相源 `sites[loc].exposure`；`combat` 只管交火敌群、战利品与监控录像证据；伤势统一发往 `body`，流言统一发往 `worldSim`。                                                                                                                 |
| **`worldSim`（统一城中演化域）**              | `threads` 与 `city.events` 双写同步；`combat.rumors` 与 `city.rumors` 两套流言                                                            | 删除 `city.events` 镜像，以 `threads` 为全城唯一局势账本；合并两套流言为单一带跨区扩散/走样能力的 `rumors` 表；保留新闻快讯与双轨推演游标。                                                                                                                       |
| **`memory`（统一叙事记忆域）**                | 承诺/计划/伏笔散落在 `memory.anchors`、`notes`、`world.deadlines`、`chronicle`、`fallout` 五处                                            | 全部收口为 4 层结构化记忆：① `working`（本场提要 + 近期后果 `fallout`）；② `anchors`（带 `visibility: "player" \| "gm"` 和可选 `dueAt`——彻底取代 `notes` + `deadlines`）；③ `scenes`（单场摘要）；④ `chapters`（阶段长线章节摘要 + 结局标记，取代 `chronicle`）。 |
| **死代码彻底清除**                            | `systems/dice/`、`legends.ts`、`state.ts` 僵尸壳、`CommandProposal.legacy` 历史数字迁移、`migrateLegacyPhoneContacts`、`turnlog` 废弃字段 | 伤害档位/隐匿度常量迁入 `packages/core/src/shared/physical.ts`，其余僵尸文件与兼容分支一键删除。                                                                                                                                                                  |

> **向后平稳保护**：`projectState()` 对 `apps/web` 输出的 `PlayerView` 结构保持语义稳定，前端仅需极少量字段微调（如有）即可全部跑通，**不破坏任何现有界面与交互**。

---

## 四、终态 LLM 协议架构：从「85 指令手搓」到「TurnDelta + 确定性编译器」

这是**彻底释放模型潜力（强模型更稳、弱模型质变、Token 降 75%）**的灵魂设计：

### 1. 彻底隔离「模型输出协议」与「内核原子指令」

```
                     ┌──────────────────────────┐
                     │ 定稿正文 + 玩家输入 + 状态 │
                     └────────────┬─────────────┘
                                  ▼
                ┌──────────────────────────────────┐
                │ 动态领域激活器 (Domain Router)     │  ← 1ms 确定性扫描正文+状态
                │ 仅激活本轮真正涉及的 2–5 个抽取域   │     (闲聊仅激活 core + npcs!)
                └─────────────────┬────────────────┘
                                  ▼
                ┌──────────────────────────────────┐
                │ LLM ④ 语义抽取 (Strict JSON)      │  ← 固定顶层 Schema，无开放对象
                │ 输出声明式 TurnDelta（允许写中文名）│     Prompt 从 37K → 5K–9K tok!
                └─────────────────┬────────────────┘
                                  ▼
                ┌──────────────────────────────────┐
                │ 确定性实体解析 & 依赖编译器         │  ← 本地模糊/精确解析人名/物名/地名
                │ TurnDelta → EventPlan + Commands │     自动推导 $action 依赖与事件分组
                └─────────────────┬────────────────┘
                                  ▼
                ┌──────────────────────────────────┐
                │ 内核事件事务引擎 + 现金/规则核验    │  ← 现有严格原子事务 100% 保留
                └──────────────────────────────────┘
```

### 2. 为什么这套设计是一劳永逸的？

1. **彻底干掉 6,000 token 的全量【物品表】【义体表】**：
   - 抽取阶段只给模型看「当前在场/背包/装备/商家现货/正文提到的候选实体清单（通常 < 30 项）」；
   - 模型在 `TurnDelta` 里直接写中文名或 id，编译器用增强版 `EntityResolver`（唯一精确匹配 + 别称 + 局部上下文消歧）自动解析为规范 id；找不到且标记为新物品时自动生成新 `definition`。
2. **原生 `strict` / `responseSchema` 全供应商 100% 生效**：
   - `TurnDelta` 不再有开放的 `changes: Array<{ type: string, [key: string]: unknown }>`，每个按需激活的域都有**全封闭强类型 JSON Schema**；
   - Gemini（`responseSchema` + `propertyOrdering`）和 OpenAI（`json_schema`）都能发挥 100% 受约束解码威力，JSON 语法错误率直接归零。
3. **自动事件分组与 `$action` 依赖编译**：
   - 模型只需如实汇报各域变化（必要时在单条项上标 `dependsOnMainAction: true`），编译器自动按领域独立性拆分成独立事务事件组（比如 `npc.met`、`npc.doing`、`worldSim.told` 永远独立成组，绝不会因为交易失败被误伤连坐！）。
4. **未来新增任何游戏机制都不再撑爆 Prompt**：
   - 因为抽取按正文内容动态组装域 Schema，即使以后加第 15、16 个扩展域，普通回合的抽取上下文也永远恒定在 **5K–8K token**。

---

## 五、终态回合执行管线：快慢分离 + 导演节拍 + 事前预结算

### 1. `turn.ts`（3,404 行）彻底拆分为 7 个清晰模块

```
packages/core/src/narrator/
├── pipeline/
│   ├── router.ts          # 1ms 快/慢判断路由 + 正文驱动抽取域路由
│   ├── judge-stage.ts     # ① 轻量/完整导演判断（含 beat / voiceCues / continuityPins）
│   ├── preflight-stage.ts # ② 事前硬预结算（交易报价/出行/加速/黑客拓扑/门禁/用物）
│   ├── narrate-stage.ts   # ③ 流式正文演出 + 思考分离 + 声纹与锚点注入
│   ├── extract-stage.ts   # ④ 按需 TurnDelta 抽取 + 修复回退
│   ├── compile-delta.ts   # ⑤ 确定性实体解析 + TurnDelta → EventPlan/Commands 编译器
│   ├── settle-stage.ts    # ⑥ 事件事务结算 + 现金核对 + 记忆写入
│   └── postturn-stage.ts  # ⑦ 后台异步双轨场外推演 + 场景归档摘要（独立入口）
└── turn.ts                # ~220 行纯编排入口（支持断点恢复与取消）
```

### 2. 回合执行时序革命

```
玩家发输入
  ├─ [1ms] router.ts 判定路径
  │     ├─ 日常闲聊/无硬检定 → 轻量导演步（~3.5K tok, 1–2s：只出 read/ooc/recall/beat/voiceCues）
  │     └─ 涉及交易/战斗/黑客/出行/高危 → 完整裁决步（含物理硬阻挡、ruling、buy、counterHack）
  ├─ [1ms] preflight-stage.ts 事前预结算
  │     └─ 交易报价/出行耗时/开加速/黑客权限/门禁检查一次性算定，写入【本轮已定物理事实】
  │        （如需大额确认，直接弹 confirmSpend，绝不先写正文再打架）
  ├─ [流式] narrate-stage.ts 正文演出（遵守酒馆预设原样顺序，零干扰文风）
  ├─ [2–4s] extract-stage.ts + compile-delta.ts + settle-stage.ts
  │     └─ 仅激活本轮涉及域（~6K tok）→ 严格 JSON → 编译落盘 → 立刻返回 done + choices 解锁输入！
  └─ [后台异步，不阻塞玩家] Runtime BackgroundQueue
        ├─ 准备共享「世界脉动（World Pulse）」快照
        ├─ 并行：⑥ 宏观局势推演 + ⑥ 人物社交推演 + ⑦ 场景归档摘要 + 向量索引预热
        ├─ 冲突消解（同人物生死/地点/局势阶段以可验证事实优先，冲突记诊断不覆盖）
        └─ 乐观锁提交补丁（若期间玩家已发新轮，自动平滑顺延至下轮前合并，零竞态零丢数据）
```

### 3. 配套升级：导演质量 + 因果闭环 + 缓存打通

1. **导演三锚点（零副作用于酒馆预设）**：
   - `beat`（本轮悬念收束点，防抢戏/替玩家发言）
   - `voiceCues`（在场人物本轮最该带出的 1 条口癖/小动作/心事，防 20 轮后人物趋同）
   - `continuityPins`（1–3 条必须守住的物理连续性细节，如伤势/持械/现场破损）
2. **因果闭环落地（整合 `mechanics-linkage-world-simulation.md`）**：
   - 重大已结算事件（委托结局、有卡人物伤亡、公开势力火拼、重大入侵/监控入库、长期未还债/未履约）由代码自动写入带溯源 ID 的**局势触发器**；
   - 后台共享「世界脉动」驱动宏观 + 社交两路生成真实延迟后果（短信/来电/街头走样传闻/N54 快讯/NPC 避风头/商家断货），并严格维持「幕后真相 / 公开传闻 / 某 NPC 已知 / 玩家已知」四层知情边界。
3. **三协议真前缀缓存**：
   - **Gemini**：修正 `semiStaticSystem` 导致显式 `cachedContent` 从第 2 轮起被跳过的问题——将纯静态前缀锁入 `cachedContent`，半静态前情与滑窗历史按步长稳定放入 `contents` 首段（保留酒馆预设全部深度与 `assistant` prefill）。
   - **Anthropic & OpenAI**：抽取静态指令大幅精简且按域稳定排序，配合现有步长滑窗，前缀缓存命中率拉满。

---

## 六、分阶段实施蓝图（6 个原子阶段，每阶段独立可验收、全绿可提交）

为保证这么大规模的重构**零失控、随时可回滚、每一步都能直接玩、每一步 `pnpm check` + `pnpm eval --offline` 全绿**，严格按以下 6 阶段推进：

### Stage 0：冻结基线 + 清理历史死代码（低风险热身）

- 将当前工作区已验证通过的改动打一个干净基线 commit。
- 清除明显死代码与残留：
  - 迁出 `systems/dice/` 常量至 `shared/physical.ts`，删除 `systems/dice/` 与 `legends.ts`、`dice.ts`、`tension.ts` 空壳门面；
  - 清理未使用的 `state.ts`（`CareerState` / `EdgeLedgerState` 假壳）与 `turnlog.ts` 废弃注释字段；
  - 引入存档显式 `schemaVersion: 2` 声明（先保留 v1 升级过渡或直接切换并给出清晰报错）。
- **验收**：`pnpm check` + `pnpm eval --offline` 43/43 全绿。

### Stage 1：拆解 `turn.ts` 巨无霸 + 引入 `TurnDelta` 语义抽取编译器（**最先见到准确率与 Token 质变**）

- 将 3,404 行 `turn.ts` 拆分为 `narrator/pipeline/*` 7 个干净模块。
- 建立 **正文驱动领域路由器 (`router.ts`) + `TurnDelta` 强类型 Schema + 增强版 `EntityResolver` + `compile-delta.ts` 编译器**。
- 先编译对接现有内核 Command，立即实现：
  - 抽取 Prompt 从 **37K → ~6–9K token**（移除全量物品/义体表，按需裁剪域 Schema）；
  - 19 条碎片 NPC 指令对外收敛为统一声明式 `npcs[]` 补丁；
  - Gemini & OpenAI 全线启用封闭式原生 `json_schema` / `responseSchema`。
- **验收**：实测首轮/战斗/交易/多人场景抽取 token 与编译输出，`pnpm check` + `pnpm eval --offline` 全绿。

### Stage 2：快慢路径分离（**最先见到速度与体感质变**）

- 拆解 `runtime/game.ts` 中回合提交与后台任务职责，新增带乐观锁的 `BackgroundWorldWorker`（每存档串行互斥，与玩家新回合无缝协作）。
- 将 **⑥ 场外双轨推演** 与 **⑦ 场景归档摘要** 移出回合同步阻塞路径，改为 `commit` 后异步落盘并推送前端实时更新事件。
- 在 `judge-stage.ts` 落地 **1ms 快路径路由器**：纯闲聊回合走 ~3.5K token 极简导演步，必要时 `needsFullJudge` 自动无缝升级。
- **验收**：普通对话回合实测端到端等待时间、并发发下一轮与后台落盘冲突恢复验证、读档重放一致性验证。

### Stage 3：Domain 层大合并 · 第一批（物理、身体与商业供应链彻底解耦）

- **`body` 域落地**：合并 `health` + `combat.wounds/scars` + `world.blackLace` + `humanity` + `psychosis` + `trauma`；移除 `combat.wound`/`combat.treat`。
- **`tactical` 域落地**：合并 `stealth` 入 `tension`（唯一 `exposure` 真相源），精简 `combat` 至纯交火/战利品/监控录像。
- **`commerce` 域落地**：合并 `commerce` + `logistics` + 商店/诊所两套经营与补货单，彻底拔除 `withClinicOperations` 补丁，打破 `cyberware` 12 依赖死结。
- **`inventory` 域统一物理容器**：合并 `safehouse` + `travel` + 散落义体零件放置为统一 `ContainerId` 模型。
- 保持 `PlayerView` 对前端接口平稳，同步更新 `compile-delta.ts` 与 `tools/` 评估集。
- **验收**：拓扑依赖图验证（严格 4 层无环）、全量 UI 动作基线、存档导出/导入重放、`pnpm check` + `pnpm eval --offline`。

### Stage 4：Domain 层大合并 · 第二批（社会、演化、治安、记忆终态收官）

- **`society` 域落地**：`nemesis` 与 `arcs` 收归 NPC 卡附属域，与 `factions` 形成清晰社会域。
- **`worldSim` 域落地**：合并 `threads` + `city` + `combat.rumors`，彻底删除 `city.events` 双写镜像，统一跨区走样流言引擎。
- **`memory` 域落地**：合并 `memory` + `notes` + `chronicle` + `fallout` + `world.deadlines` 为 4 层统一记忆域（含 `visibility: "player" | "gm"` 锚点）。
- **`law` / `jobs` / `netspace` / `character` 域收拢**：
  - `heat` + `ncpd` → `law`
  - `jobs` + `sidegigs` → `jobs`
  - `hacking` + `shards` + `braindance` → `netspace`
  - `character` + `economy`（仅个人钱包）→ `character`
- **至此达成 14 核心域、0 冗余双写、0 历史补丁的终态完美架构！**
- **验收**：依赖分层校验、`pnpm check` + `pnpm eval --offline` + 完整视觉自检（Playwright）。

### Stage 5：叙事质量巅峰 + 世界因果闭环 + 缓存打通（终态打磨）

- 导演三锚点（`beat` / `voiceCues` / `continuityPins`）全面接入 `judge-stage` → `narrate-stage`（严守酒馆预设不干涉文风约束）。
- 扩展 `preflight-stage` 事前硬预结算（出行/交易/开加速/黑客拓扑/门禁/用物），大幅消灭“正文与账目打架”。
- 落地 `mechanics-linkage-world-simulation.md` 核心因果闭环（共享「世界脉动」+ 委托/伤亡/势力/商家余波 + 四层知情差博弈）。
- 修通 Gemini 显式前缀缓存持续命中 + Anthropic/OpenAI 前缀缓存优化。
- **验收**：长局模拟（连跑多场景+委托+战斗+交易+场外推演）、实测 token/延迟/缓存命中对比、全量 `pnpm check` + `pnpm eval --offline` + Playwright 界面全功能视觉核验。

---

## 七、终态指标预期对比

| 维度                           | 当前现状                             | 终态 v2.0 架构                                      |
| ------------------------------ | ------------------------------------ | --------------------------------------------------- |
| 系统/切片数量                  | 34 个系统 + 多个散落门面             | **14 个高内聚域（4 层严格 DAG）**                   |
| 最大单系统依赖数               | `cyberware` 12 个依赖（含循环补丁）  | **≤ 4 个单向依赖，零补丁**                          |
| 模型需理解的指令数             | 85 条原子指令（含 20 条碎 NPC 指令） | **声明式 `TurnDelta`（常规仅激活 2–5 个封闭子域）** |
| ④ 抽取 Prompt 体积             | **37,049 token**（爆 32K 窗口）      | **5,000–9,000 token（-75%+）**                      |
| ① 判断 Prompt 体积（常规对话） | **16,516 token**                     | **~3,500 token（快路径 -78%）**                     |
| 单轮正文后解锁输入等待         | 15–30 秒（串行阻塞 抽取+场外+摘要）  | **2–4 秒（场外与摘要全异步后台）**                  |
| 核心编排文件复杂度             | `turn.ts` 3,404 行单文件             | **7 个 200–450 行职责清晰模块**                     |
| 同类事实双写/重复数            | 10 处重灾区                          | **0 处（铁律 1 唯一真相源）**                       |
| 原生受约束 JSON 解码           | 抽取因开放对象无法完整约束           | **100% 封闭 Schema，Gemini/OpenAI 全生效**          |

---

## 八、风险控制与决策点

1. **旧存档策略**：按 `AGENTS.md` 约定不维护复杂多版本迁移层。Stage 3/4 更改 slice 结构时同步升级存档 `schemaVersion: 2`，打开旧 v1 存档时给出明确友好的提示（而非静默错乱或崩溃）。
2. **工坊包与内容数据兼容**：`packages/content` 与工坊包（`WorkshopPackSchema`）的静态内容格式（物品/义体/人物/地点/势力/开场）保持完全兼容，**用户已发布的角色卡、预设、世界书和工坊包不受影响**！
3. **视觉与交互稳定性**：因为 `apps/web` 全程通过 `PlayerView` 读取数据，整个重构期间前端布局、主题与交互完全保持稳定，仅在 Stage 2 新增一个极轻量的「后台世界更新中」状态指示（不改动现有布局）。
