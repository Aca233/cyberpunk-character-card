import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import { containerHolderTag, physicalTransferIssue } from "../../shared/containers";
import { cyberwareActions } from "../../systems/cyberware/actions";
import { clampCoolant } from "../../systems/cyberware/anatomy/engine";
import { ensureBodyRig, projectInstalledFromRig } from "../../systems/cyberware/anatomy/sync";
import {
  applyBoost,
  applyCyberware,
  applyDebt,
  cyberwareCatalog,
  install,
  ripperdocList,
} from "../../systems/cyberware/apply";
import {
  applyBehaviorChip,
  behaviorChipLines,
  stopBehaviorChip,
} from "../../systems/cyberware/behavior";
import { cyberwareEvents } from "../../systems/cyberware/events";
import { cyberwareRules } from "../../systems/cyberware/prompt";
import {
  applyRigConfig,
  applyRigInstall,
  applyRigPatch,
  applyRigRemove,
} from "../../systems/cyberware/rig-ops";
import { ripperdocDebtsView, ripperdocView } from "../../systems/cyberware/ripperdoc";
import { sandevistanView } from "../../systems/cyberware/sandevistan";
import {
  type BehaviorChipCommand,
  BehaviorChipCommandSchema,
  type BoostCommand,
  BoostCommandSchema,
  brokenChromeIds,
  type CyberwareCommand,
  CyberwareCommandSchema,
  type CyberwareDamage,
  CyberwareDamageSchema,
  type CyberwareState,
  CyberwareStateSchema,
  type InstallCyberware,
  InstallCyberwareSchema,
  type RipperdocDebtCommand,
  RipperdocDebtCommandSchema,
} from "../../systems/cyberware/schema";
import { cyberwareStatus } from "../../systems/cyberware/status";
import {
  ensureClinic,
  syncCompanionParts,
  takeClinicPart,
  visitClinics,
  withClinicDefinitions,
} from "../../systems/cyberware/stock";
import { bodyRigView, cyberwarePartsView, cyberwareView } from "../../systems/cyberware/view";
import { advanceSupplies, applyWorkshop, tickWorkshop } from "../../systems/cyberware/workshop";
import {
  ClinicCommandSchema,
  type CyberwareConsumeStockCommand,
  CyberwareConsumeStockSchema,
  type CyberwarePlaceCommand,
  CyberwarePlaceSchema,
  type CyberwareRelocateVehicleCommand,
  CyberwareRelocateVehicleSchema,
  PartCommandSchema,
  type RigConfigCommand,
  RigConfigCommandSchema,
  type RigInstallCommand,
  RigInstallCommandSchema,
  type RigPatchCommand,
  RigPatchCommandSchema,
  type RigRemoveCommand,
  RigRemoveCommandSchema,
  ServiceCommandSchema,
  SupplyCommandSchema,
  type WorkshopCommand,
} from "../../systems/cyberware/workshop-schema";
import type { InventoryState } from "../../systems/inventory";
import { deathKnown, type NpcState } from "../../systems/npc";

/** 义体：共同交易入口核对诊所和授权，原子更新义体、款项与债务。 */
export const cyberwareOperations = defineOperationModule<
  CyberwareState,
  CyberwareCommand | WorkshopCommand | BehaviorChipCommand,
  | InstallCyberware
  | CyberwareDamage
  | RipperdocDebtCommand
  | BoostCommand
  | CyberwarePlaceCommand
  | CyberwareRelocateVehicleCommand
  | CyberwareConsumeStockCommand
  | RigConfigCommand
  | RigInstallCommand
  | RigRemoveCommand
  | RigPatchCommand
>({
  id: "cyberware",
  queries: [
    "economy",
    "combat",
    "humanity",
    "character",
    "world",
    "inventory",
    "health",
    "npc",
    "factions",
    "commerce",
    "logistics",
    "city",
  ],
  data: withClinicDefinitions,
  commands: {
    cyberware: CyberwareCommandSchema,
    "cyberware.clinic": ClinicCommandSchema,
    "cyberware.part": PartCommandSchema,
    "cyberware.service": ServiceCommandSchema,
    "cyberware.supply": SupplyCommandSchema,
    "cyberware.behavior": BehaviorChipCommandSchema,
  },
  internal: {
    "cyberware.install": InstallCyberwareSchema,
    "cyberware.damage": CyberwareDamageSchema,
    "cyberware.debt": RipperdocDebtCommandSchema,
    "cyberware.boost": BoostCommandSchema,
    "cyberware.place": CyberwarePlaceSchema,
    "cyberware.relocateVehicle": CyberwareRelocateVehicleSchema,
    "cyberware.consumeStock": CyberwareConsumeStockSchema,
    "cyberware.rigConfig": RigConfigCommandSchema,
    "cyberware.rigInstall": RigInstallCommandSchema,
    "cyberware.rigRemove": RigRemoveCommandSchema,
    "cyberware.patch": RigPatchCommandSchema,
  },
  apply(draft, command, _ctx) {
    if (command.type === "cyberware.consumeStock") {
      const doc = ripperdocList(_ctx.data, draft).find((d) => d.id === command.doc);
      if (!doc) return { ok: false, reason: `没有登记义体医生 ${command.doc}` };
      const part = takeClinicPart(draft, doc, command.id, _ctx);
      if (!part) return { ok: false, reason: `${doc.name}的这件义体已无现货` };
      const npc = _ctx.read<NpcState>("npc").npcs[command.npc];
      const target = Object.values(npc?.rig?.items ?? {}).find(
        (item) => item.modelId === command.id && item.nodeId === command.nodeId,
      );
      if (
        !target ||
        !npc ||
        Object.values(draft.parts).some(
          (p) => p.holder === npc.id && p.companionNode === target.nodeId && p.model === command.id,
        )
      )
        return { ok: false, reason: "同伴义体目标挂点缺失或已绑定实物" };
      part.holder = npc.id;
      part.instanceId = target.instanceId;
      part.companionNode = target.nodeId;
      return { ok: true };
    }
    if (command.type === "cyberware.relocateVehicle") {
      const tag = containerHolderTag("vehicle", command.vehicle);
      for (const part of Object.values(draft.parts)) {
        if (part.holder === tag) part.location = command.location;
      }
      return { ok: true };
    }
    if (command.type === "cyberware.place") {
      const part = draft.parts[command.part];
      if (!part || part.condition === "scrapped")
        return { ok: false, reason: "义体实物不存在或已报废" };
      const issue = physicalTransferIssue({
        quantity: 1,
        available: 1,
        unique: true,
        actualHolder: part.holder,
        expectedHolder: command.action === "leave" ? "player" : command.holder,
      });
      if (issue)
        return {
          ok: false,
          reason:
            command.action === "leave" ? "玩家没有在现场携带这件义体" : "这件义体不在指定位置",
        };
      if (command.action === "leave") {
        part.holder = command.holder;
        part.location = command.location;
      } else {
        part.holder = "player";
        part.location = null;
      }
      return { ok: true };
    }
    if (command.type === "cyberware.damage") {
      const catalog = cyberwareCatalog(_ctx.data);
      const rig = ensureBodyRig(draft, catalog);
      const item = rig.items[command.instanceId];
      if (!item || item.modelId !== command.id)
        return { ok: false, reason: `没有装着指定的${command.name ?? command.id}实例` };
      if (item.integrity === "destroyed")
        return { ok: false, reason: "报废义体不能再变更损坏状态" };
      item.integrity = command.broken ? "disabled" : "intact";
      delete item.juryRigged;
      clampCoolant(rig);
      draft.rig = rig;
      draft.installed = projectInstalledFromRig(rig, catalog);
      return { ok: true, signals: ["cyberware.changed"] };
    }
    if (command.type === "cyberware.rigConfig") return applyRigConfig(draft, command, _ctx);
    if (command.type === "cyberware.rigInstall") return applyRigInstall(draft, command, _ctx);
    if (command.type === "cyberware.rigRemove") return applyRigRemove(draft, command, _ctx);
    if (command.type === "cyberware.patch") return applyRigPatch(draft, command, _ctx);
    const ctx = _ctx;
    const catalog = cyberwareCatalog(ctx.data);
    if (command.type === "cyberware.behavior") {
      const states = draft.behaviorChips ?? {};
      const result = applyBehaviorChip(
        states,
        draft.installed.map((entry) => entry.id),
        command,
        catalog,
        ctx.now,
        brokenChromeIds(draft),
      );
      if (result.ok) draft.behaviorChips = states;
      return result;
    }
    if (command.type === "cyberware.debt") return applyDebt(draft, command, ctx);
    if (command.type === "cyberware.boost") {
      return applyBoost(draft, command.id, catalog, ctx.now, brokenChromeIds(draft));
    }
    return command.type === "cyberware.install"
      ? install(
          draft,
          command.id,
          catalog,
          ctx.now,
          undefined,
          command.armSide,
          command.nodeId,
          command.mountId,
        )
      : command.type === "cyberware"
        ? applyCyberware(draft, command, ctx)
        : applyWorkshop(draft, command, ctx);
  },
  rules: [cyberwareRules],
  actions: cyberwareActions,
  view: { key: "cyberware", project: cyberwareView },
  views: [
    { key: "bodyRig", project: bodyRigView },
    { key: "cyberwareParts", project: cyberwarePartsView },
    { key: "ripperdoc", project: ripperdocView },
    { key: "ripperdocDebts", project: ripperdocDebtsView },
    { key: "sandevistan", project: sandevistanView },
  ],
  status: cyberwareStatus,
  sections: [
    {
      order: 79,
      title: "义体实物与服务",
      render: ({ world, data, input }) => {
        const state = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
        const catalog = cyberwareCatalog(data ?? {});
        const parts = Object.values(state.parts).filter((p) => p.holder === "player");
        const services = Object.values(state.services).filter(
          (s) => !["completed", "cancelled"].includes(s.status),
        );
        const lines = [
          ...behaviorChipLines(
            state.installed.map((entry) => entry.id),
            state.behaviorChips,
            catalog,
            input.text,
          ),
          ...parts.map(
            (p) =>
              `未安装义体 ${p.id}：${catalog.get(p.model)?.name ?? p.model}（型号 ${p.model}），货况 ${p.condition}，来源 ${p.source}；不是已安装能力`,
          ),
          ...services.map(
            (s) =>
              `服务订单 ${s.id}：${s.status}，${s.providerName}，${s.terms.action} ${s.terms.id}；起止 ${s.startedAt ?? s.scheduledAt}—${s.endsAt}；已付 ${s.status === "booked" ? 0 : s.cash}；实物 ${s.part ?? "原已安装部件"}；旧件 ${s.oldPart ?? "无"}`,
          ),
        ];
        return lines.length ? lines.join("\n") : undefined;
      },
    },
  ],
  events: cyberwareEvents,
  on: {
    "world.arrived": visitClinics,
    "npc.chromeChanged": (draft, ctx) => {
      const owners = new Set(
        Object.values(draft.parts)
          .filter((p) => p.companionNode)
          .map((p) => p.holder),
      );
      const people = ctx.read<NpcState>("npc").npcs;
      const catalog = cyberwareCatalog(ctx.data);
      for (const id of owners) {
        const person = people[id];
        if (person) syncCompanionParts(draft, person, catalog);
      }
    },
    "npc.died": (draft, ctx) => {
      const people = ctx.read<NpcState>("npc").npcs;
      for (const doc of ripperdocList(ctx.data, draft)) {
        const clinic = draft.clinics[doc.id];
        const staffIds = [
          ...(doc.keeperNpc ? [doc.keeperNpc] : []),
          ...doc.serviceNpcs,
          ...(clinic?.staff ?? []),
        ];
        if (staffIds.length === 0) continue;
        const anyRecorded = staffIds.some((id) => people[id] !== undefined);
        const anyAlive = staffIds.some((id) => people[id]?.alive !== false);
        if (anyRecorded && !anyAlive) {
          const entry = ensureClinic(draft, doc, ctx.now);
          if (entry.open) {
            entry.open = false;
            const anyDeathKnown = staffIds.some((id) => {
              const card = people[id];
              return card !== undefined && deathKnown(card);
            });
            entry.reason = anyDeathKnown
              ? "坐诊义体医生已身亡，诊所暂停营业"
              : "坐诊义体医生暂未出诊，诊所暂停营业";
          }
          for (const service of Object.values(draft.services)) {
            if (
              service.terms.doc === doc.id &&
              (service.status === "booked" || service.status === "active")
            ) {
              service.status = "cancelled";
              const tag = `service:${service.id}`;
              for (const part of Object.values(draft.parts)) {
                if (part.holder === tag) {
                  part.holder = "player";
                  part.location = null;
                }
              }
            }
          }
        }
      }
    },
    "logistics.changed": (draft, ctx) => advanceSupplies(draft, ctx.now, ctx),
    "inventory.changed": (draft, ctx) => {
      const chips = draft.behaviorChips;
      if (!chips) return;
      const inv = ctx.read<InventoryState>("inventory");
      for (const state of Object.values(chips)) {
        if (state.mode !== "protocol" || !state.carrier) continue;
        const obj = inv.objects[state.carrier];
        const held = (inv.backpack[state.carrier] ?? 0) > 0 && (!obj || obj.holder === "player");
        if (!held) {
          state.mode = "off";
          state.protocol = null;
          state.carrier = null;
          state.since = ctx.now;
          if (state.lastControl && state.lastControl.to === null) state.lastControl.to = ctx.now;
        }
      }
    },
    "cyberware.changed": (draft, ctx) => {
      const chips = draft.behaviorChips;
      if (!chips) return;
      const installedIds = new Set(draft.installed.map((entry) => entry.id));
      const brokenIds = new Set(brokenChromeIds(draft));
      const catalog = cyberwareCatalog(ctx.data);
      for (const [deviceId, state] of Object.entries(chips)) {
        if (state.mode === "off") continue;
        if (!installedIds.has(deviceId) || brokenIds.has(deviceId)) {
          stopBehaviorChip(state, catalog.get(deviceId), ctx.now);
        }
      }
    },
  },
  tick(draft, span, ctx) {
    tickWorkshop(draft, span.to, ctx);
  },
});
