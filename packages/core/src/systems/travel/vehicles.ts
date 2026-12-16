import type { Draft } from "immer";
import type { ApplyOutcome, Command, SystemContext } from "../../kernel/system";
import { rulingFact } from "../../shared/physical";
import { CombatStateSchema } from "../combat";
import { CyberwareStateSchema, cyberwareCatalog } from "../cyberware";
import { EconomyStateSchema } from "../economy";
import { InventoryStateSchema, itemCatalog } from "../inventory";
import { LogisticsStateSchema } from "../logistics";
import {
  formatDuration,
  locationCatalog,
  locationForTravel,
  placeKey,
  serviceAnchors,
  WorldClockStateSchema,
} from "../world";
import { logisticsBlockForLocations, TRAVEL_SPEEDS, tripDistance } from "./apply";
import {
  type OwnedVehicle,
  REPAIR_SHARE,
  type TravelState,
  VEHICLE_CONDITION_LABELS,
  VehicleCatalogSchema,
  type VehicleCommand,
  type VehicleDef,
  type VehicleGrant,
  type VehicleSummon,
} from "./schema";

const catalogs = new WeakMap<object, ReadonlyMap<string, VehicleDef>>();

/** 读取并校验车型表；没有车型表时是空表 */
export function vehicleCatalog(
  data: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, VehicleDef> {
  const raw = data.vehicles;
  if (typeof raw !== "object" || raw === null) return new Map();
  const cached = catalogs.get(raw);
  if (cached) return cached;
  const catalog = new Map(VehicleCatalogSchema.parse(raw).map((v) => [v.id, v] as const));
  catalogs.set(raw, catalog);
  return catalog;
}

/** 速度档折算开车的耗时：1 档最慢，5 档最快（本作改编） */
export const SPEED_FACTORS: Readonly<Record<number, number>> = {
  1: 1.3,
  2: 1.15,
  3: 1,
  4: 0.85,
  5: 0.7,
};
/** 受损的车开得慢一些 */
export const DAMAGED_FACTOR = 1.25;

/** 当前地点能开的车；弃车和报废车辆不算。 */
export function drivableVehiclesAt<T extends OwnedVehicle>(
  vehicles: readonly T[],
  location: string | null,
): T[] {
  if (location === null) return [];
  return vehicles.filter(
    (v) => !v.abandoned && v.location === location && v.condition !== "wrecked",
  );
}

/** 本次实际驾驶的车：明确点名，或现场同类可用车辆只有一辆时自动确定。 */
export function resolveVehicleAt<T extends OwnedVehicle>(
  vehicles: readonly T[],
  location: string | null,
  vehicle?: string,
  stolen?: boolean,
): { readonly ok: true; readonly vehicle: T } | { readonly ok: false; readonly reason: string } {
  if (location === null) return { ok: false, reason: "当前位置未知，无法确认车辆在场" };
  if (vehicle !== undefined) {
    const target = vehicles.find((v) => v.id === vehicle);
    if (!target) return { ok: false, reason: `名下没有 ${vehicle}` };
    if (target.abandoned) return { ok: false, reason: "指定车辆已经丢弃" };
    if (target.location !== location) return { ok: false, reason: "指定车辆不在当前位置" };
    if (target.condition === "wrecked") return { ok: false, reason: "指定车辆已经报废，不能驾驶" };
    if (stolen !== undefined && target.stolen !== stolen)
      return {
        ok: false,
        reason: stolen ? "指定车辆不是偷来的车" : "指定车辆是偷来的车，请使用对应出行方式",
      };
    return { ok: true, vehicle: target };
  }
  const candidates = drivableVehiclesAt(vehicles, location).filter(
    (v) => stolen === undefined || v.stolen === stolen,
  );
  const only = candidates[0];
  if (candidates.length === 1 && only) return { ok: true, vehicle: only };
  return {
    ok: false,
    reason:
      candidates.length > 1
        ? "现场有多辆可用车辆，请在行动中点明要开的车辆"
        : "当前位置没有可驾驶车辆",
  };
}

/** 开这辆车时耗时乘的倍数 */
export function vehicleFactor(vehicle: OwnedVehicle, def: VehicleDef | undefined): number {
  const speed = SPEED_FACTORS[def?.speed ?? 3] ?? 1;
  return vehicle.condition === "damaged" ? speed * DAMAGED_FACTOR : speed;
}

const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

function nextId(draft: Draft<TravelState>, model: string): string {
  return `${model}-${draft.nextVehicleId++}`;
}

function currentLocation(ctx: Pick<SystemContext, "read">): string | null {
  return WorldClockStateSchema.parse(ctx.read("world")).location;
}

function locationName(ctx: Pick<SystemContext, "data">, id: string | null): string {
  if (id === null) return "未知地点";
  return locationCatalog(ctx.data).get(id)?.name ?? id;
}

/** 将地点 id 或中文名解析为已知地点 id（含当前存档新记地点）；解析不到时保留原文本 */
function resolveLocationId(
  ctx: SystemContext,
  raw: string | undefined,
  fallback: string | null,
): string | null {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const places = locationCatalog(ctx.data);
  if (places.has(trimmed)) return trimmed;
  const key = placeKey(trimmed);
  for (const def of places.values()) {
    if (placeKey(def.name) === key) return def.id;
  }
  const book = WorldClockStateSchema.parse(ctx.read("world")).places;
  const saved = book.find((p) => p.id === trimmed || placeKey(p.name) === key);
  return saved?.id ?? trimmed;
}

function vehicleLeftovers(vehicleId: string, ctx: Pick<SystemContext, "read" | "data">): string[] {
  const names: string[] = [];
  const items = ctx.data.items !== undefined ? itemCatalog(ctx.data) : new Map();
  const inv = InventoryStateSchema.parse(ctx.read("inventory"));
  for (const p of inv.placed) {
    if (p.kind !== "vehicle" || p.target !== vehicleId) continue;
    const label = items.get(p.item)?.name ?? inv.objects[p.item]?.definition.name ?? p.item;
    names.push(p.count > 1 ? `${label}×${p.count}` : label);
  }
  const cyber = CyberwareStateSchema.parse(ctx.read("cyberware"));
  const chrome = ctx.data.cyberware !== undefined ? cyberwareCatalog(ctx.data) : new Map();
  const tag = `vehicle:${vehicleId}`;
  for (const part of Object.values(cyber.parts)) {
    if (part.holder !== tag) continue;
    names.push(chrome.get(part.model)?.name ?? part.model);
  }
  return names;
}

/** 前置报价与正式出售共用车况、停放地和车内实物校验。 */
export function quoteVehicleSale(
  target: OwnedVehicle,
  ctx: Pick<SystemContext, "read" | "data">,
):
  | { readonly ok: true; readonly label: string; readonly payout: number }
  | {
      readonly ok: false;
      readonly reason: string;
    } {
  const def = vehicleCatalog(ctx.data).get(target.model);
  const label = def?.name ?? target.model;
  if (target.abandoned) return { ok: false, reason: `${label}已经弃置了` };
  if (target.stolen) return { ok: false, reason: `${label}是偷来的黑车，正规车行不收` };
  const here = currentLocation(ctx);
  if (target.condition !== "wrecked" && (here === null || target.location !== here))
    return {
      ok: false,
      reason: `${label}停在${locationName(ctx, target.location)}，需把车开到身边才能过户出售`,
    };
  const leftovers = vehicleLeftovers(target.id, ctx);
  if (leftovers.length > 0)
    return {
      ok: false,
      reason: `${label}车内还有留置物品（${leftovers.join("、")}），请先清空再出售或交给回收方换钱`,
    };
  const basePrice = def?.price ?? 10_000;
  const rate = target.condition === "intact" ? 0.45 : target.condition === "damaged" ? 0.25 : 0.08;
  return { ok: true, label, payout: Math.max(300, Math.round((basePrice * rate) / 50) * 50) };
}

export function grantVehicle(
  draft: Draft<TravelState>,
  command: VehicleGrant,
  ctx: SystemContext,
): ApplyOutcome {
  const def = vehicleCatalog(ctx.data).get(command.model);
  if (!def) return fail(`车型表里没有 ${command.model}`);
  const id = nextId(draft, def.id);
  const capacity = command.capacity !== undefined ? command.capacity : def.capacity;
  draft.vehicles.push({
    id,
    model: def.id,
    condition: "intact",
    stolen: false,
    abandoned: false,
    since: ctx.now,
    location: currentLocation(ctx),
    ...(capacity !== undefined ? { capacity } : {}),
  });
  return { ok: true, notes: [`有了一辆${def.name}（${command.reason}）`] };
}

export function summonVehicle(
  draft: Draft<TravelState>,
  command: VehicleSummon,
  ctx: SystemContext,
): ApplyOutcome {
  const car = draft.vehicles.find((v) => v.id === command.id);
  if (!car) return fail(`名下没有 ${command.id}`);
  if (car.abandoned || car.stolen || car.condition === "wrecked") {
    return fail("这辆车当前无法远程呼叫");
  }
  if (car.location === null) {
    return fail("这辆车当前失去定位信号，无法远程呼叫");
  }
  const logistics = LogisticsStateSchema.parse(ctx.read("logistics") ?? {});
  const roadBlock = logisticsBlockForLocations(logistics, ctx.data, [car.location, command.to]);
  if (roadBlock) {
    return fail(`道路封锁（${roadBlock.reason}），车辆无法无人驶过关卡`);
  }
  const fromPlace = locationForTravel(ctx.data, car.location);
  const toPlace = locationForTravel(ctx.data, command.to);
  const def = vehicleCatalog(ctx.data).get(car.model);
  const dist = tripDistance(ctx.data, fromPlace, toPlace);
  // 按车辆实际停放距离估算自动驶来耗时（最少 3 分钟，最远上限 30 分钟），并通过 world 指令同步时钟/疲劳/期限
  const rawMinutes =
    dist !== undefined
      ? Math.round(2 + dist.d * TRAVEL_SPEEDS.car.perUnit * vehicleFactor(car, def))
      : 5;
  const minutes = Math.max(3, Math.min(30, rawMinutes));
  car.location = command.to;
  const name = def?.name ?? car.model;
  return {
    ok: true,
    notes: [
      `呼叫${name}自动驶到${locationName(ctx, command.to)}附近停妥（耗去 ${formatDuration(minutes)}）`,
    ],
    emit: [
      { type: "world", activity: "travel", time: ctx.now + minutes },
      { type: "inventory.relocateVehicle", vehicle: car.id, location: command.to },
      { type: "cyberware.relocateVehicle", vehicle: car.id, location: command.to },
    ],
  };
}

export function applyVehicle(
  draft: Draft<TravelState>,
  command: VehicleCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const catalog = vehicleCatalog(ctx.data);
  const name = (v: OwnedVehicle) => catalog.get(v.model)?.name ?? v.model;

  if (command.action === "buy" || command.action === "steal") {
    const def = catalog.get(command.model ?? "");
    if (!def) {
      return fail(
        `车型表里没有 ${command.model}；可选：${[...catalog.values()].map((v) => `${v.id}（${v.name}）`).join("、")}`,
      );
    }
    const owned = {
      id: nextId(draft, def.id),
      model: def.id,
      condition: "intact" as const,
      stolen: command.action === "steal",
      abandoned: false,
      since: ctx.now,
      location: currentLocation(ctx),
      ...(def.capacity !== undefined ? { capacity: def.capacity } : {}),
    };
    if (command.action === "buy") {
      const here = currentLocation(ctx);
      const atAutofixer =
        here !== null &&
        serviceAnchors(ctx.data).some((a) => a.id === here && a.kind === "autofixer");
      const narrative =
        typeof ctx.facts.tradeNarrative === "string" ? ctx.facts.tradeNarrative : "";
      const hasDealChannel =
        atAutofixer ||
        /终端|好车中间人|车行|中间人|过户|交车|买下|成交|二手车/.test(
          `${command.reason} ${narrative}`,
        );
      if (!hasDealChannel) {
        return fail("买车需要前往好车中间人终端，或经由车行/中间人正式成交，不能凭空下单");
      }
      const eddies = EconomyStateSchema.parse(ctx.read("economy")).eddies;
      if (eddies < def.price) {
        return fail(`买下${def.name}需要 ${def.price} 欧元，身上只有 ${eddies} 欧元`);
      }
      draft.vehicles.push(owned);
      return {
        ok: true,
        notes: [`买下${def.name}（${def.price} 欧元）`],
        emit: [{ type: "money", delta: -def.price, reason: `买车：${def.name}` }],
      };
    }
    const ruling = rulingFact(ctx.facts);
    if (ruling?.kind === "blocked") {
      return fail(ruling.reason ?? "车辆安防或现场条件阻断，没偷成");
    }
    draft.vehicles.push(owned);
    return {
      ok: true,
      notes: [`偷到一辆${def.name}`],
      emit: [
        {
          type: "event",
          kind: "theft",
          witnesses: command.witnesses ?? 0,
          public: true,
          reason: `偷车：${def.name}（${command.reason}）`,
        },
      ],
    };
  }

  const here = currentLocation(ctx);
  const active = draft.vehicles.filter((v) => !v.abandoned);
  const relevantLocation =
    command.action === "damage" || command.action === "wreck" ? (command.location ?? here) : here;
  const candidates =
    command.action === "abandon" || command.action === "sell"
      ? (() => {
          const pool = command.action === "sell" ? active.filter((v) => !v.stolen) : active;
          const local =
            relevantLocation === null ? [] : pool.filter((v) => v.location === relevantLocation);
          return local.length > 0 ? local : pool;
        })()
      : command.action === "drive"
        ? (() => {
            const drivable = active.filter((v) => v.condition !== "wrecked");
            if (drivable.length <= 1) return drivable;
            const local =
              relevantLocation === null
                ? []
                : drivable.filter((v) => v.location === relevantLocation);
            return local.length === 1 ? local : drivable;
          })()
        : active.filter((v) => {
            if (relevantLocation === null || v.location !== relevantLocation) return false;
            if (command.action === "repair") return v.condition === "damaged";
            return v.condition !== "wrecked";
          });
  if (command.vehicle === undefined && candidates.length > 1)
    return fail("相关地点有多辆候选车辆，请明确 vehicle，不会替你选另一辆");
  const target =
    command.vehicle !== undefined
      ? draft.vehicles.find((v) => v.id === command.vehicle)
      : candidates[0];
  if (!target) {
    return fail(
      command.vehicle !== undefined
        ? `名下没有 ${command.vehicle}；现有：${active.map((v) => v.id).join("、") || "没有车"}`
        : "相关地点没有可操作的车辆",
    );
  }

  switch (command.action) {
    case "drive": {
      if (target.abandoned) return fail(`${name(target)}已经弃置，无法直接驾驶`);
      if (target.condition === "wrecked") return fail(`${name(target)}已经报废，开不了`);
      const destination = resolveLocationId(ctx, command.location, here);
      if (destination === null) return fail("当前位置未知，无法记录车辆停放地点");
      if (target.location === destination) {
        return {
          ok: true,
          notes: [`${name(target)}已停在${locationName(ctx, destination)}`],
        };
      }
      const def = catalog.get(target.model);
      const npcSlice = ctx.read<{
        readonly npcs?: Readonly<
          Record<
            string,
            {
              readonly alive?: boolean;
              readonly met?: boolean;
              readonly following?: boolean;
              readonly vitals?: { readonly condition?: string };
            }
          >
        >;
      }>("npc");
      const partySize =
        1 +
        Object.values(npcSlice?.npcs ?? {}).filter(
          (card) =>
            card.alive !== false &&
            card.met !== false &&
            card.following === true &&
            card.vitals?.condition !== "down" &&
            card.vitals?.condition !== "dying",
        ).length;
      if (def && partySize > def.seats) {
        return fail(
          `座位不足：当前同行 ${partySize} 人，${def.name}仅 ${def.seats} 座（需换大车、分车或先让同伴留守）`,
        );
      }
      const logistics = LogisticsStateSchema.parse(ctx.read("logistics") ?? {});
      const roadBlock = logisticsBlockForLocations(logistics, ctx.data, [
        target.location,
        destination,
      ]);
      if (roadBlock) {
        return fail(`道路封锁（${roadBlock.reason}），无法直接开车通行`);
      }
      const fromPlace =
        target.location === null ? undefined : locationForTravel(ctx.data, target.location);
      const toPlace = locationForTravel(ctx.data, destination);
      const crossesDogtown =
        (fromPlace?.district === "狗镇" || target.location === "dogtown") !==
        (toPlace?.district === "狗镇" || destination === "dogtown");
      if (crossesDogtown) {
        const factions = ctx.read<{
          readonly stances?: Readonly<Record<string, { readonly attitude?: string }>>;
        }>("factions");
        const barghest = factions?.stances?.barghest?.attitude;
        if (barghest === "hostile" || barghest === "kos") {
          return fail("幽冥犬对你敌对，狗镇关口封锁了车辆通行，无法直接驱车进出");
        }
      }
      const dist = tripDistance(ctx.data, fromPlace, toPlace);
      const driveMinutes =
        dist !== undefined
          ? Math.max(
              2,
              Math.min(
                90,
                Math.round(
                  TRAVEL_SPEEDS.car.fixed +
                    dist.d * TRAVEL_SPEEDS.car.perUnit * vehicleFactor(target, def),
                ),
              ),
            )
          : 10;
      const startLoc =
        typeof ctx.facts.actionStartLocation === "string" ? ctx.facts.actionStartLocation : null;
      const worldAlreadyMoved =
        Boolean(ctx.facts.travel) ||
        (startLoc !== null && here !== null && startLoc !== here && destination === here);
      target.location = destination;
      return {
        ok: true,
        notes: [
          `将${name(target)}开至${locationName(ctx, destination)}${worldAlreadyMoved ? "" : `（耗去 ${formatDuration(driveMinutes)}）`}：${command.reason}`,
        ],
        ...(!worldAlreadyMoved ? { advanceTo: ctx.now + driveMinutes } : {}),
        emit: [
          { type: "inventory.relocateVehicle", vehicle: target.id, location: destination },
          { type: "cyberware.relocateVehicle", vehicle: target.id, location: destination },
        ],
      };
    }
    case "damage":
    case "wreck": {
      if (target.condition === "wrecked") return fail(`${name(target)}已经报废了`);
      const incidentAt = command.location ?? here;
      if (incidentAt === null || target.location === null || incidentAt !== target.location)
        return fail(
          `${name(target)}停在${locationName(ctx, target.location)}，损坏地点与车辆位置不符`,
        );
      target.condition =
        command.action === "wreck" || target.condition === "damaged" ? "wrecked" : "damaged";
      return {
        ok: true,
        notes: [`${name(target)}${VEHICLE_CONDITION_LABELS[target.condition]}：${command.reason}`],
      };
    }
    case "repair": {
      if (target.abandoned) return fail(`${name(target)}已经弃置了`);
      if (CombatStateSchema.parse(ctx.read("combat")).active !== null)
        return fail("交火中无法修车，请先脱离战斗");
      if (here === null || target.location !== here)
        return fail(`${name(target)}停在${locationName(ctx, target.location)}，要修车得先到车旁`);
      if (target.condition === "wrecked")
        return fail(`${name(target)}报废了，修不了（可选择报废变卖）`);
      if (target.condition === "intact") return fail(`${name(target)}没坏`);
      const price = catalog.get(target.model)?.price ?? 10_000;
      const cost = Math.max(100, Math.round((price * REPAIR_SHARE) / 10) * 10);
      const eddies = EconomyStateSchema.parse(ctx.read("economy")).eddies;
      if (eddies < cost) {
        return fail(`修好${name(target)}需要 ${cost} 欧元，身上只有 ${eddies} 欧元`);
      }
      const repairMinutes = 45;
      target.condition = "intact";
      return {
        ok: true,
        notes: [`送修并修好${name(target)}（${cost} 欧元，耗时约 ${repairMinutes} 分钟）`],
        advanceTo: ctx.now + repairMinutes,
        emit: [{ type: "money", delta: -cost, reason: `修车：${name(target)}` }],
      };
    }
    case "sell": {
      const quote = quoteVehicleSale(target, ctx);
      if (!quote.ok) return quote;
      const { label, payout } = quote;
      const verb = target.condition === "wrecked" ? "报废拆解" : "折价出售";
      draft.vehicles = draft.vehicles.filter((v) => v.id !== target.id);
      return {
        ok: true,
        notes: [`${verb}${label}，收回 ${payout} 欧元（${command.reason}）`],
        emit: [{ type: "money", delta: payout, reason: `${verb}：${label}` }],
      };
    }
    case "abandon": {
      if (target.abandoned) return fail(`${name(target)}已经扔掉了`);
      target.abandoned = true;
      const leftovers = vehicleLeftovers(target.id, ctx);
      const leftNote = leftovers.length > 0 ? `（车内留有：${leftovers.join("、")}）` : "";
      return {
        ok: true,
        notes: [`扔下${name(target)}${leftNote}：${command.reason}`],
      };
    }
    case "chase": {
      if (target.abandoned) return fail(`${name(target)}已经弃置了`);
      if (here === null || target.location !== here)
        return fail(`${name(target)}停在${locationName(ctx, target.location)}，不在身边`);
      if (target.condition === "wrecked") return fail(`${name(target)}报废了，开不了`);
      const ruling = rulingFact(ctx.facts);
      if (ruling?.kind === "blocked") {
        return fail(ruling.reason ?? "地形或对手堵死了路线，没能甩开");
      }
      const emit: Command[] = [];
      const notes: string[] = [`开着${name(target)}甩开了：${command.reason}`];
      if (ruling?.kind === "costly") {
        if (command.stake === "damage") {
          target.condition = target.condition === "damaged" ? "wrecked" : "damaged";
          notes.push(
            `激烈追逐付出代价：${name(target)}${VEHICLE_CONDITION_LABELS[target.condition]}`,
          );
        } else if (command.stake === "heat") {
          emit.push({
            type: "event",
            kind: "reckless",
            witnesses: 3,
            public: true,
            reason: `街头狂飙追车引发围观与报警：${command.reason}`,
          });
          notes.push("激烈追逐惊动沿途路人与 NCPD，引发通缉热度上升");
        } else if (command.stake === "stopped") {
          if (target.condition === "intact") target.condition = "damaged";
          notes.push(`险些被逼停并剐蹭底盘：${name(target)}进入受损状态`);
        }
      }
      return {
        ok: true,
        notes,
        advanceTo: ctx.now + 10,
        ...(emit.length > 0 ? { emit } : {}),
      };
    }
  }
  return fail(`不认得的载具动作 ${command.action}`);
}
