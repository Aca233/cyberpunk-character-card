# FBC 全身义体机架 UI 入口可见性与装配修复计划

- 状态：`已完成`
- 日期：`2026-12-25`

## 根因诊断

排查全部 4 处义体相关 UI 与诊所数据后，发现玩家在 UI 中看不到或无法顺畅装上 FBC 的原因共有 4 类：
1. **创角 Step 03 与 NPC 装备台（`CyberDoll.tsx` / `CreatorSteps.tsx` / `CharacterCreator.tsx` / `NpcGearPanel.tsx`）**
   - `BodyRigMiniTree` 把 `FBC 全身机架底盘` 按钮沉放在 11 层解剖节点树的最底部，且样式灰暗，首屏极易被挤出视口或忽略。
   - 顶栏 `BodyRigPowerBar` 中的底盘标签为纯静态文本，不能直接点击切换。
   - 在任意常规部位（含「躯干脏器」）下，货架过滤排除了 FBC；直接搜索 `FBC` / `双子星` / `龙骑兵` / `全身` 时返回空结果且无跳转提示。
2. **局内「义体」拓扑终端（`BodyRigTerminal.tsx`）**
   - 顶栏 `CHASSIS // 原生肉身` 为静态文本，左侧解剖树与全息人像均无 `FBC 全身机架底盘` 入口。
   - 原生肉身选中「躯干脏器」时，`torso.mounts` 不含 `chassis_frame`，右侧挂点列表完全看不到 FBC 换壳槽位。
   - 「自带零件」页签（Tab 4）为 FBC 零件推导 `candidateNodeId` 时要求 `rig.nodes[nid]?.mounts["chassis_frame"]` 已存在，原生肉身下恒为 `undefined`，导致背包里的 FBC 零件无法装回。
3. **局内「义体诊所」（`Ripperdoc.tsx`）**
   - 诊所解剖节点栏在 `stat.shelf === 0 && stat.installed === 0` 时直接隐藏 `FBC 底盘` 标签；而 `packages/content/src/merchant-sites.ts` 中全部 POI 诊所货架都未上架任何 FBC，导致除维克多和查尔斯·巴克斯外，进入夜之城绝大多数诊所都看不到 `FBC 底盘` 页签。
   - `regionStats` 跳过 `fbc` 分区的已装统计；切到 `FBC 底盘` 时 `filteredInstalled` 误把躯干普通义体全部混入；术前预览与确认弹窗在原生肉身下暴露裸英文 `chassis_frame`；「自带零件」页签装回 FBC 零件时 `nodeId` 同样算出 `undefined`。
   - 顶栏底盘状态不能点击直达 `FBC 底盘`，切到 `FBC 底盘` 后缺少状态与换壳分流说明条。
4. **夜之城各城区 POI 诊所货架（`packages/content/src/merchant-sites.ts`）**
   - 按区域定位补齐 FBC 货源：市中心/威斯特布鲁克高档诊所上架 `gemini-fbc-frame`，狗镇黑市诊所上架 `dragoon-fbc-chassis`，太平洲/恶土及其他城区诊所上架 `industrial-fbc-chassis`（维克多仍保有全部 3 款非不朽 FBC）。

## 实施清单

- [x] **创角与 NPC 装备台**：将 `FBC 全身机架底盘` 置顶到 `BodyRigMiniTree` 头部正下方并强化视觉；让 `BodyRigPowerBar` 底盘徽章可点击直达；在躯干面板增加快捷跳转；搜索词命中 FBC 时在货架提示一键切换；修复长 FBC 机架名导致树头换行。
- [x] **局内义体终端（`BodyRigTerminal.tsx`）**：顶栏底盘改为可点击按钮；左侧地图区顶部常驻 `FBC 全身机架底盘` 快捷条；原生肉身躯干挂点树顶部显示 `+ FBC 全身机架底盘（全身换壳）` 入口；修复自带零件库 FBC 节点解析；补充 `@container (max-width: 820px)` 解决桌面端左侧角栏抽屉下右侧检视台横向裁剪问题。
- [x] **局内义体诊所（`Ripperdoc.tsx`）**：常驻展示 `FBC 底盘` 标签（无货时给清晰指引而非隐身）；顶栏底盘可点击直达；修复 `regionStats`、`filteredInstalled`、`chassis_frame` 中文挂点名与自带零件装回；增加 FBC 换壳说明条。
- [x] **POI 诊所货架（`merchant-sites.ts`）**：按城区合理补齐 FBC 供货。
- [x] **验收**：执行 `pnpm check`、`pnpm build`，并使用 Playwright 截图实查创角、局内义体终端与义体诊所桌面/窄屏渲染效果。
