# 抽取阶段与局部修复全量加固计划

状态：已完成（2026-12-15）

## 修复清单

### P0（编译阻断与局部修复必败）

1. **`block.ts:408` TS2638 类型错误**：`preservesCashEntries()` 中 `row` 已按 `target.kind === "economy"` 收窄，改为直接读取 `row.set?.eddies` / `row.delta?.eddies`。
2. **`changeIssues()` 与 `repairInput` 路径失配**：当 `wireCodec.normalize` 将标量数组字段（如 `evidence`、`samples`、`memories` 等）包成单元素数组后报错时，同步将该数组包装回写到 `repairInput` 的副本路径上，确保 `applyExtractPatches()` 路径一致。
3. **`facts[].value.evidence` 局部修复被拒**：允许局部补丁将 `facts[].value.evidence` 从字符串或单元素字符串数组无损转为 `{ source, quote }`（要求 `quote` 与原文本一致，或仅对超过 240 字原文做保真裁剪）。
4. **`builder.ts` 未知字段与重复路径处理**：
   - `emptyUnknownField()` 将空白字符串 `""` 也视为空占位；
   - `issuePaths()` 前置检查未知字段是否为空（非空未知字段直接返回 `undefined`，跳过必败的修复 LLM 调用）并对路径去重；
   - 混合“空未知字段 + 可修字段”时，先本地静默清理空未知字段，再仅把剩余可修路径交给修复模型。
5. **局部补丁未包 `{ value: ... }` 外壳被丢弃**：无原生 schema 约束时（`!format.schema`），若修复模型直接返回合法的 `{"patches": [...]}` 对象，允许回退解析并交由 `ExtractPatchSchema` 严格校验。

### P1（漏识别、转场补漏与实体规范化）

6. **`speech.ts` `extractSpeech()`**：接入 `resolvePersonRef`，将正文说话标记里的无歧义姓名/别名解析为规范 ID，避免漏出 `referencedNpcs`、误设 `newSpeaker` 或在 `【发言归属】` 中诱导模型写中文名/重复建卡。
7. **`extract-settlement.ts` `withOnsiteMeetings()`**：区分“未转场”与“已转场”；发生转场时同时认可基线原本就在终点的 NPC（`npcs[id]?.location === destination`），避免漏补现场见面。
8. **地点与势力引用规范化**：
   - `NarrativeDraft.place()` 在精确 ID 未命中时，按 `clock.places` 与 `locationCatalog` 规范化无歧义正式地点名（歧义时明确报错）；
   - `NarrativeDraft.resolveFactionId()` 规范化 `updates("faction")` 与新建 NPC 的 `faction`（支持正式势力名与 `"无"` → `"none"`）。
9. **`extract-stage.ts` 重试分支补查**：移除 `lookupMissingContext` 前置条件中的 `!previous?.settlementFailure`，允许结算失败重试后按模型请求执行一次 `missing_context` 补查。

### P2（边界一致性加固）

10. **三处边界点**：
    - `narrative-society.ts` `applyJobs` 更新 `note` 时对已逾期委托同步置 `job.dueHandled = true`；
    - `narrative-change-set.ts` `unmodeled_detail` 切片 `.trim()` 后判空，避免空白残片触发 `MemoryAnchorSchema.parse` 异常；
    - `block.ts` 将空 `sceneMemory`（`""` / `{ text: "" }`）视为省略；放宽 `preservesCashEntries()` 对 `set`/`delta` 中额外 `null` 占位键的容忍度。

## 验收结果

- `pnpm check`（`pnpm typecheck && pnpm lint && pnpm check-data`）全仓 5 个包全部通过（0 errors）。
- 两套行为验证脚本共 13 组场景全部通过：
  - P0-1 / P0-2（7 组）：自定义中间人 ID/姓名/新建 NPC 自动登记、阵亡/敌对/黑名单拦截、传统 `jobOffer` 派单、全链路人物与玩家引用规范化、重名/同别名歧义与未知人物报错；
  - 抽取阶段加固（6 组）：`changeIssues` 标量→数组路径同步 + 无外壳 `patches` 补丁、`facts[].value.evidence` 无损修补与编造引文拦截、非空未知字段 0 次 LLM 前置拦截 + 空字符串本地清理 + 混合本地/模型补丁、空 `sceneMemory` 省略与 `preservesCashEntries` 空占位键兼容、`extractSpeech` 姓名/别名识别、转场在场人物补记 + 地点/势力规范化 + 逾期 `dueHandled` + 空白 `unmodeled_detail` 切片防护。
