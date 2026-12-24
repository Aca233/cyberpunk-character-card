import {
  cyberwareRules,
  type economyRules,
  type StartCyberware,
  StartCyberwareSchema,
} from "@cp/core";
import { useState } from "react";
import { api } from "../../api/client";
import { ActionButton } from "../../ui/ActionButton";
import { Button } from "../../ui/Button";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import { ToggleCheck } from "../../ui/ToggleCheck";
import { fallbackCyberwareArtFor } from "../story/art";
import type { CyberSlot } from "../story/CyberDoll";
import styles from "./characters.module.css";
import { saveLocalCustomCyberware } from "./creator";
import { GearArtPicker } from "./GearArtPicker";

type CategoryId = cyberwareRules.CyberwareCategoryId;

const CORE_CATEGORIES: readonly CategoryId[] = [
  "chassis",
  "cyberdeck",
  "spineDrive",
  "optics",
  "arms",
  "legDrive",
  "skinArmor",
];

const EXTENSION_CATEGORIES: readonly CategoryId[] = cyberwareRules.EXTENSION_ZONE_IDS;

const GRADE_OPTIONS: readonly {
  readonly grade: cyberwareRules.CyberwareGrade;
  readonly label: string;
  readonly rarity: economyRules.Rarity;
}[] = [
  { grade: "civilian", label: "民用廉价", rarity: "common" },
  { grade: "commercial", label: "商用标准", rarity: "rare" },
  { grade: "military", label: "军用特规", rarity: "legendary" },
];

const POWER_OPTIONS: readonly { readonly value: 0 | 1 | 2 | 3; readonly label: string }[] = [
  { value: 0, label: "无源 (0)" },
  { value: 1, label: "低功耗 (⚡1)" },
  { value: 2, label: "中功耗 (⚡2)" },
  { value: 3, label: "高功耗 (⚡3)" },
];

const VOLUME_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0.5, label: "微型 (0.5)" },
  { value: 1, label: "标准 (1)" },
  { value: 2, label: "大型 (2)" },
  { value: 3, label: "重型 (3)" },
];

function gradeForRarity(rarity: economyRules.Rarity): cyberwareRules.CyberwareGrade {
  if (rarity === "legendary" || rarity === "epic") return "military";
  if (rarity === "rare" || rarity === "uncommon") return "commercial";
  return "civilian";
}

function defaultPowerForCategory(category: CategoryId): 0 | 1 | 2 | 3 {
  switch (category) {
    case "lifestyle":
    case "skinArmor":
    case "chassis":
      return 0;
    case "spineDrive":
    case "cyberdeck":
      return 2;
    default:
      return 1;
  }
}

function slotForCategory(category: CategoryId): CyberSlot {
  switch (category) {
    case "chassis":
      return "skeleton";
    case "cyberdeck":
    case "spineDrive":
      return "os";
    case "optics":
    case "sensory":
      return "eyes";
    case "arms":
      return "arms";
    case "legDrive":
      return "legs";
    case "skinArmor":
    case "lifestyle":
      return "integumentary";
    case "neural":
      return "frontalCortex";
    case "torso":
      return "circulatory";
    case "extremities":
      return "hands";
  }
}

function inferCategory(initial: StartCyberware | undefined, fallback: CategoryId): CategoryId {
  if (!initial) return fallback;
  if (initial.category) return initial.category;
  if (initial.slot) {
    return cyberwareRules.cyberwareCategoryOf({
      id: initial.id,
      name: initial.name,
      slot: initial.slot,
      ...(initial.armor ? { armor: true } : {}),
      ...(initial.accelerator ? { accelerator: true } : {}),
      ...(initial.deckProfile ? { deckProfile: initial.deckProfile } : {}),
      ...(initial.exclusiveGroup ? { exclusiveGroup: initial.exclusiveGroup } : {}),
    });
  }
  return fallback;
}

const EXTENSION_ORGAN_OPTIONS: Readonly<
  Partial<
    Record<
      CategoryId,
      readonly { readonly group: cyberwareRules.ExclusiveGroup; readonly label: string }[]
    >
  >
> = {
  torso: [
    { group: "skinStealth", label: "表皮隐匿层（与光学迷彩 / 全息伪装互斥）" },
    { group: "painOverride", label: "痛觉覆写（与疼痛编辑器 / 疼痛置换互斥）" },
    { group: "exoskeletonFrame", label: "承重外骨骼（与 Σ 外骨骼 / 负重脊柱架互斥）" },
  ],
  extremities: [{ group: "footTread", label: "足底主改（与猞猁爪 / 磁吸攀爬足互斥）" }],
  lifestyle: [{ group: "intimateCore", label: "核心亲密义体（与午夜绅士 / 午夜佳人互斥）" }],
};

/**
 * 自建义体表单（对齐 BodyRig 挂点制：工业规格 + 供电消耗 + 挂点容积，支持 AI 一键编译）：
 * - 选定解剖分类后自动推导底层原型与默认功耗；
 * - 选「外观与生活」自动锁无源（0 功耗）。
 */
export function CustomCyberwareForm({
  category: initialCategory,
  initial,
  onAccept,
  onCancel,
}: {
  readonly category: CategoryId;
  readonly initial?: StartCyberware;
  readonly onAccept: (item: StartCyberware, options: { readonly equip: boolean }) => void;
  readonly onCancel: () => void;
}) {
  const editing = Boolean(initial);
  const [category, setCategory] = useState<CategoryId>(() =>
    inferCategory(initial, initialCategory),
  );
  const [name, setName] = useState(() => initial?.name ?? "");
  const [ability, setAbility] = useState(() => initial?.ability ?? initial?.summary ?? "");
  const [grade, setGrade] = useState<cyberwareRules.CyberwareGrade>(
    () => initial?.grade ?? (initial?.rarity ? gradeForRarity(initial.rarity) : "commercial"),
  );
  // 「登场」开关：默认登场——查尔斯·巴克斯的地下诊所有售、可能被 NPC 装着；关掉则只随卡面与开局义体存在
  const [worldSpawn, setWorldSpawn] = useState(() =>
    initial ? initial.worldSpawn === true : true,
  );
  const [extraArmor, setExtraArmor] = useState(() => Boolean(initial?.armor));
  const [activeBoost, setActiveBoost] = useState(() =>
    initial ? Boolean(initial.accelerator) : initialCategory === "spineDrive",
  );
  const [capacityCore, setCapacityCore] = useState(
    () => initial?.exclusiveGroup === "capacityCore",
  );
  const [armSide, setArmSide] = useState<cyberwareRules.ArmSide>(() => initial?.armSide ?? "both");
  const [organGroup, setOrganGroup] = useState<"" | cyberwareRules.ExclusiveGroup>(() =>
    initial?.exclusiveGroup &&
    cyberwareRules.EXTENSION_EXCLUSIVE_GROUPS.includes(initial.exclusiveGroup)
      ? initial.exclusiveGroup
      : "",
  );
  const [art, setArt] = useState<string | undefined>(() => initial?.art);
  const [customImage, setCustomImage] = useState<string | undefined>(() => initial?.customImage);
  const [archetypeId, setArchetypeId] = useState<string | undefined>(() => initial?.archetypeId);
  const [powerDraw, setPowerDraw] = useState<0 | 1 | 2 | 3>(() =>
    initial?.powerDraw !== undefined ? initial.powerDraw : defaultPowerForCategory(initialCategory),
  );
  const [volumeCost, setVolumeCost] = useState<number>(() => initial?.volumeCost ?? 1);
  const [inspiration, setInspiration] = useState("");
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);

  const runAiCompile = async () => {
    const text = inspiration.trim();
    if (text.length < 4 || generating) return;
    setGenerating(true);
    setGenError(null);
    try {
      const { cyberware: draft } = await api.generateCyberwareDraft({
        inspiration: text,
        ...(name.trim() ? { existingName: name.trim() } : {}),
      });
      setName(draft.name);
      if (draft.category) setCategory(draft.category);
      if (draft.grade) setGrade(draft.grade);
      else if (draft.rarity) setGrade(gradeForRarity(draft.rarity));
      setAbility(draft.ability ?? "");
      setExtraArmor(Boolean(draft.armor));
      setActiveBoost(Boolean(draft.accelerator || draft.activeDrive));
      setArchetypeId(draft.archetypeId);
      if (draft.powerDraw !== undefined) setPowerDraw(draft.powerDraw);
      if (draft.volumeCost !== undefined) setVolumeCost(draft.volumeCost);
    } catch (err) {
      setGenError(err instanceof Error ? err.message : "AI 义体编译失败，请重试");
    } finally {
      setGenerating(false);
    }
  };

  const applyIntimatePreset = () => {
    setCategory("lifestyle");
    setPowerDraw(0);
    setVolumeCost(0.5);
    setArchetypeId("intimate_rebuild");
    setOrganGroup("intimateCore");
  };

  const handleCategoryChange = (next: CategoryId) => {
    setCategory(next);
    if (!editing) {
      setPowerDraw(defaultPowerForCategory(next));
    } else if (next === "lifestyle") {
      setPowerDraw(0);
    }
    if (next === "spineDrive") {
      setActiveBoost(true);
      setCapacityCore(false);
    } else {
      setCapacityCore(false);
      if (next !== "neural") setActiveBoost(false);
    }
    const allowed = EXTENSION_ORGAN_OPTIONS[next] ?? [];
    if (organGroup && !allowed.some((opt) => opt.group === organGroup)) {
      setOrganGroup("");
    }
  };

  const isLifestyle = category === "lifestyle";
  const slot = slotForCategory(category);
  const mappedRarity: economyRules.Rarity =
    GRADE_OPTIONS.find((g) => g.grade === grade)?.rarity ?? "rare";
  const effectivePower: 0 | 1 | 2 | 3 = isLifestyle ? 0 : powerDraw;

  const exclusiveGroup: cyberwareRules.ExclusiveGroup | undefined =
    category === "chassis"
      ? "fullBorg"
      : category === "cyberdeck"
        ? "cyberdeck"
        : category === "spineDrive"
          ? capacityCore
            ? "capacityCore"
            : "spineDrive"
          : category === "optics"
            ? "optics"
            : category === "arms"
              ? "armMount"
              : category === "legDrive"
                ? "legDrive"
                : category === "skinArmor"
                  ? "skinArmor"
                  : organGroup || undefined;

  const isArmor = category === "skinArmor" || (category === "torso" && extraArmor);
  const isAccelerator =
    (category === "spineDrive" && !capacityCore && activeBoost) ||
    (category === "neural" && activeBoost);
  const isDeck = category === "cyberdeck";

  const candidate: StartCyberware = {
    id: initial?.id ?? `custom-cw-${Date.now().toString(36)}`,
    name: name.trim(),
    slot,
    category,
    rarity: mappedRarity,
    grade,
    worldSpawn,
    humanityCost: 0,
    ability: ability.trim() || "自定义义体模块",
    ...(isArmor ? { armor: true } : {}),
    ...(isAccelerator ? { accelerator: true } : {}),
    ...(isDeck ? { deckProfile: "自定义网络接入仓" } : {}),
    ...(exclusiveGroup ? { exclusiveGroup } : {}),
    ...(category === "arms" ? { armSide } : {}),
    ...(archetypeId ? { archetypeId } : {}),
    powerDraw: effectivePower,
    volumeCost,
    ...(art ? { art } : {}),
    ...(customImage ? { customImage } : {}),
    custom: true,
    packId: initial?.packId ?? "local",
  };
  const valid = name.trim().length > 0 && StartCyberwareSchema.safeParse(candidate).success;

  const submit = (equip: boolean) => {
    saveLocalCustomCyberware(candidate);
    onAccept(candidate, { equip });
  };

  const organChoices = EXTENSION_ORGAN_OPTIONS[category] ?? [];

  return (
    <div className={styles.customForm}>
      <CellFrame />
      <div className={styles.customFormHead}>
        <strong className={styles.customFormTitle}>
          {editing ? "编辑自创义体" : "新建自创义体"} ·{" "}
          {cyberwareRules.CYBERWARE_CATEGORY_LABELS[category]}
        </strong>
        <div style={{ display: "flex", gap: 6 }}>
          <ActionButton onClick={applyIntimatePreset}>私密 / 感官预设</ActionButton>
          <ActionButton onClick={onCancel}>返回货架</ActionButton>
        </div>
      </div>

      {/* AI 灵感起草（挂点编译器 + 物理守恒 Clamp 护栏） */}
      <div className={styles.field}>
        <span>AI 灵感起草（自动匹配挂点原型并锁定供电/容积物理下限）</span>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <div style={{ flex: 1 }}>
            <FrameBox className={styles.compactBox}>
              <input
                value={inspiration}
                placeholder="一句脑洞：如“带热能剪线爪的机械尾巴”“黑市双人感官同步亲密改造”…"
                onChange={(e) => setInspiration(e.target.value)}
              />
            </FrameBox>
          </div>
          <Button
            small
            primary
            disabled={generating || inspiration.trim().length < 4}
            onClick={() => void runAiCompile()}
          >
            {generating ? "编译中…" : "AI 编译起草"}
          </Button>
        </div>
        {genError && <small style={{ color: "var(--cp-red)" }}>{genError}</small>}
      </div>

      {/* 第一行：义体名称 + 归属定位 */}
      <div className={styles.customFormGrid}>
        <label className={styles.field}>
          <span>
            义体名称
            <small>{name.length} / 40</small>
          </span>
          <FrameBox className={styles.compactBox}>
            <input
              maxLength={40}
              value={name}
              placeholder="例如：黑市微声纹变声器、定制热能义臂、双人共感神经桥…"
              onChange={(e) => setName(e.target.value)}
            />
          </FrameBox>
        </label>

        <label className={styles.field}>
          <span>归属定位</span>
          <FrameBox className={styles.compactBox}>
            <select
              value={category}
              aria-label="选择义体归属定位"
              onChange={(e) => handleCategoryChange(e.target.value as CategoryId)}
            >
              <optgroup label="主干与核心部件">
                {CORE_CATEGORIES.map((id) => (
                  <option key={id} value={id}>
                    {cyberwareRules.CYBERWARE_CATEGORY_LABELS[id]}
                  </option>
                ))}
              </optgroup>
              <optgroup label="外围与功能模块">
                {EXTENSION_CATEGORIES.map((id) => (
                  <option key={id} value={id}>
                    {cyberwareRules.CYBERWARE_CATEGORY_LABELS[id]}
                    {id === "lifestyle" ? "（无源）" : ""}
                  </option>
                ))}
              </optgroup>
            </select>
          </FrameBox>
        </label>
      </div>

      {/* 第二行：工业规格 + 供电消耗 + 挂点容积 */}
      <div className={styles.field}>
        <span>工业规格</span>
        <fieldset className={styles.shelfFilter} aria-label="自创义体工业规格">
          {GRADE_OPTIONS.map((opt) => (
            <button
              key={opt.grade}
              type="button"
              className={styles.rarityPickBtn}
              data-rarity={opt.rarity}
              aria-pressed={grade === opt.grade}
              onClick={() => setGrade(opt.grade)}
            >
              {opt.label}
            </button>
          ))}
        </fieldset>
      </div>

      <div className={styles.toggleRow}>
        <ToggleCheck checked={worldSpawn} aria-label="登场：夜之城流通" onChange={setWorldSpawn} />
        <span>
          登场：夜之城流通
          <small>
            ——黑市义体医生处有售（按工业规格计黑市价）、可能被 NPC
            装着；关掉则只随卡面与开局义体存在
          </small>
        </span>
      </div>

      <div className={styles.field}>
        <span>
          供电消耗
          <small>
            {isLifestyle
              ? "外观与生活件固定无源（0 功耗）"
              : `当前 ${effectivePower > 0 ? `⚡${effectivePower}` : "无源（0）"}（超限不拦手术，自动待机休眠）`}
          </small>
        </span>
        {!isLifestyle && (
          <div className={styles.shelfFilter}>
            {POWER_OPTIONS.map((opt) => (
              <Button
                key={opt.value}
                small
                pressed={effectivePower === opt.value}
                onClick={() => setPowerDraw(opt.value)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        )}
      </div>

      <div className={styles.field}>
        <span>
          挂点容积
          <small>占用解剖挂点仓室空间（当前 {volumeCost}）</small>
        </span>
        <div className={styles.shelfFilter}>
          {VOLUME_OPTIONS.map((opt) => (
            <Button
              key={opt.value}
              small
              pressed={volumeCost === opt.value}
              onClick={() => setVolumeCost(opt.value)}
            >
              {opt.label}
            </Button>
          ))}
        </div>
      </div>

      <GearArtPicker
        group="cyberware"
        subGroup={category}
        fallbackArt={fallbackCyberwareArtFor({ category, slot })}
        art={art}
        customImage={customImage}
        onChange={(next) => {
          setArt(next.art);
          setCustomImage(next.customImage);
        }}
      />

      {/* 第三行：效果与限制说明 */}
      <label className={styles.field}>
        <span>
          实际效果与限制说明（写给叙事与裁决模型）
          <small>{ability.length} / 200</small>
        </span>
        <FrameBox className={styles.inputBox}>
          <textarea
            rows={2}
            maxLength={200}
            value={ability}
            placeholder="写清楚装上后能做到什么、在哪些场景生效、有什么现实代价或局限……"
            onChange={(e) => setAbility(e.target.value)}
          />
        </FrameBox>
      </label>

      {/* 第四行：按定位收起的精简机制选项（零后台黑话） */}
      {category === "arms" && (
        <div className={styles.field}>
          <span>默认装配侧别</span>
          <fieldset className={styles.shelfFilter} aria-label="手臂默认装配侧别">
            {(["both", "left", "right"] as const).map((side) => (
              <Button key={side} small pressed={armSide === side} onClick={() => setArmSide(side)}>
                {cyberwareRules.ARM_SIDE_LABELS[side]}
                {side === "both" ? "（100% 承载）" : "（60% 承载）"}
              </Button>
            ))}
          </fieldset>
        </div>
      )}

      {category === "spineDrive" && (
        <div className={styles.field}>
          <span>脊柱主控类型</span>
          <fieldset className={styles.shelfFilter} aria-label="脊柱主控类型">
            <Button
              small
              pressed={!capacityCore && activeBoost}
              onClick={() => {
                setCapacityCore(false);
                setActiveBoost(true);
              }}
            >
              主动加速 / 狂暴（解锁爆发按钮）
            </Button>
            <Button
              small
              pressed={!capacityCore && !activeBoost}
              onClick={() => {
                setCapacityCore(false);
                setActiveBoost(false);
              }}
            >
              常驻被动脊柱主驱
            </Button>
            <Button
              small
              pressed={capacityCore}
              onClick={() => {
                setCapacityCore(true);
                setActiveBoost(false);
              }}
            >
              神经扩容模组（弃接入仓换 +20 上限）
            </Button>
          </fieldset>
        </div>
      )}

      {category === "neural" && (
        <div className={styles.field}>
          <span>联动机制（可选）</span>
          <fieldset className={styles.shelfFilter}>
            <Button small pressed={activeBoost} onClick={() => setActiveBoost((v) => !v)}>
              {activeBoost ? "✓ 解锁输入框主动加速按钮" : "解锁输入框主动加速按钮"}
            </Button>
          </fieldset>
        </div>
      )}

      {category === "torso" && (
        <div className={styles.field}>
          <span>联动机制（可选）</span>
          <fieldset className={styles.shelfFilter}>
            <Button small pressed={extraArmor} onClick={() => setExtraArmor((v) => !v)}>
              {extraArmor ? "✓ 提供额外护甲防护" : "提供额外护甲防护"}
            </Button>
          </fieldset>
        </div>
      )}

      {organChoices.length > 0 && (
        <label className={styles.field}>
          <span>同类器官替换（可选，仅在同器官只能装 1 件时选择）</span>
          <FrameBox className={styles.compactBox}>
            <select
              value={organGroup}
              aria-label="选择同类器官替换关系"
              onChange={(e) => setOrganGroup(e.target.value as "" | cyberwareRules.ExclusiveGroup)}
            >
              <option value="">不与其他扩展件互斥</option>
              {organChoices.map((opt) => (
                <option key={opt.group} value={opt.group}>
                  {opt.label}
                </option>
              ))}
            </select>
          </FrameBox>
        </label>
      )}

      <div className={styles.customFormActions}>
        <Button small onClick={onCancel}>
          取消
        </Button>
        <Button small disabled={!valid} onClick={() => submit(false)}>
          {editing ? "仅保存修改" : "仅存入自创库"}
        </Button>
        <Button small primary disabled={!valid} onClick={() => submit(true)}>
          {editing ? "保存并更新装配" : "保存并装上"}
        </Button>
      </div>
    </div>
  );
}
