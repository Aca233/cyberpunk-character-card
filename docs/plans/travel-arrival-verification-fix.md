# 地点抵达核验误拒与断点复核修复计划

状态：已完成（2026-12-24）

## 问题现象

```
生成出错
已保留正文，状态同步失败。地点 vik-clinic 缺少玩家实际抵达该处的定稿依据

正文已保存，继续只调用同步模型，不重写正文。
```

## 根因分析

1. **`verifyTravel`（`packages/core/src/narrator/narrative-dependencies.ts`）漏判正常中文抵达表达**：
   - `抵达|到达|来到|回到|走进|进入|返回|赶到|驶入` 仅出现在紧贴 `你`/`玩家` 的 `movement` 正则中，缺失于 `arrivalAction`；一旦出现同伴、方式或时间修饰（如「你和杰克走进了维克多的诊所」「你跟着米丝蒂来到老维诊所」「你刚回到维克多诊所」「你顺着楼梯走进诊所」「你打车赶到诊所」），即误拒。
   - 缺失常见自然抵达动词（如 `下到`、`走回`、`跑进`、`冲进`、`绕进`、`拐到`、`折回`、`坐回`、`躺上` 等）及载具送达表达（如「出租车把你送到」「德拉曼驶入」）。
   - 未利用 `merchantSites` 处理同一经营入口的等价地点 ID（如 `poi:wat_lch_ripperdoc_01` ↔ `vik-clinic`），玩家已在维克多诊所入口时若同步模型规范写回 `vik-clinic`，会被误判为无依据跨地移动。
   - 长句多逗号描写的抵达动作（超过 4 个分句，主语 `你` 在句首）会被滑动窗口截断，导致后续含地点名的抵达分句丢失主语。
2. **`resultClauses`（`packages/core/src/narrator/narrative-evidence.ts`）全局 `没` 过滤会误删抵达句**：
   - 如「你推开那扇没锁的门，走进了维克多的诊所」中，前分句含 `没锁` 被整句丢弃，导致后分句丢失主语 `你`；「你走进没什么人气的诊所」同样被整句删掉。
   - 为避免放宽金钱/物品/死亡的否定过滤，仅新增地点抵达专用的 `travelSentences()`，保留对运动否定词的严格拦截，同时不再误删修饰名词的 `没锁`/`没人`/`没什么` 等定语。
3. **手动继续存在死循环（`packages/core/src/narrator/pipeline/extract-correction.ts` & `extract-stage.ts`）**：
   - 若同步模型确实误写了 `world.location`（例如仅打电话、约定或尚未抵达），`correctionPath()` 不识别「缺少玩家实际抵达该处的定稿依据」，点击「继续同步」不会调用同步模型，而是原地重复报错，与界面提示「继续只调用同步模型，不重写正文」不一致。

## 修复方案

1. **`packages/core/src/narrator/narrative-evidence.ts`**：抽出 `narrationSentences()` 复用旁白去台词/去假设/去回忆/去转述规则，保持 `resultClauses()` 语义完全不变；新增 `travelSentences()` 供 `verifyTravel` 使用（仅收紧 `没` 过滤到动作否定与状态否定，并按句保留分句结构）。
2. **`packages/core/src/narrator/narrative-dependencies.ts`**：
   - 导出 `TravelEvidenceConflictError`（继承 `NarrativeChangeConflictError`，携带 `location` 字段）；
   - 新增 `sameMerchantSite()` 复用 `merchantSites(d.data)` 识别同一已核对场所入口（如 `poi:wat_lch_ripperdoc_01` ↔ `vik-clinic`）；
   - 新增 `hasPlayerArrival()`，把主要抵达动词并入带第三方感知/使役拦截（排除「你看着杰克走进」「你目送他回到」「你叫他回到」等）的玩家抵达判断，同时支持长单句内主语延续的抵达判定与载具送达表达；
   - 保留反向检查（`定稿已抵达 X，未同步对应位置`）与原有 `newlyCreatedPlace` 规则不放宽。
3. **`packages/core/src/narrator/pipeline/extract-correction.ts` & `extract-stage.ts`**：
   - 新增 `manualTravelCorrection()`（对齐 `manualEquipmentCorrection()` 模式，仅在手动继续时开放，拦截上游 `blocked` 并抛出 `NarratorBlockedError`）：只复核唯一命中的 `world.location` 更新，返回 `drop`（移除误报 `location` 字段，无其他字段时删除该行）或 `replace`（修正地点 id），随后重新经完整 `settleAttempt` / `verifyTravel` 校验；
   - 在 `extract-stage.ts` 接入 `TravelEvidenceConflictError` 手动复核分支及状态推进保护。

## 验证结果

- 通过临时内存验证脚本（未向仓库新增 `*.test.ts`）实测：
  - **正例 12/12 通过**：基础抵达、同伴+`走进`、跟随+`来到`、`刚回到`、台阶`下到`、定语`没锁`/`没什么人`、超过 4 分句的长单句、载具送达、`叫了辆车赶到`、等价经营入口 `poi:wat_lch_ripperdoc_01 -> vik-clinic`、同分句抵达后`看着`老维。
  - **反例 12/12 拦截**（均抛出 `TravelEvidenceConflictError("vik-clinic")`）：站在街角看着诊所、看着杰克进入、穿过两条街后看着杰克进入、电话提及、`没走进`、`没到`、离开、准备前往、叫他人返回、差点进入、长单句目标分句无抵达动词、`没真的走进`。
  - **验证中额外捕获并修复一处误放行**：在多动作分句窗口中补充 `directDestination` 检查（截取 `thirdPartyBridge` 之前的文本匹配地点名），避免「穿过两条街，看着杰克走进了维克多的诊所」借用前分句动作放行。
  - **`manualTravelCorrection` 5/5 通过**：撤回单字段 `world.location`、撤回 `location` 同时保留 `time`、替换为实际抵达地点 `id`、上游 `blocked` 正确抛出 `NarratorBlockedError`、匹配中文地点名 `维克多的诊所` 对应的 `vik-clinic`。
- `pnpm check`（5 包 `typecheck` + `biome check` 986 文件 + `check-data`）通过，**0 错误**（5 条历史无关警告未改动）。
- 未修改工作区已有未提交的义体相关文件。
