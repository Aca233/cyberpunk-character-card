# 剧本机制与《赛博朋克：边缘行者 1》内容接入计划

状态：已完成

## 目标

1. 在现有 `GameOpening` / `SaveMeta.opening` / `canonTimeline` / `arcs` / `workshopRuntime` 架构之上，构建轻量、无冗余的**剧本机制（Scenario System）**，不升级存档 `schemaVersion`（继续保持 `3`），不破坏现有 2077 自由沙盘与未提交变更。
2. 新增完整可游玩的 **《赛博朋克：边缘行者 1》（2076）** 剧本，包含：
   - 剧本元信息（时代、开局时间、默认出生点、简介、标签、首轮动态 premise）；
   - 原作核心 NPC（14 名）：大卫·马丁内斯、露西、曼因、多莉欧、丽贝卡、皮拉、琪薇、法尔科、法拉第、格洛丽亚·马丁内斯、医生、胜尾田中、吉米·黑崎、荒坂田中（另自动联动 2077 在世同期人物如亚当·重锤、罗格、和歌子、瑞吉娜、维克多等共 20 人）；
   - 双向初始关系网（`edgerunnersNpcTies`，18 组）；
   - 10 集节奏驱动的世界时间线（`edgerunnersTimeline`，7 阶段，涵盖第 1～46 天，保持“自由沙盘不强塞线性剧本，玩家插手即可改写结局”）；
   - 个人线/心事种子（`edgerunnersArcs`：大卫、露西、曼因、丽贝卡、法拉第，每人 2 条共 10 条）。
   - 剧本专属物品/义体复用现有 `items.ts` / `cyberware.ts`（如 `edgerunner-jacket`、`guts`、`psycho-suppressant`、`militech-apogee` 等）。
3. 在运行时与前端提供开局剧本选择体验：
   - `GET /api/scenarios` 暴露无剧透的剧本列表；
   - `POST /api/saves` 支持可选 `opening` 字段（默认 `sandbox-2077`），若未显式传入 `startTime` 则采用剧本默认开局时间（如 `2076-02-14 21:00`）；
   - `workshopRuntime` 按 `meta.opening` 注入该剧本的专属 `npcs` / `npcTies` / `canonTimeline` / `arcs`；
   - `NewSave.tsx` 与 `CharacterCreator.tsx` 提供「剧本」选择栏（支持在 2077 自由沙盘与边缘行者 1 之间切换，切换后默认地点与开局时代同步提示）。

## 实施步骤

1. [x] 梳理现有 `openings`、`GameOpening`、`canon`、`arcs`、`workshopRuntime` 与建档 UI 链路
2. [x] 扩展 `GameOpening` / `GameContent` 类型支持剧本元信息与专属数据包（`npcs` / `npcTies` / `canonTimeline` / `arcs`）
3. [x] 新增 `packages/content/src/edgerunnersNpcs.ts` 与 `packages/content/src/edgerunners.ts`，并在 `openings.ts` / `index.ts` 注册 `edgerunners-2076` 剧本
4. [x] 接入 `packages/runtime/src/workshop-content.ts`、`packages/runtime/src/game.ts`、`packages/runtime/src/app.ts`、`packages/runtime/src/save-migration.ts` 与 `context.ts` 时间线标题适配
5. [x] 在 `apps/web/src/api/client.ts`、`apps/web/src/features/menu/NewSave.tsx` 和 `apps/web/src/features/characters/CharacterCreator.tsx` 加入剧本选择器
6. [x] 更新 `tools/check-data.ts` 校验剧本 NPC / 关系网 / 心事 / 时间线引用闭合，并完成全包 typecheck、`check-data` 及改动文件 `biome check`

## 边界与约定

- 严禁覆盖工作区中已有的未提交变更（`npcs.ts`、`npcsExtra.ts`、`npcsWave2.ts`、`items.ts`、`cyberware.ts` 等保持原样）。
- 边缘行者 1 人物与时间线通过剧本数据包按存档隔离加载，不污染默认 `sandbox-2077` 角色表与既有存档。
- 不预设玩家是 V 或大卫；任何角色（原创或预设）都可在 2076 年切入边缘行者 1 剧本，所有原作节点均为“无人插手时的世界趋势”。
