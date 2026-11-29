# 提示词工程与上下文缓存

仅在改动 `packages/core/src/narrator/`、`packages/core/src/systems/*/prompt.ts` 或 `packages/runtime/src/providers/` 时加载。

## 核心原则

1. **正文质量高于省 token**：人物口吻、关系与知情边界、世界因果与长线记忆不可为压缩上下文随意裁剪。
2. **预设边界**：启用用户写作预设时，文风、篇幅、节奏、修辞交给预设；内置层只负责世界事实、玩家控制权、人物身份边界、已定结算结果与输出协议。**绝不改动**酒馆预设条目的 `prompt_order`、`role`（含 `assistant` 预填）或 `depth` 注入深度。
3. **单一规则来源（避免重复与冲突）**：
   - 顶层 `BASE_CONSTRAINTS`（`layers.ts`）写一次全局事实与权限边界，不在 `judge.ts` / `narrate.ts` / `extract.ts` 重复抄写。
   - 结构化 JSON 字段类型、枚举与必填规则收敛进 Zod schema `.describe()`（如 `stages.ts`、`block.ts`、`event-plan.ts`），不为原生 `responseSchema` 附带易诱导复制无关字段的固定 few-shot JSON。
   - 用判断线索替代冗长的补丁式禁令清单。
4. **缓存与按需分层**：
   - `system` 前缀只放跨回合纯静态层（核心规则、常驻模块、静态目录与固定地点）；`【前情】` 与步长对齐的近期原文作为独立前缀段；动态模块（如 `shards`、`combat`、`hacking`、`braindance`）仅在状态或输入命中时进入 `user` 层。
   - 大窗口（128K / 256K / 512K+）通过 `budget.ts` 放宽历史上限与步长，推迟早压缩与缓存重置。
5. **上游安全拦截与异常**：OpenAI / Anthropic / Gemini 遇到 `refusal`、`content_filter`、安全拦截或空回复时，统一映射为 `blocked` 或明确错误，不静默成功，也不自动重试。

## 改动后自检

- 核对 `extractRules()` 指令覆盖是否仍完整（无遗漏注册的 command schema）。
- 若调整 `narrate.ts` / `budget.ts` / `ALWAYS_ON_MODULE_IDS`，可运行 `pnpm --filter @cp/tools exec tsx prompt-share.ts` 检查提示词各块占比（需本地 `data/saves` 有存档）。
- 执行 `pnpm check` 通过类型、Lint 与数据校验。
