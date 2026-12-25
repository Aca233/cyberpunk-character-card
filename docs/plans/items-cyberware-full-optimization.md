# 全量物品与义体优化计划

- **状态**：已完成
- **日期**：2026-12-25
- **范围**：`packages/content/src/items.ts`（287 件物品）、`packages/content/src/cyberware.ts`（210 件义体）、`packages/content/src/chips.ts`（21 件芯片物品条目）
- **约束**：不改动已有未提交的 UI/诊所文件（`merchant-sites.ts`、`Ripperdoc.tsx` 等），不修改数据结构 schema，不破坏存档/预设角色/NPC 引用与价格档位校验，通过 `pnpm check`。

## 一、审计发现的问题

1. **结构化字段与语义不一致**
   - `cyberware.ts`：全部 7 款斯安威斯坦缺失显式 `activeDrive: "sandevistan"`（而 5 款狂暴已显式标 `activeDrive: "berserk"`）；12 款接入仓与 6 款斯安威斯坦缺失显式 `exclusiveGroup`（当前依赖兜底推断）。
   - `cyberware.ts`：`qiant-warp-dancer` 文案声明自带绝缘隔热过滤膜、应对火海与高压电网，但缺失 `defenses: ["thermal", "surge"]`。
   - `items.ts`：`grit` 文案声明可塞进牛仔裤后袋但未标 `concealment: "pocket"`；`her-majesty` 与 `overwatch` 为经典消音不朽武器，但未配置 `preInstalledMods`（实战中未真实触发消音判定）；`fixer-fedora` 与 `mirror-shades` 文案明确遮挡面容/眼神但缺失 `stealthTags: ["face-conceal"]`。
   - `items.ts`：`smart-assist-optic` 易被误解为自带智能连接，需明确仍依赖手部智能连接或外置智能校准握把。
   - `items.ts`：`turtleneck-knit` 文案“保暖”易与 `hazards: ["thermal"]` 混淆，宜改为日常遮颈防风。
2. **网游化词汇与数值括号残留**
   - 20 件物品与 22 件义体的 `ability` 仍含 `大幅`、`显著`、`极大`、`毁灭性`、`生命值`、`秒杀`、`(+2)`/`(+3)`/`(+4)` 等违背“零数值公式与废话”约定的词句。
3. **短文案与空白说明**
   - `chips.ts`：21 件 `shard-*` 载体物品没有 `ability` 字段，在商店/背包/提示词摘要中缺少直观说明。
   - `items.ts`：治疗品（5）、消耗品（4）、服装（30+）、随身工具与杂物（10）文案偏短（<40 字）或缺乏真实物理细节与限制条件；部分不朽武器、手雷、改装件和新增军规紫装仍偏泛化。
   - `cyberware.ts`：`doll-behavior-chip` 文案长达 167 字，会被状态栏截断；部分循环/手部/手臂/腿部/生活/亲密/FBC 条目存在空泛修饰或欠缺前提代价。

## 二、实施批次

- [x] **批次 1：`packages/content/src/cyberware.ts`**
  - 统一补齐全部 OS 义体的 `exclusiveGroup` 与斯安威斯坦的 `activeDrive: "sandevistan"`。
  - 为 `qiant-warp-dancer` 补 `defenses: ["thermal", "surge"]`。
  - 全面清理 22 条含网游化/数值括号的义体文案，精炼 `doll-behavior-chip` 等过长文本，润色薄弱与泛化描述（确保首句自成完整语义，匹配 `trimAbility`）。
- [x] **批次 2：`packages/content/src/items.ts`**
  - 修正 `grit`、`her-majesty`、`overwatch`、`fixer-fedora`、`mirror-shades` 的结构化字段。
  - 全面清理全部含网游化/数值括号的武器、服装、改装件、携行具文案。
  - 逐批升级治疗品、手雷、消耗品、6 格服装、杂物工具、30 件改装件、不朽武器与高阶军规武器的 `ability`（具体质感 + 用途 + 代价/限制，首句独立完整）。
- [x] **批次 3：`packages/content/src/chips.ts`**
  - 为全部 21 件 `shard-*` 载体物品补齐简洁准确的 `ability`（标注载体用途、播放/读取条件及 XBD 风险）。
- [x] **批次 4：静态校验与复核**
  - 复核脚本确认：义体 0 处网游词/数值括号、0 处过短（<40）或过长（>140）描述；物品仅余 `RT-46` 型号正则误报与 `turtleneck-knit` 否定句误报，0 处空白 `ability`。
  - `pnpm check`（typecheck + lint + check-data）全量通过：物品 287、义体 210（9 条 warning 均为既有未修改文件）。
