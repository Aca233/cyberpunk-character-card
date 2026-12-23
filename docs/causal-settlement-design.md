# 因果事件结算：原设计与现行核销

**现行自由输入按整轮候选变化集核销，不按事件图分别提交。** 例如，定稿写明“你付了十欧元，接过一瓶水”，抽取却只记了拿水。核销发现漏款后，正文留在断点，余额和背包都不变；同轮另有一笔还款也不会先到账。补齐并通过核验后才一起提交。若买水已由界面操作结算，正文复述应核对回执，而不是再扣款、再发货。

## 从定稿到正式账目

常规自由输入走 [Planner → Narrator → Extract](../packages/core/src/narrator/turn.ts)。Planner 只为查询提供线索，不裁决行动成败；Narrator 写定稿，可附 `<ledger>` 交接单；Extract 提出变化。场外回答跳过状态同步。交接单用于查漏，玩家意图、报价或交接单本身不能证明成交。
1. **解析候选。** [按域选择抽取字段](../packages/core/src/narrator/prompts/extract.ts)，由 [wireDocToNarrativeExtract](../packages/core/src/narrator/extract-wire.ts) 转为内部 [NarrativeChangeSet](../packages/core/src/narrator/narrative-schema.ts)：`updates`、`creates`、`removals`、`facts`、`unresolved`。补查后仍有 `missing_context` 或 `hard_conflict` 就停止；`unmodeled_detail` 只记说明，不入账。
2. **从回合基线试算。** [applyNarrativeChangeSet](../packages/core/src/narrator/narrative-change-set.ts) 绑定实体，在 [NarrativeDraft](../packages/core/src/narrator/narrative-draft.ts) 中按目标合并更新，拒绝互斥终值、同字段混用终值和差量等冲突。标为可选的更新若在副本上失败，就撤去对应记录并留下诊断；这不是按事件部分提交。
3. **双向核销。** [resultClauses](../packages/core/src/narrator/narrative-evidence.ts) 从旁白筛选实际结果，排除台词、假设、否定等；[verifySettlement](../packages/core/src/narrator/narrative-coverage.ts) 对照定稿、候选前后状态和准备阶段引用的操作回执，既查无据或重复记账，也反查漏记的收支、物品、伤势和死亡。可唯一定位的登记商店单笔买入还会复算交易、核对库存。
4. **核对跨域依赖。** 工作区的 `narrative-dependencies.ts` 中，`verifyDependencies` 将委托到账、现金还债与本轮收支逐笔匹配，同一笔不能用两次；核对实际抵达与地点变化；对符合条件的诊所交易按原始报价核对拆装、侧别、费用和工期。所有必需核验通过后，草稿生成领域补丁，再处理联动信号与被动时钟。此时仍未写正式日志。

## 同步失败与断点恢复

[回合断点](../packages/core/src/narrator/checkpoint-schema.ts)使用 `schemaVersion: 5`。继续前核对存档、基线版本、输入、重发目标和已保存的引用；仍需请求模型时，工作区的 `resume-connection.ts` 要求对变化或未知的连接信息重新确认。

| 断点        | 继续时做什么                                                                                                                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prepared`  | 复用准备好的上下文与正文消息，从写正文继续，不重跑 Planner。                                                                                                                                                                                                                        |
| `narrated`  | 复用定稿与交接单。没有抽取结果就继续抽取；已有 `extractProgress` 则核对基线、输入和正文指纹，复用候选重新核销，不重写正文。                                                                                                                                                         |
| `extracted` | 不请求模型。[settleNarrative](../packages/core/src/narrator/pipeline/extract-settlement.ts) 从原基线重演保存的变化，[抽取阶段](../packages/core/src/narrator/pipeline/extract-stage.ts) 比对 `settledWorld`、`settledPatches` 和 `accepted`；不一致即停，不在已结算快照上再加一次。 |

每次执行的格式修复、对象补查与定向校正[共用一次额外同步额度](../packages/core/src/narrator/pipeline/builder.ts)。拦截、空答或截断不自动重试。`SettlementGap` 首次出现时保留定稿和失败进度；玩家手动继续后，以**本次重演**识别的缺项为准，才允许[受限补账](../packages/core/src/narrator/pipeline/extract-correction.ts)（`cash`、`items`、`trade`、`body`），不能凭错误文本改写整份账。

[GameService](../packages/runtime/src/game.ts) 负责正式提交；[IndexedDB 写事务](../packages/runtime/src/idb-store.ts)核对版本和断点，一起追加日志、登记请求去重信息并清除匹配断点。之后[读档重放](../packages/core/src/kernel/turnlog.ts)使用有效日志补丁，不再抽取。

**“只保存正文”不是继续同步**：`commitCheckpointManual` 写入 `unsettled` 记录，命令和补丁为空，清除断点；不能用它替换重发前的原回合。正文中断留下的 `draft` 也不是已结算回合。

## 历史与完成度

2026-11-17 原设计（`fb2710c`，当时的交付记录 `6db9bc4`）要求 `changes`、`messages` 中的每一项恰好归属 `events` 中的一个事件，`requires` 只指向前序事件或主行动成功前提 `$action`。例如接入失败阻止保险柜取款，但独立还款仍可提交，再按已落账部分改写正文。**这是旧协议，不是当前请求示例。** 当时的测试数、调用次数和 token 估算不作为现版验收依据。

对照[重构计划第 5 节](plans/game-rebuild-2026-12-23.md)与[阶段记录](plans/game-rebuild-progress-2026-12-23.md)，上轮模拟验证已覆盖买水漏账、手动续算和防重复入账；**通用依赖核销仍未完成**。当前依赖由具体领域规则表达，没有统一的 `proposal.dependsOn` 图或逐组独立草稿。语言规则只能核对可识别的主体、金额、交付和结果，不能据此保证任意多笔交易或所有自然语言因果都能正确拆分。

恢复也有一个限制：普通 `narrated` 断点虽不再生成正文，但 `GameService.submit` 仍先解析正文连接。若只配置了独立辅助模型，可能在抽取前返回 503；`extracted` 的本地重演不受此限制。
