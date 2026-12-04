import { NPC_PORTRAIT_POOL, type NpcPortraitId } from "../../shared/npc-portraits";

export {
  NPC_PORTRAIT_IDS,
  NPC_PORTRAIT_POOL,
  type NpcPortraitId,
  NpcPortraitIdSchema,
} from "../../shared/npc-portraits";

interface PortraitSubject {
  readonly id: string;
  readonly pronoun: string;
  readonly age?: number | undefined;
  readonly adult?: boolean | undefined;
  readonly entity?: "human" | "synthetic" | "robot" | undefined;
}

function ageBand(age: number): number {
  return age < 30 ? 0 : age < 45 ? 1 : age < 60 ? 2 : 3;
}

/** 模型未选图时的确定性兜底；优先未使用的同年龄段肖像，不改写人物本身。 */
export function selectNpcPortraitId(
  subject: PortraitSubject,
  existing: readonly { readonly portraitId?: NpcPortraitId | undefined }[] = [],
): NpcPortraitId | undefined {
  if (
    subject.adult === false ||
    (subject.age !== undefined && subject.age < 18) ||
    (subject.entity !== undefined && subject.entity !== "human")
  ) {
    return undefined;
  }
  let candidates: readonly (typeof NPC_PORTRAIT_POOL)[number][] = NPC_PORTRAIT_POOL;
  if (subject.pronoun === "他" || subject.pronoun === "她") {
    candidates = candidates.filter(({ pronoun }) => pronoun === subject.pronoun);
  }
  if (subject.age !== undefined) {
    const targetAge = subject.age;
    const band = ageBand(targetAge);
    const peers = candidates.filter(({ age }) => ageBand(age) === band);
    if (peers.length > 0) candidates = peers;
    else {
      const nearest = Math.min(...candidates.map(({ age }) => Math.abs(age - targetAge)));
      candidates = candidates.filter(({ age }) => Math.abs(age - targetAge) === nearest);
    }
  }
  const used = new Set(existing.flatMap(({ portraitId }) => (portraitId ? [portraitId] : [])));
  const unused = candidates.filter(({ id }) => !used.has(id));
  if (unused.length > 0) candidates = unused;
  let hash = 2166136261;
  for (let i = 0; i < subject.id.length; i++) {
    hash = Math.imul(hash ^ subject.id.charCodeAt(i), 16777619) >>> 0;
  }
  return candidates[hash % candidates.length]?.id;
}
