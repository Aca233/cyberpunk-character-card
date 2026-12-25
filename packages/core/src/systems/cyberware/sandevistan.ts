import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { ACTIVE_DRIVE_LABELS, type ActiveDriveKind } from "./anatomy/schema";
import { ensureBodyRig } from "./anatomy/sync";
import { cyberwareCatalog } from "./apply";
import { CyberwareStateSchema } from "./schema";
import { boostWarning, driveKindOf, itemAvailability } from "./telemetry";

interface ActiveDriveView {
  readonly id: string;
  readonly name: string;
  readonly kind: ActiveDriveKind;
  readonly warning: string | null;
  readonly kindLabel: string;
}

/** 找出可以启动的主驱；没有时把同一个判定的原因交给操作入口。 */
export function activeDriveStatus(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
): { drive: ActiveDriveView; reason: null } | { drive: null; reason: string } {
  const parts = cyberwareCatalog(data);
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const rig = ensureBodyRig(state, parts);
  let reason = "未安装可主动启动的主驱";
  for (const item of Object.values(rig.items)) {
    const def = parts.get(item.modelId);
    const kind = driveKindOf(item.archetypeId, def);
    if (!def || !kind) continue;
    const status = itemAvailability(rig, item, undefined, world.time, def);
    if (!status.usable) {
      reason = `${def.name}：${status.reason ?? status.label}`;
      continue;
    }
    return {
      reason: null,
      drive: {
        warning: boostWarning(state.boostHistory, world.time),
        id: def.id,
        name: def.name,
        kind,
        kindLabel: ACTIVE_DRIVE_LABELS[kind],
      },
    };
  }
  return { drive: null, reason };
}

export function sandevistanOf(world: WorldState, data: Readonly<Record<string, unknown>>) {
  return activeDriveStatus(world, data).drive;
}

/** 能用的主动爆发主驱（斯安威斯坦/狂暴）；没装、冷却或打坏了是 null */
export function sandevistanView({ world, data }: ViewContext) {
  return sandevistanOf(world, data);
}
