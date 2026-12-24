import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { ACTIVE_DRIVE_LABELS, type ActiveDriveKind } from "./anatomy/schema";
import { ensureBodyRig, resolveArchetypeId } from "./anatomy/sync";
import { cyberwareCatalog } from "./apply";
import { archetypeOf } from "./catalog/archetypes";
import { CyberwareStateSchema } from "./schema";
import { isItemEffective } from "./telemetry";

/** 装着、在线且完好的第一件主动爆发主驱（斯安威斯坦或狂暴） */
export function sandevistanOf(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
): {
  readonly id: string;
  readonly name: string;
  readonly kind: ActiveDriveKind;
  readonly kindLabel: string;
} | null {
  const parts = cyberwareCatalog(data);
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const rig = ensureBodyRig(state, parts);
  for (const item of Object.values(rig.items)) {
    if (!isItemEffective(rig, item)) continue;
    const def = parts.get(item.modelId);
    const arch =
      archetypeOf(item.archetypeId) ?? (def ? archetypeOf(resolveArchetypeId(def)) : undefined);
    const kind: ActiveDriveKind | null =
      def?.activeDrive ?? arch?.activeDrive ?? (def?.accelerator ? "sandevistan" : null);
    if (!def || !kind) continue;
    return { id: def.id, name: def.name, kind, kindLabel: ACTIVE_DRIVE_LABELS[kind] };
  }
  return null;
}

/** 能用的主动爆发主驱（斯安威斯坦/狂暴）；没装、离线或打坏了是 null */
export function sandevistanView({ world, data }: ViewContext) {
  return sandevistanOf(world, data);
}
