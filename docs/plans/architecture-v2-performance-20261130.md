# 架构重构性能、缓存与观测记录（2026-11-30）

本记录与[实施记录](architecture-v2-implementation-20261130.md)配套，区分同场景离线体积、确定性本地计时、实际供应商用量、后台行为与浏览器观察。它们不能互相替代，也不能由一次通过推导任意长局的速度、质量、费用或缓存命中保证。

当前14域、独立语义合同、后台worker/推送和统一物理账本已实施；最终ea26c216源的check/offline43/build/diff新运行通过。确切交易场景的源保守8,998、官方native8,984、relay7,947、现代Gemini/Vertex8,985是离线估算；修复前新首轮provider实报extract9,866超9K，最终源恢复无usage，尚未证实实际预算。新六轮、浏览器抽取及最终源恢复均失败，原始结果与完整断点保留；真实连续长局、正文后秒级解锁与持续缓存对比仍未完成。

## 1. 计量口径与历史基线

- 提示词比较使用相同 fixture、当前状态和依赖，只替换冻结源；历史源码目录 `.run/architecture-perf-baseline-20261130-085242/` 与辅助子线 baseline 保留，不能用不同场景的数字计算降幅。
- 仓库 requestInputTokens 是估算器，不是 provider 分词或实际计费。源预算取“native 消息 + response schema”与“同位置完整文本 fallback、无 native schema”两条路径较大值；另截获适配器实际发送的请求体，计入转换后的文本/schema，防止漏算 provider 转换增量。统一沿用 estimateTokens +256 固定开销 + 每适配 message8 的估算口径。
- fast 只对合格场景有效。交易、战斗、气隙或已有风险状态的 fast 体积仅可作诊断，不能列作实际快路径收益。
- 原方案的fast≈3,500、extract5,000–9,000是验收目标。列明的route阶段synthetic fixture满足；最终确切真实交易的保守、官方native、relay与现代Gemini/Vertex估算均达标，须分别列示，不能由fixture或百分比缩减推导任意未来请求恒定达标。

最早契约去重阶段的同 fixture 估算保留为历史 B0：

| 场景 | 完整判断 B0 |            轻量判断 B0 | 抽取 B0 |
| ---- | ----------: | ---------------------: | ------: |
| 日常 |      22,891 |                 11,716 |  27,412 |
| 交易 |      22,954 | 11,717（无快路径资格） |  28,577 |
| 气隙 |      18,120 |  5,050（无快路径资格） |  21,880 |
| 战斗 |      22,663 | 11,488（无快路径资格） |  30,467 |

中间一轮辅助上下文缩减曾达到 fast日常4,575、extract14,513 /17,188 /13,571 /19,278。这些数值已被后续预算工作替代，且当时仍未达标；`.run/auxiliary-prompt-size-comparison-20261130.json` 保留该阶段原始数据，不再写作最终结果。

## 2. 最终提示词预算与语义保护

当前实现按阶段投影辅助上下文：有限身份候选与相关人物事实分开，保留本轮物理、资源、知情、债务、因果与预检信息；完整旁白人物卡、预设、世界书顺序、role/depth、图片与 assistant prefill 不因辅助请求缩减而删改。默认独立合同仍覆盖全部 85 动作，缺少字段可按正文引文进行受限扩域，不能静默漏账。

OpenAI官方且合同满足strict能力时使用原生封闭schema；兼容端点接受json_schema不证明其会严格约束。有`schemaFallbackContent`的非strict请求首次即走`json_object`，在同role/同位置发送完整字段文档，无fallback的泛用合同保留非strict schema。Anthropic relay、Gemini无schema与明确400/422参数拒绝后的降级也保留完整文档；blocked、content_filter、refusal、空输出或不完整输出保持明确失败。交易/固定服务路径明确为`facts[].inventory.transactions`，现金拾取/额外小费用为`facts[].economy.loot`。

| 场景        | 源native+schema | 源完整fallback | 源较大值 | 适配器请求体最大估算 | 资格与目标                        |
| ----------- | --------------: | -------------: | -------: | -------------------: | --------------------------------- |
| 日常fast    |           2,671 |          3,012 |    3,012 |                3,031 | 合格fast；约3.5K                  |
| 日常extract |           5,408 |          4,947 |    5,408 |                5,475 | 5K–9K                             |
| 交易extract |           6,733 |          5,890 |    6,733 |                6,816 | 5K–9K；无fast资格                 |
| 气隙extract |           5,608 |          4,848 |    5,608 |                5,677 | 5K–9K；无fast资格                 |
| 战斗extract |           8,869 |          6,057 |    8,869 |                8,980 | 完整伤势/人物事实保留；无fast资格 |

route阶段`.run/verify-final-prompt-budgets-relay-docs-result-20261130T100247034Z.json`的40项通过；首轮/多人报告`verify-first-multi-budget-relay-docs-result-20261130T100242510Z.json`另40项通过，合计55次fake fetch、0外部请求。两报告覆盖当时route源；最终匿名人称guard另有8场景/19断言，未把旧报告改称最终全源冻结。0812两组40项及07:32战斗9,025超限的历史原件保留。

首轮选一个fast，适配最大2,929、extract6,711；三NPC的fast候选4,857超限，按native/fullfallback预算加128预留直接一个full/零fast，full最大25,272、extract7,956。完整人物卡和知情事实保留。四fixture extract最大来自Gemini，fast最大来自Anthropic relay；这些是适配请求体估算，不是模型已处理或实际计费token。

真实断点与fixture分开：`.run/actual-trade-route-2026-11-30T10-06-24-830Z.report.json`使用原316字交易正文和十欧报价、实际runNarratorTurn构造及四次本地provider拦截。修正完整物名中的职业词、陈设终端和已核对报价的误路由后，该阶段relay完整文档请求体估算10,725→8,194；源保守14,978→10,601，官方native14,964→10,587，当时后两者仍超9,000。已知人物不误建卡，未知/歧义及“家伙/主人”等匿名指代仍保守保留建卡和装备规则；未裁掉真实inventory/jobs/NPC合同或domainRequests兜底。该历史报告保留，预算由后续压缩报告替代，不能写作真实交易模型已通过。

压缩阶段`.run/native-trade-budget-2026-11-30T11-03-45-648Z.report.json`保留原316字正文、完整输入、十欧报价与全部23项选中动作；最终路由源重跑`native-trade-budget-2026-11-30T12-07-43-277Z.report.json`数值相同，结果如下：

| 同一真实交易场景路径             | 最终估算token | 验证范围                                      |
| -------------------------------- | ------------: | --------------------------------------------- |
| 源native/fallback较大值          |         8,998 | 原逻辑请求含完整schema及256预留               |
| OpenAI官方native实际adapter      |         8,984 | 本地拦截，strict:true；未证明真实上游接受     |
| 当前relay完整fallback实际adapter |         7,947 | 完整字段文档，json_object                     |
| 现代Gemini/Vertex实际adapter     |         8,985 | Gemini2.5/3/4六份相同body，responseJsonSchema |

压缩仅合并安全nullable分支与有收益的精确重复schema，保留enum/const显式类型、boolean定义和全部约束，跳过既有ref或resource/anchor边界。独立303项语义检查、85绑定/189封闭对象、291份schema×19值共5,529次比较与fresh JSON缓存检查均通过。native协议仅去重说明，完整fallback与本地严格验证保留。该场景native冷序列化47.26ms、命中缓存均值0.109ms；完整85动作带description诊断冷构造610ms、缓存0.44ms。来源为`native-budget-performance-2026-11-30T11-03-44-582Z.json`，不外推模型时延。

现代Gemini/Vertex改用`responseJsonSchema`保留`$defs`/`$ref`，旧/未知模型保留legacy `responseSchema`、开放对象保留完整fallback。`.run/gemini-modern-json-schema-2026-11-30T11-12-43-192Z.json`通过31场景/2,016断言、39次合成拦截/0外部请求；六份现代body各32,519字节、147个可解析引用，估算8,985。仅移除root `$schema`、将无同节点enum的const改为等价singleton enum；业务名和enum/default数据不重写。Google原生支持JSON Schema子集，保留payload和本地约束不证明上游强制所有keyword，实际原生接受须另测；无HTTP400自动重试或降级。8,985距上限仅15，不能承诺新增机制或任意未来长局恒定达标。

后续真实首轮同一次extract的逻辑保守8,668、relay估计7,526，而provider实报input9,866/output3,209/cache0，不能混为同一计量值或假定固定换算。最终窄路由修复只在缺乏变化证据时不选择item/merchant/commerce合同：merchant候选仍保留，营业、人员、库存、订单事实才选择shopBusiness/shopOrder；同时保留实际库存动作、明确买卖/取消/服务、完整jobs、伤势与forced domains。独审补齐搜取、服药、归还、烧毁、手雷、装拆等召回，最终65场景/596断言与旧route38/46、maskedNPC8/19、角色伤势68通过。两段真实普通正文builder重建的logical/relay6,423/6,219和7,779/7,427只是离线估算，第一份未声称原extras完全等同；部分复杂阳性仍超9K。最终源manifest为`.run/route-repair-freeze-reviewed-20261130/manifest.json`，不能据差额从9,866扣减推算新账单。

本次四份 extract 合同在 Anthropic 官方的 output_config 能力判定中不受支持，实际走完整 fallback；fast 的官方 native schema 有发送。封闭合同与可靠降级均保留，不能把这一报告改写成所有供应商都用了原生 strict。

已修复预算核对暴露的两项真实召回问题：唯一、活着且在场的既有人物职业称呼不误开新卡；击中、跌倒、擦破等已发生伤势能激活 damage/heal/healthCondition。强新人证据、歧义、场外或死亡候选仍保守处理，不能通过关闭 npc body 字段制造体积达标。

既有分阶段回归包括独立语义303、delta98、native46、管线27、辅助上下文36、fallback31、缓存7/12及provider可靠性34；此前路由407、fast59、职业/伤势68另有定向结果。`.run/audit-compact-shared-duties-20261130-result.json` 的4项新职责核对通过：native/full保留相同结算与场景摘要职责，holding/weaponHold保留完整结束态、收枪空值、change-only和取得依赖，未靠删职责达标。以上仍是离线估算与合同证据，不是实际分词、计费、时延、写作质量或缓存命中实测。

## 3. 本地内核性能

十四域早期实现曾在初始化中对不断增长的 NPC DTO 与 society 反复做完整解析，并重复创建快照，出现近似 O(N²) 的开销。性能修改保留原 schema、权限、过期事件、原子拒绝、生命周期、随机数和补丁协议：
- 只有通过深冻结 plain JSON descriptor 检查的不可变数据才保留共享身份；getter、浅冻结、异常原型、符号/隐藏键、稀疏数组、循环与非 JSON 值不能进入该复用信任路径。
- 按原 schema 验证并缓存已验证的不可变 NPC/人物行；变化行仍重新验证。只清理事件触及的空人物/现场聚合，顺序索引校验使用 Set。
- 每个应用 stage 只创建一次 current(draft) 快照；派生命令和下一生命周期 stage 仍取得新快照，避免使用陈旧查询。

以下为较早03:19容器冻结时的历史测量：每项一次warmup、五个样本，取中位数，单位毫秒。它覆盖当时源码，不能当作本次续接后的最新测量。

| 场景                  | 优化前 canonical | 最终容器 canonical | 同次 pre14 |
| --------------------- | ---------------: | -----------------: | ---------: |
| 完整内容 newGameWorld |         1,656.73 |             339.10 |      22.61 |
| advance 1 分钟        |             5.76 |               2.15 |      0.177 |
| advance 60 分钟       |             4.95 |               1.99 |      0.160 |
| money 操作            |            0.090 |              0.124 |      0.030 |

原始脚本`.run/measure-runtime-performance-fix.ts`；历史结果`.run/runtime-performance-final-container.json`，时间2026-11-30T03:19:09.920Z，相关哈希见`runtime-performance-final-container-source-hashes.json`。优化前、immutable-rows与staged-snapshot中间结果均保留。

该历史newGame范围289.86–382.26ms，相对更早canonical中位数约改善4.9倍，但对同次pre14仍慢约15倍。不同运行负载和源码不同，不能把下面的新数据与339ms直接相减计算收益。

本次续接确认04:13全仓检查后已有三份内核源码修改，因此授权一次独立当前源测量：`.run/runtime-performance-resumed-review-20261130T1454.json`。同协议一次warmup、五样本，完整内容和精确pre14的事实相同，相关源哈希保存在同名`-source-hashes.json`。

| 当前源场景           | canonical中位数ms | 同次pre14中位数ms |
| -------------------- | ----------------: | ----------------: |
| 完整内容newGameWorld |           199.061 |            31.152 |
| advance 1分钟        |             0.813 |             0.349 |
| advance 60分钟       |             0.604 |             0.350 |
| money操作            |             0.101 |             0.041 |

当前newGame仍约为同次pre14的6.4倍。221次人物seed/tie初始化仍反复枚举增长中的人物表，行缓存没有消除这一近似O(N²)形态。原计划没有newGame绝对毫秒门限，但这项退化必须保留；没有重型交易基准可供外推。

上述基准先于本轮mutable-root正确性修复：实际复现原地改钱包后`stateOf`仍返回旧值，随后将queryCache限制为已验证deep-frozen plain JSON的slices，mutable根重新构造，immutable主路径保留。`.run/performance-review-cache-fixed-20261130-result.json`21项定向与`verify-runtime-performance-safety-cache-fixed-20261130-result.json`32项安全通过，覆盖mutable钱包/嵌套资产/非法修改、immutable身份复用/隔离和过期事件拒绝；修复后完整差分5,782项和迁移26+81项通过。未为修复重复基准，不能把前述数字改称修复后的新测量。WeakSet纯度约束不是任意Proxy或恶意篡改内建原型的形式化证明。

## 4. 后台执行、解锁与真实时延

正文和前台结算先持久化并返回，双轨场外、场景归档由独立 BackgroundWorldWorker 继续。每存档串行、不同存档独立、陈旧结果丢弃、失败显式重试及写入确认不确定恢复，均已有离线与真实 core 的专项证据。

可选向量预热沿用GameService的done后异步入口和下一submit取消机制；按存档/模型隔离的文档缓存只在本地桶操作期间持锁。`.run/vector-warm-final-2026-11-30T03-45-36-819Z/aggregate.json`为4场景40个唯一断言，来自3次保留运行、相关7份源哈希相同、0外部请求；验证预热/取消/缓存协调，不是一次全新完整运行或供应商质量/命中率证明，也不要求未配置用户新增向量服务。

原六轮`.run/full-plan-live-20261130-2026-11-30T07-04-37-141Z/report.json`保持failed：6计划/2提交/1完成/1失败/4跳过，无外层重试。首轮前台183.013秒，正文结束至GameService终态142.837秒；judge13.239秒、narrator26.529秒、extract119.853秒、格式repair22.672秒。extract实际input6,504/output3,570，对应保守请求估算11,494；repair实际input9,787/output3,273。7次模型/7次HTTP中6次complete、1次error，6次已报usage累计input105,477/output13,873，失败调用费用未知。全部cache字段缺失，unknown而非零命中。

原交易轮前台515.882秒后error，正文结束至错误终态203.825秒，抽取203.675秒。HTTP200后只有1,375字符思考、text空、无finish/usage，触发120秒idle watchdog；不是35分钟harness deadline。钱包仍500、无交易commit、macro/social游标仍-1，不能从正文描述收十欧或后台idle推导成功。原finalizer保留14域、3records/1snapshot及narrated断点，728源前后不变；其checkpoint运行态是隔离内存，未证明浏览器IDB恢复。

独立恢复`.run/full-plan-resume-20261130-2026-11-30T09-46-01-266Z/report.json`只提交原交易narrated恢复，剩余5计划/1提交/0完成/1失败/4跳过，旧首轮另列prior-complete。一次extract/一次HTTP200、0新judge/narrator/repair/commit，1,421字符思考、空正文，143.872秒idle终止，finish/usage/cache均未上报。v3导出保留3records/2snapshots/14域、钱包500、316字断点，五份原工件hash不变，该阶段生产源6652bd24稳定。此历史失败不因后续route/预算修复改写；最终源的新恢复另列。

断点保存另有分层证据：旧FileDocStore/GameService离线23项验证结构合同；`.run/browser-narrated-recovery-20261130-2026-11-30T09-44-14-103Z/report.json`27项实际生产IndexedDB导入、刷新、关页重开及WebLocks接管通过，原3records、快照、14域、500余额、316字正文、十欧报价及可用重试按钮保留，原导出不变、0模型/外部请求。它没有执行模型重试。导入可合法新增head snapshot，核对旧快照保留、每prefix有效和第二轮导入导出稳定，不要求与原导出逐字节相同。

此前普通对话浏览器runner报告`.run/browser-calm-unlock-20261130-2026-11-30T10-10-59-804Z/report.json`为failed：一个固定输入、一次实际UI submit/一次HTTP200；应用未收到可识别的text/thought、finish或usage事件，judge在181.584秒后触发first-event watchdog，尚未进入新narrate。harness未截获provider的SSE正文；界面既有的首轮正文不算本次产出，不能据此推断上游字节数或内部原因。正文完成、最后正文渲染及按钮解锁时间均为null，不能计算正文后2–4秒，也不能用错误后Send可用代替目标。失败导出仍v3/3records/钱包500，judge未完成故没有新checkpoint；usage/cache/finish均缺失。728源55112642、原配置及输入导出hash不变，该runner未重试、未换输入或供应商。

并发边界：另一runner的`.run/browser-calm-unlock-20261130-2026-11-30T10-10-51-649Z/report.json`保留3次HTTP及extract阶段事件，随后被人工Ctrl-C中断，记为interrupted-duplicate，没有最终导出；这不是模型失败或成功时延证据。两个runner曾共享上游并重叠，“一次UI submit”仅限定各自runner，不能声称全局独占或干净单次性能基线，也不能由并发推断10-10-59 runner的超时原因；181.584秒仍是该runner实际trace中的watchdog时长。

phase-only超梦活动回执修复保留activity、移除重复计时而不放松settlement；22场景/231断言与27项mock管线通过。它和请求体缩减均不能替代当前真实调用链失败的验收结果；真实委托、切场战斗、休息、双轨、summary与push仍待完整长局验收。

随后修复共享SSE独立CR行尾位于字节边界时迟迟不派发的缺陷；LF、跨片CRLF、UTF-8、abort及watchdog保持原行为，旧EOF无末尾空行仍flush也保留，不宣称完整WHATWG合规。兼容OpenAI的已知Gemini2.5/3/4 profile显式low/medium/high现传`reasoning_effort`；缺省/未知家族/Ollama不加自动值，max-output和失败规则不变。`.run/sse-line-endings-2026-11-30T10-40-34-337Z.json`17场景/303断言与`openai-gemini-thinking-2026-11-30T10-43-26-425Z.json`29场景/271断言通过，均0外部请求。没有真实字节证据把此前超时归因于CR。

本轮串行真实验收使用独占lease与单TransformStream字节观察，显式aux-low只存在隔离配置，原配置不写回。`.run/refactor-sequence-current-20261130-2026-11-30T11-34-51-700Z/report.json`为6计划/2提交/1完成/1失败/4跳过。首轮前台195.787秒、narrator完成至GameService终态27.977秒；judge116.778秒、narrator50.689秒、extract27.659秒，无repair。第二轮judge181.539秒first-event watchdog，前台181.805秒；HTTP200有526bytes、35comments、一个空role事件，但无有效thought/text/finish/usage。最终v3/3records/1snapshot/无checkpoint/钱包500，729源0418b7f8与原配置前后相同。首轮GameService代理仍远高于4秒，也不是实际UI按钮计时。

实际UI `.run/browser-refactor-current-20261130-2026-11-30T11-42-09-101Z/report.json`为单submit/3HTTP，judge与narrate完成后extract idle失败。narrator complete位于应用时钟61,948.1ms，最后extract reasoning102,366.3ms，terminal222,392.6ms；extract wire4,307bytes/31comments/7events，只有思考，无text/finish/usage。失败导出v3/3records/钱包500/narrated base3/323字正文，729源0418b7f8、原配置与输入hash未变，两PNG已直接查看。没有成功按钮解锁，measured为null，不能用错误后可发送代替2–4秒；它发生在最终路由修复前，不据此推断route或CR是超时原因。

最终源恢复`.run/refactor-resume-current-20261130-2026-11-30T12-15-23-300Z/report.json`为5计划/1提交/0完成/1失败/4跳过，原首轮仅历史prior-complete。单extract/HTTP200，logical估算8,998，call299.652秒、前台300.038秒；21个完整LF事件为一个空role与20个reasoning、59comments/14,703bytes，共8,993思考字符、0text、无finish/usage/cache。最后有效思考后120.008秒idle abort，不能称固定300秒门槛、零字节或first-event超时。0新judge/narrator/repair/commit；v3/3records/2snapshots/14域、316字narrated/base3、余额500，最终ea26源码、原配置与五旧工件hash均未变。缺失usage仍unknown，聚合初始0不证明失败调用免费或cache0。

## 5. 缓存：资源复用与上游命中分开

Gemini 缓存续期保留网关路径。仅明确标记为 builtin 的只读前情/近期事实可在原顺序进入 contents；未标记的用户/预设 system 是屏障，即使没有传统标题也不能跨越。这样可稳定纯静态前缀资源，同时保留用户指令、深层注入和 assistant prefill 的语义。

离线 `.run/verify-origin-aware-gemini-cache-result.json` 的7类检查，六个相邻实际 judge 请求产生 create1/reuse5 的资源身份；provider cache12、可靠性34及路径矩阵18另有通过。这是离线请求/缓存句柄证据，**不是供应商 cached tokens、持续命中率、费用或延迟实测**。

本次另修正计量丢失：OpenAI、Anthropic、Gemini明确上报的cache=0保留，字段缺失仍为undefined；OpenAI分片usage按字段合并，后帧不再覆盖前帧input/cache。core管线与runtime入账的addUsage同样保留明确0。`.run/cache-zero-telemetry-2026-11-30T09-43-43-974Z.json`32场景/354断言、31次fake fetch通过；`runtime-cache-zero-2026-11-30T09-45-26-357Z.json`6场景/46断言以生产extracted→appendAt→parseLog路径验证，均0真实模型/外部HTTP。未扩展UI或context total API；total只是已报告token的合计，完整计量率仍看每次调用。以上证明计量正确性，不证明最终供应商缓存命中；真实失败调用缺失遥测仍unknown。

更早两次 OpenAI 兼容缓存探针的真实上报保留为历史：

| 样本 | inputTokens | cachedInputTokens | outputTokens | 请求耗时 |
| ---- | ----------: | ----------------: | -----------: | -------: |
| 1    |       4,598 |             2,549 |          112 | 32.165秒 |
| 2    |       4,586 |             2,537 |          103 | 19.992秒 |

来源 `.run/verify-pi-live-cache-result.json`，均 finishReason=stop、输出 `{"ok":true}`。它们只证明这两次响应上报了上述用量，不证明当前最终提示词、Gemini 或任意模型/端点持续命中。

同端点原模型显式aux-low诊断`.run/aux-transport-current-2026-11-30T10-45-06-977Z/report.json`单请求通过，23,605.8ms，上游上报input2,626/output297/cached577。字节观察显示约1.3秒已来首字节，LF分帧，约23.6秒前主要是role/comment事件；因此这次延迟不能归因于CR修复，也不证明完整回合或持续命中。原配置hash不变。三个独立候选各测一次，分别返回MINIMAL不支持、上游算力不足和first-event超时，均保留失败，不把模型目录存在当作可用或快速的证据。

本轮完整调用链已有实际命中与明确0，按响应分别记录，不能合并成持续命中结论：

| 运行/阶段                          |   input |  output | cached input |
| ---------------------------------- | ------: | ------: | -----------: |
| 新六轮首轮judge                    |  20,348 |   1,536 |            0 |
| 新六轮首轮narrator                 |  23,355 |   1,636 |       21,306 |
| 新六轮首轮extract                  |   9,866 |   3,209 |            0 |
| 新浏览器judge                      |  21,206 |   1,641 |       19,157 |
| 新浏览器narrator                   |  24,379 |   1,774 |       22,330 |
| 新浏览器extract及最终源恢复extract | unknown | unknown |      unknown |

另外两个已有Flash连接各一次独立诊断分别明确返回429每日配额耗尽（`.run/aux-profile-transport-2026-11-30T11-50-36-869Z/report.json`）与503磁盘负载97.1超过95（`11-51-41-614Z/report.json`），均未写配置；这不建立可用快速路线。上述选定relay样本也不证明Gemini原生缓存持续命中、费用改善或受控前后速度对比。

另外两个已保存连接的单次探针`.run/aux-profile-transport-2026-11-30T12-27-44-272Z/report.json`与`12-28-16-677Z/report.json`均明确返回503“模型没有可用上游”，各1HTTP、noRetry:true、原配置hash不变，均保留failed，未作为成功路线切换。

## 6. 流式耗时字段与视觉证据

| 字段           | 应用观测含义                                         |
| -------------- | ---------------------------------------------------- |
| firstEventMs   | 第一个归一化 LlmEvent，可能为空文本、done 或 blocked |
| firstContentMs | splitter 之前第一段非空 thought/text                 |
| firstThoughtMs | 思考通道第一段内容                                   |
| firstTextMs    | 非思考文本通道第一段内容                             |

字段是非负整数毫秒的可选诊断信息，跨分片、脱敏缓冲、终止、异常尾帧、断点和导入导出保留；不伪造旧记录时间。它不是 HTTP 首字节，也不是模型内部隐藏思考耗时。立即停止的离线样例 `[5,20,20,40]` 在原始内容仍被密钥前缀缓冲时仍保留，原始前缀不泄露。

已有桌面/手机视觉检查实际读取截图：push running/error、blocked 显式重试、过程面板五行 timing；桌面 timing区域687/687、390×844手机336/336，未见裁剪/重叠，手机右边界处于视口内。来源 `.run/handoff-stage2-ui-visual.md` 与 `stage2-ui-push-result.json`、`stage2-ui-timing-push-result.json`。

另有真实 canonical UI 的19项 smoke，涵盖正文草稿、保存穿搭、地图搜索、委托追踪、通讯线程、导出和刷新重放。所有上述浏览器环境隔离了用户 profile/IndexedDB/localStorage，阻断公网请求，使用 synthetic save 或明确标记的 mock 流，没有真实模型调用。**这些不是“每一个 UI 功能全部验证”**。补充主要变更界面矩阵已汇总为`.run/ui-final-supplemental-accepted-20261130-result.json`，26张实际1600/390px PNG逐张查看，保留base32和phone14既有证据。

补验包括损坏义体9项、追踪/知情警情19项、退休输入/历史/记忆聚焦12项、凝露禁用原因10项、loot17项实际UI及38项当前源重放。旧退休scrollWidth与错误smart-grip断言保持失败原件，采用新的内容Range/源fixture对照证据解释；未把历史失败报告整体改成通过。loot浏览器动作先于cache修复，当前源重放随后完成，二者时间边界保留。所有浏览器均为隔离上下文，补验无生产源码/真实用户数据写入、无模型或公网请求。

本矩阵不穷举每个手术/物品分支，亦不证明创角/配置/预设/世界书/provider/远端工坊/图片流程全部实测。完整截图索引、来源和被保留的历史失败在上述汇总JSON中。

## 7. 最后集成门槛

最终`.run/continuation-gates-2026-11-30T12-13-34-312Z/report.json`的check/offline43/build/diff四命令均新运行退出0，729文件SHA256前后为`ea26c216743742e8e821cea353d2d6f8b7329bcb970c2f214cfc19b94672d429`，与独审通过的route manifest和最终恢复运行相同。0418阶段三文档格式失败及check复跑、a378等中间门槛均保留历史范围，不改写原结果；09:41期间源改变的sourceUnchanged:false原件仍保留。领域172、物理50、容量209+23、mutable-root21+32、差分5,782与迁移26+81的已接受证据保留，未为纯路由/provider更改重复全套迁移。

仍未完成的目标：
- 原六轮、独立恢复、新六轮与最终源恢复均未跑完全局，后续委托、切场战斗、结算、休息与双轨场外未取得完整真实证据。
- 确切交易最终离线预算通过；首轮实际extract9,866曾超9K，最终修复后没有可用usage证明实测达标；现代原生API真实接受和复杂场景仍需各自验证。
- 新浏览器已有正文但extract idle，无成功解锁；新首轮GameService代理27.977秒仍超4秒，不能写2–4秒通过。
- 实际部分调用已上报非零cache、明确0与失败unknown，但持续命中及受控费用/时延对比仍缺。
- 已接受主要变更UI矩阵及实际IDB断点恢复，不扩大为每个产品分支已穷举。

更早的全仓绿灯只属于其当时源代码，不能证明并行修改后的最终版本。完整计划结论以[架构方案](architecture-v2-clean-overhaul.md)与[实施记录](architecture-v2-implementation-20261130.md)最后的验收矩阵为准。
