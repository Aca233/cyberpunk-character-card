import { defineOperationModule } from "../../kernel/system";
import type { EconomyState } from "../../systems/economy";
import { npcActions } from "../../systems/npc/actions";
import {
  applyNpc,
  applyNpcPast,
  applyOffscreenDeath,
  applyOffscreenDoing,
  editNpcMemory,
  moveFollowingNpcs,
  seedNpc,
} from "../../systems/npc/apply";
import { applyNpcBody, applyNpcCondition } from "../../systems/npc/body";
import { perceivedView } from "../../systems/npc/perceived";
import { adultServicesRules, npcRules } from "../../systems/npc/prompt";
import {
  DoingSchema,
  LearnSchema,
  LedgerSchema,
  LedgerSettleSchema,
  MeetSchema,
  MemorySchema,
  NewNpcSchema,
  NpcBehaviorSchema,
  NpcChromeSchema,
  type NpcCommand,
  NpcCompanionSchema,
  NpcConditionSchema,
  NpcCrewBalanceSchema,
  NpcDeathSchema,
  NpcFieldAidSchema,
  NpcGearSchema,
  NpcHealSchema,
  NpcHumanitySchema,
  NpcHurtSchema,
  type NpcInternal,
  NpcMemoryEditSchema,
  NpcOffscreenDeathSchema,
  NpcOffscreenDoingSchema,
  NpcOutfitSchema,
  NpcPastSchema,
  NpcScanSchema,
  type NpcState,
  NpcUpdateSchema,
  normalizeNpcProposal,
  normalizeNpcTextProposal,
  RelationSchema,
  SeedNpcBatchSchema,
  SeedNpcSchema,
  TieSchema,
} from "../../systems/npc/schema";
import { npcSections } from "../../systems/npc/sections";
import { npcStatus } from "../../systems/npc/status";
import { npcsView } from "../../systems/npc/view";
import type { WorldClockState } from "../../systems/world";

/** 有卡的人：名片、诉求底线秘密、关系笔记、人情和仇、共同记忆、同行状态、生死和位置、装备义体人性；路人不建卡 */
export const npcOperations = defineOperationModule<NpcState, NpcCommand, NpcInternal>({
  id: "npc",
  queries: ["world", "economy", "jobs"],
  commands: {
    npc: NewNpcSchema,
    npcUpdate: NpcUpdateSchema,
    meet: MeetSchema,
    memory: MemorySchema,
    npcDeath: NpcDeathSchema,
    doing: DoingSchema,
    relation: RelationSchema,
    npcOutfit: NpcOutfitSchema,
    tie: TieSchema,
    ledger: LedgerSchema,
    ledgerSettle: LedgerSettleSchema,
    learn: LearnSchema,
    npcHurt: NpcHurtSchema,
    npcHeal: NpcHealSchema,
    npcGear: NpcGearSchema,
    npcChrome: NpcChromeSchema,
    npcHumanity: NpcHumanitySchema,
    npcScan: NpcScanSchema,
    npcBehavior: NpcBehaviorSchema,
    npcCompanion: NpcCompanionSchema,
  },
  proposals: {
    npc: { schema: NewNpcSchema, normalize: normalizeNpcProposal },
    npcUpdate: { schema: NpcUpdateSchema, normalize: normalizeNpcProposal },
    tie: { schema: TieSchema, normalize: normalizeNpcTextProposal },
    relation: { schema: RelationSchema, normalize: normalizeNpcTextProposal },
    doing: { schema: DoingSchema, normalize: normalizeNpcTextProposal },
    memory: { schema: MemorySchema, normalize: normalizeNpcTextProposal },
    learn: { schema: LearnSchema, normalize: normalizeNpcTextProposal },
    ledger: { schema: LedgerSchema, normalize: normalizeNpcTextProposal },
    ledgerSettle: { schema: LedgerSettleSchema, normalize: normalizeNpcTextProposal },
    npcOutfit: { schema: NpcOutfitSchema, normalize: normalizeNpcTextProposal },
    npcDeath: { schema: NpcDeathSchema, normalize: normalizeNpcTextProposal },
    npcHurt: { schema: NpcHurtSchema, normalize: normalizeNpcTextProposal },
    npcHeal: { schema: NpcHealSchema, normalize: normalizeNpcTextProposal },
    npcHumanity: { schema: NpcHumanitySchema, normalize: normalizeNpcTextProposal },
    npcCompanion: { schema: NpcCompanionSchema, normalize: normalizeNpcTextProposal },
  },
  internal: {
    "npc.condition": NpcConditionSchema,
    "npc.crewBalance": NpcCrewBalanceSchema,
    "npc.fieldAid": NpcFieldAidSchema,
    "npc.seed": SeedNpcSchema,
    "npc.seedBatch": SeedNpcBatchSchema,
    "npc.memoryEdit": NpcMemoryEditSchema,
    "npc.past": NpcPastSchema,
    "npc.offscreenDeath": NpcOffscreenDeathSchema,
    "npc.offscreenDoing": NpcOffscreenDoingSchema,
  },
  apply(draft, command, ctx) {
    if (command.type === "npc.condition" || command.type === "npc.fieldAid") {
      const person = draft.npcs[command.id];
      if (!person) return { ok: false, reason: `没有人物 ${command.id}` };
      return command.type === "npc.condition"
        ? applyNpcCondition(person, command, ctx.now, ctx.data)
        : applyNpcBody(person, command, ctx.now, ctx.data);
    }
    if (command.type === "npc.seed") return seedNpc(draft, command, ctx.data, ctx.now);
    if (command.type === "npc.seedBatch") {
      const currentLocation = ctx.read<WorldClockState>("world").location ?? null;
      for (const person of command.people) {
        const res = seedNpc(draft, { type: "npc.seed", ...person }, ctx.data, ctx.now);
        if (!res.ok) return res;
      }
      for (const tie of command.ties) {
        const res = applyNpc(
          draft,
          { type: "tie", ...tie },
          ctx.now,
          ctx.facts,
          ctx.data,
          currentLocation,
        );
        if (!res.ok) return res;
      }
      return { ok: true };
    }
    if (command.type === "npc.memoryEdit") return editNpcMemory(draft, command);
    if (command.type === "npc.past") return applyNpcPast(draft, command, ctx.now);
    if (command.type === "npc.offscreenDeath") {
      return applyOffscreenDeath(draft, command, ctx.now, ctx.facts);
    }
    if (command.type === "npc.offscreenDoing") {
      return applyOffscreenDoing(draft, command, ctx.now);
    }
    const currentLocation = ctx.read<WorldClockState>("world").location ?? null;
    const eddies = ctx.read<EconomyState>("economy").eddies;
    return applyNpc(draft, command, ctx.now, ctx.facts, ctx.data, currentLocation, eddies);
  },
  on: {
    "world.arrived": (draft, ctx) => {
      if (ctx.facts.narrativeTravelSynced === true) return;
      const loc = ctx.read<WorldClockState>("world").location ?? null;
      const from =
        typeof ctx.facts.actionStartLocation === "string" ? ctx.facts.actionStartLocation : null;
      moveFollowingNpcs(draft, loc, ctx.now, from);
    },
    "trauma.rescued": (draft) => {
      // 创伤小组浮空车只撤离保单持有人，同行同伴不会自动跟着上车瞬移
      for (const person of Object.values(draft.npcs)) {
        if (person.following) person.following = false;
      }
    },
  },
  rules: [npcRules, adultServicesRules],
  // 名字格和档案里的「扫描」按钮（计划第十二节第 14 条）
  actions: npcActions,
  sections: npcSections,
  view: { key: "npcs", project: npcsView },
  views: [{ key: "perceived", project: perceivedView }],
  status: npcStatus,
});
