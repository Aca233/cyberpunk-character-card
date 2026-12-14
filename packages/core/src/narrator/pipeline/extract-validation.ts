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

function verifySource(
  choice: Choice,
  chrome: ReadonlySet<string>,
  traits: readonly Trait[],
  notes: string[],
): Choice {
  const match = choice.source?.match(/^([^：:]+)[：:]\s*(.+)$/);
  if (!match) return choice;
  const kind = (match[1] ?? "").trim();
  const named = (match[2] ?? "").trim();
  let reason: string;
  if (kind === "义体") {
    if (chrome.has(named)) return choice;
    reason = "不是身上装着的义体";
  } else {
    const slots = SOURCE_SLOTS[kind];
    if (slots === undefined || traits.length === 0) return choice;
    const fits = traits.some(
      (t) => slots.includes(t.slot) && (t.label.includes(named) || named.includes(t.label)),
    );
    if (fits) return choice;
    reason = `不是主板上的${slots.map((s) => TRAIT_LABELS[s]).join("或")}`;
  }
  const { source: _source, ...rest } = choice;
  notes.push(`选项「${choice.text}」的来源「${choice.source}」${reason}，去掉了来源`);
  return rest;
}

export function verifyChoices(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  choices: readonly Choice[],
  notes: string[],
) {
  if (!choices.length) return [];
  const parts = cyberwareCatalog(data);
  const installedChrome = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {}).installed;
  const broken = new Set(HealthStateSchema.parse(stateOf(world, "health")).brokenChrome);
  const working = installedChrome.filter((c) => !broken.has(c.id));
  const chrome = new Set(working.map((c) => parts.get(c.id)?.name ?? c.id));
  const traits = CharacterStateSchema.parse(stateOf(world, "character")).traits;
  return choices.map((choice) => verifySource(choice, chrome, traits, notes));
}
