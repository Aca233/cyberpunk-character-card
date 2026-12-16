# 原设头像快捷替换、特殊亲密义体定制与身体特征词条实施方案（最终精简版）

状态：待确认开工（精简去重版：零新顶级域、零数值、零复杂状态机，全复用现有底座）

## 总体思路

不造独立的“体检表/设备控制台”，围绕文字赛博朋克 RPG 最直接的体验做 3 块轻量改动：
1. **原设头像随手换**：保留原设头像门面，主角与 NPC 卡片直接支持本地上传替换与一键恢复原设。
2. **世界观特殊亲密义体 + 自定义 NSFW 改造**：复用现有义体 `ability` 驱动机制，扩充内置私密改造目录，为自建义体补上「私密改造快捷模式 + AI 灵感起草」，并在局内诊所支持现捏现装（含随行搭档）。
3. **极轻的「身体特征与敏感点」词条**：照搬现有 `habits` / `Habits.tsx` 的自然语言词条 + 玩家确认机制，零数值、零部位表，纯服务于正文氛围与长期记忆。

---

## 阶段一：原设头像快捷替换

### 改动范围

- 抽取本地头像压缩与上传工具（复用 `DossierAppearancePanel.tsx` 的 `preparePortraitDataUrl` 与 `api.uploadImage`）；
- `apps/web/src/features/images/SaveImagesContext.tsx` 与提供方：增加 `uploadPortrait(target, file)`；
- `apps/web/src/features/story/Profile.tsx`、`PeoplePanel.tsx` 及灯箱：在主角与 NPC 头像处提供「上传头像」「AI 重绘」「恢复原设」快捷操作。

### 验收点

- 上传 PNG/JPEG/WebP 自动压缩绑定到 `SaveImageBindings`（`playerPortrait` / `npcs[id]`），头像在角色卡、人物卡、说话卡片、手机聊天中同步更新；
- 点击「恢复原设」调用 `unbindImage` 无损还原原设头像。

---

## 阶段二：世界观特殊亲密义体 + 自定义 NSFW 改造（创角 + 局内诊所）

### 改动范围

1. **内置特殊私密义体扩展**（`packages/content/src/cyberware.ts`）：
   - 在现有 6 件（`mr-studd`、`midnight-lady`、`tactile-nerve-amp`、`neural-sync-bridge`、`endorphin-micro-pump`、`synth-pheromone-glands`）基础上新增 8 件夜之城特色改造（不引入 `modes`/`tunings` 状态机，靠精炼有画面感的 `ability` 描写驱动叙事）：
     - `mr-studd-mk2`（午夜绅士 MK.II · 温律定制版，`intimateCore`）
     - `midnight-lady-silk`（午夜佳人 · 丝绸神经版，`intimateCore`）
     - `doll-sensory-tuner`（云顶同源·感官调谐芯片）
     - `bd-pleasure-overlay`（超梦感官录播叠层）
     - `threshold-remapper`（痛愉神经重映射模块）
     - `holo-tactile-link`（远程全息触觉同步链路）
     - `arousal-chroma-skin`（情绪微光表皮）
     - `vocal-resonance-mod`（声带共鸣柔化调谐器）
   - 同步核对诊所货架与 `pnpm check-data`。
2. **AI 灵感起草义体接口**（`packages/runtime/src/routes/characters.ts`、`apps/web/src/api/client.ts`）：
   - 参照现有 `/generate-equipment` 新增 `/generate-cyberware`，输入一句脑洞（含私密/自定义改造想法）返回结构化 `StartCyberware` 草案。
3. **自建义体工坊升级**（`apps/web/src/features/characters/CustomCyberwareForm.tsx`）：
   - 顶部增加「AI 灵感起草」输入框（与 1.4.1 装备起草交互一致）；
   - 增加「私密 / 感官改造」一键预设（默认 `lifestyle`、0 神经负荷，可选是否占 `intimateCore` 互斥组，自由编辑名称与能力描写）。
4. **局内诊所现捏现装**（`apps/web/src/features/story/Ripperdoc.tsx`、`packages/runtime/src/game.ts` / 对应路由）：
   - 诊所界面新增「定制改造」入口，弹窗复用 `CustomCyberwareForm`，保存后写入本地自创库并同步到当前存档自定义义体表，可当场付费安装给主角或随行搭档（复用现有 `forNpc` 流程）。

### 验收点

- 新档创角与已有旧存档进诊所均可起草、保存并安装自定义亲密/NSFW 义体；
- 已安装义体在角色义体栏与叙事上下文中正常生效，拆除与存档重放完全正常。

---

## 阶段三：轻量「身体特征与敏感点」词条（复用 `habits` 模式）

### 改动范围

1. **状态与指令**（`packages/core/src/systems/character/`、`packages/core/src/application/operations/character.ts`）：
   - 在 `CharacterStateSchema` 新增可选字段 `bodyNotes: z.array(BodyNoteTextSchema).max(12).default([])` 与 `bodyNoteOffers: z.array(BodyNoteTextSchema).max(8).default([])`；
   - 复用 `character.habit` 同款内部操作 `character.bodyNote`（`add` / `confirm` / `dismiss` / `remove`），支持玩家随时手写/确认/删除。
2. **叙事提示词与极简抽取联动**（`packages/core/src/systems/character/sections.ts`、`packages/core/src/narrator/`）：
   - 仅当 `bodyNotes.length > 0` 时随角色资料简短注入；
   - `NarrativeChangeSet` 在 `character` 分支允许提议单条 `bodyNote`（进入 `bodyNoteOffers` 等玩家点「记下 / 不要」，防止模型乱记）。
3. **角色卡界面**（`apps/web/src/features/story/`）：
   - 复用 `Habits.tsx` 的紧凑样式展示「身体特征与敏感点」（支持手写添加、确认 AI 提议、一键删改与折叠收起）。

### 验收点

- 全仓通过 `pnpm check`（`typecheck` + `lint` + `check-data`）；
- 旧存档加载、导出备份、重放零报错；
- 涉及 `apps/web` 的界面改动按 `ui-visual-verify` 完成视觉检查。
