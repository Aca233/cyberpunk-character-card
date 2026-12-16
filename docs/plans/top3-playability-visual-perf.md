# Top 3 可玩性、观赏性与性能升级实施方案

状态：已完成（2026-12-16）

## 目标与范围

围绕「全靠打字推剧情」与赛博朋克 2077 视觉沉浸感，一次性落地三项高性价比升级，并同步补齐分桶抽取稀疏 Schema 全域字段描述，防止 NPC/物品/委托/伤势/敌人/关系漏填变简陋：
1. **前端拆包与路由懒加载（首屏提速）**
   - [x] `apps/web/src/App.tsx`：将 `CharactersScreen`、`SettingsScreen`、`WorkshopScreen`、`StoryScreen`、`Calibrate`、`NeuralMock` 改为 `React.lazy` + 赛博风 `<Suspense>` 过渡壳，首屏仅加载主菜单/启动页必需代码。
   - [x] `apps/web/vite.config.ts`：配置 Vite 8 Rolldown `build.rolldownOptions.output.codeSplitting`，拆分 `vendor-react`、`vendor-state`、`cp-content` 与 `cp-core` 等独立 chunk，首屏主入口 `index-*.js` 从 `1,751.59 kB` 降至 `57.80 kB`（gzip `18.05 kB`）。

2. **输入栏 `@` 快捷引用 + 正文人物/地点全息浮层**
   - [x] 新增 `apps/web/src/features/story/mentionItems.ts`：从 `View` 提取分类引用候选（在场与已知人物、已装义体、随身武器与物品、当前委托、当前及附近地点），支持模糊过滤与优先级排序。
   - [x] `apps/web/src/features/story/InputBar.tsx` + `mention-menu.module.css`：输入 `@` 或点击 `@ 引用` 按钮弹出赛博引用菜单，支持 `↑`/`↓`、`Enter`/`Tab`、`Esc` 与鼠标点击。
   - [x] `apps/web/src/features/story/StoryLog.tsx` + `entity-hover.module.css`：新增 `EntityHoverCard` Portal 全息迷你档案卡（人物/地点/城区），悬停或键盘聚焦即显，滚屏与点击自动收起。

3. **全息人物关系图谱 + 电影级转场字幕条**
   - [x] 新增 `apps/web/src/features/story/RelationGraph.tsx` + `relation-graph.module.css`，接入 `PeoplePanel.tsx`「名录 / 关系网」切换，支持拖拽/缩放、筛选芯片、悬停邻接高亮、玩家知情边界过滤的 `ties` 曲线与右侧详情卡。
   - [x] 新增 `apps/web/src/features/story/SceneTransitionBanner.tsx` + `scene-transition.module.css`，接入 `StoryScreen.tsx`，在真实地点切换或时间推进 ≥ 60 分钟时弹出 2.8 秒非阻塞赛博转场字幕条。

4. **附带修复：分桶稀疏 Schema 全域防偷懒补强**
   - [x] `packages/core/src/narrator/extract-wire.ts`、`prompts/extract.ts`、`prompts/narrate.ts`：为 `people.creates`/`profiles`/`presence`/`ties`、`items.newItems`、`body.newInjuries`、`combat.newFoes`、`society.newJobs`/`newMessages`/`factions` 全部关键可选字段补齐明确中文 `.describe(...)` 与 `<ledger>` 附注规范，防止稀疏 Schema 下模型漏填字段生成空壳实体。
