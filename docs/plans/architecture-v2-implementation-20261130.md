# 架构重构实施记录（2026-11-30）

本文记录 [架构方案](architecture-v2-clean-overhaul.md) 的实际实现与验收边界；[2026-11-29 阶段记录](architecture-v2-implementation-20261129.md)保留为历史基线。架构设计称 v2，当前持久化契约是 schemaVersion 3，两者不是同一编号。

**当前已实现真正的34→14个持久化领域，整份计划仍未通过最终验收。** 最终ea26c216源的check/offline43/build/diff新运行全过；无损native压缩、现代Gemini/Vertex适配、SSE/显式思考设置与窄路由修复已实施。确切交易场景的8,998/8,984/7,947/8,985是离线估算；修复前新首轮provider实报extract input9,866仍超9K。新六轮、浏览器抽取与最终源交易恢复各自失败，原始结果完整保留；真实连续长局、2–4秒解锁和持续供应商缓存对比仍待完成。

> 历史结论更正：此前的“真实四场景 4/4 完整通过”已撤回。`.run/verify-live-4scenarios-result.json` 只有日常成功、交易超时、气隙超时三项；`.run/verify-pi-live-final-result.json` 是固定判断/正文的辅助模型检查，整体 `ok:false`；`.run/verify-pi-live-sequential-final-result.json` 为 `completed:false`。新的隔离六轮验收结果必须另列，不能由这些文件推定。

## 基线、备份与工作区

- 首次备份：`C:\cyberpunk-character-card-backups\20261129-214007`；续接备份：`C:\cyberpunk-character-card-backups\pi-continuation-20261130-004850`。
- 完整计划实施前备份：`C:\cyberpunk-character-card-backups\full-plan-20261130-095037`；交接记录确认 Git bundle、928 项源码归档、二进制补丁与哈希齐全。旧新引擎差分使用从该备份提取的精确 pre14 源码。
- 未产生历史干净提交；经校验完整恢复备份替代实施期恢复点，未提交/未部署。本轮保留已有混合未提交改动，未为了验收重写真实用户存档或模型配置。
- 临时脚本、原始 JSON、日志、剖析与截图位于忽略目录 `.run/`。仓库没有新增测试框架或 `*.test.ts`。

## Stage 0：最新契约与历史审计分开

当前 `CommandProposal.normalize` 只承载仍需要的文本、身份和去重规整；旧 `legacy` 命名及 NPC 历史数值剥离分支已删除。空壳与未注册骰子残留、`withAllSlices`、旧通讯录运行时迁移及废弃调试投影已清理。

最新 `TurnRecord` 为严格结构，不再接受直接的 dice、voices、check、resolves。一次性迁移把历史字段原值保存在不可执行的审计载荷中，独立历史 check 转为 audit 记录，保留 seq、来源和撤销/替换关系。审计不能携带可执行 commands 或 patches，也不重新影响当前规则。

证据：`.run/verify-stage0-cleanup-20261130-result.json` 的 13 项检查。更早真实文件若缺少支持契约所需的旧初态或可解释单位，明确拒收并保留原件，不能靠添加半兼容审计字段制造迁移成功，见后文。

## Stage 1：模型语义、编译与管线边界

`narrator/semantic/` 显式定义 14 个主题的语义载荷、完整 85 项动作清单及双向命令适配；它不从内核 command/state schema 反射生成模型协议。`TurnDelta` 按本轮证据选择封闭的语义字段，经过身份解析、引文与依赖验证和确定性编译，才进入内核事务。

完整默认合同与扩域兜底仍保留。人名、别称、中文物名与稳定ID由本地解析器消歧；未知、歧义、越权与缺乏证据的结果明确拒绝。OpenAI官方且合同满足strict能力时使用原生封闭schema；兼容中转站接受json_schema不证明其严格约束。对于已有`schemaFallbackContent`的非strict请求，首次即以`json_object`发送完整字段文档，在原role和原位置替换简版；没有fallback的泛用请求保持非strict schema。预设顺序、深度、图片和assistant prefill不变，仅400/422明确拒绝格式参数才降级。

抽取提示明确`facts[].world.advance[]`、`sceneMemory.anchors[]`的kind/evidence、`sceneMemory.resolve[]`及nullable边界；交易与固定服务归`facts[].inventory.transactions`，现金拾取/额外小费用归`facts[].economy.loot`，委托款归jobs。没有添加宽松兼容字段、跳过验证或自动重采样。

prepare、extract、postturn 已按职责拆开，入口负责顺序编排：
- prepare：类型、装备、记忆、动作、提示构造。
- extract：上下文、请求、校验、协调、结算；入口是 18 行编排。
- postturn：上下文、记忆、场外计划、并发请求、顺序应用、双轨处理；每路游标、配额、来源和失败状态独立。

已取得的专项包括独立语义 303、delta codec 98、原生 schema 46、管线 27、prepare 旧新 15、postturn 旧新 22、场外边界 3、动作预检 17。原生 schema 是否被端点支持须按 provider 能力判断；封闭合同覆盖不等于任何兼容端点都支持 strict 解码。

route阶段两份最新fixture报告为`.run/verify-final-prompt-budgets-relay-docs-result-20261130T100247034Z.json`和`verify-first-multi-budget-relay-docs-result-20261130T100242510Z.json`，各40项通过、合计55次fake fetch、0外部请求。四fixture源较大值5,408/6,733/5,608/8,869，适配器请求体最大估算5,475/6,816/5,677/8,980；合格日常fast源3,012、适配3,031。首轮extract适配6,711，首轮选一个fast、最大2,929；三NPC的fast候选4,857超限，直接一个full/零fast，full最大25,272、extract7,956，完整人物事实保留。0812两份各40项报告及更早失败均保留；这些估算不是实际供应商token或时延，1002报告不冒称覆盖后续人称guard。

真实交易断点暴露了fixture未覆盖的误选：物品全名中的职业词误触发建卡/装备域，陈设终端误作黑客行为，已知报价未按实际类型选择必要领域。修复后保留完整物名、未知/歧义人物与“家伙/主人”等匿名指代保护，并沿用完整85动作及domainRequests扩域。定向8场景/19断言通过，报告`.run/masked-npc-referents-final-2026-11-30T10-06-21-126Z.json`。该阶段真实断点报告`.run/actual-trade-route-2026-11-30T10-06-24-830Z.report.json`保留316字原正文与十欧报价：relay请求体估算10,725→8,194；源保守14,978→10,601、官方native14,964→10,587，当时仍超9,000。此历史阶段结果由下述最终压缩替代；交易模型成功仍须真实验收。

最终`.run/native-trade-budget-2026-11-30T11-03-45-648Z.report.json`保留原316字正文、完整输入、十欧报价和全部23项选中动作，源保守为8,998、OpenAI官方native为8,984、relay完整字段文档为7,947。`native-schema.ts`仅合并安全nullable分支、共享有收益的精确重复schema，保留enum/const显式类型、boolean定义与全部约束；既有引用或资源/anchor边界不压缩。`doc.ts`按schema/description缓存序列化结果，每次返回新JSON；native提示只去重等价协议说明，完整fallback和本地严格验证保留。独立语义303项、完整85绑定/189封闭对象及独立291份schema×19值共5,529次比较通过，缓存新鲜性与引用边界也通过。该估算只覆盖这份确切场景，不外推任意后续场景。

已知Gemini2.5/3/4的原生Gemini/Vertex使用`generationConfig.responseJsonSchema`保留`$defs`/`$ref`与约束，移除root `$schema`，无同节点enum的const改为等价singleton enum；旧/未知模型保留legacy `responseSchema`，开放对象保留完整fallback。`.run/gemini-modern-json-schema-2026-11-30T11-12-43-192Z.json`通过31场景/2,016断言/39次合成拦截/0外部请求；六份现代实际adapter请求均估算8,985、含147个可解析引用。Google支持的JSON Schema是子集，保留payload和本地验证不等于上游保证所有keyword；未通过真实API证明原生接受或时延，也没有新增自动降级重试。

共享`readSse`修复了独立CR行尾恰落字节边界时延迟派发的问题；兼容OpenAI的已知Gemini2.5/3/4 profile显式low/medium/high现映射到`reasoning_effort`。未配置、未知家族与Ollama不自动加值，max-output、watchdog和refusal/空回复失败规则保留。离线SSE17场景/303断言、思考配置29场景/271断言及cache32场景/354断言通过，相关报告分别为`.run/sse-line-endings-2026-11-30T10-40-34-337Z.json`、`openai-gemini-thinking-2026-11-30T10-43-26-425Z.json`与`cache-zero-telemetry-2026-11-30T10-43-26-724Z.json`。旧EOF无末尾空行仍flush的行为保留，不宣称完整WHATWG合规；也没有证据把此前真实超时归因于CR。

新的真实普通对话又暴露静态衣着、陈设店铺和泛指“大买卖”误开item/merchant/commerce合同。最终两文件窄修不改schema或正文：merchant候选仍保留，只有营业、人员、库存、订单等事实才选择shopBusiness/shopOrder；同时保留实际取得/丢失/消耗/穿脱/转交、明确买卖/成交/取消、active/paused服务、伤势与forced domains，完整jobs六字段及原文保留。独审补齐服药、归还、烧毁、手雷投出、装入/拆卸等动作后，最终65场景/596断言通过：`.run/evidence-route-2026-11-30T12-07-46-328Z.json`。两段真实正文builder重建分别选16/17指令、logical/relay6,423/6,219与7,779/7,427；第一份不是原请求全部extras完全等同的复刻，均不能当provider实测用量。最终旧交易生产管线拦截仍保守8,998/native8,984/relay7,947，报告`native-trade-budget-2026-11-30T12-07-43-277Z.report.json`。部分复杂阳性仍超9K，不能用估算差从实报9,866扣减或宣称任意场景达标。旧route38/46、maskedNPC8/19、角色伤势68在最终源复跑通过；最终独审与manifest见`.run/route-repair-freeze-reviewed-20261130/manifest.json`。

同事件超梦已计分钟时，phase-only world原被当成完全冗余删除，导致活动回执缺失；现在只移除重复相位计时，保留activity，绝对结束时刻仍另行核对。settlement强校验不变。`.run/verify-world-timed-activity-fixed-20261130-2026-11-30T09-38-51-882Z.json`的22场景/231断言及`verify-pi-pipeline-world-activity-result-20261130.json`的27项mock管线通过，0模型/HTTP。

## Stage 2：独立后台执行器与推送

`BackgroundWorldWorker` 已从 `GameService` 拆出，拥有每存档队列、控制器、持久化 attempt、取消、暂停和失败恢复。网络工作在锁外执行，提交在锁内重新核对源回合、attempt、前台活动、断点与确切日志版本。陈旧结果不写补丁；已经收到结果但写入确认不确定时，不重复模型请求。

取消流实际退出前保留旧控制器，避免同存档重叠；不同存档独立。刷新恢复的 running、blocked 和显式错误需要玩家重试，已成功通道保持持久化。submit/action/restart/regenerate/undo 的终态路径负责重新调度，不依赖 UI 读取来唤醒后台。

`BackgroundWorldEvents` 传递存档范围内的通知；transport 先订阅再补读，StoryScreen 合并刷新并防止旧存档响应覆盖当前页面。原一秒轮询已删除。无实际 attempt 的空启动不发通知，避免推送与读取互相触发循环。

既有向量预热路径保留在 GameService：有 embedder 且非 draft/ooc 的回合在 done 后异步调用 `prewarmEmbeddings`，下一 submit 取消；文档缓存按存档/模型隔离，网络期间不持缓存桶锁。`.run/vector-warm-final-2026-11-30T03-45-36-819Z/aggregate.json`汇总4场景40个唯一断言，来自3次保留运行、相关7份源码哈希一致、0外部请求。这验证可选预热/取消/缓存协调，不是一次全新完整运行，也不证明供应商缓存命中或远端质量。

证据：生命周期 21、真实 core 的独立 worker 6、完整 GameService/真实 core 覆盖 21、推送 7。完整 worker 的 21 项由原始 17 项与定向复跑 4 项组成，原失败和复跑文件均保留，未伪称一次全新运行。当前页面的推送、阻断与耗时视觉证据见后文。

## Stage 3–4：十四个真实所有者

`systems/registry.ts` 注册的是 `domainDefinitions` 的 14 项。原 34 个操作模块位于 application 层，只是声明查询/子操作能力的用例，不再注册 34 份持久化状态。Domain reducer 只收到自己的状态和受授权事件，不能读取全局 world、查询其他域或发出任意跨域命令。

| 层  | 持久化所有者                            | 主要事实                                                 |
| --- | --------------------------------------- | -------------------------------------------------------- |
| 0   | world、character、body                  | 时钟/地点；身份/钱包；生理伤势、药效、神经状态与救援     |
| 1   | inventory、cyberware、society           | 实物/住所/车辆；已安装硬件；人物、关系、心事、宿敌与势力 |
| 2   | commerce、jobs、tactical、netspace、law | 经营/供应/债务/服务；委托活动；警戒战局；潜网；通缉警情  |
| 3   | worldSim、phone、memory                 | 城市事实/调度/流言/游标；通讯；场景、锚点、期限与章节    |

领域间持久化依赖为空；跨域读取与事务位于 application 用例，具有显式能力约束。四层标注、唯一事件所有者和 reducer 局部状态是实际约束，不是将原依赖简单折叠成一个仍有环的门面。

### 资产与经营

`inventory.assets` 统一独立物件、散落义体、背包堆叠、穿戴、快捷栏和留置记录。实体的 holder/location 从 value 中移到唯一 custody；独立物件的槽位只引用实体，不再独立双写位置或重复计算件数。`assetOrder` 和 `partOrder` 保留原 objects、backpack、clothing 与 parts 的独立顺序，留置序列使用连续顺序身份。

`ContainerId` 是带标签的 player/home/vehicle/site/npc 身份，旧 DTO 的 place 前缀只在边界适配。带冒号和同名 ID 不通过字符串拆分猜测。world、installed、service、consumed、scrapped、医生和不明 holder 保持明确外部 custody；最后记录位置原值保留，不改成玩家当前地点。

住所与载具增加可声明的 `capacity?: number | null`，单位为件，省略/null 为不限量；现有内容没有被编造有限值。有限容量只拒绝超限净增加；容量下调不删除物品，超量存档可读、可取出，同容器整理允许零净增长。目录、开局住所、gain/seed、购买公寓、载具 buy/steal/grant 均传递容量，公开的 85 项模型动作合同未因此扩张。

`.run/verify-container-capacity-result.json` 的 209 项与 `verify-physical-capacity-owner-result.json` 的 23 项通过，覆盖件数守恒、全创建入口、有限零/null/缺省、超量取出、同容器整理、UI 转移原子性、直接内部绕过拒绝和降低容量不丢失。最终容量版再次完成完整旧新引擎差分 5,782 项、零差异。

`commerce` 集中 typed merchants、orders、经营、库存、手术、服务、债务与物流；物品与义体库存的单位、预留及到货生命周期仍有明确类型。原 `withClinicOperations` 数据注入已经删除，应用用例通过显式查询协调，不再靠隐藏数据打破依赖环。

### 身体、态势、社会与世界

- 生理伤势与疤痕归 body.health，保留 combatSource；`combat.wound/treat` 继续作为受控业务入口，不是另一份伤势所有者。
- tactical.sites 同时保留 alert 和 situation：搜索/峰值与玩家暴露/增援/设备损坏是不同轴，不能无损互相替换。两套独立来源顺序也被显式保存。
- society.people 合并人物卡、personalArc 与 vendetta；独立档案、方向关系知情、势力和已结束历史保留。心事与人物的创建顺序不同，不能从人物表顺序猜测。
- worldSim.eventFacts 是唯一事件正文；events 只是最近事实 key 的有序索引，eventPins 保留仍被调度引用的完整历史。scheduler 保存 eventKey 和私有推进信息，删除的是可写镜像，不是事实索引。
- 两类 rumor 进入单一 typed ledger，保留街头媒体与战斗逐区走样的不同生命周期和可见性。memory 的 fact/note/deadline 锚点使用命名空间、visibility 与原始来源，避免身份碰撞或私密信息提前公开。

### 持续架构门禁

`tools/architecture-boundaries.ts` 已接入 check-data，使用 TypeScript AST 和符号闭包检查语义合同依赖、domain 导入与 reducer 的全局读取/写入旁路。57 项正反例通过，包含 re-export、动态导入、别名、回调、字符串 slices 访问与模块全局写入。

门禁允许明确的世界编解码/事件编排边界及受严格不可变验证约束的 WeakSet 身份缓存。它是受限架构检查，不是任意 JavaScript 纯度或恶意进程内代码的形式化证明。

续接审计发现04:13门禁后已有三份内核源码变更，先前绿灯不能证明当前源。本轮定向复现mutable world原地改钱包后`stateOf`仍返回旧值；修复为仅对经deep-frozen plain JSON验证的slices缓存查询，mutable根重新构造。修复后的21项定向与32项安全检查、5,782项完整差分和26+81项迁移均通过，原始结果分别为`.run/performance-review-cache-fixed-20261130-result.json`、`verify-runtime-performance-safety-cache-fixed-20261130-result.json`、`current-kernel-differential-fixed-20261130T065516781Z/report.json`、`current-migration-fixed-20261130T065528229Z/report.json`。差分及迁移前后相关源码哈希不变，旧运行原样保留。

## Stage 5：因果、知情与事前预演

导演 beat、voiceCues、continuityPins 进入正文生成，但不当作已发生事实入账。旅行和 ActionIntent 用真实规则做只读预演；是否实际执行、次数及正文引文必须在 actionOutcomes 回执中闭环，漏扣、超扣、失败记成功和遗漏回执均不能提交。

双轨场外使用同一已结算 world pulse。未处理来源不再被 `.slice(-8)` 截断；按最早完整回合分批，超大单回合明确 blocked，不能丢因果后推进游标。重大入侵、势力/经营变动、宿敌等来源与临床债务进入稳定溯源，私账只给明确债权人，不自动散发给员工或同势力人物。

幕后真相、公开说法、NPC 私知和玩家确认分别校验；公开后果要求可公开原因或有资格的 publicBy。两路不能使用另一并行通道本次新生成的事实当成已知。逐字引文和资源校验不等于对任意自然语言因果、授权和文风的完整证明。

证据：QuerySnapshot 53 项，来源闭环 76 项，24 轮世界因果 72 项及 59 批正向补丁重放。全部是离线/模拟模型证据，真实连续回合另验。

## 主要界面矩阵验收

`.run/ui-final-accept-20261130-result.json`的base32张已查看截图、19项smoke、8项推送/耗时，以及仓储17/商店16实际动作重放、碎片/导入/隐私/新闻/诊所证据保留。补充汇总`.run/ui-final-supplemental-accepted-20261130-result.json`为passed，26张桌面1600/390px实际PNG逐张查看：损坏义体9项、offered/overdue追踪与知情警情19项、退休输入/历史/记忆的聚焦12项、止血凝露禁用原因10项、真实拾取17项及当前源38项重放。

旧混合失败报告不改写：退休面板19/21的两项通用scrollWidth断言来自空装饰阴影超出7px，新Range/可见frame/hit核验12项证明正文与状态均在视口内；旧loot断言误期望smart-grip，原fixture实际smart-link-module，新证据按源事实逐项比较。实际loot动作早于本次cache修复，之后当前源全26个prefix重放核对已有结果；不能写作浏览器动作发生在修复之后。手机关闭自动读消息的真实缺陷由原所有者修复，14项关闭/打开一次/重开/刷新检查通过。

本次补验团队无生产源码写入、模型/公网请求或真实用户存档/配置写入，813源快照在聚焦运行前后相同。范围是主要变更域投影与列明交互；未穷举每种手术/物品、创角/配置/预设/世界书/provider/远端工坊/图片流程。unknown普通quickhack可填草稿是已有合同，本fixture没有canonical气隙字段，也未执行攻击，不能冒称气隙攻击验收。

## 真实长局、断点恢复与浏览器计时

原六轮`.run/full-plan-live-20261130-2026-11-30T07-04-37-141Z/report.json`保持failed：6计划/2提交/1完成/1失败/4跳过。7次模型请求/7次HTTP含一次格式repair；交易抽取HTTP200后只有1,375字符思考、空正文、无finish/usage，203.675秒后由120秒idle watchdog终止。首轮前台183.013秒、正文结束至GameService终态142.837秒；交易未提交，钱包500。完整正文narrated断点可导出，原运行使用隔离内存，不等于浏览器持久化成功。

独立续跑`.run/full-plan-resume-20261130-2026-11-30T09-46-01-266Z/report.json`从原narrated断点恢复，剩余5计划/1提交/0完成/1失败/4跳过；历史首轮标为prior-complete。仅一个extract和一次HTTP200，0新judge/narrator/repair/commit；收到1,421字符思考但正文为空，143.872秒idle终止，无finish、usage或cache遥测。v3导出仍3records、2snapshots、14域、钱包500和316字断点；五份原工件hash不变，728源在该阶段6652bd24冻结前后相同。该历史失败不因后续预算/路由修复改写，最终源的新恢复另列。

恢复证据分层保留：旧`.run/live-failed-checkpoint-recovery-2026-11-30T07-23-50-929Z/report.json`23项离线检查只证明结构与GameService导入合同；新`.run/browser-narrated-recovery-20261130-2026-11-30T09-44-14-103Z/report.json`27项通过，实际file chooser导入生产IndexedDB，刷新、关页重开及WebLocks接管后，原3条records、所有原快照、14域、钱包500、316字正文和十欧报价均保留，重试按钮可用。两张PNG经所有者查看，0模型/公网请求，原导出hash不变；这一浏览器检查没有点击模型恢复，不代表付款已完成。

此前普通对话浏览器runner的真实UI验收：`.run/browser-calm-unlock-20261130-2026-11-30T10-10-59-804Z/report.json`为failed。一个实际submit、一次HTTP200；此后应用未收到可识别的text/thought、finish或usage事件，judge在181.584秒后触发first-event watchdog，尚未进入新narrate。该harness未截获provider的SSE正文，不能由此推断上游字节数或内部原因；正文结束/渲染/按钮解锁计时均为null，2–4秒目标未获测量。错误后Send恢复可用仅证明错误退出。失败导出仍v3/3records/钱包500；judge尚未完成，因此无新checkpoint。728源55112642、原配置及输入导出hash前后一致，缓存与用量仍unknown。

并发边界：续接聊天误启动的另一runner见`.run/browser-calm-unlock-20261130-2026-11-30T10-10-51-649Z/report.json`；它产生3次HTTP、推进至extract后被人工Ctrl-C中断，状态为interrupted-duplicate，未保留最终导出，不能计作模型失败。它与上述10-10-59 runner曾共享上游并重叠；“一次submit”只限定各自runner，不表示全局独占，两者均不能作为干净的单次时延基线，也不能据此推断超时原因。

本轮之后的真实runner统一由root持独占lease串行执行，辅助模型只在隔离内存配置显式low，原配置不写回。新六轮`.run/refactor-sequence-current-20261130-2026-11-30T11-34-51-700Z/report.json`为6计划/2提交/1完成/1失败/4跳过。首轮所有强断言通过，前台195.787秒、narrator结束至GameService终态27.977秒；judge116.778秒、narrator50.689秒、extract27.659秒，实际input分别20,348/23,355/9,866，cached分别0/21,306/0。第二轮judge181.539秒first-event超时，前台181.805秒；HTTP200有526bytes、35条comment和一个空role事件，不能说上游零字节，但没有有效thought/text/finish/usage。最终v3/3records/1snapshot、无checkpoint、钱包500，729源0418b7f8和配置前后相同。此实报9,866高于预算，后续路由修复只能由新实测证明效果。

新实际UI运行`.run/browser-refactor-current-20261130-2026-11-30T11-42-09-101Z/report.json`单submit/3HTTP：judge与narrate完成，上报input21,206/24,379、output1,641/1,774、cached19,157/22,330；extract只有思考，无正文/finish/usage。应用时钟narrator complete61,948.1ms、最后extract reasoning102,366.3ms、terminal222,392.6ms，约120秒无有效内容后idle终止，extract wire4,307bytes/31comments/7events。失败导出v3/3records/钱包500/narrated base3/323字新正文；source0418b7f8、原配置与输入导出hash不变，两张PNG已查看。没有成功按钮解锁，measured为null；错误后可发送不计2–4秒通过。此运行发生在最终路由修复前，不能把其失败归因为route或CR。

最终ea26c216源的新恢复`.run/refactor-resume-current-20261130-2026-11-30T12-15-23-300Z/report.json`从原316字narrated断点开始，5计划/1提交/0完成/1失败/4跳过。唯一extract/HTTP200，logical估算8,998、call299.652秒/前台300.038秒；21个完整LF事件含一个空role与20个reasoning，59条comment、14,703bytes，共8,993思考字符、0text，无finish/usage/cache。最后有效思考后120.008秒触发idle abort，不能说固定300秒门槛或first-event失败。没有新judge/narrator/repair/commit；v3导出3records/2snapshots/14域、narrated316字/base3、余额500保留，配置、729源及五份旧工件hash不变。失败用量未知，聚合初始0不是provider实报0。真实委托/战斗/结算/休息/双轨后续仍未验收。

委托接受/结算、切场战斗、休息、macro/social推进、summary与push尚未取得连续真实长局证明；上述失败报告不会被离线检查或错误后输入恢复替代。

## 存档版本 3 与失败恢复

实际所有者及路径改变使 SaveMeta、TurnCheckpoint 与导出外壳升级为 3。正常执行只接受最新结构；受支持 v1/v2 经一次性整包转换，不长期维持旧业务分支。

`prepareSaveBundle` 重建确切旧初态，逐条应用旧补丁，再将每个相邻 prefix 转为当前领域补丁；同时转换全部快照和断点的 world/settled patches，保留 seq、void、replaces、sourceSeq 和后台 attempt 来源。只转换最终快照不能满足重放、删楼和重生成。

IndexedDB 原值备份与替换在同一事务中，写失败整体回滚；导入先准备再原子创建，删除同步清理对应备份。损坏 JSON、未知字段、缺失父路径、快照/断点不一致和不支持的版本明确拒收，原始数据保留，不靠 schema 默认值吞事实。

最终容器版于 2026-11-30T03:13:47.004Z 新执行完整 26 项、26 项通过、无过滤：`.run/verify-save-v3-final-container-20261130.json`。覆盖 v1/v2 全历史的每个 prefix、全部快照及 prepared/narrated/extracted 断点、void/replaces/sourceSeq、真实 GameService 导入/导出/再导入、隔离 IndexedDB 原值版本备份与原子失败回滚。

本次缓存修复后的最新复验为`.run/current-migration-fixed-20261130T065528229Z/report.json`：完整26项全部实际执行并通过，容器81项通过，6份相关源码before/after哈希一致，0模型调用、无用户存档/配置写入。该报告覆盖当前源，不将03:13历史运行重新命名为最终新运行。

`.run/verify-save-v3-container-result.json` 另有 81 项通过，覆盖容量零/null/缺省、超量保留、冒号同名容器、唯一 custody 与实体引用、原记录地点、不明医生、资产/零件顺序、void/断点和幂等。更早开发中的 v3 若缺少顺序字段或仍在 gear 保存物理位置则明确拒收且不修改输入；当前 v3 尚未发布，不增加运行时旧布局兜底。

真实文件 discovery 选取最早、最新、最大日志与最多快照四份旧档，最终报告为 **0 份迁移成功、4 份明确拒收、四份原目录 SHA256 全部不变**：`.run/representative-save-readonly-2026-11-30T03-13-19-294Z/report.json`。51 份被检查 meta 都省略 schemaVersion，版本标记本身不能证明属于受支持的历史结构。

原形状与诊断分别保存在 `.run/legacy-save-shape-audit.json`、`.run/legacy-migration-barriers.json`。10 月 23 日文件没有快照且引用已移除开场，10 月 25 日文件的 24 切片、hp/max/bleeds、旧武器/改装/库存、attributes/cred 和 stash/trophies 无法从当前内容还原确切旧初态与单位；11 月 14/18 日文件的双主眼植入冲突于现规则，移除旧数值字段仍无法精确初始化。不猜造伤势/事迹、不丢植入物、不重排 trait 槽，也未加入 `migration.sourceLegacyFacts` 半兼容分支。这是第 9.4 节允许的明确不支持边界，不能写作迁移成功。

## 验收证据与待完成项

| 项目                   | 已有可复查证据                                                                                                               | 最终状态                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 真实十四域与安全事件   | 172项领域、14 owner/34只读DTO；mutable-root修复21项与32安全检查                                                              | mutable-root安全/差分通过；最新全仓门禁另列                           |
| 统一物理账本与容量     | `verify-physical-assets-result.json`：50 项；容器容量 209 项与 owner 容量 23 项                                              | 当前最终容器结构专项通过                                              |
| 完整旧新引擎差分       | `current-kernel-differential-fixed-20261130T065516781Z/report.json`：43eval+10mechanics、5,782断言/14owner/零差异            | mutable-root修复后复验通过，哈希前后一致                              |
| 最终本地性能/安全      | 当前源唯一benchmark newGame199.061ms/同次pre1431.152ms；缓存定向21与安全32通过                                               | newGame仍约慢6.4倍；基准先于mutable-root修复，详见性能记录            |
| 持续架构门禁           | 57项架构正反例；最新完整pnpm check含check-data退出0                                                                          | 当前源全仓门禁通过                                                    |
| 提示词与原生/fallback  | 最终路由65场景596断言；确切交易保守8,998/native8,984/relay7,947，现代Gemini/Vertex8,985；压缩等价5,529比较                   | 离线预算通过；旧实报9,866超9K，修复后实际用量及原生API接受待验收      |
| 后台/推送/耗时         | 生命周期与真实 core 专项通过；桌面/手机 push、blocked、耗时截图已直接核对                                                    | 主要变更界面补验通过，保留未穷举分支边界                              |
| 迁移                   | 当前修复源完整26项+容器81项新复验；四真实旧档0迁移/4明确拒收，原件hash不变                                                   | 支持契约通过；不支持格式的拒收不计迁移成功                            |
| 全仓检查/离线场景/构建 | `continuation-gates-2026-11-30T12-13-34-312Z/report.json`：四命令全新exit0，729源ea26c216前后不变                            | 最终reviewed源check/offline43/build/diff通过                          |
| 真实长局与断点续跑     | 新六轮1完成/1失败/4跳过；最终ea26源恢复0完成/1失败/4跳过；历史失败原件保留                                                   | 第二轮judge及恢复extract各自超时，后续委托/战斗/休息/双轨未验收       |
| 生产浏览器断点恢复     | `browser-narrated-recovery-20261130-2026-11-30T09-44-14-103Z/report.json`27项                                                | IndexedDB导入/刷新/关页接管通过；0模型                                |
| 实际浏览器普通对话     | `browser-refactor-current-20261130-2026-11-30T11-42-09-101Z/report.json`：单submit/3HTTP、323字narrated断点保留，两PNG已查看 | judge/narrate完成后extract idle，无成功按钮解锁，2–4秒未通过          |
| 缓存用量计量           | 合成SSE32场景354断言/runtime6场景46断言；新六轮narrator cached21,306，新浏览器judge/narrator cached19,157/22,330             | 明确0与unknown均保留；已证单次命中，持续命中与受控费用/速度对比待验收 |
| 干净基线 commit        | 完整恢复备份已核验；未提交混合工作区                                                                                         | 未产生历史干净提交；备份替代实施期恢复点，未提交/未部署               |

当前性能、提示词计量口径、缓存边界及视觉证据详见 [性能与观测记录](architecture-v2-performance-20261130.md)。只有上述最终验收完成并有原始结果支持后，才可更新整份计划的完成结论。
