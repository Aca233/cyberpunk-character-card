# 夜之城现实机制总策划案（去 RPG 数值 · 物理与社会因果驱动）

> **文档状态**：Phase 1 已完成，待推进 Phase 2 ~ Phase 6
> **最后更新**：2026-12-01
> **适用范围**：`packages/core`、`packages/content`、`packages/runtime`、`apps/web`
> **关联基线**：[architecture-perfection-plan.md](architecture-perfection-plan.md)、[remove-affinity-fact-driven.md](remove-affinity-fact-driven.md)、[mechanics-linkage-world-simulation.md](mechanics-linkage-world-simulation.md)

---

## 一、顶层设计哲学：反 RPG 数值宪章

本项目的核心魅力不是“带赛博皮的数值刷子 RPG”，而是**一个按现实物理常识、人体生理规律、夜之城社会运转逻辑自洽演进的沉浸式世界**。

### 1. 四条设计红线（坚决不做）

1. **不做血条与百分比数值公式**：不搞 `HP 85/100`、不搞“护甲减伤 30%”、不搞“喝麦斯达克回 75% 血”。伤势就是具体的解剖部位、创伤层级、是否止血/清创、是否影响行动。
2. **不做经验值、等级、属性点与技能树**：不引入 `LV.12`、刷怪涨经验、加点解锁被动技能。角色变强靠**装备与义体升级、人脉与声名积累、实战履历与情报筹码**。
3. **不做 0~100 好感条 / 声望条**：不把人际关系简化成进度条或送礼刷分（延续 [remove-affinity-fact-driven.md](remove-affinity-fact-driven.md) 路线）；关系由**共同经历的事实、未清账目/人情、利益绑定与阵营立场**决定。
4. **不做网游式冷却秒表与刷耐久条**：不给斯安威斯坦写“CD 30 秒”、不给武器写“耐久 78/100”，改用**人体与硬件的真实物理代偿**（过热、神经负荷、鼻血手抖、耐药性与戒断、术后恢复期、战损故障需送修）。

### 2. 四条现实铁律（引擎必须兜底）

1. **物理与空间铁律**：双座车坐不下五个人；摩托车后备箱塞不下十把重机枪；物理断网（Air-Gap）无线就是连不上；封锁的路段人车都过不去；昏迷濒死的同伴不会自己跟着瞬移；死掉的人不会再发威胁、派委托、分账或回短信。
2. **人体与外科铁律**：四杯咖啡代替不了睡觉；全身义体替换手术不可能一小时下地乱跑；枪伤不可能靠喷一针止痛剂凭空愈合；重伤不管会恶化；高强度超频与重度义体会真实压迫神经；极端天气没防护会真实受罪。
3. **社会与商业铁律**：热狗摊不会掏两万欧收你的导弹霰弹枪并摆上柜台卖；普通店铺不会凌晨三点半在枪战门口照常营业；背叛中间人十次不可能还照样接大单；在太平洲惹的五星暴恐机动队，不会因为你开车进市中心就自动降成四星；杀警察不能靠帮警察打三个混混洗白成“友好”。
4. **信息差与因果铁律**：主角没收到死讯前，UI 不能提前剧透 NPC 后台死亡；歧路司扫描只看到扫描那一刻的体征快照，不是终身卫星透视；蒙面遮脸与帮派伪装必须真实起效；暗巷无目击杀人不会触发全帮派心电感应；事件发生了就必须在关联系统产生真实涟漪，不能“发了事件没人听”。

### 3. 引擎与 LLM 的职责边界

- **引擎负责「客观世界与不可违背的硬约束」**：物质守恒、金钱与库存、时空可达性、生理/硬件状态演进、知情边界隔离、跨系统事件联动、裁定结果的落地拦截。
- **LLM 负责「主观演出与博弈张力」**：人物反应、战术细节、对话潜台词、气氛描写、灰色地带的定性裁定。
- **根治当前两大通病**：
  1. **“账本很细、规则很轻”**：清除“只写进提示词提醒、引擎自己却不校验或互相打架”的半成品逻辑；
  2. **“系统孤岛、事件断链”**：接通 `application/operations/*` 的跨系统事件订阅，消灭“系统 A 发生了大事，系统 B 浑然不知”的断环现象。

---

## 二、全局现存问题总览

### 2.1 分域反常识硬伤与漏洞矩阵

| 所属域                | 典型反常识问题 / 漏洞                                                                                                                                                                                                                                                            | 严重度 | 精准代码位置                                                                                                                                                                                                |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **义体/校准**         | 义体 `humanityCost` 与神经负荷完全不联动人性/精神病；校准费不交就永远不会逾期；FBC 手术 60 分钟零恢复；斯安威斯坦零代价无限开                                                                                                                                                    | P0/P1  | `systems/humanity/view.ts:13`、`systems/economy/view.ts:135-163`、`systems/cyberware/apply.ts:280-294`、`systems/cyberware/schema.ts:1042`                                                                  |
| **医疗/药物**         | `heal ripperdoc` 0 费 0 耗时随时随地满疗复活；`psycho-suppressant` 全城卖完 2 针永久绝版；急救药分级无实效；黑蕾丝代码只读不写；断肢左右臂映射错位；无法给重伤同伴用背包急救包                                                                                                   |   P0   | `systems/health/apply.ts:249-277`、`content/src/shops.ts:310-327`、`systems/world/apply.ts:105-113`、`narrator/pipeline/extract-settlement.ts:77-82`、`systems/inventory/actions.ts:189-216`                |
| **创伤小组**          | 提示词与代码地区覆盖打架；救援 0 费 0 冷却原地站起继续交火；白银剩 1 天升白金要收整月 36,000€                                                                                                                                                                                    | P0/P1  | `systems/trauma/apply.ts:39-50,126-135,199-207`、`systems/trauma/prompt.ts:12-14`                                                                                                                           |
| **经济/商业**         | 热狗摊无限现金收购 9.5 万欧导弹枪；10 万硬顶导致高价装备涨价后买不了；122 家店和 19 家诊所全年 24 小时无休且交火门口照常营业；枪匠机加工改装 0 分钟瞬成；在场服务会话离场/开战/人死后永久卡成 `active` 僵尸                                                                      | P0/P1  | `systems/inventory/trade.ts:372-382`、`systems/economy/schema.ts:30`、`systems/inventory/gunsmith.ts`、`systems/commerce/services.ts`、`application/operations/commerce.ts`                                 |
| **生活/空间**         | 4 杯咖啡 0 分钟清零疲劳；睡 5h59m 回条短信清零；露宿街头=住豪宅；车辆与安全屋全员未填 `capacity`（无限空间）；双座车塞 5 人不拦截；野外 0 分钟跨图移车/修车；封路不拦玩家；破微型车能赢超跑赛；丽姿工作站不准读自带超梦                                                          | P0/P1  | `systems/inventory/apply.ts:920-930`、`systems/world/apply.ts:166-193`、`content/src/safehouses.ts`、`content/src/vehicles.ts`、`systems/travel/vehicles.ts:312-383`、`systems/braindance/apply.ts:103-128` |
| **委托/人脉**         | **背叛雇主/搞砸委托零后果**（不降好感不结仇不拦派单）；中间人死了已发委托仍可继续结单收钱；小队搭档战死后结单照样给死人分账；克扣分成只写纯文本 `youOwe` 无金额无还债闭环；名声（`deeds`）不联动中间人与高阶黑市准入                                                             |   P1   | `application/operations/jobs.ts`、`systems/jobs/apply.ts:245-406`、`systems/character/apply.ts:26-64`                                                                                                       |
| **治安/潜行**         | 跨进市中心自动消 5 星暴恐；23:59 踩线 2 分钟消 2 星；午夜双倍消星；5 星暴恐打混混能把 NCPD 刷成友好；打架/拳赛/消音枪把地点永久锁死“交战”；暗巷无目击杀杂兵全帮派心电感应降档；`effectiveWeaponNoise`/`effectiveConcealment`/`forbidsOpenLongArms` 全是算出不用的摆设            | P0/P1  | `systems/heat/apply.ts:545-570`、`systems/ncpd/apply.ts:186-234`、`systems/combat/apply.ts:294-392`、`systems/stealth/apply.ts`、`district-laws.ts:7`                                                       |
| **黑客/宿敌**         | `ping` 1 热量直接解锁终极破解、`iceBreached: true` 首回合硬跳；Air-Gap 逻辑反转；反追踪永不触发；已死宿敌永久发威胁；增援归零永久卡住                                                                                                                                            | P0/P1  | `systems/hacking/apply.ts:493-536,590`、`narrator/pipeline/preflight-stage.ts:186-194`、`application/operations/nemesis.ts:25-33`、`application/operations/tension.ts:76-83`                                |
| **同伴/穿戴/天气**    | 昏迷/濒死的同行 NPC 在玩家移动时照样自己瞬移跟走；给同伴装义体跳过库存/设备/承载 0 分钟瞬装；**服装伪装（`factionDisguise`/`stealthTags`）零引擎消费**（穿伪装进敌对店仍被 `moodLock` 直接认出拒售）；**天气系统（酸雨/沙尘暴）全仓零系统读取**                                  |   P1   | `application/operations/npc.ts:144-151`、`systems/cyberware/actions.ts:101-133`、`systems/inventory/mood.ts`、`systems/world/weather.ts:130`                                                                |
| **信息/通讯/死亡**    | UI 按钮剧透 NPC 后台死亡；歧路司一次扫描=终身卫星监控；蒙面仍被认出通缉犯；濒死/昏迷/性偶黑屏/当面 NPC 1 分钟秒回短信；5 分钟来电极易漏接；主角死亡后 `chronicle` 不自动终结收尾                                                                                                 | P0/P1  | `systems/npc/actions.ts:55-100`、`systems/npc/body.ts:476-491`、`systems/npc/perceived.ts:77-115`、`phone-chat.ts:162-201`、`application/operations/chronicle.ts`                                           |
| **城市/线索/AI 结算** | `city` 传闻/新闻与 `logistics`/`factions.contested` 断链；`blocked` 靠 Extract 自觉勾选易绕过；凭空造目录外传说装/10 万现金；非同行 Boss 可跳过 Judge 被写死；2 字引文即过审；`confirmSpend` 浪费一轮 Judge；`rewrite` 丢记忆；40 轮记忆断崖；后台世界演进被前台回合频繁丢弃饿死 | P0/P1  | `narrator/event-settlement.ts:41-47`、`systems/inventory/apply.ts:490-603`、`narrator/evidence.ts:18-22`、`narrator/retrieve.ts:36-107`、`runtime/background-world-worker.ts:403-428`                       |

### 2.2 全事件总线断链清单（`application/operations/*` 实测）

对 `packages/core/src/application/operations/` 全部 30+ 操作模块的 `events` 与 `on` 订阅做完静态普查后，发现大量**“孤儿事件”与“缺失订阅”**：

| 断链方向                                                                               | 现状缺失                                                           | 导致的反常识后果                                                                                                                  |
| :------------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| `cyberware.changed` → **`humanity` / `health`**                                        | `humanity` 与 `health` 均未订阅 `cyberware.changed`                | 装 FBC/超载义体不触发神经征候与术后恢复期                                                                                         |
| `npc.died` → **`nemesis` / `jobs` / `inventory` / `cyberware` / `commerce` / `notes`** | 仅 `factions` 与 `threads` 订阅了 `npc.died`                       | 死宿敌永不退场；死中间人继续发钱；死搭档照样分账；死店主/医生不自动停业/终止预约手术；死服务对象会话永挂 `active`；相关备忘不归档 |
| `world.arrived` / `combat.start` → **`commerce` / `hacking`**                          | `commerce` 与 `hacking` 均未订阅 `world.arrived` 或 `combat.start` | 离场或开战后在场服务会话不自动暂停/中止；移动离开后黑客反追踪/深潜状态不能可靠同步清理                                            |
| `scene.end` → **`psychosis` / `tension`**                                              | `psychosis` 与 `tension` 未订阅 `scene.end`                        | 赛博精神病发作/黑屏和过期增援倒计时跨场景永久卡死                                                                                 |
| `health`（主角死亡）→ **`chronicle` / `combat` / `commerce`**                          | `chronicle` 等未监听主角 `health.condition === "dead"`             | 主角死亡无法形成干净的结局闭环                                                                                                    |
| `jobs`（结单/背叛/搞砸）→ **`npc` / `factions` / `character`**                         | `jobsEvents` 无人订阅                                              | 背叛雇主不记死仇不降势力态度；漂亮完成传奇大单不涨外界风声                                                                        |
| `threads` / `city`（动荡/封锁）→ **`factions.contested` / `logistics`**                | 互相未接通                                                         | 城市爆发全面帮派火拼或封城，商店物价与玩家路网纹丝不动                                                                            |
| `logistics.changed` → **`travel`**                                                     | 仅 `inventory` 与 `cyberware` 订阅了 `logistics.changed`           | 道路封锁拦住了送货车，却完全不拦玩家开车和远程呼车                                                                                |
| `factions.changed` → **`jobs` / `ncpd` / `heat`**                                      | `factionsEvents` 无人订阅                                          | 势力交恶不会自动中止敌对派单人尚未完成的契约或同步反应                                                                            |
| `weather` / `time` → **全系统**                                                        | `weatherAt()` 零机制消费；店铺零营业时间判断                       | 酸雨沙尘暴穿背心毫无影响；凌晨三点半全城小店正常营业                                                                              |

---

## 三、分阶段实施规划（Phase 1 ~ Phase 6）

> 所有阶段严格遵循仓库开发约定：不保留过期多版本兼容层（同步清理死字段与死代码）、改动必过 `pnpm check`、以人工实机剧情与交互场景验收。

---

### Phase 1：止血与反常识硬伤清扫（P0 确定性漏洞）

**目标**：一次性修掉所有“明眼可见、直接破坏现实感或锁死玩法”的确定性 Bug，立竿见影。

#### 1.1 身体与医疗止血

- **堵死免费瞬疗后门**（`systems/health/apply.ts`）：
  - `heal { source: "ripperdoc" }` 必须校验当前处于有效诊所/义体医生或医院场景（或具备专业医疗条件），不可在交战中/荒郊野外凭空触发；治疗需由对应服务/诊所结算流程触发费用与时间，不再绕过 `combat treat` 免费白嫖。
  - 修复 `revive` 遗漏：拉起濒死状态后，非致命重伤需同步进入稳态/待处理提示而非静默遗忘。
- **修复断肢左右臂错位**（`narrator/pipeline/extract-settlement.ts`、`systems/health/schema.ts`、`systems/health/apply.ts`）：
  - `ChromeLimbsFactSchema` 将单个 `arms` 拆分为 `leftArm` / `rightArm`，严格按 `armSide` 一一映射，砍右肉臂不再误伤左义肢。
- **修复抑制剂全城绝版**（`packages/content/src/shops.ts`）：
  - 为 `vik-pharmacy`（及适当增设黑市/诊所渠道）补齐 `supply` 补货周期与合理库存；同步补齐 `kabuki-arms`、`jigjig-xbd-stall` 缺失的补货配置。
- **修复校准费永不逾期 Bug**（`systems/economy/view.ts`）：
  - 当玩家装上达到校准门槛的重度义体/FBC 时，在 `economy` 状态中记录 `chromeCareDueAt`（首次达到门槛起 14 天后），取代每次动态 `Math.ceil(time + 1)` 永远往后推的错误公式；顺带修正 `economy/view.ts` 与 `cyberware/schema.ts` 双份承载公式不一致（补上双核惩罚与生活义体排除）及 `TraumaProbeSchema` 错读 `expiresAt`（应读 `paidUntil`）。

#### 1.2 咖啡、交易与通缉漏洞止血

- **堵死 4 杯咖啡 0 分钟代睡觉**（`systems/inventory/apply.ts`、`systems/world/apply.ts`）：
  - 咖啡/尼古拉等饮品改为施加短效「提神（caffeine）」状态（暂时压住困意、有每日/短时上限，过量触发心悸不适），**不再直接扣减 `phasesAwake`**，无法替代真正睡眠。
- **修正 `MONEY_CAP` 与热狗摊荒诞收货**（`systems/economy/schema.ts`、`systems/inventory/trade.ts`、`systems/inventory/schema.ts`）：
  - 将单笔结算上限从 `100,000€` 提至 `300,000€`（与 `commerce.offer` 的 20 万报价及溢价倍率对齐），彻底解决 9.5 万传说装备涨价后无法购买的死锁。
  - `trade.ts` 卖出校验商户品类白名单（如 `food` 摊位不收武器/义体/军用装，`clothes` 只收服饰配件，`ripper` 收义体/医疗件，军火商/当铺/黑市收武器与杂货），且拒绝 `untradable: true` 物品；商户收购设置合理单日/单次现金预算，不凭空掏无限现金。
- **堵死踩线消 5 星与午夜双消星**（`systems/heat/apply.ts`、`narrator/pipeline/extract-settlement.ts`）：
  - **彻底移除“跨城区自动降 1 星”逻辑**；高星通缉不会因为跨进市中心而自己消失。
  - 修复安全屋消星未重置 `hideoutSince` 导致的午夜双倍消星 Bug；`facts.hideout` 必须同时校验该安全屋未因欠租上锁（`!home.locked`）。
  - 修正 NCPD 警情逻辑（`systems/ncpd/apply.ts`）：玩家 `stars >= 2` 时，清街边混混不再给 NCPD 降暴恐星级，也不会在通缉中把 NCPD 帮派态度自动刷成 `friendly`。

#### 1.3 黑客、宿敌、潜行与防剧透止血

- **堵死黑客一回合终极破解与 Air-Gap 反转**（`systems/hacking/apply.ts`、`narrator/pipeline/preflight-stage.ts`）：
  - `ping` 等纯侦察/非破壁破解不再调用 `recordBreachedTarget()`；真正获得个人 ICE 立足点必须来自 `breach`（破壁）或高危入侵前置，且移除终极破解指令自带 `iceBreached: true` 的硬跳后门。
  - 修复 `preflight-stage.ts:186-194`：`knownAirGap` 为真且接入方式为 `wireless`（含 `unknown` 回落为 `wireless`）时，**必须正确置位 `targetAirGapped: true` 并硬拦截无线入侵**。
- **已死宿敌自动清理 + 地点警戒自动衰减**（`application/operations/nemesis.ts`、`systems/stealth/apply.ts`、`application/operations/stealth.ts`、`systems/combat/apply.ts`）：
  - `nemesis` 订阅 `npc.died`，宿敌死亡立即收口并撤除威胁。
  - `stealth` 增加时间衰减 tick（无人继续惊动时，数小时后交战/警觉自然回落），且拳赛/切磋或消音暗杀（读取 `effectiveWeaponNoise`）不再把场所强行锁死在 `alert = 3`。
- **消除 UI 剧透后台死亡**（`systems/npc/actions.ts`）：
  - `scanNpc`、`npcCompanion`、`npcExchangeGear` 必须先检查是否在场（`onStage`），再检查已知死讯（`deathKnown(npc)`），绝不提前向不知情的玩家泄露后台死亡。

#### Phase 1 验收标准

- 未交校准费过 15 天能正确进入逾期；维克多药房买完 2 支抑制剂后可正常等补货或订购；
- 连喝 4 杯咖啡不会清零重度疲劳；热狗摊明确拒收武器；
- 5 星通缉跨区进市中心不会掉星；`ping` 后放 `suicide` 被正确拦截；隔离网无线入侵被稳定拦下；
- 点击远方已后台死亡 NPC 的扫描/同行按钮，提示“不在身边”而非剧透其死亡。

---

### Phase 2：身体、医疗、义体与创伤小组闭环（生理与外科现实化）

**目标**：让“改造身体、拼命搏杀、急救保命、承担代偿”形成真实可感的赛博朋克生存闭环，全程零 RPG 血条与数值点。

#### 2.1 义体负荷 → 神经征候 → 赛博精神病真实联动

- **改造与神经负荷事件联动**（`cyberware.changed` → `humanity` / `psychosis` / `health`）：
  - 废除“写死 `cap: 100`”的旧显示，改由**当前承载区段（轻载 / 中载 / 重载 / 红线过载 / 极限）+ 特殊结构（FBC 全身义体、双核并发）**直接决定神经稳态底线：
    - 进入**红线过载 / 极限**或刚完成重大侵入式改造时，引擎自动挂上对应生理/神经征候（如耳鸣、视觉重影、情绪剥离、肢体异化感），推动 `humanity.stage` 真实演进，而不再全靠 LLM 记忆。
  - **校准逾期真实故障**：重度义体/FBC 校准逾期后，标记「义体失调」状态——注入 Judge/Narrate 约束（精细操作颤抖、高频启停易卡滞、加剧神经刺痛），去义体医生校准（校准需真实耗时 30~60 分钟，不再 0 分钟瞬完）后立即解除。
- **重大手术术后恢复期**（`systems/cyberware/service.ts`、`systems/cyberware/schema.ts`、`systems/cyberware/actions.ts`）：
  - 按手术体量分级耗时与术后反应：表皮/外设（30~60m，无恢复期）→ 脊柱/主驱/四肢义体（2~4h，术后短时排异/虚弱需静养）→ **全身义体 FBC**（8~12h 大手术 + 数日适应期，期间剧烈动作易排异过载）。
  - 同伴安装义体同样走诊所设备、库存、耗时与合理槽位校核，不再 0 分钟无限制瞬装。
- **斯安威斯坦连续过载代偿**（`systems/cyberware/apply.ts`、`systems/humanity/`）：
  - 不写游戏 CD，而是记录近期高频启动次数（如同一场景/短时间内连续开启）：首次正常，短时间连开触发「神经炙烤/鼻血手抖」，继续硬开自动追加神经征候并增加赛博精神病发作风险。
- **抑制剂脱瘾与戒断闭环**（`systems/psychosis/apply.ts`、`application/operations/psychosis.ts`）：
  - 统一 `takeSuppressant` 命令与 UI 动作的防重复用药检查；
  - 戒断期改为**有限脱瘾周期**（如停药 24h 后进入 48~72h 戒断难受期，熬过即自然脱瘾，不再硬锁 13 天）；戒断期间真实压迫神经稳态与发作风险；
  - `psychosis` 订阅 `scene.end` 并增加时间兜底收尾，防止 LLM 漏发 `episode end` 导致角色永久卡在发作/黑屏状态。

#### 2.2 战场急救 vs 外科治伤 vs 伤势恶化 vs 主角死亡收尾

- **急救药按现实定位分化**（`systems/health/apply.ts`、`packages/content/src/items.ts`）：
  - 不做“回血百分比”，而是按药剂档位区分现实救护能力：
    - `bounce-back`（基础再生喷雾）：止痛 + 稳住**擦伤/轻伤**、防止失血头晕；
    - `maxdoc-mk1 / mk2`（军用急救吸入剂）：可临时**稳住重伤**，阻止短期大出血与行动崩盘；
    - `maxdoc-mk3`（高阶急救剂）：极端情况下能把刚倒地的**濒死/致命伤临时吊住一口气**（稳住不立刻死亡，争取出逃/送医窗口），但仍需尽快上手术台。
  - **支持给身旁受伤同伴使用背包里的急救绷带/止血凝露**（扩展 `useFieldAid` 目标，不再只能救自己眼睁睁看着队友流血）。
- **未治重伤/致命伤随时间恶化**（`systems/health/apply.ts`、`application/operations/health.ts`）：
  - 增设伤势 tick：重伤若长时间未包扎/未进诊所清创（如超过数小时且继续剧烈奔波），触发恶化提醒（感染发烧/再次崩裂/体力衰竭）；致命伤若未获急救或送医，在有限时间窗口后走向失血休克。
  - 合理化愈合时长与恢复感：治疗后拆分为「急性受限期」（刚缝合/接骨不能硬拼）与「完全痊愈期」，避免致命枪伤 7 天后像没发生过一样。
- **激活黑蕾丝等街头战斗药**（`systems/inventory/apply.ts`、`systems/world/apply.ts`）：
  - 真正接线 `black-lace`（短时亢奋、麻痹痛觉，药效过后进入脱力/烦躁，多次使用触发黑蕾丝戒断）、`adrenaline-shot`（应急提神扛伤）、`health-booster`、`glitter` 等药物的真实状态生命周期，消除死代码。
- **主角死亡自动收尾闭环**（`health` → `chronicle` / `combat` / `commerce`）：
  - 主角进入 `condition === "dead"`（且未获创伤小组救回）时，自动中止进行中的交战与服务会话，并触发 `chronicle` 死亡终结态，不再留下半死不活的可操作僵尸存档。

#### 2.3 创伤小组（Trauma Team）写实化

- **统一地区规则**：对齐 `trauma/prompt.ts`、`trauma/schema.ts` 与 `content/src/slices.ts`（狗镇全档禁入；恶土/太平洲白银不入、白金可强行空降但加收高危出勤费）。
- **真实出勤救援流程**（`systems/trauma/apply.ts`）：
  - 出勤触发真实耗时（数分钟至数十分钟到达 + 转运）、**撤离当前交火现场并脱离 `inCombat`**、转运至就近医院/安全诊所处置致命伤与重伤；
  - 按夜之城原设收取**弹药/交火出勤账单**（余额不足可记入创伤小组欠款账单，拖欠冻结会员资格），彻底杜绝“原地 0 费站起继续对射”。
- **升级按剩余天数折算**：白银升白金按剩余比例补差价（或补足差价并顺延至完整 30 天），消灭“剩 1 天收 36,000€”的荒诞公式。

#### Phase 2 验收标准

- 装上重度义体进红线/换 FBC 后，人物状态栏与提示词自动体现术后适应期与神经负荷征候；连续硬开斯安威斯坦会触发生理反噬；
- 弹跳回复与麦斯达克 MK.3 在重伤/濒死场景有清晰的功能层级差别，且可给身旁受伤同伴使用急救包；
- 嗑黑蕾丝能在状态里看到生效与后续戒断反应；
- 创伤小组救援会把人带离战场、结束交战并开出真实出勤账单；主角真死后正确进入故事终结。

---

### Phase 3：日常生存、商业、载具与安全屋常识化

**目标**：让衣食住行、花钱买房买车、存东西、跑路成为夜之城真实生活的一部分，消灭“露宿=豪宅”“电驴无限容积”“原地瞬移修车”“凌晨三点半枪战门口照常营业”的玩具感。

#### 3.1 睡眠、疲劳与安全屋的真实价值

- **自然累计睡眠，不再被 1 分钟短信清零**（`systems/world/apply.ts`）：
  - 将睡眠从“必须严丝合缝连续 360 分钟”改为**同一休息窗口内累计睡眠时长**（短暂看一眼手机/被惊醒不清空此前已睡的 5 小时，仅折损一点睡眠质量）。
- **区分休息环境质量与风险**（`systems/world/apply.ts`、`systems/safehouse/apply.ts`）：
  - 区分 **安全屋/已付费旅馆床铺**（完整恢复精神、安全存放装备、可藏身避风头）、**车内凑合**（只能缓解一半疲劳、腰酸僵硬）、**露宿街头 / 欠租锁门外**（恢复极差、易遇巡警盘查或混混摸包）。
  - 欠租逻辑写实化：欠租超过宽限期锁门后，欠款按月累计（需结清欠租或重新签约），不再拖半年只需交 1 个月白嫖免债。
- **豪宅与不同档次公寓的生活差异**：高档公寓自带高安保（非高星难被街头混混摸上门）、更大储物空间、高端居所含日常维护/物业账单。

#### 3.2 空间、安检、枪匠与商业营业常识

- **安全屋与载具落实真实 `capacity`**（`packages/content/src/safehouses.ts`、`packages/content/src/vehicles.ts`）：
  - 为所有住所与载具补齐常识性容量上限：摩托仅限极小挂包（几件随身物/1 把折叠武器）、微型车小后备箱、轿车/SUV 中等后备箱、重型皮卡/厢车大货厢、胶囊公寓 vs 豪宅分级储物。
- **随身携带与显眼长枪安检联动**（`systems/inventory/schema.ts`、`packages/content/src/items.ts`、`district-laws.ts`）：
  - 给重型护甲、医疗箱、工具包、大批手雷等高体积物品补上合理 `carryUnits`；明显超载时拦截继续往身上塞或明确限制奔跑/隐蔽行动。
  - **激活 `forbidsOpenLongArms` + `effectiveConcealment`**：携带无法隐藏的长枪大摇大摆进入公司广场等高安保区时，引擎明确触发安保盘查/禁入提示（提醒改藏车载后备箱或换可隐蔽武器）。
- **商铺/诊所营业节奏、战火避险与店主死亡联动**（`systems/inventory/merchants.ts`、`systems/cyberware/service.ts`、`application/operations/inventory.ts`、`application/operations/cyberware.ts`）：
  - 按商户类型设置常识性营业时段（24h 便利店/路边摊/夜店酒吧/地下急诊诊所通宵营业；常规服装店/枪店/精品商铺深夜打烊）；
  - 当店所在地点正在交战（`combat.active`）或高度警戒时，普通商户自动暂时避险拒客；
  - `inventory` 与 `cyberware` 订阅 `npc.died`：唯一店主或义体医生死亡后，门店/诊所自动置为暂停营业（直至后台事件安排接替人手），诊所进行中/预约中的手术同步安全中止。
- **枪匠改装真实耗时 + 服务会话自动收尾**（`systems/inventory/gunsmith.ts`、`application/operations/commerce.ts`）：
  - 枪匠拆装锁定槽位、智能联锁改造、精工固锁消耗合理工时（如 15~60 分钟），不再 0 分钟瞬成；
  - `commerce` 订阅 `world.arrived`、`combat.start`、`npc.died`：玩家离开服务地点、现场爆发枪战或服务对象死亡时，进行中的 `commerce.sessions` 自动标记为 `paused` 或 `exited`，彻底消灭永久僵尸会话。

#### 3.3 载具、道路封锁与支线玩法写实化

- **载具去瞬移化**（`systems/travel/vehicles.ts`、`systems/travel/apply.ts`、`systems/travel/actions.ts`）：
  - **座位数硬约束**：同伴人数超过载具座位数时直接拦截（不再只给文字警告让 5 人硬挤 2 座摩托）。
  - **`vehicle drive` 必须消耗真实路程时间并校核封锁与狗镇准入**；`vehicle buy` 必须经过中间人/车行终端或合法交易报价，不能凭空下单。
  - **`vehicle repair` 必须耗时并需合理条件**（开去修车行/找技师，不再野外 0 分钟瞬修）；新增**报废车处理/卖车折价**渠道，不再永久占着废铁车位。
  - 补全 `vehicle chase` 对 `stake`（损车/被逼停/涨通缉）的真实结算。
- **道路封锁（`logistics`）双向生效**（`application/operations/travel.ts`、`systems/travel/apply.ts`、`systems/travel/actions.ts`）：
  - `travel` 接入 `logistics.routes` 读取/订阅：封锁路段不仅拦商家补货车，也同样影响玩家开车、叫德拉曼和远程呼车（绕路加时、弃车步行钻小巷或突破关卡）。
  - `shopOrder` 订购大宗货品引入定金/合理数量限制，防止 0 成本无限刷商铺库存。
- **超梦与支线合理化**（`systems/braindance/apply.ts`、`systems/sidegigs/apply.ts`）：
  - 去丽姿酒吧/朱迪工作站时，**允许分析玩家自带的原始/黑超梦芯片**（校验是否付费 `bd-session` 或与莫克斯/朱迪有熟人关系）；看长篇超梦同步计入清醒耗时与疲劳。
  - 支线赛车校验载具不能是严重损坏状态、且性能级别与赛事基本匹配（别再拿破损微型电驴赢狗镇超跑赛）；赛后消耗时间与体力，预留可重复参与的街头常设赛/挑战机制。

#### Phase 3 验收标准

- 睡 5 小时后回 1 条短信再睡 1 小时可顺利恢复精力；露宿街头无法获得安全屋同级恢复；
- 摩托车后备箱放不下多把重武器；5 人无法挤上 2 座摩托；带长枪进公司广场触发安检拦阻；
- 深夜常规商店打烊、交火时商户避险拒客；离开会所后服务会话自动收尾；
- 封锁路段开车或呼车会被明确拦阻或绕行加时；带自带原始超梦去丽姿酒吧付费后可正常上机分析。

---

### Phase 4：治安、潜行、黑客与帮派社会因果

**目标**：让夜之城的执法体系、暗网攻防与帮派生态像真实社会一样运转，堵死“刷星、瞬降好感、死人威胁、永久红灯”等游戏化痕迹。

#### 4.1 治安与通缉体系重构

- **合理的消星途径**（`systems/heat/apply.ts`）：
  - 仅支持：在**有效未上锁安全屋/偏僻藏身点**静默避风头、远离事发区足够时长自然冷却、通过**有关系的中间人/黑客渠道**花大价钱洗记录；
  - 贿赂按案情与城区分级：低星轻罪可现场塞钱私了；**杀警、公司高危重案或 4~5 星暴恐阶段绝不能花 4,000€ 现场打发**。
  - 赏金与猎人写实化：`bounty` 校验猎人 NPC 真实存在且存活；取消 0 费白嫖 `resolved`；区分暴恐（武装清剿）与网监（跨网追踪/烧脑/冻结接入）在提示与状态上的差异化压迫。
- **统一警局态度与通缉状态**（`systems/heat/apply.ts`、`systems/ncpd/apply.ts`）：
  - 袭警/杀警同步恶化 `ncpd` 立场；通缉期间清街头混混不会洗白重罪。

#### 4.2 潜行、目击与帮派因果链

- **目击与证据分级**（`systems/combat/apply.ts`）：
  - 拆解“1 个路人=100% 义眼高清录像+48 小时送警”的机械捆绑：区分为「口头目击传闻」与「监控/义眼实锤影像」；监控录像默认流向辖区安保/NCPD（而非 1/3 概率随机流向黑超梦贩子）；
  - 封口传闻（`silenced`）与摆平录像（`paid`）必须符合持有者身份（不能花 2,000€ 直接从 NCPD 证物室买断销毁）。
- **帮派关系按信息传导，而非全员心电感应**（`systems/combat/apply.ts`、`systems/factions/apply.ts`）：
  - 暗巷无目击无监控解决一个底层小混混，不再瞬间把整个帮派态度直接打落一整档；只有**目击逃脱、监控暴露、尸体被查出线索、或击杀头目/屡次扫场**才触发全帮派升级敌对。
  - 修复帮派 `join` / `leave` / `turf` / `contested`：加入需有引荐人或友好基础（不再中立秒变家族核心）；地盘变更校验合法城区且排他处理归属；争夺状态（`contested`）接上时间/后台演进，不再永久挂起；头目阵亡按顺位递补副手，而非直接空缺。
  - 修复增援倒计时（`operations/tension.ts`）：订阅 `scene.end` 并在抵达超时或玩家远离场所数小时后自动收尾，不再卡数周。

#### 4.3 暗网攻防闭环

- **反追踪（`traceAlert`）真实落地**（`systems/hacking/apply.ts`、`application/operations/hacking.ts`）：
  - 触发反追踪后随回合/时间推进定位进度：玩家必须在定位完成前撤离、物理断连、清掉追踪者或使用记忆擦除，否则真实暴露位置（拉高当地警戒/引来安保或网监反制）；
  - `hacking` 订阅 `world.arrived` 与 `combat.end`，离场断连时按规则同步清理或结算残留追踪与深潜态。
- **接入仓差异与病毒分片风险**（`systems/hacking/apply.ts`、`systems/shards/apply.ts`）：
  - 高阶接入仓体现真实硬件优势（更好的散热/多目标承载/高防壁穿透力），而非只多 2 个槽位；
  - `dive` 深潜校验现场确有深潜椅与活着的看护人，取消 `dive start` 凭空送 `-2` 散热的怪设定；
  - 未净化直接插带黑冰/病毒的芯片，引擎直接触发真实过热/神经损伤风险（不再只打一行警告字）；限制无限复制高价技能/行为芯片白嫖变现。

#### Phase 4 验收标准

- 杀警高星通缉无法靠跨区、清街边混混或 4,000€ 贿赂洗白；
- 暗巷无目击解决杂兵不立刻触发帮派全体瞬变敌对，且场所警戒数小时后自然恢复平静；
- 触发黑客反追踪后不处理会真实暴露，插入未净化黑冰芯片触发真实硬件/神经损伤。

---

### Phase 5：信息边界、通讯节奏、AI 裁定防线与后台世界防饿死

**目标**：守住沉浸感（绝不穿帮）、守住现实裁定底线（防口胡白嫖、防静默丢状态）、让长局记忆和后台夜之城稳定运转。

#### 5.1 信息隔离与通讯写实化

- **歧路司扫描改为“扫描瞬间快照”**（`systems/npc/body.ts`、`systems/npc/prompt.ts`）：
  - 扫描后只固化当时的义体与体征快照（`scannedSnapshot` + `scannedAt`），之后对方在全城别处换装/负伤不会实时透视更新，除非再次亲眼见到并重扫。
- **遮脸与伪装真正生效**（`systems/npc/perceived.ts`）：
  - `faceConcealed` 为真时，压制普通路人与常规监控直接认出通缉星级与街头名号（仅保留明显身形/标志性装备/顶级义体特征带来的怀疑）。
- **收紧 UI 上帝改写后门**（`systems/npc/actions.ts`）：
  - 禁止修改已死 NPC 的关系；将“玩家手写备忘”与“AI 认定的客观关系事实”分离，避免 UI 一键改写把死敌秒变挚爱。
- **手机通讯合乎生活常识**（`phone-chat.ts`、`systems/phone/apply.ts`、`systems/phone/messages.ts`）：
  - 濒死、昏迷、性偶黑屏（`mode: "doll"`）的 NPC 无法回复短信；正站在眼前的 NPC 提示当面说而非发短信；凌晨深睡或信号盲区（狗镇深处/恶土荒野）表现为延迟回复或离线留言，不再强行 1~3 分钟秒回；
  - 来电响铃窗口从 `5` 分钟放宽（或改为“待回拨未接来电”保留上下文），不因推进一个普通回合就莫名断线；无完整卡片的中间人也可正常回信互动。

#### 5.2 AI 裁定防口胡与状态同步加固

- **强化 `blocked` 裁定落地**（`narrator/event-settlement.ts`、`narrator/pipeline/compile-delta.ts`）：
  - 当 Judge 判定本轮主行动为 `blocked` 时，除明确纯环境/时间/反噬类变化外，**默认拦住收益性后果**（获得物品/现金/进入禁区/击杀目标），不再依赖 Extract 主动填写 `dependsOnMainAction: true`。
- **防止凭空造神装与无依据巨款**（`systems/inventory/apply.ts`、`systems/economy/apply.ts`、`narrator/cash-settlement.ts`）：
  - 限制 Extract 凭空铸造目录外 `legendary` / `iconic` / `grantsSmartLink` 等超模装备（需有合理来源或仅允许常规品质自定义物件）；
  - 单轮无交易/无任务结算的大额 `loot` 设置现实阈值审核，超额必须有 Judge 裁定背书；
  - 非同行关键 NPC（尤其原著人物、强敌与中间人）死亡同样纳入 Judge `ruling.npcDeaths` 校核，防止被抽取阶段偷偷写死。
- **提升证据与重铸质量**（`narrator/evidence.ts`、`narrator/turn.ts`、`packages/runtime/src/game.ts`）：
  - 提高 `evidenceMatches` 有效证据门槛（避免 2 字通用词如“手枪”“欧元”蒙混过关）；
  - `confirmSpend` 改为**先存 `prepared` 检查点再弹窗确认**，确认后直接复用已算好的 Judge 与报价结果，省掉整轮重复调用且杜绝二次弹窗死循环；
  - `GameService.rewrite` 重写 `unsettled` 回合后，补跑 `readSceneMemory` 与关键状态复核，避免该回合场景记忆永久丢失；
  - 给 `RepairBudget` 按阶段/条目合理分配额度，避免一次顶层修补直接耗尽后续校验预算；清理 `DEAD_NPC_BLOCKED_TYPES` 残留的旧命令名。

#### 5.3 长局记忆与后台世界稳定演进

- **消除 40 轮记忆断崖与英文盲区**（`narrator/retrieve.ts`、`packages/runtime/src/game.ts`）：
  - 扩大向量/历史检索候选池（不再硬砍 40 轮外全部永久遗忘），为池内旧回合保留地点与时间元信息；
  - 词法检索同步支持英文单词与缩写（`Arasaka / NCPD / MaxTac / ICE / BD`），没配向量模型时同样搜得到关键专有名词；
  - 修复 `prewarmEmbeddings` 漏掉刚提交本轮的 off-by-one Bug。
- **治好后台世界“饿死”与“静默丢件”**（`packages/runtime/src/background-world-worker.ts`、`narrator/offscreen-pulse.ts`、`narrator/offscreen-macro.ts`）：
  - **取消“前台前进一步就丢弃整包后台演算”**：改为按变更域兼容合并（只跳过与最新前台冲突的子项），避免流畅游玩时后台世界反复白烧 token 且永不推进；
  - 单条 `error`/`blocked` 后台任务不再队头阻塞后续所有新任务；
  - `offscreen-pulse.ts` 因果引文校验改用归一化比对（对齐 `offscreen-merchants.ts`），不再因改了一个标点就静默丢弃整条世界事件；
  - 允许重大城区危机通过中间人/媒体链自然发酵为全城传闻，打破“城区消息永远传不出区”的孤岛限制。

#### Phase 5 验收标准

- 扫描 NPC 后该 NPC 后台换装备，角色卡仍只显示旧快照（标注扫描时间）；
- 濒死/昏迷 NPC 不再 1 分钟秒回短信；
- 玩家口胡“凭空摸出传说武器/100 万欧”或忽略 `blocked` 强推结果时，引擎稳定拦截不落账；
- 连续流畅推进 5~10 回合，后台世界能稳定合入演进且不队头卡死；大额确认弹窗点确认后直接进正文，不重跑 Judge。

---

### Phase 6：深度跨系统生态闭环（同伴、中间人信用、伪装、天气与城市脉搏）

**目标**：把此前“写了数据但没接通联动”的剩余生态环全部扣死，让服装伪装、天气变化、同伴生死、中间人信用、个人欠账与城市大事件真正形成牵一发而动全身的活世界。

#### 6.1 委托信用、雇佣小队与账目闭环（`jobs` ↔ `npc` / `factions` / `character` / `economy`）

- **中间人信用与违约后果闭环**（`systems/jobs/apply.ts`、`application/operations/jobs.ts`）：
  - `betrayed`（背叛雇主）自动在雇主/中间人处记下 `ledger(grudge)` 与记忆，并按情势恶化其所属势力态度；多次搞砸（`failed`）或背叛后，该中间人明确拉黑拒绝再派单，不再“背叛十次照样派大单”；
  - `clean` 漂亮完成高风险委托（`risk >= 3`）自动推送一条局部/城区风声给 `character.deeds`（外界事迹），让声名随履历自然沉淀。
- **`jobs` 订阅 `npc.died` 与 `factions.changed`**：
  - 派单中间人死亡时，其尚未接取的 `offered` 委托自动关闭失效，进行中的 `active` 委托标明“派单人已亡，尾款去向未明”，不可再凭空自动结单发钱；
  - 小队搭档（`job.crew`）在任务中死亡时自动标为阵亡离队（不再参与结单分账把钱打给死人），且触发相应悼念/抚恤/遗物线索；
  - 势力与玩家翻脸（`hostile` / `kos`）时，该势力中间人尚未接取的待接单自动撤回。
- **人情债 / 欠款闭环**（`systems/npc/schema.ts`、`systems/npc/apply.ts`）：
  - 给 `youOwe` / `theyOwe` 账目补充可选 `amount`（精确欧数），支持通过面对面/转账还清欠款并自动核销 `ledgerSettle`（清账不再只能靠 LLM 顺手补发命令）。
- **名声与人脉准入现实化**（`systems/character/` → `jobs` / `shops`）：
  - 传奇/高危委托与顶级军工黑市货源不设“等级门槛”，而设**现实圈子准入**（需相关中间人引荐、城区/全城风声或帮派内部关系），改变“籍籍无名菜鸟第一天逛黑市直接买荒坂原型机”的出戏感。

#### 6.2 同伴全生命周期物理联动（`npc` ↔ `travel` / `combat` / `health` / `trauma`）

- **受伤/昏迷同伴不能自己瞬移跟走**（`systems/npc/apply.ts`、`application/operations/npc.ts`）：
  - `moveFollowingNpcs` 校验同伴 `vitals.condition`：昏迷（`down`）或濒死（`dying`）的同伴不会随玩家散步自动瞬移跟走——必须明确带车转运/背负，或留置在原地等待救治/接应。
- **主角被创伤小组撤离时的同伴同步**：
  - 创伤小组浮空车把主角强行带离战场送诊所时，同行同伴按现实逻辑处理（脱离原交战或留在现场/随行送医），不出现人车状态分裂。
- **心事线（`arcs`）受当前关系实时约束**（`systems/arcs/apply.ts`）：
  - 已解锁但尚未完结的心事线，如果玩家后来与该 NPC 结下未解死仇（`grudge`），心事线暂停冻结而非永久锁死为“随时可推进”，化解仇怨后才重新敞开。

#### 6.3 伪装、天气与城市大事件真正落入世界（`inventory` / `world` / `city` / `threads` / `notes`）

- **服装伪装（`factionDisguise` / `stealthTags`）真实生效**（`systems/inventory/mood.ts`、`systems/npc/perceived.ts`、`systems/stealth/`）：
  - 穿着敌对帮派/公司制服并配合面罩伪装（`face-conceal`）时，陌生店员与外围岗哨不再瞬间触发 `moodLock`（“一眼认出你是死敌拒售”），改为可混入/按常规价交易，但若**亲密熟人识破、近距离扫码或主动惹事**则伪装当场失效并加重敌意。
- **天气系统摆脱“纯标题装饰”**（`systems/world/weather.ts` → `world` / `travel` / `stealth` / `health`）：
  - 修复 `weather.ts` 仅硬匹配字面 `"太平洲"`/`"恶土"` 的问题（补齐狗镇与英文 ID），将无记忆的 6 小时哈希跳跃改为平滑天气过渡（不再 05:59 沙尘暴、06:00 一秒大晴天）；
  - 恶劣天气产生现实物理影响：**沙尘暴 / 酸雨**下无防护面罩/封闭载具长时间露天奔波引发呼吸/皮肤不适与视野受限、恶土行车耗时增加、同时声音与能见度遮蔽反而利于远距离潜行脱身。
- **城市局势（`threads` / `city`）↔ 地盘/物流/传闻联动**（`systems/threads/apply.ts`、`systems/city/apply.ts`、`systems/notes/apply.ts`）：
  - 帮派火拼类 `threads` 升级至激烈阶段时，自动同步标亮对应城区的 `factions.contested`（真实带动火拼区物价与街头紧张度），局势收场时同步解除；
  - 城市重大封锁事件同步联动 `logistics` 路网状态，封锁解除自动恢复；
  - `city.bulletins`（电台/新闻快讯）自动纳入玩家已知公共信息（不再电台刚播完全城头条，街头传闻池还标成“未听说”）；
  - `notes` 订阅 `npc.died` / 委托结单辅助提示清理，避免已过时的旧备忘把长期核心伏笔挤出 `NOTES_OPEN_KEPT`。

#### Phase 6 验收标准

- 背叛中间人后，该中间人记仇拒单且不会继续派新单；中间人或小队搭档死亡后，委托状态与分账立即同步，不再给死人发钱；
- 昏迷/濒死的同伴不会在玩家步行切图时自动瞬移跟走；
- 穿敌对势力制服+面罩进该势力外围商铺不会被无脑秒拒，暴露后触发更强反噬；
- 沙尘暴/酸雨不再整点一秒切晴天，且在露天出行/潜行/防护上产生真实反馈；
- 帮派全面火拼局势线开启与收场时，对应城区的 `contested` 状态与商铺物价自动同步起落。

---

## 四、数据结构清理与存档一致性约束

按照仓库硬约束（**不保留过期多版本兼容层，坏档明确报错不静默丢弃**）：
1. **同步清理死字段与死文件**：
   - 清理 `economy/schema.ts` 未使用的 `DiscountSchema` / `DISCOUNT_FACTORS` / `discounted()`；
   - 删除空文件 `packages/core/src/systems/cyberware/interactions.ts`；
   - 清理 `npc/schema.ts` 未接入的死字段 `vectors` / `goalProgress` / `seedTags` / `crisis`（坚守纯事实驱动路线）；
   - 清理 `jobs/schema.ts` 未使用的 `humanityAtAccept`、`stealth` 未消费的死统计或正式接入使用、`character/view.ts` 硬编码 `used: false` Bug 与未限长的 `pastFacts`；
   - 清理 `extract-validation.ts` 中已废弃的 `npc.move` / `npc.hurt` 等旧命令名。
2. **新增状态字段全部具备显式默认值或严格 schema 校验**：
   - 如 `economy.chromeCareDueAt`、`npc.vitals.scannedSnapshot`、`cyberware.recoveryUntil`、`world.caffeine`、`npc.ledger[].amount` 等，确保 `newGameWorld`、IndexedDB 存档与 JSON 导出/导入重放完全一致。
3. **验证方式**：不新增自动化单元测试文件；每阶段完成后必须通过 `pnpm check`（`typecheck && lint && check-data`）与 `pnpm build`，并按各阶段验收场景做真实对局验证。

---

## 五、总执行进度追踪

- [x] **Phase 1：止血与反常识硬伤清扫**（校准逾期、药房补货、免费瞬疗、左右臂断肢、咖啡代睡、热狗摊与 30 万上限、跨区/午夜消星、黑客 `ping`/断网漏洞、死宿敌与警戒衰减、UI 防剧透）
- [x] **Phase 2：身体、医疗、义体与创伤小组闭环**（义体负荷联动神经与精神病、手术恢复期、斯安威斯坦连续过载、急救药分层与同伴急救、伤势恶化、黑蕾丝实效、抑制剂脱瘾、主角死亡收尾、创伤小组写实救援与折算升级）
- [x] **Phase 3：日常生存、商业、载具与安全屋常识化**（累计睡眠与露宿差异、安全屋/载具真实容量、显眼长枪安检、商铺营业时段与战火避险、店主死亡停业、枪匠工时、服务会话自动收尾、禁超员与野外瞬移瞬修、道路封锁联动、丽姿超梦自带芯片、赛车车况校核）
- [x] **Phase 4：治安、潜行、黑客与帮派社会因果**（合理消星与贿赂边界、NCPD 态度统一、目击与录像分层、帮派信息传导与地盘演进、增援超时收尾、黑客反追踪落地与病毒分片风险）
- [x] **Phase 5：信息边界、通讯节奏、AI 裁定防线与后台世界防饿死**（扫描快照、蒙面伪装、通讯生理/时段写实化、`blocked`/造物/巨款/死亡防口胡、`confirmSpend` 与 `rewrite` 修复、消除 40 轮记忆断崖、后台世界兼容合并防饿死）
- [x] **Phase 6：深度跨系统生态闭环**（中间人信用与背叛拉黑、`jobs` 订阅死人与势力翻脸、账目精确还债、名声圈子准入、昏迷同伴禁瞬移、心事线受死仇冻结、服装伪装真实生效、天气平滑过渡与物理影响、城市局势↔地盘火拼↔物流↔新闻联动）
- [x] **Phase 7：去星级真实警务与物理门禁深化**（详见 [phase7-law-and-physical-realism.md](./phase7-law-and-physical-realism.md)）
