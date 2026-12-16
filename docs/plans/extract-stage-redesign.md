# 抽取阶段（Extract Stage）审查与优化方案

- 状态：已完成（方案 A 完整版两批改造全部落地并通过全量验证）
- 创建时间：2026-12-16
- 完成时间：2026-12-16
- 关联代码：`packages/core/src/narrator/pipeline/extract-*.ts`、`narrative-*.ts`、`semantic/wire-codec.ts`、`block.ts`、`prompts/extract.ts`、`prompts/auxiliary-context.ts`、`packages/runtime/src/providers/json-schema.ts`

## 一、现状实测与核心问题

通过静态代码审查及对 `narrativeContract` 原生 Schema 的实测，当前 v3 `NarrativeChangeSet` 抽取架构在事务确定性、金额防篡改和断点重放上基础扎实，但存在以下 7 个结构性瓶颈：
1. **巨型单体封闭 Schema + 全量 `null` 填充（成本、延迟与兼容性三大痛点）**
   - 实测 `responseJsonSchema("extract", narrativeContract.schema, { descriptions: false })`：
     - 序列化体积 **31,866 字符（约 7,967 tokens）**，含 **472 个属性**、**102 个联合分支**、**24 种 `updates` + 13 种 `creates` 分支**、**36 个 `$defs`**。
   - **Anthropic 原生结构化输出实际已失效**：`packages/runtime/src/providers/json-schema.ts` 限制 `unions <= 16`，当前 `102 > 16` 导致每次都静默退化回纯文本 JSON + `EXTRACT_FORMAT`（10,167 字符 / ~3,054 tokens）。
   - **OpenAI `strict: true` / Gemini 原生路径被迫输出海量无意义 `null`**：`wire-codec.ts` 为兼容 `strict: true` 将所有可选字段转为必填 + `nullable`。模型仅更新一个 NPC 的 `{ met: true }` 就被迫输出 25+ 个 `null` 字段，拉高输出 token、耗时和截断概率。

2. **原生路径 `descriptions: false` 剥离字段语义，导致 OpenAI / Gemini「盲填」**
   - `extract-request.ts:38-40` 硬编码 `descriptions: false`，而原生路径又不发送 `EXTRACT_FORMAT`。
   - 实测开启 `descriptions: true` 仅增 3.5 KB（+11%），关闭却抹掉了 `holder` 前缀（`home:/vehicle:/place:`）、`character.flashback: "end"`、`injury.healsAt`、`npc.existingCard`、`choices[].source` 格式以及顶层 `clutch`/`pin`/`dropped` 的全部语义。

3. **`NarrativeDraft.commit()` 绕过 `registry` 跨系统事件联动（核心正确性缺口）**
   - `narrative-draft.ts:401-416` 直接调用 `eventsForOperation()` + `applyDomainEvents()`，不触发各操作模块的 `on:` 响应：
     - 主回合 NPC 死亡不触发 `npc.died`（宿敌不收口、商铺/诊所不歇业、势力首领不接任、委托不标失联/阵亡、悬赏猎人不更新）。
     - 主回合移动不触发 `world.arrived`（不初始化新地点商铺/诊所、不清理 `heat.hideoutSince`）。
     - 主回合战斗结束不触发 `combat.end`（不写入 `nemesis.recent`，主回合打完仗无法升宿敌）。
     - 主回合势力变更不触发 `factions.changed`（待接委托不自动撤回）；物品流失不触发 `inventory.changed`（协议芯片不自动停机）。

4. **读写域割裂：快照注入了大量不可写系统的原始状态**
   - `auxiliary-context.ts` 向 `【结算前快照】` 注入了 `hacking`、`psychosis`、`arcs`、`threads`、`shards`、`braindance`、`commerce`、`safehouse` 等大量状态，但 `NarrativeChangeSetSchema` 并未提供对应写入口，导致输入 token 浪费且变化只能退化为 `facts` / `unmodeled_detail` 死文本。

5. **Prompt 缓存命中率低**
   - 原生模式下 `system` 仅 ~1,539 tokens（低于 Anthropic 2048/4096 门槛）；
   - `user` 消息首行就是实时变化的 `{"time": ..., "location": ...}`，把本可跨轮复用的半静态数据（角色主板、已装义体、联系人表等）混在一起，导致 `user` 侧 0% 缓存命中。

6. **纠错与补查机制偏脆**
   - `missing_context` 二次补查要求模型重吐整份 `ExtractShape`，并用 `equalDomainValue` 逐字段完全比对（`preservesKnownChanges`），模型微调一条 `evidence` 或标点就会导致整轮失败。
   - `settleNarrative` 发生 `NarrativeChangeConflictError` 时虽然已有 `previous.settlementFailure` 诊断提示词，但回合内未自动尝试 1 次受控自愈，直接报错中断让玩家手动点重试。

7. **记账与创意职责耦合**
   - `choices`（创意向行动建议）与严谨记账绑定在同一次 `temperature: 0`、`reasoningEffort: "minimal"` 调用里，记账重试会连带重做选项，且选项口吻易模板化。

---

## 二、备选优化方案

### 方案 A：分域稀疏协议 + 增量补查 + 后置联动 + 1 次无感自愈（推荐优先）

在保持「单次主抽取、纯 JSON 结构化输出、全中转站兼容」前提下，消除所有硬伤：
1. **打通 `NarrativeDraft.commit()` 跨系统后置联动**
   - 对比 `base` 与 `committed` 状态 diff，确定性派发 `npc.died`、`world.arrived`、`combat.end`、`factions.changed`、`inventory.changed` 的状态响应（不跑 `tick`、不二次重演现金/伤势），统一主回合与按钮/离屏系统的世界一致性。
2. **拆平 24+13 巨型 `anyOf` 为「顶层按域分桶」协议**
   - 将单一 `updates[]`（24 分支 union）与 `creates[]`（13 分支 union）重构为少量具名顶层数组/可选对象（如 `world`、`cash`、`people`、`body`、`items`、`combat`、`society`、`facts`、`unresolved`），并将可选字段的 `nullable` 强制策略**仅限定在真正需要 `strict: true` 的 OpenAI 端点**，Gemini 与 Anthropic 保留原生可选字段：
     - 消灭 `102` 个联合分支，使 Anthropic `unions <= 16` **重新解锁原生结构化输出**；
     - 每次更新不再吐出 25–30 个 `null`，输出 token 预计下降 **50%–70%**；
     - 开启精简字段 `.describe()`（或写进统一简表），消除 OpenAI/Gemini 盲填问题，明确 `clutch`/`pin`/`dropped` 规则（或移除未使用字段）。
3. **`missing_context` 改为增量补丁**
   - 二次补查只返回针对缺失项的新增/修正条目，由代码合并入原 `shape`，不再整包重写，彻底根除 `preservesKnownChanges` 误杀。
4. **结算冲突回合内 1 次自动自愈**
   - `settleNarrative` 抛出 `NarrativeChangeConflictError` 时，在 `runExtractAndSettleStage` 内复用已有诊断 prompt 自动自愈 1 次（保持金额守卫与已确认项检查），减少玩家手动重试。
5. **快照瘦身与缓存分层**
   - 移除无写入口域的冗余原始状态（或按优先级补齐高频域写入口：`event`/`heat`、`nemesis`、`arcs`、`hacking`）；
   - 将角色静/半静态基础资料与每轮高频变动字段（`time`/`money`/`narrative`）拆段排列，提升前缀缓存命中。

### 方案 B：多工具调用（Parallel Tool Calling）替代单一大 JSON（进阶方案）

将各领域变更拆分为 **8–10 个短小工具**（`update_world`、`update_cash`、`update_npc`、`create_npc`、`change_item`、`update_body`、`update_combat`、`update_society`、`record_fact`、`set_turn_meta`），启用 `parallel_tool_calls`：
- **优势**：
  - **天然极致稀疏**：没用到的域 0 输出 token、0 `null` 字段；
  - **天然跨厂商兼容**：每个工具 schema 仅数百字节，OpenAI / Anthropic / Gemini 及主流中转站对 Tool Calling 的支持普遍好于 32KB `json_schema strict`；
  - **天然局部容错**：单个工具参数报错时仅修复该工具调用，无需整包重来。
- **代价与前提**：
  - 需要在 `packages/runtime/src/providers/` 补齐统一的 `tools` / `tool_calls` 流式协议抽象；
  - 需为不支持 `tools` 的小众/老旧中转模型保留方案 A 的 JSON fallback。

### 方案 C：正文结束并发双轨（`choices` 解耦）

可与方案 A 或方案 B 叠加：
- 正文流结束后，并发发起：
  1. **轻量 `choices` 生成**（温度 `0.4–0.6`，只需近期正文+角色特征，几百 token，秒出选项给玩家看）；
  2. **严谨状态抽取**（`temperature: 0`，专注记账与 `sceneMemory`）。
- **收益**：玩家体感等待时间明显缩短，选项更具角色特色，记账失败重试不再影响选项与创意体验。
- **权衡**：每回合多 1 次极轻辅助请求（token 极少，可做成开关或在用户配置了快模型时启用）。

---

## 三、最终推荐方案与实施节奏

**明确推荐：落地「方案 A 完整版」（暂不做方案 B，暂不默认开启方案 C）。**

### 选型理由

1. **为什么选方案 A 而不是方案 B（Tool Calling）**：本仓库面向自备 API Key、OpenAI 兼容中转站、OpenRouter、DeepSeek、Ollama 等多渠道环境。大量中转站对 `parallel_tool_calls` 的流式 SSE 拼装和 `tool_choice` 兼容性远不如纯 JSON；而方案 A 直接复用现有 4 家 provider 降级链、`parseModelJson`、断点与局部补丁修复，改造风险低、上线稳，同时能拿到几乎同等的稀疏化与提速收益。
2. **为什么暂不默认做方案 C（`choices` 并发双轨）**：每回合多发 1 次请求会额外消耗一份正文输入 token，且在限流/低 RPM 中转站更容易撞 429；方案 A 将单次抽取输出量砍半后，单次请求速度本身就会明显改善。

### 推荐分两批落地（均已完成）

- **批次 1（正确性 + 稳定性 + 省输入，零协议破坏）**
  - [x] 打通 `NarrativeDraft.commit()` 后的跨系统后置联动（`world.arrived` / `npc.died` / `health.died` / `combat.start` / `combat.end` / `factions.changed` / `job.ended` / `inventory.changed` / `cyberware.changed` / `scene.end`），并避免重复移动已显式定位的同行者。
  - [x] 恢复原生 Schema 的精简字段描述（`descriptions: true`），补全顶层 `clutch` / `pin` / `dropped` / `choices` / `sceneMemory` / `summary` / `sceneEnd` 描述，消除 OpenAI / Gemini 盲填。
  - [x] `missing_context` 二次补查改为增量补丁合并（`mergeMissingContextResolution`），兼容增量与整包返回，根除 `preservesKnownChanges` 误杀。
  - [x] `settleNarrative` 发生 `NarrativeChangeConflictError` 时，在回合内自动受控自愈 1 次（保持 `NarratorBlockedError` / `NarratorAbortedError` 直通不吞错）。
  - [x] 瘦身 `settlementFacts`：裁剪当前无写入口域（`hacking`/`psychosis`/`tension`/`arcs`/`threads`/`shards`/`braindance` 等）的冗余快照，并将半静态档案（`【角色与长期档案】`）与实时快照（`【结算前快照】`）分段排布以提升缓存命中。
- **批次 2（协议瘦身 + 厂商差异化 Wire 约束）**
  - [x] 新增 `packages/core/src/narrator/extract-wire.ts`：拆平 `updates`(24) / `creates`(13) / `facts`(3) 巨型 union 为顶层按域分桶协议（`world` / `cash` / `people` / `body` / `items` / `combat` / `society` / `facts` / `unresolved`），无损映射回内部 `NarrativeChangeSet`，`readExtractShape` 与 `preservesCashEntries` 双向兼容新旧格式。
  - [x] 按厂商区分 Wire 约束（`LlmResponseFormat.sparseSchema`）：Gemini / Vertex 与 OpenAI 非 strict 端点采用原生稀疏 Schema（保留可选字段、0 强制 `null`），OpenAI 官方 `strict: true` 继续采用全封闭 strict Schema，Anthropic 优先尝试稀疏 Schema 并保留更精简的分桶文本兜底。

### 实测对比结果

- 原生稀疏 Schema（Gemini / Vertex）：含完整描述体积 **25,307 字符**（比旧版无描述 `31,866` 还小 **21%**），**`unions`: `102 → 0`**、**`properties`: `472 → 389`**、**`depth`: `7 → 6`**、**`closed: true`**。
- OpenAI `strict: true` Schema：含完整描述体积 **30,601 字符**（仍小于旧版无描述 `31,866`），`openAiStrictSupported: true`。
- 典型回合输出体积：稀疏格式 **825 bytes** vs 全 `null` strict 格式 **1,791 bytes**（**输出减少 54%**）。
- 系统提示词：`systemNativeTokens` **1,539 → 1,216（-21%）**。
- 往返解码验证：稀疏格式、strict-null 格式、旧版 `narrativeChanges` 格式及 `preservesCashEntries` 全部通过。

## 四、针对「全靠打字推剧情」的零卡档容错方案（待确认实施）

鉴于玩家全程靠自由输入推进剧情（不依赖面板按钮），**不裁剪任何玩法写入域**（完整保留 `heat`、`vehicles`、`placements`、`behavior`、`parts`、`symptoms`、`trauma` 等全部面板联动），改为通过两层机制实现「全玩法保留 + 趋近零报错」：
1. **硬/软分层容错提交 + 确定性自动纠偏（消灭 80%–90% 整轮回滚）**
   - **硬不变量（保持严格拦截 + 自动自愈 1 次）**：玩家现金余额/消费上限冲突、已死人物复活、显式 `hard_conflict`。
   - **确定性自动纠偏（不报错直接修好）**：
     - `creates("npc")` 命中已有卡 → 自动转为对该 NPC 的更新；
     - `creates("item")` 命中已有独立物件 → 自动转为 `updates("item")`；
     - `npc.gear` / `npc.cyberware` 混入目录外 id → 过滤未知 id 并把未知物项降级写入 `facts`；
     - `creates("tie")` 缺少正文逐字证据 → 自动降级 `aPlayerKnown`/`bPlayerKnown` 为 `false` 保留关系；
     - `location` 指向未建档的新地名 → 若能确定当前城区则自动补建轻量地点，否则回退原文进 `facts`。
   - **软字段单条降级**：单条 `injury`/`symptom`/`foe`/`job`/`deadline`/`quote`/`shopStock`/`placement`/`part`/`vehicle` 定位失败或局部冲突时，单条降级写入 `facts` + `notes` 留痕，其余合法变更照常提交，不再连坐回滚整轮。
2. **主模型自动兜底 + 永不卡档**
   - 当辅助模型（`purpose: "aux"`）因格式损坏、截断或自愈后仍失败时，自动用主模型（`purpose: "narrator"`）执行 1 次兜底抽取；
   - 极端断流/双模型失败时，支持前端一键「重试同步」或「仅保留正文与确定性见面，跳过本轮复杂记账继续」，彻底杜绝卡档。

## 五、范式级根治路线对比（架构讨论）

「先自由写散文 → 再事后反推强类型状态」存在信息有损压缩、双脑分裂、正文已落屏覆水难收三个固有根因。真正从根本消除抽取故障有 3 条范式级路线：
1. **路线 1：先裁决结算，再写正文（State-First：`Resolve → Code Commit → Narrate`）** — _最契合「全靠打字 + 全精细面板 + 酒馆预设/中转站兼容」_
   - 根据玩家输入先做极短的结构化意图与结果裁决，交代码当场校验结算（冲突即刻重裁，玩家无感）；拿到 100% 合法的新世界状态后，再由正文模型专注写文学正文（不再做重型事后抽取，仅可选极轻异步记忆归档）。
   - 仓库内 `RuleModule` 本已拆分 `judge` / `narrate` 两段，架构天然适配；唯一代价是正文首字前多 1–3 秒裁决等待，且正文需遵守已定硬事实不擅自加账。
2. **路线 2：单主模型 Tool-Use Agent 循环**
   - 同一强主模型先调游戏工具结算、拿到代码实时反馈后再同上下文流式写正文；彻底消灭双脑分裂，但依赖中转站 Tool Calling 兼容且与酒馆预设冲突较大。
3. **路线 3：极简硬状态 + 纯语义记忆**
   - 仅保留极少数硬数字（钱/地点/生死/核心背包），其余全部回归自然语言记忆锚点；零故障但放弃精细 RPG 子面板自动联动。

## 六、更优终极方案：正文尾随极简白话 `<ledger>` + 查表式映射 + 软容错（已完成）

为打破「速度（0 等待流式）× 文笔/酒馆预设兼容 × 全打字全面板 × 极低故障率」之间的矛盾，采用**主模型隐藏白话流水单**架构并已完成全部落地：
- [x] **主模型正文尾随极简白话 `<ledger>...</ledger>`（流式隐藏，不展示给玩家）**
  - `packages/core/src/narrator/prompts/narrate.ts`：在 `NARRATE_OUTPUT` 末尾追加 3–8 行极简中文 `<ledger>` 约定，零 JSON、零英文 ID，仅记硬变化；若强硬酒馆预设未输出 `<ledger>`，无缝回退读取完整正文。
  - `packages/core/src/narrator/block.ts`：`StateSplitter` 升级为同时流式拦截 `<ledger>` 与 `<state>`（含跨 chunk 前缀缓冲），输出 `{ rest, narrative, block, ledger }`。
  - `packages/core/src/narrator/preset.ts`：`PRESET_META_BLOCKS` 增补 `ledger` 防御性清洗。
  - `packages/core/src/narrator/checkpoint.ts` / `checkpoint-schema.ts` / `pipeline/narrate-stage.ts` / `pipeline/extract-context.ts` / `pipeline/turn.ts`：断点持久化与透传 `ledger`。
- [x] **辅助模型查表式映射**
  - `packages/core/src/narrator/prompts/extract.ts` / `pipeline/extract-request.ts`：抽取提示词优先展示 `【正文作者本轮事实交接单】`，要求逐条对照候选表 1-to-1 映射入分桶字段，再回查正文补充逐字证据与遗漏项。
- [x] **硬/软分层容错提交 + 确定性自动纠偏（全玩法写入域完整保留）**
  - `packages/core/src/narrator/narrative-draft.ts`：新增 `degradeToFact` / `runSoft` 软降级通道，并在 `place(ref)` 中对已知当前城区下的新地名自动补建轻量地点。
  - `packages/core/src/narrator/narrative-people.ts`：重复 `creates("npc")` 自动合并并重绑 `localId`；目录外 `gear`/`cyberware` 与未命中 `ledgerSettle`/`behavior`/坏 `injury`/`symptom`/`cyberware` 更新自动降级入 `facts` + `notes`；缺逐字证据的 `creates("tie")` 自动降级为幕后关系（`aPlayerKnown: false, bPlayerKnown: false`）；保留已死人物复活/随行硬校验。
  - `packages/core/src/narrator/narrative-assets.ts`：重复 `creates("item")` 自动转为流向更新；`vehicle`/`trip`/`part`/`item`/`placement`/`shopStock` 与 `part`/`vehicle` 移除逐条 `runSoft` 容错；NPC 装备与独立物件保管者冲突按保管者为准自动清洗。
  - `packages/core/src/narrator/narrative-society.ts` & `narrative-change-set.ts`：`job`/`faction`/`quote`/`message`/`deadline`/`site` 逐条 `runSoft` 容错；`updates("foe")` 未命中 ID 降级入 `facts`，同时保留已死对手/人物复活硬校验。
- [x] **辅助模型受阻自动切换主模型兜底 1 次**
  - `packages/core/src/narrator/pipeline/builder.ts`：`call()`、`repair()`、`readExtract()` 支持按 `purpose` 选用主模型窗口与路由，避免辅助端点故障波及修复与兜底请求。
  - `packages/core/src/narrator/pipeline/extract-request.ts` & `extract-stage.ts`：辅助模型遇到可恢复异常（格式错误、截断、网络/5xx 或校正后仍领域冲突）时自动用 `purpose: "narrator"` 兜底同步 1 次，且严格不吞 `NarratorBlockedError` 与 `NarratorAbortedError`。
