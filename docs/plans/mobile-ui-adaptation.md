# 移动端 UI 完美适配计划

状态：已完成（已通过 390×844 / 360×740 / 844×390 / 1440×900 Playwright 实拍复检，随 v1.5.3 发布收口）
日期：2026-12-25

## 1. 基准实测发现的问题（390×844 / 360×740 Playwright 真实截图）

通过真实运行 `apps/web` 并使用 Playwright（`is_mobile=True, has_touch=True`）逐屏截图检查：
1. **桌面九宫格全屏边框穿透（最高优先级，影响全部 4 个外壳页）**
   - 影响页面：主菜单、设置、角色档案库、角色创建工作台、创意工坊。
   - 根因：`ShellBackdrop.tsx` 中的 `panel.frame`（`slice=120`，CSS 宽度约 60px）叠加 `inset: 6px 20px 4px` 后，左右内侧边线距屏幕边缘达 80px；在 390px 竖屏上竖向青色/红色边框直接贯穿标题、页签、卡片和按钮正文。原 `menu.module.css` 与 `settings.module.css` 中的 `.menu > .frame` / `.screen > .frame` 已成失效选择器。
2. **亮色动态主题移动端对比度崩溃**
   - 影响页面：主菜单（`rain-window` 等主题）。
   - 根因：`shell-backdrop.module.css` 中主菜单 `.shade` 仅为 `6%~10%`，竖屏下菜单项横跨背景最亮的窗户高光区，文字几乎不可辨认。
3. **底部 `FanNotice` 版权声明重叠与安全区缺失**
   - 影响页面：主菜单（压住「开始游戏」）、设置（压住底部操作栏）、角色库、角色创建工作台（压住「第 1/4 步 / 下一步」）、主题面板、剧情界面。
   - 根因：`apps/web/index.html` 缺少 `viewport-fit=cover`，`env(safe-area-inset-*)` 在刘海屏/手势条设备上无效；`status.module.css` 的 `.notice` 为无底色 `position: fixed`，且部分页底部留白不足。软键盘弹出时固定底栏也应避免浮到键盘上方。
4. **`ToggleCheck` 开关在窄容器下滑块溢出**
   - 影响页面：主菜单「界面主题」的「局内应用界面主题」开关行（实测滑块突出右边框）。
   - 根因：`togglecheck.module.css` 的 `.switch` 缺少 `flex: none;`，在 flex 行中被压缩小于 `74px`。
5. **外壳页交互与布局细节**
   - **设置页**：移动端顶部缺少返回按钮（需滑到底部才能退出）；切换页签时未自动滚动居中高亮页签。
   - **角色创建工作台**：顶部工具栏换行成 3 行（`导出`、`返回主菜单` 各自孤占一行），浪费约 70px 竖屏高度；步骤条截断（`01 身份与…`）；底部步进栏被 `FanNotice` 遮挡。
   - **主菜单 / 设置 / 工坊 / 角色库**：移动端左右内边距偏大，`< 640px` 可再收紧以增加有效宽度；桌面快捷键角标（`ESC`、`Alt+M`、`M`、`/`、`Enter 发送`）在触屏端无意义且挤占空间。
6. **剧情界面（`StoryScreen`）及子面板**
   - 整体已由 `StoryHud` + `StorySheet` + `@container pin` 支撑良好（人物、义体、接入仓、装备、追踪、地图视觉出色）。
   - 需优化项：
     - **通讯终端（`phone.module.css`）**：联系人列表 `max-height: 12.5rem` 导致第二个联系人被腰斩；会话顶栏「定位 / 进主线」挤压右侧简介成窄条；底部 `Enter 发送 · Shift+Enter 换行` 在触屏端隐藏。
     - **人物/装备/场景/菜单**：安全区（顶部刘海、底部手势条、横屏左右）；开场引导文案避免固定写死「按 M 看地图」；隐藏触屏端无用的键盘提示角标。
     - **通用 `Panel[data-frame]` 与 `Dialog`**：窄屏下减小外框内边距，避免 80px 横向浪费。
     - **防 iOS 聚焦自动缩放**：触屏窄屏下确保 `input/textarea/select` 字号不小于 `16px`（需实测不破坏紧凑工具栏布局）。
     - **全局触控体验**：`global.css` 补全 `100dvh`、`-webkit-text-size-adjust: 100%`、`-webkit-tap-highlight-color: transparent`、`touch-action: manipulation`。

## 2. 实施清单

- [x] `apps/web/index.html`、`apps/web/src/styles/global.css`：视口 `viewport-fit=cover`、`100dvh`、触控体验与防 iOS 缩放。
- [x] `apps/web/src/features/theme/shell-backdrop.module.css`：窄屏隐藏穿透式桌面 `panel.frame`，改用贴边 1px 细线框，并增强三套动态主题主菜单可读遮罩。
- [x] `apps/web/src/features/status/status.module.css`：`FanNotice` 适配安全区、窄屏半透明暗底条、输入聚焦（软键盘）时避让隐藏；恢复 `z-index: 1` 确保全屏 `StorySheet` 与弹层能完整覆盖声明条。
- [x] `apps/web/src/ui/togglecheck.module.css`、`Panel.tsx`、`panel.module.css`、`dialog.module.css`、`Button.tsx`、`button.module.css`：修复开关压缩溢出、窄屏 `Panel[data-frame]` 边框穿透（商店/义体医生/人物档案等全部大页弹层改用贴边细框并保留主题色）、弹窗留白、触屏隐藏 `Button` 桌面键位角标。
- [x] `apps/web/src/features/menu/menu.module.css`：清理失效 `.frame` 选择器、收紧窄屏边距与底部留白。
- [x] `apps/web/src/features/settings/SettingsScreen.tsx` & `settings.module.css`：顶部加窄屏返回按钮、页签自动居中、清理失效 `.frame`、底部避让 `FanNotice`。
- [x] `apps/web/src/features/characters/workbench.module.css` & `apps/web/src/features/workshop/workshop.module.css`：单行可滑顶部工具栏、步骤条防截断、底部栏避让 `FanNotice`、安全区内边距。
- [x] `apps/web/src/features/story/story-hud.module.css`、`story.module.css`、`phone.module.css`、`Phone.tsx`、`EscMenu.tsx`、`OpeningGuide.tsx`、`InputBar.tsx`、`shop.module.css`、`Shop.tsx`：剧情页安全区、通讯录高度与会话顶栏换行、商店弹层窄屏收紧、隐藏触屏端多余键位提示。

## 4. 复拍验收结果

- **移动端 390×844**：主菜单、界面主题面板、设置页、角色档案库、创角工作台、创意工坊、剧情主界面、通讯终端、商店弹层、暂停菜单均 `docSW=390/390, off=0`，无控制台报错。
  - 外壳与大页弹层的桌面九宫格穿透边框已彻底消除，亮色动态主题主菜单可读性大幅提升。
  - `ToggleCheck` 开关滑块不再溢出；设置页顶部可一键返回；创角工作台四步标签完整显示且底部步进栏不被遮挡；通讯终端两位联系人完整呈现、简介与操作按钮分层清晰、底部字数统计不被声明条遮挡；商店弹层保留黄框语义且不再压字或显示 `ESC` 角标。
- **小屏 360×740 & 横屏 844×390**：`docSW=360/360, off=0`、`docSW=844/844, off=0`，布局完整无横向溢出。
- **桌面端 1440×900 回归**：主菜单与设置页原有九宫格 `panel.frame` 及双栏布局零回归。

## 3. 边界约束

- 不覆盖工作区既有未提交修改（尤其 `cyberware` / `ripperdoc` / `deck-quickbar` / `characters` 逻辑变更）。
- 不破坏桌面端（1440×900 / 1920×1080）既有视觉与九宫格边框风格。
- 所有改动后用 Playwright 复拍移动端（390×844、360×740）+ 桌面端（1440×900）关键界面并逐张检查。
- 完成后运行 `pnpm check` 与 `pnpm build`。
