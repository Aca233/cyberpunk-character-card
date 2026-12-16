import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import {
  CharacterStateSchema,
  TRAIT_LABELS,
  type Trait,
  type TraitSlot,
} from "../../systems/character";
import { CyberwareStateSchema, cyberwareCatalog } from "../../systems/cyberware";
import { HealthStateSchema } from "../../systems/health";
import type { Choice } from "../block";

/** 来源前缀能对上主板上的哪几类；过往也算上负面经历 */
const SOURCE_SLOTS: Readonly<Record<string, readonly TraitSlot[]>> = {
  出身: ["origin"],
  过往: ["past", "flaw"],
  本事: ["skill"],
  特长: ["skill"],
  负面经历: ["flaw"],
};

function stripSource(choice: Choice, reason: string, notes?: string[]): Choice {
  const { source: _source, ...rest } = choice;
  notes?.push(`选项「${choice.text}」的来源「${choice.source}」${reason}，去掉了来源`);
  return rest;
}

function verifySource(
  choice: Choice,
  chromeNames: ReadonlySet<string>,
  chromeById: ReadonlyMap<string, string>,
  traits: readonly Trait[],
  notes?: string[],
): Choice {
  const raw = choice.source?.trim();
  if (!raw) return choice;
  const match = raw.match(/^([^：:]+)[：:]\s*(.+)$/);
  if (!match) {
    if (chromeNames.has(raw)) return { ...choice, source: `义体：${raw}` };
    const matchedTrait = traits.find((t) => t.label === raw);
    if (matchedTrait) {
      return { ...choice, source: `${TRAIT_LABELS[matchedTrait.slot]}：${matchedTrait.label}` };
    }
    return stripSource(choice, "不是有效的角色专属来源格式", notes);
  }
  const kind = (match[1] ?? "").trim();
  const named = (match[2] ?? "").trim();
  if (kind === "义体") {
    if (chromeNames.has(named)) return { ...choice, source: `义体：${named}` };
    const resolvedName = chromeById.get(named);
    if (resolvedName) return { ...choice, source: `义体：${resolvedName}` };
    return stripSource(choice, "不是身上装着的义体", notes);
  }
  const slots = SOURCE_SLOTS[kind];
  if (slots === undefined) {
    return stripSource(choice, "不是角色独有的出身、过往、特长或义体类别", notes);
  }
  const fits = traits.some(
    (t) => slots.includes(t.slot) && (t.label.includes(named) || named.includes(t.label)),
  );
  if (fits) return { ...choice, source: `${kind}：${named}` };
  const reason = `不是主板上的${slots.map((s) => TRAIT_LABELS[s]).join("或")}`;
  return stripSource(choice, reason, notes);
}

export function verifyChoices(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  choices: readonly Choice[],
  notes?: string[],
) {
  if (!choices.length) return [];
  const parts = cyberwareCatalog(data);
  const installedChrome = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {}).installed;
  const broken = new Set(HealthStateSchema.parse(stateOf(world, "health")).brokenChrome);
  const working = installedChrome.filter((c) => !broken.has(c.id));
  const chromeNames = new Set<string>();
  const chromeById = new Map<string, string>();
  for (const item of working) {
    const name = parts.get(item.id)?.name;
    if (!name) continue;
    chromeNames.add(name);
    chromeById.set(item.id, name);
  }
  const traits = CharacterStateSchema.parse(stateOf(world, "character")).traits;
  return choices.map((choice) => verifySource(choice, chromeNames, chromeById, traits, notes));
}
