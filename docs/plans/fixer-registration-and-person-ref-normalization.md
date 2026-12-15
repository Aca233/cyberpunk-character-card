# 自定义中间人委派与人物引用规范化修复计划

状态：已完成（2026-12-15）

## 问题背景

1. **P0-1：自定义中间人发布委托失败**
   - `packages/core/src/systems/jobs/apply.ts` 的 `offerJob` 在 `fixer` 尚未登记到 `jobs.fixers` 时，会查询已有 NPC 卡、校验资格并自动补充登记中间人。
   - 但 `packages/core/src/narrator/narrative-society.ts` 的 `applyJobs` 创建 `job` 时仅检查 `requireState(fixers[fixer], ...)`，未复用 NPC 查询、资格校验与自动登记逻辑。
   - 导致自定义中间人（例如已存在于 `npcs` 但未预先写入 `jobs.fixers` 的 `custom-npc-o7imcxvr`）发布委托时，整个回合的状态同步失败。

2. **P0-2：人物引用缺乏姓名与 ID 规范化**
   - `packages/core/src/narrator/narrative-draft.ts` 的 `NarrativeDraft.resolve` 与 `NarrativeDraft.person` 仅按内部 ID 直接查找 NPC。
   - `packages/core/src/narrator/narrative-change-set.ts` 的 `applyFacts` 处理 `people` 字段时仅对 `"player"` 做特判，其余直接调用 `d.person(ref)`；其他人物引用点（`updates("npc")`、`injury.owner`、`custody`、`job.fixer` / `job.asker`、`message.from`、`foe.npc`、`summary.people`）同样缺乏统一的姓名/别名规范化。
   - 辅助模型输出无歧义的正式姓名或别名（如 `克劳迪娅`）而非内部 ID 时，整包变化集结算失败。

## 实施方案

### 1. 统一实体引用规范化模块（`packages/core/src/shared/entity-ref.ts`）

- 收敛 `foldEntityAlias` 到 `shared/entity-ref.ts`（`narrator/entity-aliases.ts` 保留重导出以兼容现有引用），坚持只忽略 Unicode 标点、空格与大小写，不做子串或编辑距离猜测。
- 新增 `resolvePersonRef(ref, candidates)`，按 id 合并去重候选（避免 NPC 与 fixer 重复登记造成误判歧义），并按三层优先级匹配：
  1. 精确内部 ID 匹配（直接命中）；
  2. 精确正式姓名 / 别名 / 扩展别名匹配（唯一命中返回 id，多候选命中返回 `ambiguous` 与候选列表）；
  3. 折叠匹配 `foldEntityAlias`（覆盖 ID 大小写、中点/连字符/空格差异；唯一命中返回 id，多候选返回 `ambiguous`）。
- 支持玩家角色特判：在允许引用玩家的场景（`facts.people`、`injury.owner`、`custody`、`summary.people`），将 `player`（含 `character.name`、`character.visual?.alias`、`玩家`、`主角`）纳入同一候选池与歧义检测；若与 NPC 重名则明确报歧义，进入局部修复流程。

### 2. 统一中间人身份解析、资格校验与注册（`jobs/side.ts`、`jobs/apply.ts`、`operations/jobs.ts`、`narrator/narrative-society.ts`）

- 在 `packages/core/src/systems/jobs/side.ts` 提取共享的 `fixerCardOf(npcs, factions, data)`，供指令结算与叙事变化集共用。
- 在 `packages/core/src/systems/jobs/apply.ts` 提取共享的 `ensureJobFixer(draft, fixerId, cardOf)`：
  - 支持已登记中间人与未登记但存在活人物卡的 NPC 自动登记；
  - 统一校验存活状态、所属势力敌对/见面就打（`fixerBlocked`）及背叛/连败信誉黑名单（`fixerReputationBlock`）；
  - 全部校验通过后才写入 `draft.fixers` 并产出 `登记中间人：...` 备注，避免失败时残留半成品状态。
- `offerJob` 与 `application/operations/jobs.ts` 复用 `ensureJobFixer`、`fixerCardOf` 与 `resolvePersonRef`。
- `narrative-society.ts` 的 `applyJobs` 先通过 `NarrativeDraft` 规范化 `fixer`（支持 `new:`、NPC ID、已登记 fixer、无歧义姓名/别名，歧义时明确报错），再调用 `ensureJobFixer` 统一完成资格校验与自动登记，并将登记备注写入 `d.notes`。

### 3. 全链路接入人物引用规范化（`narrative-draft.ts`、`narrative-change-set.ts`、`narrative-people.ts`、`narrative-assets.ts`、`narrative-society.ts`、`extract-settlement.ts`）

- `NarrativeDraft` 提供统一的人物候选采集（当前 NPC + 本轮新建 NPC 含 `existingCard` 预置卡 + 按需包含 `fixers` / `player`）与解析方法：
  - `resolve("npc", ref)` 与 `person(ref)`：支持 `new:`、唯一 ID、无歧义正式姓名与别名，歧义时抛出带候选列表的 `NarrativeChangeConflictError`；
  - `personOrPlayer(ref)`：额外支持玩家角色 ID、姓名与别名；
  - `resolveFixerId(ref)` 与 `resolveMessagePartner(ref)`：兼容已有 `fixers` 与既有 `phone.contacts` 频道；
  - `groupUpdates()` 同步规范化 `npc` 目标 ID 与 `placement` 的 NPC `holder`，确保同一人物用不同写法（ID/姓名）的更新正确归并。
- `applyFacts` 的 `people` 改用 `d.personOrPlayer(ref)` 并保序去重；`applyBody` 的 `injury.owner`、`applyAssets` 的 `custody` 同步接入 `d.personOrPlayer`。
- `extract-settlement.ts` 的 `withOnsiteMeetings` 与 `settleNarrative`（`summary.people`）接入 `resolvePersonRef`，消除姓名与 ID 写法不一致导致的重复补记或未归一化。

## 验收结果

- `pnpm lint` 与 `pnpm check-data` 全部通过（0 errors）。
- `pnpm typecheck` 在本次涉及的所有改动文件中零报错（当前工作区中未提交的既有文件 `packages/core/src/narrator/block.ts(408,52)` 存在一处无关的既有 TS2638 报错，未覆盖用户已有改动）。
- 端到端行为脚本验证 7 类场景全部通过：
  1. 自定义中间人（存在于 `npcs`、不在 `jobs.fixers`）通过 ID 发布委托并自动登记到 `jobs.fixers`；
  2. 通过大小写/正式姓名引用中间人、以及本轮新建 NPC 立即作为 `fixer` 发布委托均成功；
  3. 阵亡、所属势力敌对、背叛黑名单中间人在叙事结算中统一被拦截；
  4. 传统 `jobOffer` 指令同样支持按姓名解析中间人并登记；
  5. `facts.people`、`updates("npc")`、`injury.owner`、`message.from`、`job.asker`、`item.holder` 传入正式姓名、别名或玩家称谓均正确规范化为内部 ID 并去重；
  6. 存在别名/重名歧义（含玩家与 NPC 重名）或查无此人时，稳定抛出 `NarrativeChangeConflictError`（歧义时附候选 ID 列表）进入局部修复流程。
