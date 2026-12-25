import type { BodyRig, InstalledItem } from "../schemas/body-rig";
import { playerPersonCandidate } from "../shared/entity-ref";
import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { equipmentAliases, equipmentMentions } from "./equipment-names";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import { resultClauses } from "./narrative-evidence";

const sites: Record<string, RegExp> = {
  arm: /[左右双](?:侧的?)?(?:机械|义体|义|手|前|上)?(?:臂|胳膊|上肢|肩|手|腕|肘)/u,
  leg: /[左右双](?:侧的?)?(?:机械|义体|义|大|小)?(?:腿|下肢|足|脚|膝)/u,
  eye: /[左右双](?:侧的?)?义?(?:眼|目)/u,
  head_brain: /颅|大脑|神经中枢|脑机/u,
  face_sense: /耳|面部|面容|下颌/u,
  spine: /脊柱|脊椎|中枢干线/u,
  torso: /躯干|胸|腹/u,
  pelvis: /骨盆|盆底|尾椎/u,
};
const damage =
  /受损|轻损|重损|战损|损坏|损毁|破损|故障|失灵|失效|瘫痪|停机|报废|断电|熔断|短路|卡死|卡顿|裂开|崩裂|破裂|断裂|碎裂|坏了|(?:打|烧|炸|砸|击|切|轰|摧|破|震|撞|撕)(?:坏|毁|断|碎|烂|穿|裂)|无法运[行转]|停止运[行转]/u;
const repaired =
  /修好|修复|修妥|修完|修理完|恢复(?:了)?(?:运转|正常|工作|功能)|重新(?:上线|启动|运转)/u;
const negated =
  /未|不曾|并不|没有|并无|无损|无恙|毫发|避免|防止|免于|差点|险些|即将|将要|会被|恐怕|担心|毫无|无任何/u;

/** 检查完整旁白而非模型截出的子串；同句并列的左右两侧可以共用一个玩家主语。 */
export function requireChromeEvidence(
  d: NarrativeDraft,
  evidence: readonly string[],
  rig: BodyRig,
  nodeId: string,
  result: "damage" | "repair" | "amputate",
  item?: InstalledItem,
) {
  const text = d.narrative ?? "";
  const catalog = cyberwareCatalog(d.data);
  const model = item && catalog.get(item.modelId);
  const label = model?.name ?? rig.nodes[nodeId]?.label ?? nodeId;
  if (!evidence.length || evidence.some((q) => !evidenceMatches(text, q)))
    throw new NarrativeChangeConflictError(`${label} 缺少定稿原句证据`);

  const player = playerPersonCandidate(d.original("character"));
  const names = ["你", "玩家", "主角", player.name, player.alias];
  const aliases = model
    ? [model.id, ...equipmentAliases("cyberware", model)].map(normalizeEvidenceText).filter(Boolean)
    : [];
  const [side, site] = nodeId.startsWith("left_")
    ? ["左", nodeId.slice(5)]
    : nodeId.startsWith("right_")
      ? ["右", nodeId.slice(6)]
      : ["", nodeId];
  const instances = Object.values(rig.items);
  const paired =
    item && instances.some((other) => other.modelId === item.modelId && other.nodeId !== nodeId);
  const soleOnNode = instances.filter((other) => other.nodeId === nodeId).length === 1;
  // 断肢的实际损失由 verifyDamage 统一核销；此处仅核对归属和部位。
  const predicate = result === "damage" ? damage : result === "repair" ? repaired : undefined;
  const clauses = resultClauses(text);
  const normalized = text.normalize("NFKC").replace(/\s*,\s*/gu, ",");
  const owns = (line: string) =>
    names.some((name) => {
      if (!name || !line.includes(name)) return false;
      const tail = line.slice(line.lastIndexOf(name) + name.length);
      if (
        /^(?:的)?(?:敌|对手|同伴|队友|目标|面前|眼前|身边|对面|身旁|一枪|子弹|攻击)|(?:他|她|对方|敌人|枪手|对手|那人|目标|队友|同伴)的/u.test(
          tail,
        )
      )
        return false;
      return (
        /^(?:的|身上|体内|装着|植入|左|右|双|被|那[只条枚颗件套])|失去/u.test(tail) ||
        aliases.some((a) => normalizeEvidenceText(tail).startsWith(a))
      );
    });
  for (const [index, clause] of clauses.entries()) {
    if (negated.test(clause) || (result === "damage" && /完好|修复|修好|恢复正常/u.test(clause)))
      continue;
    const previous = clauses[index - 1];
    if (!owns(clause)) {
      if (
        !previous ||
        !owns(previous) ||
        negated.test(previous) ||
        !/^(?:而)?[左右双]/u.test(clause) ||
        !normalized.includes(`${previous},${clause}`)
      )
        continue;
    }
    const next = clauses[index + 1];
    let outcome = clause;
    if (
      predicate &&
      !predicate.test(outcome) &&
      next &&
      /^(?:已|当场|彻底|完全|直接|随即|瞬间|停机|瘫痪|报废)/u.test(next) &&
      !negated.test(next) &&
      normalized.includes(`${clause},${next}`)
    ) {
      outcome += `,${next}`;
    }
    if (predicate && !predicate.test(outcome)) continue;
    if (
      !evidence.some(
        (q) =>
          evidenceMatches(q, outcome) ||
          (evidenceMatches(outcome, q) && (!predicate || predicate.test(q))),
      )
    )
      continue;
    const normalizedClause = normalizeEvidenceText(clause);
    const named = aliases.some((a) => normalizedClause.includes(a));
    const atSite = sites[site]?.test(clause) || clause.includes(rig.nodes[nodeId]?.label ?? nodeId);
    // 「左腿和右腿」可同时证明两侧，不能因提及另一侧就否定本侧。
    if (side && (paired || !item || /[左右双]/u.test(clause))) {
      const thisSide = clause.replaceAll(side === "左" ? "右" : "左", " ");
      if (!sites[site]?.test(thisSide) && !thisSide.includes(rig.nodes[nodeId]?.label ?? nodeId))
        continue;
    }
    if (!item && atSite) return;
    if (!item || !(named || (soleOnNode && side && atSite))) continue;
    // 侧别不能代替型号：左臂只有大猩猩手臂，也不能据「左臂的螳螂刀坏了」损坏它。
    const hits = equipmentMentions(clause, [], catalog.values());
    if (!hits.length || hits.some((hit) => hit.id === item.modelId)) return;
  }
  throw new NarrativeChangeConflictError(
    `${label}（${nodeId}）缺少玩家本人、对应部位及实际工况变化的定稿依据`,
  );
}
