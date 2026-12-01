# 终态重构计划：极致精简上下文 × 正文质量跃升 × 弱模型高可靠抽取 × 干净 14 域内核

> **状态**：Phase 0–4 核心目标已全部落地并过门禁，正式合入 `main` 发布 `v1.2.0`（2026-12-01）：包含 14 域独立内核（删除 1,013 行 `codec.ts`、`newGameWorld` 18.5–22ms）、上下文减半与正文提质、弱模型稀疏抽取容错与思考强度控制、通透毛玻璃遥测 HUD、旧档备份/提取角色重开引导、以及建档义体/行装装配交互优化。
>
> **本次落地实测变化（同条件首轮 0 历史采样）**：
> - **③ 正文 (`narrate` 无预设)**：`14,429 → 7,178 tok`（**-50.3%**，其中 `system` `8,736 → 3,201 tok`，`user` 砍掉未涉委托的中间人简介冗余与多余时间线节点）
> - **③ 正文 (`narrate` 有预设)**：`13,248 → 6,454 tok`（**-51.3%**，`system` `7,616 → 2,538 tok`，`cyberpsychosis` 改为按高压负荷/症状动态激活）
> - **① 判断 (`judge` full)**：`16,130 → 9,830 tok`（**-39.1%**，原生 schema 与 fallback 彻底分离，且 Full Judge 统一改走 `auxiliaryContext` 核验视图）
> - **④ 抽取 (`extract`)**：`system` `1,280 → 639 tok`（**-50.1%**），总文本 `3,606 → 2,689 tok`，fallback `user` 稀疏化（`?` 取代 `|null`）压至 `3,785 tok`，整包估算 `7,397 → 6,480 tok`；新增无损引文比对、稀疏省略/单对象数组/空域容错、旁枝逐条隔离、隐式因果依赖推导、稳定档位 `cacheKey`、`thinkingLevel: "off" | "minimal"`（含 Gemini 2.5 Pro 最低 `128` 与 `o1/o3/o4` 安全回落）及长思考零正文诊断；实机实测**单次一次通过**。
> - **14 域内核重构与性能（`domains/codec.ts` 1,013 → 0 行）**：拆分为 `values.ts` / `validate.ts` / `mapping.ts` / `query.ts` 四份职责清晰模块，消除 4 处重复字段表并保留 `save-migration.ts` 14↔34 往返零偏差；性能全面反超 pre-14 基线：`newGameWorld` `115.6 ms → 18.5–22.1 ms`（SHA256 `06f8942d45813796` 逐字节一致）、`advance 1m` `0.813 → 0.053 ms`（15x）、`advance 60m` `0.604 → 0.110 ms`（5.5x）、`money` `0.101 → 0.036 ms`（2.8x）。
> **三大核心目标**：
1. **尽量减少上下文**：砍掉叙事/判断/抽取中 50%–65% 的机制噪音与重复协议，降低费用、加速首字、提升长局缓存命中率；
> 2. **优化正文质量**：把 5,000+ token 的“游戏规章说明书”请出叙事提示词，把注意力与文风空间还给人物、故事与酒馆预设；
> 3. **大幅提高弱模型抽取成功率**：彻底重构面向模型的抽取协议与容错边界，解决嵌套深、全量填 `null`、标点敏感、连坐失败与长思考停滞 6 大根因。
>
> **前置基线**：承接 [architecture-v2-clean-overhaul.md](architecture-v2-clean-overhaul.md) 及 [2026-11-30 实施记录](architecture-v2-implementation-20261130.md)；所有优化数字均以本地真实实测为基线，绝不靠删减人物口吻、知情边界或世界事实来凑体积。

---

## 一、实测基线诊断（2026-12-01 实时采样）

在当前代码（首轮零历史、62 token 简单对话「看看四周、问酒保有什么喝的」）下直接调用 `@cp/core` 构造器实测：

| 阶段                          |                     当前首轮体积（0 历史）                     | 占比最大的水分/噪音块（实测）                                                                                                                                                            |              目标体积（0 历史）               |   降幅   |
| :---------------------------- | :------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------: | :------: |
| **③ 正文 (`narrate` 无预设)** |                         **14,429 tok**                         | 16 个常驻机制规则模块 `~5,100`（仅 `【规则：人物】` 就占 `1,567`、`【规则：义体】` `796`）；`【夜之城固定地点表】` `642`；`user` 里 `【2077 世界时间线】` `701`；不在场人物冗余 `~1,000` |              **5,000–6,200 tok**              | **-58%** |
| **③ 正文 (`narrate` 有预设)** |                 **13,248 tok**（不含预设自身）                 | `system` 仍高达 `7,616 tok`（全塞机制规则与地点 ID 表），严重稀释酒馆预设文风                                                                                                            |    **3,800–4,800 tok**（`system ≤ 2,200`）    | **-65%** |
| **① 判断 (`judge` full)**     |                         **16,130 tok**                         | `【输出格式】` `4,346`（原生 schema 模式也重复发全文）；16 个常驻规则 `~3,700`；固定地点表 `642`；完整 `situation()` `5,020`                                                             |              **5,500–7,000 tok**              | **-60%** |
| **④ 抽取 (`extract`)**        | **7,397 tok**（62 tok 正文！）<br>交易实测 **8,998–9,866 tok** | 正文只占 **0.8%**；原生 Schema `3,529`；fallback 压缩语法树文档 `7,073`；`EXTRACT_REVIEW` `250` 诱发长思考停滞                                                                           | **2,800–4,800 tok**（日常 ≤ 3.5K，交易 ≤ 5K） | **-55%** |

### 弱模型抽取成功率低的 6 个直接代码根因

1. **全量 `null` 填表地狱（[wire-codec.ts](../../packages/core/src/narrator/semantic/wire-codec.ts#L197-L203)）**：为了迁就 OpenAI `strict: true`，把所有可选字段统统强制改成 `required + nullable`。弱模型每写一条简单事实都要手工补齐几十个 `null`，漏写一个键或写成 `{}` 立刻 `strictObject` 整包拒收。
2. **三到四层嵌套 + 4 个抽象 DAG 控制字段（[turn-delta.ts](../../packages/core/src/narrator/turn-delta.ts#L108-L135)、[compile-delta.ts](../../packages/core/src/narrator/pipeline/compile-delta.ts)）**：弱模型不仅要把字段精准塞进 `facts[i].commerce.offers[0]` / `facts[i].npcs[0].met`，还要同时搞对 `causedBy`（逐字复制前序 `evidence`）、`dependsOnMainAction`、`afterPrevious`、`atomicWithPrevious` 四个布尔/引文组合，极易把字段写错层级或标错依赖。
3. **裸 `includes` 逐字引文校验（[extract-request.ts](../../packages/core/src/narrator/pipeline/extract-request.ts#L269)）**：直接用 `!extractNarrative.includes(quote)`，连同仓 [scene-memory.ts](../../packages/core/src/narrator/scene-memory.ts#L157) 已实现的无损标点/空白归一化 `normalizeEvidenceText` 都没复用——弱模型把中文引号 `“”` 写成 `""` 或省略号写成 `...` 就直接整轮判死刑。
4. **7,073 token 自创符号 DSL 文档 + 零骨架示例**：非 OpenAI 官方端点（大多数弱模型、Flash、DeepSeek、Qwen、中转站）走 `json_object` + 7K token 密集压缩符号语法树，没有极简 JSON 骨架示范，弱模型极易读晕。
5. **“连坐制”一票否决 + 脆弱的 JSON Pointer Patch 修复（[builder.ts](../../packages/core/src/narrator/pipeline/builder.ts#L694-L715)）**：哪怕核心钱货和时间完全抽对，只要一条无关紧要的旁枝记录（`note` / `doing` / `choices` / `observations` / 空 `facts` 项）格式有瑕，整包校验失败，随后让弱模型去写成功率极低的 `{"patches":[{"path":[...]}]}` 补丁。
6. **`EXTRACT_REVIEW` 诱发推理模型长 CoT 停滞（[extract.ts](../../packages/core/src/narrator/prompts/extract.ts#L31-L34)）**：显式要求模型提交前“逐项核对原文依据、目标身份、允许操作、新值类型、变化幅度及联动字段，沿实际发生顺序检查执行后的结果”，在思考模型上直接诱发高达 8,993 字符的 reasoning 死循环，0 正文超时。

---

## 二、分阶段实施路线图（按“体感与收益从高到低”排序）

### Phase 0：工作区资产化与原子切分提交（先立安全网，零逻辑改动）

- 将当前已过离线门禁（`pnpm check` / `offline 43` / `build` / 5,782 项差分）的混合工作区按 5 个主题做清晰原子提交，并打基线标签 `v2-baseline-clean`，确保后续每一步都可独立二分与回滚。

---

### Phase 1：弱模型抽取革命——扁平稀疏协议 × 智能容错 × 去思考停滞（最高优先级）

**目标**：让 Flash / Qwen / DeepSeek / Haiku / 4o-mini 等弱模型单次一次通过率大幅提升、常规抽取压至 **2.8K–4.8K token**、彻底消灭 8K 思考 0 正文超时，并让 `extract` 吃上跨回合前缀缓存。

#### 1.1 协议从“四层嵌套 + 全量 `null`”改为“扁平稀疏 + 自动推导依赖”

- **双模 Schema 输出（不再让弱模型为 OpenAI `strict` 买单）**：
  - 仅在真正发送 OpenAI 官方 `strict: true` 时使用全字段 nullable 封闭格式；
  - 对所有非 strict 端点（`json_object`、Gemini、Anthropic、弱模型、中转站），**改为稀疏省略模式（Sparse Mode）**：没发生的领域和可选字段直接**不写**，不再要求手填几十个 `null`！
- **消灭 3 个高错误率 DAG 布尔字段**：
  - 从模型协议中移除 `causedBy`、`afterPrevious`、`atomicWithPrevious`（这些是内核事务引擎的实现细节，根本不该让弱模型填！）；
  - 模型只按**正文发生顺序**输出扁平的事实/动作数组，仅在明确属于主行动收益且可能受阻时可选标 `onAction?: boolean`（缺省默认 `false`）；
  - 由确定性编译器 [compile-delta.ts](../../packages/core/src/narrator/pipeline/compile-delta.ts) 根据**领域因果规则自动生成事件分组与依赖**：
    - `npc.create` 自动成为同轮所有引用该 NPC 动作的前置；
    - `commerce.offer` 自动前置同对交易 `trade`；
    - `world.location` 抵达自动前置同地交易/交接；
    - `item.gain` 自动前置 `weaponHold`；
    - `npc.met` / `memory` / `relation` / `doing` / `learn` / `note` 天然独立成组，绝不被交易或战斗失败连坐。
- **支持扁平动作列表（或 2 层极简结构）+ 确定性前置规整**：
  - 在 Zod 严格校验**之前**新增 `coerceWeakModelExtract()` 纯确定性无损规整层：
    1. 自动剔除无实际变化的空 `facts` 项与多余的 `null` / `{}` / `[]` 噪声键；
    2. 自动把模型错放到根对象的已开放领域归位进 `facts`；
    3. 自动把“期望数组却给了单对象”（或“期望单对象却包了 1 元素数组”）无损规整；
    4. 自动修剪枚举值前后空白、容忍常见大小写与中英文标点；
    5. 把 `normalizeChangeIds`（中文名/别称 → 规范 ID）前移到严格校验之前，避免“写了对的中文名却因 ID 格式先被打回”。

#### 1.2 无损引文比对 + 核心/旁枝分级容错（彻底取消“连坐制”）

- **统一无损引文校验**：[extract-request.ts](../../packages/core/src/narrator/pipeline/extract-request.ts#L269) 与 `domainRequests` / `actionOutcomes` 统一复用 `normalizeEvidenceText`（统一全半角标点、中英文引号、破折号、省略号与空白）；并支持长句拆句后的子句匹配，不再因一个逗号或引号把整轮毙掉。
- **核心账目 vs 旁枝记录分级容错**：
  - **硬账目**（`world` 时间地点、`transactions` 钱货、`cyberware`、`damage`/`combat`、`actionOutcomes`、`cashSettlement`）：保持严格核验，绝不静默出错；
  - **旁枝与展示数据**（`choices`、`observations`、`note`、`doing`、`sceneMemory.anchors` 单条）：改为**逐条独立校验**，单条不合格直接跳过并记录到 `notes/dropped`，**绝不触发整包失败或昂贵的整包 repair**！
- **替换脆弱的 JSON Pointer Patch 修复**：
  - 真正触发有限修复时，不再让弱模型写 `{"patches":[{"path":[...]}]}` 指针数组；改为把**出错的那 1–2 条子对象**单独拎出来（< 300 token）让模型直接重输出那一条合法对象，成功率远高于写路径补丁。

#### 1.3 稳定 5 档域包（Contract Tiers）+ 极简示例 + 去 CoT 诱发

- **收敛为 5 个稳定正交档位**（跨同类型回合 `system` + `schema` + `cacheKey` 100% 一致，打通 `extract` 前缀缓存，保留 `domainRequests` 单次扩域）：
  1. `tier-social`（世界时钟 + NPC 见面/关系/记忆/手机 + 场景记忆 + 选项，目标 **~2.8K–3.5K tok**）
  2. `tier-commerce`（+ 交易/报价/物件/义体服务/枪匠，目标 **~4.2K–5.0K tok**）
  3. `tier-tactical`（+ 战斗/警戒/伤势/神经/事件/警情，目标 **~4.5K–5.5K tok**）
  4. `tier-netspace`（+ 潜网/芯片/超梦/事件，目标 **~4.2K–5.0K tok**）
  5. `tier-combined`（复合高危或扩域重抽时按需合并）
- **重写精简抽取提示词**：
  - 彻底删除 `EXTRACT_REVIEW` 自审清单，改为 3 行极简直接指令，禁止模型在思考链里逐项模拟结算；
  - 为 `json_object` / 弱模型路径提供 **10 行精炼通用骨架模板**（无具体业务内容，只展示层级形状），替代 7,000 token 的压缩符号 DSL；
  - 压薄 `settlementFacts`（剔除空字段与当前 Tier 无关的元数据）。
- **全协议思考强度关闭支持**：
  - `Profile.thinkingLevel` 扩展支持 `off` / `minimal` / `low` / `medium` / `high`；Gemini 2.5 `off` 映射 `thinkingBudget: 0`，OpenAI 兼容思考模型显式映射 `reasoning_effort`，并在“长思考 0 正文”时输出清晰诊断。

**Phase 1 验收门禁**：
- `pnpm check && pnpm eval --offline` 全绿；
- 离线抽取体积：日常 **≤ 3.5K tok**，确切交易 **≤ 5.0K tok**；
- 弱模型专项验证（模拟弱模型典型错误：漏 `null`、全角半角引文差、单对象未包数组、字段写错层级、单条 `choices`/`note` 畸形）：一次确定性规整+解析通过率显著提升，硬账目准确性零退化；
- 真实模型连续测试：日常 + 交易 `extract` 0 次思考停滞、同 Tier 连续回合 `cachedInputTokens > 0`。

---

### Phase 2：极限瘦身 `narrate` 与 `judge` 上下文 + 正文质量系统升级

**目标**：把叙事提示词从“14K 游戏规章手册”瘦身为“5K 高浓度故事舞台”；把 Full Judge 从 16K 压到 ~6K；明显提升正文文笔、角色鲜活度与酒馆预设服从度。

#### 2.1 给 `narrate` 动大手术：把 5,100 token 机制说明书请出叙事 `system`

1. **重构 `ALWAYS_ON_MODULE_IDS` 的 `narrate` 视图（`5,100 tok → ≤ 1,200 tok`）**：
   - 逐个清理 16 个常驻模块的 `narrate` 段落：
     - **彻底删除与 `BASE_CONSTRAINTS` 重复的车轱辘话**（例如“信息隔离”“不替玩家开口”“死了的人不出场”在 `BASE_CONSTRAINTS`、`NARRATE_STAGE`、`npcRules.narrate`、`cyberwareRules.narrate` 里重复了 4 遍！）；
     - **把非叙事的机械细则迁出 `narrate`**：`npcRules.narrate`（当前 `1,567 tok`！）里的“帮派电子战编组模板”“建卡属性规矩”迁入按需场景/判断；`cyberwareRules.narrate`（`796 tok`）里的“买实物/开始手术/安装完成时间累加、界面校准不重收费、行为芯片四态切态日志”全交给 `preflight` + `【本轮已定的事】` 一次性落地，平时根本不出现；
     - **以下模块改为按需进入 `user`，不再常驻 `narrate` `system`**：`jobs`（无活跃/待接委托时不带）、`safehouse`（不在住处且未提留置时不带）、`arcs`（无解锁活跃心事时不带）、`cyberpsychosis`（神经负荷正常且无症状时不带）、`merchant`（不在店内且未提交易时不带）、`notes`、`chronicle`、`events`、`habits`、`reputation`。
   - **保留的纯叙事精髓**：`BASE_CONSTRAINTS`（精炼至 ~450 tok）+ `NARRATE_STAGE`（精炼至 ~150 tok）+ 精炼版人物演绎/义体质感/世界因果原则（~600 tok）。
   - **结果**：启用酒馆预设时，内置叙事 `system` 从 **7,616 tok → ≤ 2,000 tok**，真正做到“世界事实由代码锚定，文风节奏完全交还给预设”。
2. **清除 `narrate` 中的无用数据表与每轮重复静态块**：
   - **`【夜之城固定地点表】`（642 tok）从 `narrate` 移除**：正文只输出中文场景描写，不需要 50 个地点的英文 slug ID 表；周边可去地点已在 `【地点】` 中以自然中文给出。
   - **`【2077 世界时间线】`（701 tok）移出每轮动态 `user`**：改为仅在当前日期邻近关键原作节点、或输入/在场人物触及对应事件时按需注入（≤ 150 tok），不再每轮全额重付 701 tok 未缓存输入。
   - **`【人物】`（1,846 tok）分层瘦身**：
     - **在场 / 同行 / 本轮点名人物**：保留 **100% 完整人设、口吻样本、诉求、底线、人情账与共同记忆**（绝对不剪，这是正文灵魂！）；
     - **不在场人物列表**：从每轮塞 20 个老面孔收紧为“仅同城区近期熟人 ≤ 6 行极简名单（仅名字+身份）”，被玩家点名时再自动展开完整卡；
     - **`【委托】` / `【相关经营入口】`**：不在商店/诊所且输入未提买卖时不展开经营入口（省 240 tok）；未活跃的远方待接单子压缩为单行标题。

#### 2.2 正面提升正文质量（从“堆禁令”转向“高信号演出引导”）

1. **减少防御性禁令，强化“戏眼”与“人物声纹”**：
   - 将零散的负向禁止条文合并精简，释放模型的注意力去读对话历史和在场人物的 `voice` + `samples`。
   - 强化导演三锚点在正文输入尾端的呈现位置（紧贴玩家输入之前，高注意力区）：
     - `beat`（本轮自然收束点，防抢戏、防替玩家推进下一步）；
     - `voiceCues`（在场人物本轮最该透出的一处口吻、习惯或隐瞒心事）；
     - `continuityPins`（本轮必须守住的 1–3 条物理连续性，如手里握着的枪、身上的伤口、刚放下的东西）。
   - 无预设模式下把 `【写作对照】`（当前 `928 tok`）压缩到 3 组最核心的极短高反差对照（~350 tok），减少模型照搬示例句式的腔调感。
2. **酒馆预设前置动态宏缓存提醒**：
   - 解析预设时检测 `head`（`depth: null`）是否含 `{{random}}`/`{{roll}}`/`{{lastUserMessage}}`，仅在 UI 给出缓存失效提醒，严守绝不改动 `prompt_order`/`role`/`depth`。

#### 2.3 给 `judge`（Full & Fast）同步瘦身

1. **`judge` 拆分原生 Schema 与 Fallback（立刻砍掉 4,346 tok！）**：
   - [judge.ts](../../packages/core/src/narrator/prompts/judge.ts#L193) 不再把 4,346 tok 的 `schemaDoc(JudgeDocSchema)` 硬塞进 `content`，对齐 `extract` 的双通道做法：原生 schema 端点只发精简指南，非原生端点才经 `schemaFallbackContent` 发送完整文档。
2. **`judge` 移除完整演出文案，统一走精简核验视图**：
   - Full Judge 同样改用精简版 `auxiliaryContext(..., "judge")`（保留全部在场人物的诉求/底线/秘密/体格/武装/物理安防，去掉 20 个无关路人演出卡与长篇文风说明）；
   - 将 `FAST_JUDGE_INPUT_TOKENS` 按窗口自适应（32K 维持 `3,500`，128K+ 放宽至 `5,500`），避免 3 个在场 NPC 的无害闲聊被踢回 Full Judge。

**Phase 2 验收门禁**：
- 重跑同条件 `measure-prompts.ts` 与 `prompt-share.ts`：
  - `narrate`（无预设）≤ 6,200 tok，（有预设）`system ≤ 2,200 tok`；
  - `judge`（full）≤ 7,000 tok；
  - `narrate` 提示词中“戏与人（人物卡 + 状态 + 历史）”占比从 < 40% 提升至 **> 65%**；
- `pnpm check && pnpm eval --offline` 全绿；人工/视觉对照 5 组典型场景（日常聊天、酒馆预设长文、高压谈判、义体碾压战斗、黑客潜入），确认正文人物口吻更鲜活、机械味明显降低。

---

### Phase 3：消除 1,013 行 `codec.ts` 三层桥接债（真正的 Clean 14-Domain Core）

**目标**：彻底拆掉“14 域存储 + 1,013 行 `codec.ts` + 34 个旧 DTO 操作模块”的过渡三层架构，把 `newGameWorld` 从 199ms 拉回 **≤ 35ms**，并让后续维护复杂度骤降。
1. **Batch 3A（先杀 O(N²) 热点）**：原生化 `world` 与 `society`（合并 `npc` + `arcs` + `nemesis` + `factions`），消除初始化 221 次全表 DTO 展开，`newGameWorld` 降至 ≤ 45ms。
2. **Batch 3B（Layer 0 收口）**：原生化 `character`（含 `economy`）与 `body`（含 `health` + `humanity` + `psychosis` + `trauma` + `blackLace`）。
3. **Batch 3C（Layer 1–2 收口）**：原生化 `inventory`（含 `safehouse` + `travel`）、`cyberware`、`commerce`（含 `logistics` + 商店/诊所）、`jobs`（含 `sidegigs`）、`tactical`（`combat` + `tension` + `stealth`）、`netspace`（`hacking` + `shards` + `braindance`）、`law`（`heat` + `ncpd`）。
4. **Batch 3D（Layer 3 收口与彻底删桥）**：原生化 `worldSim`（`threads` + `city` + `rumors`）、`phone`、`memory`（`memory` + `notes` + `chronicle` + `fallout` + `deadlines`）；**删除 `domains/codec.ts`、`domains/operation-state.ts`、34 个旧 `application/operations/` 壳与 `WeakSet` 补丁缓存**。
5. **升级 AST 架构门禁**：[tools/architecture-boundaries.ts](../../tools/architecture-boundaries.ts) 升级校验 **Layer 0 → 1 → 2 → 3 严格单向 DAG**，纳入 `pnpm check`。

**Phase 3 验收门禁**：每批独立提交 + 全量 5,782 项状态/补丁/投影差分零回归；终态 `newGameWorld ≤ 35ms`、`codec.ts` 行数归零。

---

### Phase 4：真实多模型（含弱模型）长局验收与发布封版

1. **双模型矩阵真实长局验收**（连续 6–7 轮：日常→同 Tier 缓存复测→真实交易→气隙阻断→切场战斗伤势→委托/休息触发后台双轨推演与摘要→刷新重放）：
   - **矩阵 A（强叙事 + 弱/快辅助模型）**：如强模型写正文 + Flash/DeepSeek/Qwen/4o-mini 做判断和抽取，重点统计**弱模型一次抽取成功率、修复触发率、正文后解锁秒数、缓存命中率**；
   - **矩阵 B（酒馆预设 + 世界书长局）**：验证预设文风完整保留、前置宏提示准确、连续轮次前缀缓存持续命中。
2. **前端可观测性与旧档友好引导**：
   - 生成步骤与上下文面板并排展示“估算 vs 实报 token / cached 命中率 / `firstTextMs`”；
   - 被拒收的极早旧档在 UI 提供“导出原档备份 + 提取角色信息一键重开”引导。
3. **发布终态门禁**：`pnpm check` + `pnpm build` + `pnpm eval --offline` + 真实双矩阵长局报告 + 桌面/390px Playwright 视觉验收全绿，同步更新计划状态。

---

## 三、改动前后预期收益总览

| 维度                     | 当前实测基线                           | 终态目标                                   | 核心抓手                                                                  |
| :----------------------- | :------------------------------------- | :----------------------------------------- | :------------------------------------------------------------------------ |
| **正文提示词（0 历史）** | 14.4K（无预设）/ 13.2K（有预设）       | **5.0–6.2K** / **3.8–4.8K**                | 剥离 16 常驻机制说明书与地点 ID 表，保留完整在场人设与戏眼                |
| **判断提示词（0 历史）** | 16.1K (Full)                           | **5.5–7.0K** (Full) / **2.5–4.5K** (Fast)  | 拆分 `schemaFallbackContent`（直砍 4.3K）+ 精简核验视图 + 窗口自适应 Fast |
| **抽取提示词**           | 7.4K（日常）/ 9.0–9.9K（交易）         | **2.8–3.5K**（日常）/ **4.2–5.0K**（交易） | 5 档稳定域包 + 扁平稀疏协议 + 去重 `settlementFacts`                      |
| **弱模型一次抽取成功率** | 偏低（全量 `null`/深嵌套/裸引文/连坐） | **显著跃升（目标 ≥ 95% 一次通过）**        | 稀疏省略 + 去 3 个 DAG 布尔字段 + 无损引文 + 前置规整 + 核心/旁枝隔离     |
| **抽取缓存命中与延迟**   | 实测 `cached: 0`，28s / 120s 思考超时  | **同 Tier 持续命中缓存，3–6s 稳定解锁**    | 稳定 Tiered `cacheKey` + 去 `EXTRACT_REVIEW` + 显式关闭思考               |
| **内核初始化性能**       | `newGameWorld` 199ms（慢 6.4 倍）      | **≤ 35ms**（零 `codec.ts` 桥接）           | 34 旧 DTO 操作垂直收敛进 14 原生 Domain                                   |
