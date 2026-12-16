# 全站 UI/UX 观赏性与操作性综合优化计划

状态：已完成并实机验收通过（含阶段一至五全部改动 · 2026-12-16）

## 目标与原则

- 保持项目既有赛博朋克 2077 视觉语言（`apps/web/src/styles/tokens.css`、原作九宫格框线、`--cp-cursor*` 自定义指针与多外壳主题兼容），不引入冲突设计体系。
- 不破坏工作区已有未提交变更；每个阶段完成后均在真实浏览器（桌面 `1280×800` + 窄屏 `760×800`）复拍视觉验收，并通过 `pnpm typecheck`、改动文件 `biome check`、`pnpm check-data` 与 `pnpm build`。

---

## 阶段一：高频局内操作性修复与防误触（P0 交互硬伤）— 已完成

1. **修复真实操作 Bug**
   - [x] **装备 / 生物监测抽屉防误收起**：收窄顶栏点击收起热区，避免在页签周边空白处误点关闭抽屉（`Corners.tsx`）。
   - [x] **物品栏 `/` 搜索抢焦点**：`InventoryPage.tsx` 捕获 `/` 后补充 `event.stopPropagation()`，避免 `StoryScreen.tsx` 抢回 `InputBar` 焦点。
   - [x] **抽屉打开时误触数字选项 `1–5`**：`StoryScreen.tsx` 在任意四角抽屉展开时屏蔽 `1–5` 后台直接提交剧情选项。
   - [x] **`DeckQuickbar` 键盘层级穿透 & 失败态 Esc 被锁**：`DeckQuickbar.tsx` 接入 `useLayer`；`StoryScreen.tsx` 允许失败态下按 `Esc` 打开暂停菜单。
   - [x] **细节文字与重复按钮修复**：`menuitem.module.css` 固定 `.hint` 不压缩避免 `BUG` 截断成 `B...`；`EscMenu` / `ChroniclePanel` 补 `aria-modal="true"`；`WorkshopScreen.tsx` 移除底部重复的「返回主菜单」按钮并修正顶栏网格行高。

2. **统一高频快捷键与弹层操作流**
   - [x] **`Q / E` 抽屉页签切换**：扩展至生物监测（`bio`）与通讯消息（`unread`）抽屉，与物品栏操作习惯一致。
   - [x] **义体诊所（`Ripperdoc`）操作流对齐商店（`Shop`）**：补齐遮罩点击关闭、`aria-modal="true"`、`/` 聚焦搜索、`×` 清空搜索、`Esc` 先清搜索再关闭。
   - [x] **其余弹层 `Esc` 与关闭体验补齐**：`CharacterCreator` 窄屏档案抽屉补遮罩/关闭按钮/`Esc`；`SettingsScreen` 识别 `role="alertdialog"`；`MapPanel` 按 `Esc` 优先收起图例。

---

## 阶段二：视觉质感与可读性跃升（消穿底、强层次、去裁切）— 已完成

1. **消除半透明穿底重影**
   - [x] 生物监测、装备、消息、义体诊所抽屉与弹层提高底板不透明度（`--cp-panel` / `--cp-panel-strong`、`Unread` 展开切换实底、`backdrop-filter: blur()` 与 `.journalBackdrop` 径向压暗虚化），彻底消除底层剧情文字与角块边框透底重影。
   - [x] 主菜单（`#/menu`）左侧导航与副标题全主题统一补暗晕衬底提升对比度；放宽 `MenuItem.hint` 宽度防存档名过早截断；强化「导入存档」按钮框线与底面识别度。

2. **局内主 HUD 与各抽屉版面精修**
   - [x] **底部 `KeyBar` 与输入栏提示**：收紧 `keyhint.module.css` 按钮间距并居中排布，保证 `1280×800` 下 `[ESC] 菜单` 单行不折行；提高 `.shortcutNote` 对比度。
   - [x] **消息抽屉（`T`）**：修正 `.unreadTabs` / `.unreadTabMeta` 排版使「全部已读」不再跨压底部分割线；`.threadMeta` 允许 2 行柔和换行不提前截断。
   - [x] **义体诊所（`Ripperdoc`）**：修正 `.clinicShell` 高度（`calc(100dvh - 156px)`）消除底部条目裁切；加宽 `<Panel frame>` 顶距避免压贴 `SCREEN.05.XX`；拉高 `.catGroupLabel` 与 `.catCount` 对比度。
   - [x] **装备与接入仓**：加宽 `.searchBox` 与 `.sortBtn` 消除占位符裁切与拥挤；`.progReq` 改 `11px` 清晰可读且允许自动换行。

---

## 阶段三：夜之城战术地图（`M`）降噪与防遮挡升级 — 已完成

- [x] **按缩放倍率分级降噪**：`MapPanel.tsx` 在 `1.0x` 全局视图（`zoom < SUB_ZOOM`）隐藏非重点街头快速移动终端（`ft`）与次要商铺，优先呈现城区大名、当前位置、核心地标、委托/住处/车辆点位与义体医生/好车终端，放大至 `1.4×` 以上自动展开；地标文字避让表纳入城区大名包围盒，不再覆盖城区名称。
- [x] **顶栏单行化与底框遮挡修复**：收紧 `.mapTop` / `.mapSearch` / `.mapTools` 在 `1280px` 下单行呈现；扩展 `.mapLayer` 右/上边界并补齐 `< 960px` 全宽适配，彻底遮住底层 HUD 地点卡黄边。
- [x] **底部避让优化**：`.mapRouteCard` 与 `.mapLegendBox` 分离层级（`z-index: 5 / 6`），中小宽度下选中地点自动收起图例并抬高路线卡底距，不再互相遮挡出行按钮。

---

## 阶段四：全站响应式修复、设计 Token 统一与微交互收口 — 已完成

1. **响应式与窄屏防崩坏**
   - [x] 修复 `corners.module.css` 在 `< 960px` 下抽屉宽度锁死 `360px` 及 `.person[data-open]` 窄屏压窄问题（展开态自动舒展至 `min(740px, calc(100vw - 24px))`）。
   - [x] `biomonitor.module.css` 与 `deck-page.module.css` 改用 `@container pin` 适配抽屉实际内宽。
   - [x] 修复 `WorkshopScreen` 与 `SettingsScreen` 顶栏固定 `52px` 行高在折行时覆盖下方导航栏的溢出问题，并允许设置顶栏在窄屏安全折行。
   - [x] 修复 `StoryLog.tsx` 悬停档案卡底边/窄屏裁切、`theme-modal.module.css` 短屏底栏裁切、商店 `100vh -> 100dvh`。

2. **设计语言与精致微交互统一**
   - [x] 补全未定义 CSS 变量：`deck-slots.module.css`（`--cp-dim` → `--cp-text-dim`、`--cp-line` → `--cp-line-subtle`）、`characters.module.css`（`--cp-ink*` → `--cp-text*`、`--cp-coral` → `--cp-red`）。
   - [x] 抬升 `< 10px` 极小中文字号（`trauma-membership.module.css` / `corners.module.css` / `biomonitor.module.css`）与低对比 `--cp-text-faint`（`#6e6a68` → `#8a8480`）；恢复 `.bannerAvatar:focus-visible` 清晰聚焦环；替换全站绕过 `--cp-cursor*` 的原生鼠标指针；为高频筛选列表补 `scrollbar-gutter: stable` 消除滚动条显隐抖动。

---

## 阶段五：义体购买界面（义体诊所 Ripperdoc）专项美化与手术预览升级

- [x] **顶部手术台遥测铭牌**：医生身份改为斜切徽章胶囊（认证/黑市/情绪/赊账额度），右侧升级为 `账户余额 / 神经稳态 / 待修义体快捷跳转` 遥测格 + `离开 · ESC`。
- [x] **筛选栏提效**：补充激活筛选时的「重置筛选」一键清除按钮、搜索框 `/` 快捷键提示与 `×` 清空。
- [x] **货架卡片重塑**：增加稀有度发光竖条与选中渐变高亮、拆分品阶/承载/替换旧件/库存标签、增加单行效果摘要、统一 `€$` 赛博欧元格式与旧件折抵划线原价。
- [x] **全息手术预览台（Inspector）重构**：升级为 `fx.grid` 点阵 + 品阶聚光灯展示舞台，新增**可视化术后神经承载对比进度条**（标注净变化 `+Δ/−Δ` 与安全线刻度）、手术账单明细（含术后余额/赊账预估）、醒目主手术按钮，以及窄屏选中条目自动平滑滚至预览区。
- [x] **彻底取消重度义体定期神经校准维护（`chromeCare`）**：从 `packages/core`（`economy` 状态/命令/视图/状态注入、`cyberware` `calibrate` 动作/报价/服务/提示词、`commerce`/`inventory`/`stages` 规则与 `actions`/`ui-actions`）及 `apps/web`（诊所横幅、追踪板提醒与 `StoryScreen` 入口）全量移除，为诊所货架再腾出一整行可视高度。
