import { defineOperationModule } from "../../kernel/system";

import { rulingFact } from "../../shared/physical";

import {
  applyCondition,
  applyDamage,
  applyHeal,
  applyHit,
  applyLimb,
  applyRecovery,
  die,
  recoverInjuries,
  revive,
  treatInjury,
} from "../../systems/health/apply";

import { healthEvents } from "../../systems/health/events";

import { healthRules } from "../../systems/health/prompt";

import {
  type DamageCommand,
  DamageCommandSchema,
  type HealCommand,
  HealCommandSchema,
  type HealthConditionCommand,
  HealthConditionCommandSchema,
  type HealthInternal,
  HealthInternalSchemas,
  type HealthState,
} from "../../systems/health/schema";

import { healthStatus } from "../../systems/health/status";

import { healthView } from "../../systems/health/view";

export const healthOperations = defineOperationModule<
  HealthState,
  DamageCommand | HealCommand | HealthConditionCommand,
  HealthInternal
>({
  id: "health",
  queries: ["inventory", "world", "cyberware"],
  commands: {
    damage: DamageCommandSchema,
    heal: HealCommandSchema,
    healthCondition: HealthConditionCommandSchema,
  },
  internal: HealthInternalSchemas,
  apply(draft, command, ctx) {
    switch (command.type) {
      case "damage":
        return applyDamage(draft, command, ctx);
      case "heal":
        return applyHeal(draft, command, ctx);
      case "healthCondition":
        return applyCondition(draft, command, ctx);
      case "health.revive":
        return revive(draft, ctx.now, rulingFact(ctx.facts)?.id);
      case "health.die":
        return die(draft, command.reason);
      case "health.limb":
        return applyLimb(draft, command);
      case "health.recovery":
        return applyRecovery(draft, command);
      case "health.treat":
        return treatInjury(draft, command.id, ctx.now, rulingFact(ctx.facts)?.id);
      case "health.hit":
        return applyHit(draft, command, ctx);
    }
  },
  on: {
    "trade.medical": (draft, ctx) => {
      applyHeal(draft, { type: "heal", source: "ripperdoc" }, ctx, { paidMedical: true });
    },
  },
  tick: (draft, span) => recoverInjuries(draft, span),
  rules: [healthRules],
  view: { key: "health", project: healthView },
  status: healthStatus,
  events: healthEvents,
});
