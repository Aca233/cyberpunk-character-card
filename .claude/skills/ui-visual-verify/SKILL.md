# 前端 UI 改动与视觉验收

仅在改动 `apps/web/src/` 的布局、样式、地图、角色卡、面板或交互组件时加载。

## 约束与边界

- 遵循 `apps/web/src/styles/tokens.css` 已有主题 token 与周边组件的 CSS Module 风格，不凭空引入冲突的设计体系。
- `apps/web` 只能通过 `apps/web/src/api/transport.ts` 导入 `@cp/runtime/browser`。
- 提示词或后端逻辑改动默认不改现有 UI 布局，除非任务明确要求。

## 视觉自检流程（必须看真实渲染图）

涉及布局、卡片、地图、弹窗、动效或样式改动时，不只靠读 CSS 推断效果：
1. 启动本地开发服（`pnpm dev`）或预览构建产物（`pnpm build && pnpm preview`）。
2. 用 Playwright 打开目标页面与对应交互状态（桌面端 + 窄屏/移动端视口），把实际渲染页面截成 PNG（存至 `.playwright-mcp/` 或临时目录，不提交到仓库）。
3. 直接用 `read` 工具查看截图，逐项核对：
   - 文案是否被截断、换行异常或溢出容器
   - 按钮、标签、弹窗与滚动条对齐是否正常
   - 暗色/赛博主题对比度与层级遮挡（`z-index` 参考 `apps/web/src/ui/layers.ts`）
4. 修复发现的视觉问题并复拍确认，再执行 `pnpm check` 与 `pnpm build`。
