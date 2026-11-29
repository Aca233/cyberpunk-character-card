# 内容数据、存档结构与创意工坊校验

仅在改动 `packages/content/`、`packages/core/src/schemas/`、`packages/core/src/authoring/`、`packages/core/src/systems/` 状态 schema 或 `functions/api/community-workshop/` 时加载。

## 核心规则

1. **只保留最新结构**：当前处于快速开发阶段，数据结构、存档 schema、角色卡结构与内部接口以最新设计为准，不堆叠过期多版本兼容层。
2. **存档与重放可靠性**：调整状态或日志 schema 后，确认保存、读档、JSON 导出/导入重放与断点恢复路径闭环；遇到旧格式或损坏数据时给出明确中文报错，不静默丢弃。
3. **纯逻辑边界**：`packages/core` 与 `packages/content` 严禁引入 React、Hono 或 `node:*`（由 `biome.json` 强制拦截）。
4. **内容引用一致性**：新增或改动物品、义体、武器、NPC、地点、商店、委托或内容包字段时，确保所有 ID 引用闭合。

## 必填验证命令

- `pnpm check-data`：校验内容包引用、商店货架、地图地点与静态数据完整性。
- `pnpm check`：一次跑完 `typecheck` + `lint` + `check-data`。
- 若改动社区工坊 SQL / D1 结构，同步核对 `migrations/` 与 `functions/api/community-workshop/`。
