# 义体机制可玩性与 UI 操作性优化计划

- 状态：`已完成`
- 日期：`2026-12-28`

## 目标与原则

在沿用 [BodyRig 解剖树](./cyberware-bodyrig-architecture.md) 与 [义体玩法规则](./cyberware-gameplay.md) 的前提下，围绕**真实决策价值**与**操作减负**优化义体机制与交互，不恢复日常配电或热区惩罚：
1. **冷却液与诊所补给闭环**：统一计算冷却液容量上限，开放诊所按缺量明码补给，并让玩家在主驱冷却期间无需翻找深层抽屉即可注液冷却。
2. **主驱状态、断网拦截与行为芯片可读性**：在 `BodyRig` 视图与底部输入终端/快捷破解栏/生物监测中真实反映狂暴与斯安威斯坦的冷却、不可用、物理断网与行为芯片日志状态；`@` 引用按双侧精确区分左右义体。
3. **躯体终端操作性提升**：顶栏直出战术开关（物理断网 / 冷却液 / AI 简报）、双侧部位一键互切、空部位默认展开空挂点并支持行内一键快装背包散件、按已装义体类型提供情境草稿动作与记忆视图持久化。
4. **诊所手术台与全身换壳完善**：消除前端硬编码估价，统一读取后端 `partQuotes` / `defectFixFee` / `inspectDefectFee` / `coolantRefill` / `surgeryMinutes`；补齐自带损坏零件维修、FBC 换壳可选移植模块清单、双侧安装位占用提示与自动跳往下一空位，以及同行同伴已装义体拆卸管理。

## 涉及文件

- **核心层（`packages/core/src/systems/cyberware/`）**：
  - `telemetry/index.ts`（`coolantCapacity` 与遥测字段）
  - `anatomy/engine.ts`（`clampCoolant` 复用、`InstallSpec.keepModularIds`、`fbcTransferableItems`）
  - `workshop-schema.ts`、`actions.ts`、`rig-ops.ts`（`refillCoolant`、散件 `part` 维修、导出统一报价常量与函数）
  - `sandevistan.ts`、`view.ts`（`activeDriveSummary`、行为芯片 `safeword`/`totalLogs`/`unreviewedLogs`）
  - `ripperdoc.ts`（`inspectDefectFee`、`defectFixFee`、`coolantRefill`、`partQuotes`、`companionInstalled`、`surgeryMinutes`）
- **界面层（`apps/web/src/features/story/`）**：
  - `StoryDock.tsx`、`InputBar.tsx`、`DeckQuickbar.tsx`、`BioMonitor.tsx`、`BiomonitorPanel.tsx`、`view.ts`、`StoryLog.tsx`、`mentionItems.ts`
  - `BodyRigTerminal.tsx`、`body-rig-terminal.module.css`
  - `StoryOverlays.tsx`、`LooseMountPicker.tsx`、`Ripperdoc.tsx`、`ripperdoc.module.css`

## 保护范围

保留工作区既有的未提交变更（`StartMapPicker.tsx`、`MapPanel.tsx`、`art.ts`、`docs/plans/README.md`、`packages/content/*`、`packages/core/src/game.ts`、`packages/core/src/narrator/canon.ts`、`packages/runtime/src/workshop-content.ts`、`tools/check-data.ts`、`docs/plans/edgerunners-scenario-story-fix.md`）；修改 `apps/web/src/features/story/view.ts` 时仅更新 `formatInput` 并保留 `PLACE_ALIASES` 既有改动。

## 验收结果

- [x] `pnpm check`（5 包 `typecheck` + `biome check .` 1007 文件 0 错误 + `check-data`）全部通过
- [x] `pnpm --filter @cp/web build` 生产构建成功（13.85s）
- [x] Playwright（无头 Chromium）桌面端（1440×900）与窄屏（820×900）视觉与交互复验通过，0 控制台错误、0 页面异常：
  - [x] `BodyRigTerminal`：顶栏直出 `物理断网` / `已断网`、`AI 简报`、`维克多 · 手术台`；`左上肢` 显示 `切至右上肢 ⇄`；空部位 `骨盆枢纽` 默认展开 6 处空挂点；窄屏布局整齐无溢出
  - [x] `BioMonitor` / `InputBar` / `DeckQuickbar`：实测发现并修复 **1 处真 Bug**——`playerDeckHardware` 在 `air_gapped` 时仍保留 `found.deck !== null` 以维持芯片插装，导致 `DeckQuickbar` 仅判 `!hacking.deckOnline` 漏掉断网状态；已改为 `const canHack = hacking.deckOnline && !hacking.airGapped`，复拍确认断网拦截条、`破冰入侵`/`定位` 禁用与一键 `恢复联网` 即时恢复均正常
  - [x] `@` 引用菜单：按实例区分 `左上肢 · 弹道协同处理器` / `右上肢 · 弹道协同处理器` / `左眼 · 基础岐路司义眼` / `右眼 · 基础岐路司义眼`，断网接入仓实时显示 `受限` 与原因
  - [x] `Ripperdoc`：实测 `上肢` 页 `大猩猩手臂` 显示双侧占位提示（`左上肢 · 空` / `右上肢 · 空`）、手术时长与愈合期（`3 小时 · 愈合 7 天`）及 `解锁扩展：前臂内置武器舱、臂武元素/功能改件口`；`FBC 底盘` 页正确显示换壳预览与 8 小时移植级时长（因初始资金不足未提交换壳订单）
- [x] 已清理本次生成的 `.playwright-mcp/cw-*.png` 临时截图并停止预览服务
- [x] 复核 `git status --short` 确认未污染既有改动
