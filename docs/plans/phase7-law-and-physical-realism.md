# Phase 7 实施方案：去星级真实警务与物理门禁深化

> 承接 [realism-mechanics-master-plan.md](./realism-mechanics-master-plan.md)（Phases 1–6 已上线 v1.2.5）。
> 核心原则：**零 RPG 数值 · 物理与社会因果驱动 · 100% 兼容既有 v1.2.1 / v1.2.5 存档**。

## 存档兼容性硬约束（不可违背）

- 内核 `validateDomainWorld` 通过 `equalDomainValue(savedJson, schema.parse(savedJson))` 校验持久化的 14 域快照。
- **所有新增持久化状态字段必须使用 `.optional()`，严禁使用 `.default(...)`**；所有读取方通过 `??` 兜底。
- **保留现有 `HeatState.stars` 字段作为底层兼容锚点**（不删除，不破坏旧档校验），对外所有 UI、提示词、状态栏、威胁条与规则逻辑彻底去星级化。

---

## 模块一：取消星级制度 → 「街头布控响应 + 在逃通缉案底」双轨警务系统

### 1.1 状态结构（`packages/core/src/systems/heat/schema.ts`）

- **街头实时布控响应（`PursuitLevel`）**：短期态势，甩掉追兵、离开街区或藏匿安全屋后自然降级/撤警。
  - `none`：无街头布控
  - `patrol`：街区巡警留意 / 治安协查
  - `dispatch`：警车出动 / 局部封路盘查
  - `lockdown`：重装特警封锁 / 无人机拦截
  - `maxtac`：暴恐机动队（MaxTac）武装清剿 / 空域封锁
  - `netwatch`：网络监察（NetWatch）跨网溯源锁定
- **在逃通缉案底（`warrants?: Warrant[]`，可选持久化字段）**：长期记录，**不靠睡一觉自动洗白**。
  - 字段：`id`、`at`、`district`、`severity: "misdemeanor" | "felony" | "capital"`（治安轻案 / 刑事重案 / 袭警或特大重罪）、`reason`、`identified: boolean`（是否已拍到正脸或采集到个人身份特征）、`fine: number | null`、`clearedAt: number | null`、`clearedHow?: string`。
- **底层兼容映射**：`stars`（0–5）与 `pursuit` 双向同步，读取旧档时若无 `warrants` 则按空数组处理，既有 `stars` 无缝映射为对应 `PursuitLevel`。

### 1.2 现实因果规则（`packages/core/src/systems/heat/apply.ts`、`operations/heat.ts`）

- **蒙面作案 vs 露脸留案底**：
  - 读取玩家当前穿戴的 `face-conceal` 遮面状态：若蒙面且无监控/生物证物（或仅口头目击），仅触发当下**街头布控**（嫌疑人特征不明），撤警后**不留 `identified: true` 的个人通缉案底**。
  - 若露脸犯案、被监控取证（`combat` 监控证物回流）、或涉及袭警/命案，写入具体 `warrant`（`identified: true`）；即使街头布控撤除，案底依然在库。
- **在逃暴露重燃**：
  - 玩家身背 `identified: true` 的未销案底，若未遮面被巡警/摄像头识别（`heat seen`）或在高压闸机暴露，立刻按最高案底级别重新拉响街头布控。
- **现实销案途径**：
  - **治安轻案（`misdemeanor`）**：缴纳罚金（`trade service fine`）、贿赂压案、或躲避超过 7 个游戏日自然转为冷案归档。
  - **刑事重案（`felony`）**：无法靠躲藏自然消除；须高价关系压案（仅非袭警重案）、黑客入侵警务数据库删档（新增 `heat` 动作 `clearWarrant`）、或剧情顶罪/假死。
  - **特大重罪（`capital`，袭警/暴恐级）**：绝对不可现场贿赂；仅能靠黑客删档、换面容/长期遮面潜逃或跑路。
- **声学隐蔽差异**：`event` 支持可选 `silenced?: boolean` 与 `explosive?: boolean`，消音器无目击暗杀压低报警升级，爆炸物/重火力强制扩大街面目击与出警级别。

### 1.3 全链路去星级展示

- **核心投影与提示词**（`heat/view.ts`、`heat/status.ts`、`heat/threats.ts`、`heat/events.ts`、`heat/prompt.ts`）：
  - 彻底移除“X 星”“半星”“再过 X 小时降一星”文案；
  - 统一输出真实执法态势名称（如 `NCPD 巡警协查` / `警车追捕` / `特警封锁` / `暴恐机动队清剿` / `网监溯源锁定`）+ 未销通缉案底列表（含是否露脸识别与可否罚金了结）。
- **前端 HUD 与音频**（`apps/web/src/features/story/Corners.tsx`、`apps/web/src/audio/director.ts`、地图/威胁面板）：
  - 去掉右上角 `★★★☆☆` 星星渲染，替换为紧凑的赛博执法状态徽章（如 `巡警协查` / `警车追捕` / `特警封锁` / `MAXTAC` / `NETWATCH`）+ 在逃通缉提示（无布控且无案底时保持干净不占位）。
  - 音频与边框紧急脉冲按真实态势（`dispatch`/`lockdown`/`maxtac`/`netwatch`）驱动。

---

## 模块二：生理失能 / 交火 / 潜网的全局物理门禁

1. **出行物理校验（`packages/core/src/systems/travel/apply.ts`）**：
   - `TripWorld` 补充只读读取 `health`（`condition`、`limbs`）与 `hacking.dive`。
   - `down` / `dying` / `dead`：禁止任何自行出行（提示须先急救稳住伤势、呼叫创伤小组或由同伴协助送医）。
   - `legs` 断肢/失能：禁止 `walk` 步行跨区（仍允许自驾/德拉曼/轻轨代步）。
   - `hacking.dive !== null`（正在潜网椅深潜）：禁止出行，须先断线退出潜网。
2. **地下拳赛与街头赛车校验（`packages/core/src/systems/sidegigs/apply.ts`、`operations/sidegigs.ts`）**：
   - `enter` 拦截：交战中、昏迷/濒死/死亡、存在未处理重创/致命伤；
   - 拳赛额外拦截：断臂/断腿及大型义体术后排异适应期（`cyberware.recoveryUntil > now`）。
3. **手机私聊与界面操作补齐（`packages/core/src/phone-chat.ts`、`inventory/actions.ts`、`safehouse/actions.ts`）**：
   - `runPhoneChat` 校验玩家自身状态：交火中、昏迷/濒死/已死、潜网深潜中禁止发私信。
   - `inventory/actions.ts` 的 `shopCommands` 补传 `{ inCombat: inCombat(world) }`，并拦截失能态点击买卖。
   - `safehouse/actions.ts` 的存取（`placeItem`）、容器直转（`transferItem`）、买房与交租（`buyHome` / `payRent`）拦截交火中与失能态操作。

---

## 模块三：公共交通与公司接驳的现实警务/地域管制

- **NCART 轻轨（`packages/core/src/systems/travel/apply.ts`）**：
  - `lockdown` / `maxtac` 态势下轻轨安检封站拒载；
  - 存在未遮面（`!faceConcealed`）的 `felony` / `capital` 露脸在逃通缉档案，或 `dispatch` 追捕态时，轻轨路线风险升为 `high` 并给出明确警告「轻轨闸机刷脸/义体安检极易暴露在逃身份」。
- **德拉曼专车（`packages/core/src/systems/travel/apply.ts`）**：
  - `lockdown` / `maxtac` 封锁态下合法企业直接拒单；
  - 起点或终点位于 `恶土` 荒野非铺装区时拒单（提示超出德拉曼城区铺装路面运营范围，须自驾或改乘其他方式）。

---

## 模块四：药物串台修复与伤残/义体硬联动

1. **拆离肾上腺素与咖啡因状态（`world/schema.ts`、`world/apply.ts`、`world/view.ts`、`world/status.ts`）**：
   - 新增可选字段 `adrenalineDoses?: number[]`、`adrenalineUntil?: number | null`。
   - `adrenaline-shot` 写入独立肾上腺素状态与过量心悸提示，不再污染 `caffeineDoses` 导致弹出“喝了太多咖啡”。
2. **义眼扫描与断臂持枪物理门禁**：
   - `npc/body.ts` / `operations/npc.ts`：`npcScan` 叙事指令本身也核验玩家是否装有完好的光学义眼（与 `scanNpc` 按钮一致）。
   - `inventory/apply.ts`（`weaponHold`）与 `inventory/status.ts`：玩家单臂/双臂缺失或失能时，明确拦截/限制双手武器（`weaponHands(def) === 2`）的正常举持与射击，提示仅可单手使用手枪/冲锋枪/短刃。

---

## 实施顺序与状态追踪

- [x] **Step 1**：双轨警务内核（`heat/schema.ts`、`heat/apply.ts`、`operations/heat.ts`、`heat/view.ts`、`heat/status.ts`、`heat/threats.ts`、`heat/events.ts`、`heat/prompt.ts` + `ncpd` / `trauma` / `npc/perceived` 适配）
- [x] **Step 2**：前端 UI & 音频彻底去星级（`Corners.tsx`、`audio/director.ts` 及关联视图组件检查）
- [x] **Step 3**：全局物理门禁（`travel/apply.ts`、`sidegigs/apply.ts`、`phone-chat.ts`、`inventory/actions.ts`、`safehouse/actions.ts`）+ 轻轨/德拉曼管制
- [x] **Step 4**：药物串台修复（`world/*`）、`npcScan` 义眼核验与断臂双手武器限制（`npc/*`、`inventory/*`）
- [x] **Step 5**：旧档 v1.2.1 / v1.2.5 载入往返测试 + `pnpm check` + `pnpm build` 验收
