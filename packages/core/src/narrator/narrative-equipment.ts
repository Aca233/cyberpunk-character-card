import { equalDomainValue } from "../domains/values";
import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { ITEM_ART } from "../shared/item-art";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { type CyberwareDef, CyberwareDefSchema } from "../systems/cyberware/schema";
import { syncCompanionParts } from "../systems/cyberware/stock";
import { type ItemDef, ItemDefSchema } from "../systems/inventory/schema";
import { fitNpcChrome } from "../systems/npc/body";
import type { Npc } from "../systems/npc/schema";
import { foldEntityAlias } from "./entity-aliases";
import { equipmentAliases, equipmentMatches, isEquipmentName } from "./equipment-names";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import type { NarrativeChangeSet } from "./narrative-schema";

export class EquipmentReferenceConflict extends NarrativeChangeConflictError {
  constructor(
    readonly kind: "item" | "cyberware",
    readonly ref: string,
    reason: string,
  ) {
    super(
      `${kind === "item" ? "物品" : "义体"}「${ref}」待核对：${reason}。请引用现有 id，不能自动创建型号。`,
    );
  }
}

type ItemCreate = Extract<NarrativeChangeSet["creates"][number], { kind: "item" }>;

/** 先绑定再分组：new:短名 的穿戴、持用、库存引用都必须指向同一个真实目标。
 * 区分量产型号（增量）、已登记实物（转交）和真正新物件（保留创建）。 */
export function bindExistingEquipment(d: NarrativeDraft) {
  const { creates, updates } = d.changes;
  if (!creates.some((row) => row.kind === "item")) return;
  const models = d.itemModels;
  const { objects } = d.original("inventory");
  const fresh = new Map<string, ItemCreate>();
  const rebound = new Map<string, ItemCreate[]>();
  d.changes.creates = creates.filter((row) => {
    if (row.kind !== "item") return true;
    const { value, localId } = row;
    const { name } = value.definition;
    const key = foldEntityAlias(name);
    const matches = equipmentMatches("item", name, models);
    if (matches.length > 1)
      throw new NarrativeChangeConflictError(`同名物品「${name}」有多件，请按持有人核对原 id`);
    const model = matches[0];
    const source = row.evidence?.map(normalizeEvidenceText).sort().join("\n") ?? "";
    const { narrative } = d;
    if (narrative !== undefined && row.evidence?.some((q) => !evidenceMatches(narrative, q)))
      throw new NarrativeChangeConflictError(`物件「${name}」的引文不在定稿中`);
    if (!model) {
      // 只允许凭原文新建独立剧情道具；属性和型号由内容包、工坊及建档层定义。
      const def = value.definition;
      if (
        (def.kind && def.kind !== "misc") ||
        def.category ||
        def.weaponType ||
        def.clothingSlot ||
        def.healPercent ||
        (narrative !== undefined && isEquipmentName(name)) ||
        equipmentMatches("cyberware", name, cyberwareCatalog(d.data)).length
      )
        throw new EquipmentReferenceConflict(
          "item",
          name,
          "不是独立剧情道具，义体拆件请使用已有型号",
        );
      if (!key || (narrative !== undefined && !row.evidence?.some((q) => evidenceMatches(q, name))))
        throw new EquipmentReferenceConflict("item", name, "新物件缺少包含原名的定稿引文");
      if (
        narrative !== undefined &&
        def.ability &&
        !row.evidence?.some((q) => evidenceMatches(q, def.ability ?? ""))
      )
        throw new NarrativeChangeConflictError(`物件「${name}」的用途或特征缺少定稿原文`);
      // 同一凭据不可用两个短名、来源或归属创建两份实物。
      const identity = JSON.stringify(source ? [key, source] : [key, value.origin, value.holder]);
      const previous = fresh.get(identity);
      if (!previous) {
        fresh.set(identity, row);
        return true;
      }
      if (!equalDomainValue(previous.value, value))
        throw new EquipmentReferenceConflict("item", name, "同一来源的物件定义冲突");
      d.bind("item", localId, d.resolve("item", `new:${previous.localId}`));
      d.notes.push(`同一凭据重复登记「${name}」，已沿用本轮物件`);
      return false;
    }
    const { id } = model;
    const object = objects[id];
    if (
      narrative !== undefined &&
      ![name, ...equipmentAliases("item", model)].some(
        (term) =>
          evidenceMatches(narrative, term) &&
          (!source || row.evidence?.some((q) => evidenceMatches(q, term))),
      )
    )
      throw new EquipmentReferenceConflict("item", name, "定稿没有对应物品的名称或型号");
    if (object && value.origin && value.origin !== object.origin)
      throw new EquipmentReferenceConflict("item", name, "同名实物来源不同，转交需使用原物件 id");
    if (object && narrative !== undefined && !value.origin && object.holder !== value.holder) {
      // 名称相同未必是同一实物。没有来源时，至少能从定稿核对交出者，否则要求明确 id。
      const owner = d.original("npc").npcs[object.holder];
      if (
        !owner ||
        ![owner.name, owner.alias].some((term) => term && evidenceMatches(narrative, term))
      )
        throw new EquipmentReferenceConflict(
          "item",
          name,
          "同名实物缺少原持有人或来源，需核对原物件 id",
        );
    }
    const rows = rebound.get(id) ?? [];
    const previous = rows.find(
      (old) =>
        object ||
        (old.value.holder === value.holder &&
          (old.evidence?.map(normalizeEvidenceText).sort().join("\n") ?? "") === source),
    );
    if (
      previous &&
      (previous.value.holder !== value.holder ||
        previous.value.location !== value.location ||
        previous.value.remaining !== value.remaining ||
        (previous.value.origin && value.origin && previous.value.origin !== value.origin))
    )
      throw new NarrativeChangeConflictError(`重复登记「${name}」的保管者、来源、位置或余量不一致`);
    if (!previous) rows.push(row);
    rebound.set(id, rows);
    d.bind("item", localId, id);
    d.notes.push(`「${name}」已登记，沿用 ${id}`);
    return false;
  });
  const explicit = [...updates];
  for (const [id, rows] of rebound)
    for (const { value, evidence } of rows) {
      const { holder, location, remaining } = value;
      const object = objects[id];
      if (object) {
        updates.push({
          target: { kind: "item", id },
          set: {
            holder,
            ...(location ? { location } : {}),
            ...(remaining !== undefined ? { remaining } : {}),
          },
          evidence,
        });
        continue;
      }
      if (remaining !== undefined && remaining !== models.get(id)?.charges)
        throw new NarrativeChangeConflictError(`「${id}」含独立余量，需区分实物与量产型号`);
      if (holder === "world" || holder === "consumed")
        throw new NarrativeChangeConflictError(
          `目录物品 ${id} 需明确实际去向或随身数量，不能重复建档`,
        );
      // 已交付数量以 holdings / placements 为准，不能因同一件又出现在 newItems 加两次。
      const carried = holder === "player";
      const hasQuantity = explicit.some((row) => {
        if (row.target.kind !== (carried ? "holding" : "placement")) return false;
        if (!carried && !(row.set && "holder" in row.set && row.set.holder === holder))
          return false;
        return d.resolve("item", row.target.id.replace(/^holding:player:/, "")) === id;
      });
      if (hasQuantity) continue;
      const change = { delta: { quantity: 1 }, evidence };
      if (carried) updates.push({ target: { kind: "holding", id }, ...change });
      else updates.push({ target: { kind: "placement", id }, set: { holder }, ...change });
    }
}

/** 人物档案只接受已核验的引用或以现有型号为模板的明确改装。不从描述推导新型号或数值。 */
function variantId(kind: "item" | "cyberware", owner: string, name: string): string {
  const text = `${owner}:${name}`;
  let hash = 2_166_136_261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16_777_619);
  return `npc-${kind === "item" ? "gear" : "chrome"}-${(hash >>> 0).toString(36)}`;
}

function parseVariant(raw: string) {
  const match = /^([^|（(]+?)(?:[（(](.+)[）)])?$/u.exec(raw.trim());
  return { name: match?.[1]?.trim() ?? raw.trim(), detail: match?.[2]?.trim() };
}

/** 仅在本人的卡内解析私有定义。已有定义优先，尤其不能把改装件按简称还原成量产件。 */
function resolveLoadout<T extends ItemDef | CyberwareDef>(
  d: NarrativeDraft,
  owner: string,
  kind: "item" | "cyberware",
  refs: readonly string[],
  catalog: ReadonlyMap<string, T>,
  privateDefs: readonly T[],
  derive: (def: unknown) => T,
) {
  const own = new Map(privateDefs.map((def) => [def.id, def]));
  const ids = new Set<string>();
  const lookup = (text: string) => {
    const direct = own.get(text) ?? catalog.get(text);
    if (direct) return direct;
    for (const source of [own, catalog]) {
      const hits = equipmentMatches(kind, text, source);
      if (hits.length > 1) throw new EquipmentReferenceConflict(kind, text, "同名候选不唯一");
      if (hits[0]) return hits[0];
    }
    return undefined;
  };
  for (const raw of refs) {
    const ref = raw.trim();
    if (kind === "item" && ref.startsWith("new:")) {
      ids.add(d.resolve("item", ref));
      continue;
    }
    const pipe = ref.indexOf("|");
    const custom = pipe > 0 ? ref.slice(pipe + 1) : ref;
    const { name, detail } = parseVariant(custom);
    const existing = lookup(custom) ?? lookup(name);
    if (existing && (pipe < 0 || own.has(existing.id))) {
      ids.add(existing.id);
      continue;
    }
    if (pipe < 0) {
      const shared =
        kind === "item"
          ? [...d.creates("item")].filter(
              ({ value }) =>
                foldEntityAlias(value.definition.name) === foldEntityAlias(name) &&
                (value.holder === owner ||
                  (value.holder.startsWith("new:") && d.resolve("npc", value.holder) === owner)),
            )
          : [];
      if (shared.length === 1 && shared[0]) {
        ids.add(shared[0].id);
        continue;
      }
      throw new EquipmentReferenceConflict(kind, ref, "没有唯一的目录或本人装备引用");
    }
    const base = lookup(ref.slice(0, pipe).trim());
    if (
      !base ||
      !catalog.has(base.id) ||
      (kind === "item" && d.original("inventory").objects[base.id])
    )
      throw new EquipmentReferenceConflict(kind, ref, "改装缺少有效基础型号");
    if (existing && existing.id !== base.id)
      throw new EquipmentReferenceConflict(kind, ref, "改装名与其他型号冲突");
    // 功能改装由模型明确提交；只核对定制名和细节的原文，不按动词判定。
    if (
      !detail ||
      !d.narrative ||
      !evidenceMatches(d.narrative, name) ||
      !evidenceMatches(d.narrative, detail)
    ) {
      ids.add(base.id);
      continue;
    }
    const id = variantId(kind, owner, name);
    if (catalog.has(id) || own.has(id))
      throw new EquipmentReferenceConflict(kind, ref, "定制件标识冲突");
    const art = base.art ?? ITEM_ART[base.id];
    own.set(
      id,
      derive({ ...base, id, name, ability: detail, ...(art ? { art } : {}), iconic: undefined }),
    );
    ids.add(id);
  }
  return { ids: [...ids], own };
}

export function bindNpcEquipment(d: NarrativeDraft, npc: Npc, gear?: string[], chrome?: string[]) {
  if (!gear && !chrome) return;
  npc.body ??= { gear: [], cyberware: [] };
  if (gear) {
    const { ids, own } = resolveLoadout(
      d,
      npc.id,
      "item",
      gear,
      d.itemModels,
      npc.body.itemDefs ?? [],
      (def) => ItemDefSchema.parse(def),
    );
    npc.body.gear = ids;
    const kept = ids.flatMap((id) => own.get(id) ?? []);
    if (kept.length) npc.body.itemDefs = kept;
    else delete npc.body.itemDefs;
  }
  if (chrome) {
    const catalog = cyberwareCatalog(d.data);
    const { ids, own } = resolveLoadout(
      d,
      npc.id,
      "cyberware",
      chrome,
      catalog,
      npc.body.cyberwareDefs ?? [],
      (def) => CyberwareDefSchema.parse(def),
    );
    // 抽取提交的是整套型号而非实例；沿用留存型号的精确挂点，不能把混装双眼按默认双侧重装。
    const loadout = fitNpcChrome(
      ids,
      npc.body.cyberwareMounts,
      new Map([...catalog, ...own]),
      (reason) => d.degradeToFact(`${npc.name}义体`, reason),
    );
    const before = npc.body.cyberware;
    if (
      before.length !== loadout.cyberware.length ||
      before.some((id) => !loadout.cyberware.includes(id))
    ) {
      // 装配已变，不能让后续扫描或装拆复用旧树。仅调整清单顺序时保留现有工况。
      delete npc.rig;
    }
    npc.body.cyberware = loadout.cyberware;
    if (loadout.cyberwareMounts) npc.body.cyberwareMounts = loadout.cyberwareMounts;
    else delete npc.body.cyberwareMounts;
    const kept = loadout.cyberware.flatMap((id) => own.get(id) ?? []);
    if (kept.length) npc.body.cyberwareDefs = kept;
    else delete npc.body.cyberwareDefs;
    syncCompanionParts(d.edit("cyberware"), npc, catalog);
    for (const [device, state] of Object.entries(npc.behaviorChips ?? {})) {
      if (!npc.body.cyberware.includes(device) && state.mode !== "off") {
        state.mode = "off";
        state.protocol = null;
        state.since = d.time;
        if (state.lastControl && state.lastControl.to === null) state.lastControl.to = d.time;
      }
    }
  }
}
