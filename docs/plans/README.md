# 计划与决策索引

## 本轮重构（2026-12-23）

- [全游戏审计](./game-audit-2026-12-23.md)：一次行动为什么越来越慢，如何复现和测量。
- [重构方案](./game-rebuild-2026-12-23.md)：世界状态如何统一、回合如何提交、哪些数据按需读取。
- [阶段进度](./game-rebuild-progress-2026-12-23.md)：查验证范围、已知限制及存档升级与回退注意事项。

## 规划与决策

按问题查设计取舍。提案不代表已采纳，阶段记录也不代表整项验收通过。
- **回合分工**：[Planner 查什么](./narrative-planner-stage.md) · [正文优先的自由叙事](./narrative-first-freeform-refactor.md) · [回合上下文设计](./context-architecture-redesign.md)
- **状态同步**：[抽取阶段设计](./extract-stage-redesign.md) · [抽取与局部修复](./extract-stage-hardening.md) · [内置资产复用](./npc-catalog-priority.md)
- **玩家纠错**：[退回与重发](./undo-and-resend-turn.md) · [手动修复变量](./manual-variable-repair.md) · [剧情服务付款循环](./custom-service-payment-fix.md)
- **系统联动**：[系统整合与去重](./system-consolidation-and-cleanup.md) · [世界推演草案](./mechanics-linkage-world-simulation.md) · [现实机制总案](./realism-mechanics-master-plan.md) · [警务与物理门禁](./phase7-law-and-physical-realism.md)
- **势力与对抗**：[加入势力](./faction-membership-light.md) · [势力沙盒](./faction-sandbox-depth.md) · [电子战攻防](./netrunning-balance-overhaul.md)
- **义体玩法**：[选能力，承担使用它的代价（提案）](./cyberware-gameplay.md) · [解剖树与挂点架构](./cyberware-bodyrig-architecture.md)
- **人物设定**：[原作 NPC 还原](./canon-npc-restoration.md) · [头像、亲密义体与身体特征](./intimate-cyberware-sensitivity-and-pose-cg.md)
- **地图与操作**：[地图交互](./map-ui-overhaul.md) · [地名跳转与玩家定位](./map-place-jump-and-player-pin.md) · [快捷破解栏](./deck-quickbar-overhaul.md)
- **模型与诊断**：[单连接分配多模型](./shared-provider-role-models.md) · [同源转发](./relay-proxy.md) · [反馈与日志导出](./feedback-diagnostics-channel.md) · [综合诊断包](./comprehensive-diagnostics-v2.md)

## 历史参考

以下用于追溯早期方案、专项改动和当时的测量结果。旧流程、数值和状态标注不作为现行说明。

### 架构与模型

- **架构演进**：[数据驱动改造](./dehardcode-data-driven.md) · [架构 v2 方案](./architecture-v2-clean-overhaul.md) · [14 域内核与叙事质量](./architecture-perfection-plan.md)
- **2026 年 11 月记录**：[11 月 29 日实施](./architecture-v2-implementation-20261129.md) · [11 月 30 日实施](./architecture-v2-implementation-20261130.md) · [性能与缓存观测](./architecture-v2-performance-20261130.md)
- **上下文与检索**：[缓存优化初案](./context-optimization.md) · [缓存进阶](./context-and-cache-optimization-v2.md) · [同类游戏借鉴](./context-architecture-lessons-from-web-games.md) · [向量检索与重排](./vector-embedding-upgrade.md)
- **早期调用链**：[判断、正文与抽取协作](./three-call-synergy.md) · [抽取与结算正确率](./accuracy-improvements.md) · [模型输出可靠性](./output-reliability.md)

### 夜之城与人物

- **城市与经济**：[活源与线索](./city-hustles-and-leads.md) · [货币价值](./eddies-value-design.md) · [商铺、诊所与欠款](./gameplay-polish-and-bindings.md) · [通缉升星节奏](./heat-escalation-pacing.md)
- **协作与后果**：[跨系统规则](./system-linkages.md) · [搭档作战与分账](./companion-combat-and-job-crew.md) · [战利品与装备交接](./loot-and-companion-gear.md)
- **搁置构想**：[玩法深度扩展](./gameplay-depth-design.md) · [独立小队系统](./edgerunner-crew-design.md)
- **角色与关系**：[世界角色库](./world-characters-update.md) · [V 作为 NPC 与可玩角色](./add-v-npc-and-playable.md) · [事实驱动关系](./remove-affinity-fact-driven.md) · [关系类型与编辑](./npc-relations-expansion.md) · [边缘行者剧本修复](./edgerunners-scenario-story-fix.md)
- **NPC 专项**：[系统审查](./npc-system-audit-fixes.md) · [中间人与人物引用](./fixer-registration-and-person-ref-normalization.md) · [装备与着装](./npc-equipment-update.md) · [预设义体配置](./npc-preset-cyberware-update.md)

### 装备、创作与工坊

- **义体规则**：[备选方案](./cyberware-redesign-options.md) · [自由装配与负荷](./cyberware-freeform-overhaul.md) · [义体 v2 蓝图](./cyberware-v2-blueprint.md)
- **义体展示**：[分类与界面精简](./cyberware-clean-redesign.md) · [义体库与图标](./cyberware-expansion.md) · [装配界面改版](./cyberware-ui-modernization.md)
- **装备与穿搭**：[服装与装备效果](./clothing-and-gear-overhaul.md) · [装备与衣橱](./equipment-depth-and-wardrobe.md) · [武器与义体差异](./equipment-differentiation-rewrite.md)
- **角色创作**：[角色库流程](./character-roster-flow.md) · [开局行装与自建武器](./creator-items-and-weapons.md) · [自建与修改 NPC](./custom-and-edit-npc.md) · [NPC 编辑器](./npc-editor-ux-redesign.md)
- **内容管理**：[自创内容编辑](./editable-custom-content.md) · [自建装备图片](./custom-gear-images.md) · [酒馆世界书](./tavern-worldbook.md)
- **创意工坊**：[社区广场](./workshop-community-hub.md) · [订阅与发布](./workshop-steam-redesign.md)

### 界面与图像

- **整体体验**：[可玩性、画面与性能](./top3-playability-visual-perf.md) · [全站界面与操作](./ui-ux-aesthetics-and-usability.md) · [主菜单主题](./menu-downloadable-theme.md)
- **游玩界面**：[在场人物卡](./present-person-card-redesign.md) · [追踪面板](./tracker-panel-redesign.md) · [电子战状态显示](./hacking-hud-cleanup.md)
- **文生图**：[提示词与单轮多图](./image-prompt-and-batch-controls.md) · [NovelAI V5 接入](./novelai-v5-support.md)
