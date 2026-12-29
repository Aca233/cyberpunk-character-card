# 《赛博朋克：边缘行者》（2076）剧本剧情、设定与跨时代串戏全面修复计划

状态：已完成

## 问题诊断

1. **原作主线剧情与人物关系错误**
   - 吉米·黑崎（JK）与田中线写反：原设定写成“法拉第让曼因小队活捉田中交给 JK 逼供”，原作第 5–6 集实为“田中是 JK 的秘密黑超梦 VIP 客户，曼因小队想抓 JK 引田中，反被 JK 劫走大卫做循环噩梦超梦，救回大卫后借 JK 诱捕田中（JK 死于交火），后续深潜田中脑内的是琪薇和露西”。
   - 第 6 集因果链缺失：漏掉曼因发病误伤琪薇（琪薇后续动摇离心的伏笔），以及露西顶替深潜发现大卫是「义体金刚」实验体并强行删档导致田中脑死、干扰失效、引来创伤小组与暴恐机动队围剿。
   - 法拉第倒戈与「义体金刚」车队归属写混：`er-faraday` 被错标为 `faction: "militech"`，时间线写成“军用科技丢了原型装备”；原作是法拉第前期替军用科技偷荒坂田中的数据，田中死后被军用科技抛弃，才反水投靠荒坂并设局让大卫劫荒坂押运「义体金刚」的车队、再借军用科技伏兵逼大卫穿戴测试。
   - 命名误差：田中被写成“荒坂田中”，外骨骼简称“金刚”（与赖宣手枪重名），官译应为“田中”与「义体金刚」。
   - 关系网缺失：漏掉 `er-gloria <-> er-maine`（格洛丽亚准备将斯安威斯坦卖给曼因）、错挂 `er-faraday <-> er-jk`、`er-gloria <-> er-doc` 与超前的 `er-faraday <-> er-kiwi`。
   - 时间线过度压缩：10 集被压进 46 天，曼因刚出事大卫立刻成为满身义体的新星队长，且漏掉琪薇反水后遭法拉第灭口临死报信。

2. **2076 剧本混入 2077 剧透与串戏**
   - `edgerunnersCarryOverIds` 保留了 2076 尚未回城的 `dex`（德克斯），未将 `er-faraday`（法拉第）注册为剧本专属中间人。
   - 同期 2077 人物仅覆写 4 人且仍有漏改（重锤台词提赖宣、罗格动作提德克斯），其余如米丝蒂、维克多、和歌子、帕南、克里、瑞弗、指头哥、戴诺、老船长仍残留 2077 剧情。
   - `workshopRuntime` 直接拼接 2077 `npcTies`，把 `rogue <-> dex`、`wakako <-> dex`、`rogue <-> panam` 带进 2076。
   - 物品与商店串戏：格洛丽亚在世但大卫已穿遗物 `edgerunner-jacket`、`guts` 文案写“生前”、`mil-immuno-suppressant` 写“后期赖以续命”、狗镇商店售卖 `edgerunner-jacket`、扭扭街售卖 2077 绀碧套房原片、偶遇池含 NPC 版 V/杰克、势力动向含赖宣/赫尔曼/枪手。

3. **圣多明戈固定地点缺失与时间线匹配 bug**
   - `locations.ts` 缺少圣多明戈固定地点，导致大卫、格洛丽亚、曼因小队全被挂到 `afterlife`，老医生被挂到 `vik-clinic`，JK 被挂到 `lizzies-bar`。
   - `canonSection` 用 `hint.includes(node.where)` 整体匹配，导致只含单个城区名的 `hint` 无法命中多地名拼接的 `node.where`。

## 修复设计

1. **补齐圣多明戈固定地点与地图联动**
   - 新增 `megabuilding-h4`（超级摩天楼 H4）与 `arroyo`（河谷区（阿罗约）），复用 `fastTravel.gen.ts` / `routeTable.gen.ts` 既有原作锚点 `std_arr_dataterm_05`、`std_arr_dataterm_04`；同步 `StartMapPicker.tsx`、`MapPanel.tsx`、`art.ts`、`view.ts`。
2. **扩展 `GameOpening` 剧本隔离字段与修复 `canonSection`**
   - `GameOpening` 新增 `replaceNpcTies`、`fixers`、`fixerTemperaments`、`agendas`、`itemOverrides`、`excludedShopItems`、`excludedBraindances`、`excludedEncounters`，并放宽 `npcOverrides` 字段白名单至 `look/outfit/voice/samples/limit/home/hangouts`。
   - `workshopRuntime` 按剧本隔离应用上述配置，不污染 `sandbox-2077` 全局表。
   - `canonSection` 拆分 `node.where` 词元做命中判定。
3. **全面校准边缘行者内容数据**
   - 全局修正 `arasaka-cyberskeleton` 译名与 `mil-immuno-suppressant` / `faraday-militech-chip` 文案。
   - 逐项校准 `edgerunnersNpcs.ts` 14 名角色，移正住址、装备与 2076-02 开局状态。
   - 重构 `edgerunners.ts`：移除 `dex`、补全同期人物去剧透覆写、独立 `edgerunnersNpcTies`、重写 8 阶段 90 天时间线、校准心事种子（新增 `er-kiwi`）、补充专属 `fixers` / `fixerTemperaments` / `agendas` / `itemOverrides` / 排除清单。
   - 更新 `openings.ts`、`index.ts` 与 `tools/check-data.ts` 强化校验并跑通 `projectState` 探针。

## 实施步骤

- [x] Step 1：落盘计划文档并更新 `docs/plans/README.md`
- [x] Step 2：补齐 `megabuilding-h4` 与 `arroyo` 固定地点及前端地图常量
- [x] Step 3：扩展 `GameOpening`、`workshopRuntime` 与修复 `canonSection`
- [x] Step 4：修正全局 `cyberware.ts` 与 `items.ts` 译名和剧透文案
- [x] Step 5：重构 `edgerunnersNpcs.ts`（14 人逐项校准）
- [x] Step 6：重构 `edgerunners.ts`、`openings.ts` 与 `index.ts`
- [x] Step 7：强化 `tools/check-data.ts` 校验并执行 `pnpm check` 验收

## 验证结果

- `pnpm typecheck`：全 5 个工作区包通过（0 错误）
- `pnpm lint`（`biome check .`）：1006 个文件通过（0 错误）
- `pnpm check-data`：通过（地点 19、物品 287、义体 232、人物 103 等全表引用闭合，且 `edgerunners-2076` 专属校验与 `projectState` 无剧透探针通过）
