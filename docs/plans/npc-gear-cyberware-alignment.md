# 全员 NPC 物品与义体人设一致性优化计划

- **状态**：已完成
- **日期**：2026-12-25
- **范围**：逐一排查全量 118 条 NPC 记录（`npcs.ts`、`vMaleNpcVariant`、`npcsExtra.ts`、`npcsWave2.ts`、`everydayLife.ts`、`edgerunnersNpcs.ts`）。
- **约束**：不改动已有未提交的 FBC UI/诊所变更，严守 `NPC_GEAR_MAX=12`、`NPC_CHROME_MAX=18`、物理互斥与零植入原作设定（克莱尔、米丝蒂、威尔斯太太、德拉曼、布兰登），最终通过 `pnpm check`。

## 一、排查发现的严重穿帮 / 不符项

### 1. 主表与拓展 NPC（`npcs.ts`、`everydayLife.ts`、`npcsExtra.ts`、`npcsWave2.ts`）

- **`ozob`（恶兆·博佐）**：错穿大卫不朽夹克 `edgerunner-jacket` → 改 `neon-pvc-jacket`。
- **`kerry` / `denny` / `rogue`**：三人撞同一件不朽 `samurai-jacket`，且 `kerry` 错戴 `johnny-aviators` → `samurai-jacket` 留给 `rogue`（或 `kerry`），`kerry` 墨镜改 `mirror-shades`，`denny` 改 `street-jacket`、`rogue` 保留 `samurai-jacket`（`kerry` 改 `street-jacket` 配 `samurai-tour-tee` 更显老摇滚派头）。
- **`v`（女/男）与 `wilson`**：两人同持 `dying-night`★ → 留给 `wilson`（待交接的改装手枪），`v` 换回开局 `unity`。
- **`hansen`（库尔特·汉森）**：前军用科技上校错持荒坂武士刀 `thermal-katana-mil` → 改 `kukri`（贴合原作战术军刀「野狗」）。
- **`aurore-cassel`（奥萝尔）**：礼裙 `club-dress` 搭西裤 `tailored-slacks` 穿帮，且误装网监旗舰 `netwatch-netdriver` → 移除 `tailored-slacks`，接入仓改 `raven-microcyber`。
- **`slider`（威尔基·拉盖尔）**：巫毒帮黑客误装网监旗舰 `netwatch-netdriver` → 改 `raven-microcyber`。
- **`cheri-nowlin`（切丽）**：云顶前台误装 75k 军用 `self-ice` → 改 `neural-translator`（接待各国贵宾）。
- **`fingers`（芬格斯）**：穷酸扭扭街医生误装 95k 军用 `pain-editor` → 换 `biomonitor`，加 `work-apron` / `tool-kit`。
- **`woodman`（弗雷斯特）**、**`gunner`（威尔·冈纳）**：去掉违和的传说级军用 `self-ice`；`gunner` 外套从 `security-uniform` 改 `tactical-chest-rig` + `solo-compression-top`。
- **`nina-kraviz`（妮娜）**、**`farida-nazeri`（法丽达）**：高端/军医穿 `work-apron` 违和；`nina-kraviz` 去掉 `yukimura`+`smart-link`+`self-ice` 改 `tamayura` + `mood-stabilizer` + `corpo-suit`；`farida-nazeri` 外套改 `long-trenchcoat` 或 `corpo-suit`。
- **`zane-jagger`（赞恩）**：神宫寺奢侈店长枪改 `tamayura`，`smart-link` 换 `synth-pheromone-glands` + `biometric-polygraph-optics`。
- **`emmerick`（埃默里克）**：来生门卫去掉奇怪的 `arasaka-optics` 与 `self-ice`，改 `kiroshi-mk2` + `ballistic-coprocessor` + `militech-heavy-rig`。
- **`reed`（所罗门·李德）**：联情局特工错持荒坂专供 `kenshin-spec-ops` → 改 `ticon`；精简冗余义体（16 → 11，保留特工核心，符合低调潜伏老特工）。
- **`myers`（迈尔斯总统）**：前军用科技总裁错持海啸 `kyubi-mod-x` → 改 `sor-22`（军规精准步枪）。
- **`takemura`（竹村五郎）**：与 `oda` 撞枪且缺武士刀 → 改 `masamune` + `katana` 替代 `shingen-tac`。
- **`judy`（朱迪）**：超梦剪辑师带 `frag-grenade` 违和 → 改 `emp-grenade`（干扰设备，贴合技术宅）。
- **`t-bug`（T-Bug）**：资深黑客错配入门仓 `militech-paraline` → 升级 `biodyne-deck` / `arasaka-deck`。
- **`claire`（克莱尔）**：修车厂调酒师拿 `sor-22` → 改 `copperhead`（耐操恶土步枪）。
- **`coach-fred`（弗雷德教练）**：格斗馆教练去掉浮夸传说不朽 `chrome-compressor` → 换 `syn-lungs` + `titanium-bones` 等务实拳馆改造。
- **`yoko-tsuru`（洋子·鹤）**：小铺老板 `self-ice` 调整为 `black-ice-sniffer`。

### 2. 《边缘行者 1》剧本 NPC（`edgerunnersNpcs.ts`，14 人）

- **`er-david`**：`combat-boots` 改 `street-sneakers`（17 岁穷学生），补 `nicola`。
- **`er-lucy`**：补 `netrunner-weave-pants`、`silent-stalker-boots`、`hidden-personal-link`（去掉 `street-jacket` 撞衫）。
- **`er-maine`**：`street-jacket` 改 `long-trenchcoat`，补 `auto-suppressant-injector`、`shoulder-anchor-brace`（体现抑制剂依赖与重装承力）。
- **`er-dorio`**：换装 `solo-compression-top`、`tactical-knee-pants`，补 `shoulder-anchor-brace`。
- **`er-rebecca`**：补标志性 `gorilla-arms`（大号改造臂）、`chemskin-pigment`、`chroma-iris-overlay`，外套改 `mox-neon-bolero` 贴合张扬风格。
- **`er-pilar`**：补标志性 `tech-utility-arm`、`tool-hand-fingers`、`tool-kit`。
- **`er-kiwi`**：枪从 `liberty` 改 `tamayura`，补 `netrunner-weave-pants`、`ice-breaker-spike`、`faraday-pouch`。
- **`er-falco`**：改 `long-trenchcoat`、`mirror-shades`、`fixer-fedora`，补 `kerenzikov`、`neural-sync-bridge`（王牌车手）。
- **`er-faraday`**：补 `corpo-smart-specs`、`silk-shirt`、`faraday-pouch`、`biometric-polygraph-optics`、`mood-stabilizer`。
- **`er-gloria`**：改 `techie-coverall`、`street-sneakers`，补 `med-kit`、`maxdoc`（EMT 急救技师）。
- **`er-doc`**：补 `work-apron`、`tech-goggles`、`med-kit`、`tool-kit`、`chip-reader-writer`、`surgical-prosthetic-arm`、`precision-manipulators`（黑市医生兼黑超梦贩）。
- **`er-katsuo`**：补 `silk-shirt`、`corpo-badge`、`chroma-iris-overlay`。
- **`er-tanaka`**：荒坂高管枪从 `liberty` 改 `kenshin`，补 `corpo-smart-specs`、`silk-shirt`、`corpo-badge`、`biometric-polygraph-optics`。
- **`er-jk`**：补 `bd-editor-wreath`、`faraday-pouch`、`tech-goggles`。

## 二、执行与验收

- [x] 修改 `npcs.ts`、`everydayLife.ts`、`npcsExtra.ts`、`npcsWave2.ts`（含修正 `coach-fred` 骨骼强化槽互斥，将 `bionic-joints` 改为 `biomonitor`）
- [x] 修改 `edgerunnersNpcs.ts`（`er-lucy` 保留 `street-jacket` 以对齐 `outfit`）
- [x] 运行全量 `verify-npcs.mts` 复核（零冲突、零不朽撞车、零阵营违和）并执行 `pnpm check`
