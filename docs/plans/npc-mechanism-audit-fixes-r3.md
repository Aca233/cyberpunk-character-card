# NPC 机制三轮审查修复计划

- 状态：已完成
- 创建时间：2026-12-24
- 更新时间：2026-12-24

## 目标

修复本次全链路审查中发现的 NPC 机制 12 项问题（含近期物品与义体挂点重构引入的跨系统回归），覆盖 `packages/core` 与 `apps/web`，并完成类型、数据与格式校验。

## 阶段一：核心领域与跨系统逻辑（`packages/core/src/systems`）

- [x] `systems/cyberware/actions.ts`：`removeCyberware(forNpc)` 补齐诊所存在性、战斗锁、地点校验（`merchantAt`）、开诊状态、手术设备、医生在场（`clinicProvider`）、势力拒诊（`clinicMoodLock`）与 `doc.serviceMinutes.remove` 耗时；`buyCyberware(forNpc)` / `removeCyberware(forNpc)` 同步校验同伴未处于 `down`/`dying` 失能态。
- [x] `systems/npc/body.ts`：`scanTacticalProfile()` 对 `chromeDetails` / `gearDetails` / `npcGearEffects` 改传 `effectiveData`（包含 NPC 内嵌 `itemDefs`/`cyberwareDefs`）。
- [x] `systems/npc/actions.ts` & `systems/combat/apply.ts` & `systems/inventory/apply.ts`：从 NPC 身上取回装备（`npcExchangeGear(take)`）或战后拾取（`combat.loot`）时，若物品仅存在于 `npc.body.itemDefs`（如局中生成的定制件），自动附带 `definition` 与 `origin` 传给 `item(gain)`，并在 `applyItem` 放行已登记在 NPC 卡上的合法定义；`scanNpc` 同步检查 `BodyRig` 光学义眼是否处于在线状态。
- [x] `systems/combat/view.ts`：`activeAllies` 优先读取 `vitals.scannedSnapshot`（防透视后续未重扫义体变动），并合并 `npc.body.itemDefs` / `cyberwareDefs` 解析自定义武器与义体名。
- [x] `systems/npc/prompt.ts` & `systems/npc/view.ts` & `phone-chat.ts`：人情账本投影与提示词完整输出精确欠款 `amount`；更新 `systems/npc/schema.ts` 过期的 `NpcChromeSchema` 描述。
- [x] `systems/inventory/shops.ts`：补充供前端同伴购买使用的 `companionLocked`（跳过主角速骇去重锁），避免主角已拥有快速破解芯片时在界面无法给同伴购买。

## 阶段二：叙事管线与证据校验（`packages/core/src/narrator`）

- [x] `narrator/narrative-assets.ts`：`consumptions` 的 `field-aid` 处理 `targetNpc` 时，校验 `npc.alive`、过滤已自然愈合的旧擦伤（`healsAt === null || d.time < healsAt`），并写入 `injury.healsAt ??= d.time + INJURY_HEAL_MINUTES[injury.tier]`。
- [x] `narrator/narrative-evidence.ts`：`verifyDeaths()` 跳过本轮之前已死亡的 NPC，避免已离屏死亡人物经台词披露死讯时若同时写入 `alive: false` 被旁白死亡证据校验误拦。
- [x] `narrator/prompts/extract-fields.ts`：`people` 域的 `profiles` 路由补充物品转交触发词（`递给|交给|送给|塞给|借给|收下|拿走|接过`）。
- [x] `narrator/narrative-people.ts`：`applyPeople` 对 `set.following = true` 增加失能/濒死守卫；重复建卡合并到未定型旧卡时补全 `want` / `limit` / `pronoun` / `faction` / `samples`；`hasWorkingOptics` 同步检查 `BodyRig` 光学义眼在线状态。

## 阶段三：前端交互与展示（`apps/web/src/features/story`）

- [x] `Shop.tsx`：切到「给同伴买」时改用 `companionLocked`、校验同伴已拥有与满格（`NPC_GEAR_MAX`）状态，并同步更新检视台行项、按钮文案与确认弹窗提示。
- [x] `Profile.tsx`：`CHROME_SLOT_ICON` 改按 `c.slotId`（复用 `CYBER_SLOT_ICON`）并修正旧中文键名；人情账本条目展示欠款金额 `amount`。
- [x] `useStoryPanels.ts`：`intactEye` 检查 `bodyRig` 光学义眼在线状态，与后端扫描校验一致。

## 阶段四：验证与收口

- [x] 本次修改的 19 个文件通过 `biome check` 零错误零警告；全仓 `pnpm typecheck`（5 包）与 `pnpm check-data` 全部通过（注：全仓 `pnpm lint` 残留的 3 个报错来自工作区其他未提交计划文档 `docs/plans/cyberware-*.md` 与 `inventory-system-overhaul.md` 的表格格式，未擅动他人未提交文件）。
- [x] 计划文档状态已更新为已完成。
