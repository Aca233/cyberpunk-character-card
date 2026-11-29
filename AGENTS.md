# 开发约定

## 仓库定位与架构边界

- 前端静态应用，部署产物为 `apps/web`，无独立后端进程。服务端仅包含 Cloudflare Pages Functions：`functions/api/proxy.ts`（同源无状态 CORS 转发，只放行公网 http(s)，不记录密钥与请求内容）与 `functions/api/community-workshop/*`（创意工坊纯 JSON 数据包，D1 持久化）；`pnpm dev` 在 `apps/web/vite.config.ts` 复用同一份处理函数。
- `packages/core` 与 `packages/content` 为纯逻辑层，不依赖 React、Hono 或 `node:*`。
- `packages/runtime` 封装浏览器端内存虚拟路由（Hono `app.fetch`）、IndexedDB 存储与多模型直连；`apps/web` 仅通过 `apps/web/src/api/transport.ts` 导入 `@cp/runtime/browser`。跨包边界由 `biome.json` 强制校验。

## 静态检查与非标准约定

- 改动完成后必须通过 `pnpm check`（等价于 `pnpm typecheck && pnpm lint && pnpm check-data`）。
- 仓库不维护自动化单元测试，不新增 `*.test.ts` 或测试框架依赖；功能与交互验收由人工运行或视觉检查确认。
- 代码风格匹配周边文件习惯与 Biome 规则，改动前先核对 `git status`，不覆盖工作区已有未提交变更；按功能/修复主题做清晰原子提交。

## 数据、模型与安全硬约束

- 数据结构、存档 schema、角色卡与内部接口以当前最新设计为准，不保留过期多版本兼容层；但保存、读档、JSON 导出/导入重放与失败恢复必须可靠，遇到旧格式或损坏数据时明确报错，不静默丢弃。
- 各模型 provider（OpenAI / Anthropic / Gemini / Vertex）遇到上游 `refusal`、`content_filter`、安全拦截或空回复时，统一映射为 `blocked` 或明确错误，不静默成功、不自动重试。

## 按需技能索引（仅在涉及对应领域时读取）

- `.claude/skills/prompt-and-cache/SKILL.md`：修改提示词、结构化 schema、记忆预算、酒馆预设兼容或模型缓存时加载。
- `.claude/skills/ui-visual-verify/SKILL.md`：修改 `apps/web` 界面布局、样式、地图、卡片时加载（含 Playwright 渲染截图自检流程）。
- `.claude/skills/content-and-save/SKILL.md`：修改内容数据、状态 schema、存档重放或创意工坊时加载。
- `.claude/skills/session-handoff/SKILL.md`：大任务切阶段或分叉并行时，用 `.run/handoff-*.md` 交接上下文而非长对话硬压缩。
