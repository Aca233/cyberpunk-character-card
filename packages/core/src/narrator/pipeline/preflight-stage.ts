import { districtLawFor } from "../../district-laws";
import { stateOf } from "../../domains";
import type { Rng } from "../../kernel/ports";
import type { Command } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { evaluateHackTopology } from "../../netrunning";
import { CyberwareStateSchema, cyberwareCatalog, sandevistanOf } from "../../systems/cyberware";
import { HackingStateSchema, quickhackCatalog } from "../../systems/hacking";
import { HealthStateSchema } from "../../systems/health";
import {
  availableQuickSupply,
  InventoryStateSchema,
  itemCatalog,
  loadoutSummary,
  withWorldObjects,
} from "../../systems/inventory";
import { MemoryStateSchema } from "../../systems/memory";
import { NpcStateSchema } from "../../systems/npc";
import { registry } from "../../systems/registry";
import { SafehouseStateSchema } from "../../systems/safehouse";
import {
  type PlannedTrip,
  planTrip,
  type TravelRequest,
  tripFact,
  tripWorldOf,
} from "../../systems/travel";
import { locationCatalog, WorldClockStateSchema, withSavedPlaces } from "../../systems/world";
import { evaluateDistrictSecurityCheck } from "../../worldClock";
import type { ActionIntent, ActionPreflight } from "../action-preflight";
import { evidenceMatches } from "../evidence";

function trialCommand(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  command: Command,
) {
  const trial = registry.applyCommands(world, [command], { rng: { roll: () => 1 }, data });
  const failed = trial.results.find((row) => !row.result.ok)?.result;
  return failed && !failed.ok
    ? { ok: false as const, reason: failed.reason }
    : {
        ok: true as const,
        world: trial.world,
        reason: trial.results.flatMap((row) => (row.result.ok ? row.result.notes : [])).join("；"),
      };
}

/** 预演世界仅在本函数内部串联；返回值不包含补丁，不能当成真实结算。 */
export function preflightActions(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  input: string,
  intents: readonly ActionIntent[],
): ActionPreflight[] {
  let preview = world;
  const results: ActionPreflight[] = [];
  const seen = new Set<string>();
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const places = locationCatalog(withSavedPlaces(data, world));
  const place = clock.location ? places.get(clock.location) : undefined;
  const scene = MemoryStateSchema.safeParse(stateOf(world, "memory")).data?.active?.text ?? "";
  const sceneEvidence = [place?.note ?? "", scene];
  for (const intent of intents) {
    const reject = (reason: string): void => {
      results.push({ intent, status: "blocked", reason });
    };
    if (!evidenceMatches(input, intent.evidence)) {
      reject("动作依据不是玩家本轮输入的逐字引文，未授权此动作");
      continue;
    }
    const key = JSON.stringify(intent);
    if (seen.has(key)) {
      reject("同一输入动作被重复提出，不能重复使用资源或重复结算");
      continue;
    }
    seen.add(key);
    let command: Command | undefined;
    let conditional: string | undefined;
    if (intent.kind === "use") {
      const inv = InventoryStateSchema.parse(stateOf(world, "inventory"));
      const catalog = itemCatalog(withWorldObjects(data, inv.objects));
      const item =
        catalog.get(intent.item) ??
        [...catalog.values()].find((entry) => entry.name === intent.item);
      const quick =
        item?.kind === "healing" || item?.kind === "grenade"
          ? availableQuickSupply(inv, item.kind)
          : undefined;
      const quickBase = quick ? (inv.objects[quick.id]?.baseId ?? quick.id) : undefined;
      if (
        item?.kind === "healing" &&
        intent.item !== "maxdoc" &&
        quickBase !== (inv.objects[item.id]?.baseId ?? item.id)
      ) {
        reject("快捷栏里没有玩家点名的这件医疗补给，不能擅自替换成另一件物品");
        continue;
      }
      const itemId =
        item?.kind === "grenade" && quickBase === item.id
          ? (quick?.id ?? item.id)
          : (item?.id ?? intent.item);
      command =
        intent.item === "maxdoc" || item?.kind === "healing"
          ? { type: "heal", source: "maxdoc" }
          : intent.item === "suppressant" || intent.item === "psycho-suppressant"
            ? { type: "suppressant", reason: intent.evidence }
            : { type: "item", action: "use", id: itemId, reason: intent.evidence };
    } else if (intent.kind === "boost") {
      const boost = sandevistanOf(preview, data);
      if (!boost) {
        reject("没有已安装且完好的加速义体，不能获得加速效果");
        continue;
      }
      command = { type: "cyberware.boost", id: boost.id };
    } else if (intent.kind === "enter") {
      const destination =
        places.get(intent.location) ??
        [...places.values()].find((entry) => entry.name === intent.location);
      if (!destination) {
        results.push({
          intent,
          status: "conditional",
          reason: "目标地点尚未登记，门禁与安检条件未知；不能先写成已经通过",
        });
        continue;
      }
      const inv = InventoryStateSchema.parse(stateOf(preview, "inventory"));
      const cyber = CyberwareStateSchema.parse(stateOf(preview, "cyberware"));
      const health = HealthStateSchema.parse(stateOf(preview, "health"));
      const loadout = loadoutSummary(inv, itemCatalog(withWorldObjects(data, inv.objects)), {
        installed: cyber.installed,
        brokenChrome: health.brokenChrome,
        catalog: cyberwareCatalog(data),
      });
      const venueKnown =
        intent.venueEvidence !== undefined &&
        [destination.note ?? "", ...(destination.id === clock.location ? [scene] : [])].some(
          (text) => text.includes(intent.venueEvidence ?? ""),
        ) &&
        /高端|高档|毫米波|武器安检/.test(intent.venueEvidence);
      const homes = SafehouseStateSchema.parse(stateOf(world, "safehouse")).homes;
      const checked = evaluateDistrictSecurityCheck({
        districtId: destination.district,
        districtLaw: districtLawFor(data, destination.district),
        weaponConcealment: loadout.concealment,
        enteringHighEndVenue: venueKnown,
        inSafehouse: homes.some((home) => home.location === destination.id),
      });
      results.push({
        intent: { ...intent, location: destination.id },
        status: checked.passed ? "conditional" : "blocked",
        reason: checked.passed
          ? "已知携行安检条件未构成硬阻断；门锁、通行授权与现场检查仍须按已确认事实解决，不代表已经入内"
          : checked.reason,
      });
      continue;
    } else {
      const hacking = HackingStateSchema.parse(stateOf(preview, "hacking"));
      const target = intent.kind === "hack" ? intent.target : intent.network;
      const quote = intent.topologyEvidence;
      const grounded =
        quote?.includes(target) && sceneEvidence.some((text) => text.includes(quote));
      const knownAirGap = sceneEvidence
        .flatMap((text) => text.split(/[。！？\n]/))
        .some(
          (text) =>
            text.includes(target) &&
            /气隙|物理离线|离线屏蔽|air.?gap/i.test(text) &&
            !/可能|也许|疑似|是否|并非|没有|未设|不处于/.test(text),
        );
      const networks = hacking.breachedNetworks
        .filter((network) => network.location === null || network.location === clock.location)
        .map((network) => network.name);
      if (
        intent.vector === "localSubnet" &&
        (!intent.subnet || !networks.includes(intent.subnet))
      ) {
        reject("尚未持有该地点目标子网的接入权限，不能把拟议的内网路径当成已接通");
        continue;
      }
      const npc =
        intent.kind === "hack" && intent.npc
          ? NpcStateSchema.parse(stateOf(preview, "npc")).npcs[intent.npc]
          : undefined;
      const effectiveVector = intent.vector === "unknown" ? "wireless" : intent.vector;
      const isAirGapped =
        knownAirGap ||
        (grounded &&
          intent.airGapped === true &&
          /气隙|物理离线|离线屏蔽|air.?gap/i.test(quote ?? ""));
      const topology = evaluateHackTopology({
        vector: effectiveVector,
        ...(isAirGapped ? { targetAirGapped: true } : {}),
        ...(grounded && intent.subnet && quote?.includes(intent.subnet)
          ? { requiredSubnet: intent.subnet }
          : {}),
        breachedSubnets: networks,
        ...(npc?.body && npc.body.cyberware.length === 0 ? { targetUnchromed: true } : {}),
      });
      if (!topology.allowed) {
        reject(topology.reason);
        continue;
      }
      conditional =
        "尚需确认现场信号/物理接线及权限、目标防线；只确认现有资源可提出该动作，不保证破解成功";
      const programs = quickhackCatalog(data);
      const program =
        intent.kind === "hack"
          ? (programs.get(intent.program) ??
            [...programs.values()].find((entry) => entry.name === intent.program))
          : undefined;
      command =
        intent.kind === "hack"
          ? {
              type: "hack",
              program: program?.id ?? intent.program,
              target: intent.target,
              ...(intent.npc ? { npc: intent.npc } : {}),
              ...(intent.breakIce === true ? { iceBreached: true } : {}),
            }
          : {
              type: "breach",
              network: intent.network,
              gains: intent.gains,
              ...(intent.via ? { via: intent.via } : {}),
            };
    }
    let reason = "";
    let failed = false;
    // 前序只是可选动作预演；不能把其潜在消耗当成已经发生而否决后续替代动作。
    let local = intent.kind === "use" ? world : preview;
    let completed = 0;
    for (let count = 0; count < (intent.kind === "use" ? intent.count : 1); count += 1) {
      const trial = trialCommand(local, data, command);
      if (!trial.ok) {
        if (completed === 0) {
          reject(trial.reason);
          failed = true;
        } else {
          conditional = `请求 ${intent.kind === "use" ? intent.count : 1} 次，当前最多可结算 ${completed} 次；后续不能成立：${trial.reason}。正文按实际执行次数记账，不保证全部完成`;
        }
        break;
      }
      local = trial.world;
      completed += 1;
      reason = trial.reason;
    }
    if (!failed) {
      if (intent.kind !== "use") preview = local;
      if (
        intent.kind === "use" &&
        results.some(
          (row) =>
            row.intent.kind === "use" &&
            row.command?.type === command.type &&
            row.command?.id === command.id &&
            row.status !== "blocked",
        )
      )
        conditional = [
          conditional,
          "与前序可选动作共用有限资源；前序可能没有执行，不能预先扣除。按正文实际先后与回执统一结算，不能保证这些动作全部完成",
        ]
          .filter(Boolean)
          .join("；");
      results.push({
        intent:
          intent.kind === "use"
            ? {
                ...intent,
                item:
                  command.type === "heal"
                    ? "maxdoc"
                    : command.type === "suppressant"
                      ? "suppressant"
                      : String(command.id),
              }
            : intent.kind === "hack"
              ? { ...intent, program: String(command.program) }
              : intent,
        status: conditional ? "conditional" : "ready",
        reason:
          conditional ??
          (intent.kind === "use"
            ? `${reason}；仅此动作的资源试算，其他可选动作尚未执行，共用资源按正文实际先后与回执统一结算`
            : reason),
        command,
        ...(intent.kind === "use" ? { availableCount: completed } : {}),
      });
    }
  }
  return results;
}

/** 提取阶段逐项核对授权对象、次数与失败结果；返回理由时整条所属事件不得结算。 */
export function matchPreflightCommand(
  command: Command,
  rows: readonly ActionPreflight[],
  used: Map<number, number>,
): string | undefined {
  const relevant =
    (command.type === "item" && command.action === "use") ||
    (command.type === "heal" && command.source === "maxdoc") ||
    command.type === "suppressant" ||
    command.type === "hack" ||
    command.type === "breach";
  if (!relevant) {
    const destination =
      command.type === "world"
        ? command.location
        : command.type === "travel"
          ? command.to
          : undefined;
    if (typeof destination === "string") {
      const blocked = rows.find(
        (row) =>
          row.intent.kind === "enter" &&
          row.intent.location === destination &&
          row.status === "blocked",
      );
      if (blocked) return `进入预检未通过：${blocked.reason}`;
    }
    return undefined;
  }
  const same = (expected: Readonly<Record<string, unknown>>): boolean => {
    if (expected.type !== command.type) return false;
    const keys =
      command.type === "item"
        ? ["id", "action"]
        : command.type === "heal"
          ? ["source"]
          : command.type === "hack"
            ? ["program", "target", "npc", "iceBreached"]
            : command.type === "breach"
              ? ["network", "via", "gains"]
              : [];
    return keys.every((key) =>
      key === "iceBreached"
        ? (expected[key] === true) === (command[key] === true)
        : key === "gains"
          ? JSON.stringify([...(expected[key] as string[])].sort()) ===
            JSON.stringify([...(command[key] as string[])].sort())
          : JSON.stringify(expected[key]) === JSON.stringify(command[key]),
    );
  };
  const index = rows.findIndex(
    (row, i) =>
      row.status !== "blocked" &&
      row.command &&
      same(row.command) &&
      (used.get(i) ?? 0) < (row.intent.kind === "use" ? row.intent.count : 1),
  );
  if (index < 0)
    return "该使用/破解未通过本轮原文授权与前置预演，或对象、数量、破冰/接入条件与预检不匹配，不能追加动作或绕过失败结果";
  used.set(index, (used.get(index) ?? 0) + 1);
  return undefined;
}

export type TravelPreflight =
  | { readonly ok: true; readonly trip: PlannedTrip; readonly world: WorldState }
  | { readonly ok: false; readonly reason: string };

/** 正文前只读试算完整出行事务；路线可走不代表其抵达、路费与车辆迁移都能结算。 */
export function preflightTravel(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  request: TravelRequest,
  encounter: { readonly rng: Rng; readonly factor: number },
): TravelPreflight {
  const savedData = withSavedPlaces(data, world);
  const planned = planTrip(tripWorldOf(world), savedData, request, encounter);
  if (!planned.ok) return planned;
  const { trip } = planned;
  const trial = registry.applyCommands(
    world,
    [{ type: "travel", to: trip.to.id, mode: trip.route.mode }],
    { rng: { roll: () => 1 }, data: savedData, facts: { travel: tripFact(trip) } },
  );
  const failure = trial.results.find((result) => !result.result.ok)?.result;
  if (failure && !failure.ok) return { ok: false, reason: failure.reason };
  return { ok: true, trip, world: trial.world };
}
