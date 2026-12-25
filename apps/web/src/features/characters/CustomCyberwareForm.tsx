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
type BilateralScope = "both" | "left" | "right";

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
  { value: 0.2, label: "超微 (0.2)" },
  { value: 0.5, label: "微型 (0.5)" },
  { value: 1, label: "标准 (1)" },
  { value: 1.5, label: "加长 (1.5)" },
  { value: 2, label: "大型 (2)" },
  { value: 3, label: "重型 (3)" },
];

const MOUNT_KIND_LABELS: Readonly<Record<cyberwareRules.MountKind, string>> = {
  exclusive: "独占",
  layer: "表层",
  bay: "模块舱",
  aux: "附着位",
};

const QUICK_INSPIRATIONS: Readonly<Record<string, readonly string[]>> = {
  pelvis: ["尾椎可伸缩机械抓钩尾", "盆底双人共感神经调谐器", "骨盆高冲击减震锚座"],
  tail: ["尾端高压电弧剪线爪", "尾端隐蔽数据探针"],
  fbc: ["极简液态铬合金拟人机身", "四足重装异形战斗机架"],
  arms: ["前臂隐蔽电磁霰弹发射器", "精密拆弹与急救多轴义手"],
  head_brain: ["黑市反追踪神经诱饵芯片", "潜网超频液冷协处理器"],
  eyes: ["微表情测谎与声纹光学义眼", "穿雾热感狙击辅助义眼"],
  spine: ["低发热潜行瞬步脊柱主驱", "背部折叠无人机外挂架"],
  torso: ["肋下防扫描微型急救注射舱", "体内高压储能燃料电池"],
  legs: ["静音磁吸攀墙足底模组", "小腿隐藏式快拔手枪暗格"],
  face_sense: ["声纹伪造与防毒过滤下颌", "定向窃听与枪声降噪耳蜗"],
  any: ["随情绪变色的仿生光纹皮", "指尖恒温与全息触觉微网"],
};

function gradeForRarity(rarity: economyRules.Rarity): cyberwareRules.CyberwareGrade {
  if (rarity === "legendary" || rarity === "epic") return "military";
  if (rarity === "rare" || rarity === "uncommon") return "commercial";
  return "civilian";
}

function categoryAndSlotForSelection(
  groupId: string,
  mountId: string,
  archetypeId: string,
): {
  readonly category: CategoryId;
  readonly slot: CyberSlot;
  readonly defaultExclusiveGroup?: cyberwareRules.ExclusiveGroup | undefined;
} {
  const arch = cyberwareRules.archetypeOf(archetypeId);
  if (groupId === "fbc" || mountId === "chassis_frame" || arch?.fbcChassis) {
    return { category: "chassis", slot: "skeleton", defaultExclusiveGroup: "fullBorg" };
  }
  if (archetypeId.startsWith("cyberdeck")) {
    return { category: "cyberdeck", slot: "os", defaultExclusiveGroup: "cyberdeck" };
  }
  if (archetypeId === "sandevistan_spine" || archetypeId === "berserk_spine") {
    return { category: "spineDrive", slot: "os", defaultExclusiveGroup: "spineDrive" };
  }
  if (archetypeId === "neural_buffer_bridge") {
    return { category: "neural", slot: "frontalCortex" };
  }
  if (groupId === "head_brain") {
    return { category: "neural", slot: "frontalCortex" };
  }
  if (groupId === "eyes") {
    if (mountId === "eyeball") {
      return { category: "optics", slot: "eyes", defaultExclusiveGroup: "optics" };
    }
    return { category: "optics", slot: "eyes" };
  }
  if (groupId === "face_sense") {
    return { category: "sensory", slot: "eyes" };
  }
  if (groupId === "spine") {
    if (mountId === "spine_core") {
      return { category: "spineDrive", slot: "os", defaultExclusiveGroup: "spineDrive" };
    }
    return { category: "torso", slot: "skeleton" };
  }
  if (groupId === "arms") {
    if (mountId === "arm_frame") {
      return { category: "arms", slot: "arms", defaultExclusiveGroup: "armMount" };
    }
    if (mountId === "subdermal" || mountId === "skin") {
      return { category: "skinArmor", slot: "integumentary" };
    }
    if (mountId === "aux") {
      return { category: "lifestyle", slot: "integumentary" };
    }
    return { category: "extremities", slot: "hands" };
  }
  if (groupId === "legs") {
    if (mountId === "leg_frame") {
      return { category: "legDrive", slot: "legs", defaultExclusiveGroup: "legDrive" };
    }
    if (mountId === "subdermal" || mountId === "skin") {
      return { category: "skinArmor", slot: "integumentary" };
    }
    if (mountId === "aux") {
      return { category: "lifestyle", slot: "integumentary" };
    }
    return { category: "extremities", slot: "legs" };
  }
  if (groupId === "pelvis") {
    if (mountId === "intimate_front") {
      return {
        category: "lifestyle",
        slot: "integumentary",
        defaultExclusiveGroup: "intimateCore",
      };
    }
    if (mountId === "intimate_mod" || mountId === "aux") {
      return { category: "lifestyle", slot: "integumentary" };
    }
    if (mountId === "subdermal" || mountId === "skin") {
      return { category: "skinArmor", slot: "integumentary" };
    }
    return { category: "torso", slot: "skeleton" };
  }
  if (groupId === "tail") {
    return { category: "extremities", slot: "skeleton" };
  }
  if (groupId === "any") {
    return { category: "lifestyle", slot: "integumentary" };
  }
  // torso
  if (mountId === "subdermal" || mountId === "skin") {
    return {
      category: "skinArmor",
      slot: "integumentary",
      ...(mountId === "skin" && archetypeId === "skin_stealth_weave"
        ? { defaultExclusiveGroup: "skinStealth" as const }
        : { defaultExclusiveGroup: "skinArmor" as const }),
    };
  }
  if (mountId === "aux") {
    return { category: "lifestyle", slot: "integumentary" };
  }
  return { category: "torso", slot: "circulatory" };
}

function defaultGroupForCategory(category: CategoryId): string {
  switch (category) {
    case "chassis":
      return "fbc";
    case "cyberdeck":
    case "neural":
      return "head_brain";
    case "optics":
      return "eyes";
    case "sensory":
      return "face_sense";
    case "spineDrive":
      return "spine";
    case "arms":
    case "extremities":
      return "arms";
    case "legDrive":
      return "legs";
    case "lifestyle":
      return "pelvis";
    default:
      return "torso";
  }
}

const FALLBACK_MOUNT: cyberwareRules.CustomMountOption = {
  mountId: "aux",
  label: "微创附着位",
  kind: "aux",
  operation: "surgical",
  defaultArchetypeId: "cosmetic_aux",
  archetypeIds: ["cosmetic_aux"],
};

const FALLBACK_GROUP: cyberwareRules.CustomNodeGroup = {
  id: "torso",
  label: "躯干脏器与骨骼外壳",
  nodeIds: ["torso"],
  mounts: [FALLBACK_MOUNT],
};

function firstMountOf(group: cyberwareRules.CustomNodeGroup): cyberwareRules.CustomMountOption {
  return group.mounts[0] ?? FALLBACK_MOUNT;
}

function resolveInitialPlacement(
  initial: StartCyberware | undefined,
  initialCategory: CategoryId,
  initialNodeId?: string,
  initialMountId?: string,
): {
  readonly groupId: string;
  readonly mountId: string;
  readonly bilateral: BilateralScope;
  readonly archetypeId: string;
} {
  if (initial) {
    const initialArch = initial.archetypeId
      ? cyberwareRules.archetypeOf(initial.archetypeId)
      : undefined;
    const seedNode =
      initial.allowedNodes?.[0] ??
      initial.nodeId ??
      initialArch?.allowedNodes[0] ??
      defaultGroupForCategory(initial.category ?? initialCategory);
    const seedMount = initial.mountId ?? initialArch?.mountId;
    const entry = seedMount ? cyberwareRules.findMountCatalogEntry(seedNode, seedMount) : null;
    const group = entry?.group ?? cyberwareRules.findMountCatalogGroup(seedNode, seedMount);
    const mount =
      entry?.mount ??
      (seedMount ? group.mounts.find((m) => m.mountId === seedMount) : undefined) ??
      firstMountOf(group);
    let bilateral: BilateralScope = "both";
    if (group.bilateral) {
      if (initial.allowedNodes?.length === 1) {
        bilateral = initial.allowedNodes[0] === group.bilateral[1] ? "right" : "left";
      } else if (
        !initial.allowedNodes?.length &&
        (initial.armSide === "left" || initial.armSide === "right")
      ) {
        bilateral = initial.armSide;
      }
    }
    const archId =
      initial.archetypeId && cyberwareRules.archetypeOf(initial.archetypeId)
        ? initial.archetypeId
        : mount.defaultArchetypeId;
    return { groupId: group.id, mountId: mount.mountId, bilateral, archetypeId: archId };
  }

  const seedGroup = initialNodeId
    ? cyberwareRules.findMountCatalogGroup(initialNodeId, initialMountId)
    : cyberwareRules.findMountCatalogGroup(defaultGroupForCategory(initialCategory));
  const seedMount =
    (initialMountId ? seedGroup.mounts.find((m) => m.mountId === initialMountId) : undefined) ??
    firstMountOf(seedGroup);
  let bilateral: BilateralScope = "both";
  if (seedGroup.bilateral && initialNodeId) {
    if (initialNodeId === seedGroup.bilateral[0] || initialNodeId === seedGroup.bilateral[1]) {
      bilateral = "both";
    }
  }
  return {
    groupId: seedGroup.id,
    mountId: seedMount.mountId,
    bilateral,
    archetypeId: seedMount.defaultArchetypeId,
  };
}

/**
 * 自建义体表单（对齐 BodyRig 全量挂点拓扑 + LLM 灵感生成）：
 * - 支持 AI 一键按灵感生成（可选「锁定当前所选挂点」或「由 AI 自动匹配挂点」）；
 * - 支持自由自定义全部解剖部位（含骨盆枢纽全部 7 个挂点、机械尾、FBC 底盘、派生子挂点与全身通用微创位）。
 */
export function CustomCyberwareForm({
  rig,
  fbcWarning,
  category: initialCategory,
  initialNodeId,
  initialMountId,
  initial,
  onAccept,
  onCancel,
}: {
  readonly rig: cyberwareRules.BodyRig;
  readonly fbcWarning: string | null;
  readonly category: CategoryId;
  readonly initialNodeId?: string | undefined;
  readonly initialMountId?: string | undefined;
  readonly initial?: StartCyberware;
  readonly onAccept: (item: StartCyberware, options: { readonly equip: boolean }) => void;
  readonly onCancel: () => void;
}) {
  const editing = Boolean(initial);
  const initPlace = resolveInitialPlacement(
    initial,
    initialCategory,
    initialNodeId,
    initialMountId,
  );

  const [groupId, setGroupId] = useState<string>(initPlace.groupId);
  const [mountId, setMountId] = useState<string>(initPlace.mountId);
  const [bilateral, setBilateral] = useState<BilateralScope>(initPlace.bilateral);
  const [archetypeId, setArchetypeId] = useState<string>(initPlace.archetypeId);

  const initArch = cyberwareRules.archetypeOf(initPlace.archetypeId);
  const [name, setName] = useState(() => initial?.name ?? "");
  const [ability, setAbility] = useState(() => initial?.ability ?? initial?.summary ?? "");
  const [grade, setGrade] = useState<cyberwareRules.CyberwareGrade>(
    () => initial?.grade ?? (initial?.rarity ? gradeForRarity(initial.rarity) : "commercial"),
  );
  // 「登场」开关：默认登场——黑市义体医生处有售、可能被 NPC 装着；关掉则只随卡面与开局义体存在
  const [worldSpawn, setWorldSpawn] = useState(() =>
    initial ? initial.worldSpawn === true : true,
  );
  const [extraArmor, setExtraArmor] = useState(() =>
    initial ? Boolean(initial.armor) : Boolean(initArch?.armorLayer),
  );
  const [activeBoost, setActiveBoost] = useState(() =>
    initial ? Boolean(initial.accelerator || initial.activeDrive) : Boolean(initArch?.activeDrive),
  );
  const [art, setArt] = useState<string | undefined>(() => initial?.art);
  const [customImage, setCustomImage] = useState<string | undefined>(() => initial?.customImage);
  const [powerDraw, setPowerDraw] = useState<0 | 1 | 2 | 3>(() =>
    initial?.powerDraw !== undefined ? initial.powerDraw : (initArch?.defaultPower ?? 0),
  );
  const [volumeCost, setVolumeCost] = useState<number>(() =>
    initial?.volumeCost !== undefined ? initial.volumeCost : (initArch?.defaultVolume ?? 1),
  );

  // AI 生成状态与高级参数折叠
  const [inspiration, setInspiration] = useState("");
  const [lockMountForAi, setLockMountForAi] = useState<boolean>(() => Boolean(initialMountId));
  const [showAdvanced, setShowAdvanced] = useState<boolean>(() => editing);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genNotice, setGenNotice] = useState<string | null>(null);

  const activeGroup =
    cyberwareRules.BODY_MOUNT_CATALOG.find((g) => g.id === groupId) ??
    cyberwareRules.BODY_MOUNT_CATALOG[4] ??
    FALLBACK_GROUP;
  const activeMount =
    activeGroup.mounts.find((m) => m.mountId === mountId) ?? firstMountOf(activeGroup);
  const activeArch =
    cyberwareRules.archetypeOf(archetypeId) ??
    cyberwareRules.archetypeOf(activeMount.defaultArchetypeId);

  const applyArchetypeDefaults = (nextArchId: string) => {
    setArchetypeId(nextArchId);
    const arch = cyberwareRules.archetypeOf(nextArchId);
    if (!arch) return;
    setPowerDraw(arch.defaultPower);
    setVolumeCost(arch.defaultVolume);
    setExtraArmor(Boolean(arch.armorLayer));
    setActiveBoost(Boolean(arch.activeDrive));
  };

  const handleGroupChange = (nextGroupId: string) => {
    const nextGroup =
      cyberwareRules.BODY_MOUNT_CATALOG.find((g) => g.id === nextGroupId) ?? activeGroup;
    const nextMount = firstMountOf(nextGroup);
    setGroupId(nextGroup.id);
    setMountId(nextMount.mountId);
    setBilateral("both");
    applyArchetypeDefaults(nextMount.defaultArchetypeId);
  };

  const handleMountChange = (nextMountId: string) => {
    const nextMount = activeGroup.mounts.find((m) => m.mountId === nextMountId);
    if (!nextMount) return;
    setMountId(nextMount.mountId);
    applyArchetypeDefaults(nextMount.defaultArchetypeId);
  };

  const resolvedTargetNodeId = (): string => {
    if (activeGroup.id === "fbc") return "fbc";
    if (activeGroup.id === "any") return "*";
    if (activeGroup.bilateral) {
      if (bilateral === "right") return activeGroup.bilateral[1];
      return activeGroup.bilateral[0];
    }
    return activeGroup.nodeIds[0] ?? "torso";
  };

  const resolvedAllowedNodes = (): readonly string[] => {
    if (activeGroup.id === "fbc") return ["torso"];
    if (activeGroup.id === "any") return ["*"];
    if (activeGroup.bilateral) {
      if (bilateral === "left") return [activeGroup.bilateral[0]];
      if (bilateral === "right") return [activeGroup.bilateral[1]];
      return [...activeGroup.bilateral];
    }
    return [...activeGroup.nodeIds];
  };

  const runAiGenerate = async (overrideText?: string) => {
    const text = (overrideText ?? inspiration).trim();
    if (text.length < 2 || generating) return;
    setGenerating(true);
    setGenError(null);
    setGenNotice(null);
    try {
      const targetNode = resolvedTargetNodeId();
      const { cyberware: draft } = await api.generateCyberwareDraft({
        inspiration: text,
        targetNodeId: targetNode,
        targetMountId: activeMount.mountId,
        lockMount: lockMountForAi,
        ...(lockMountForAi ? { archetypeId } : {}),
        ...(name.trim() ? { existingName: name.trim() } : {}),
      });
      setName(draft.name);
      setAbility(draft.ability ?? "");
      if (draft.grade) setGrade(draft.grade);
      else if (draft.rarity) setGrade(gradeForRarity(draft.rarity));
      setExtraArmor(Boolean(draft.armor));
      setActiveBoost(Boolean(draft.accelerator || draft.activeDrive));
      if (draft.powerDraw !== undefined) setPowerDraw(draft.powerDraw);
      if (draft.volumeCost !== undefined) setVolumeCost(draft.volumeCost);
      if (draft.art) setArt(draft.art);

      const nextPlace = resolveInitialPlacement(draft, draft.category ?? initialCategory);
      setGroupId(nextPlace.groupId);
      setMountId(nextPlace.mountId);
      setBilateral(nextPlace.bilateral);
      setArchetypeId(nextPlace.archetypeId);

      const matchedGroup = cyberwareRules.BODY_MOUNT_CATALOG.find(
        (g) => g.id === nextPlace.groupId,
      );
      const matchedMount = matchedGroup?.mounts.find((m) => m.mountId === nextPlace.mountId);
      setGenNotice(
        `✦ AI 已生成「${draft.name}」并匹配至「${matchedGroup?.label ?? nextPlace.groupId} · ${matchedMount?.label ?? nextPlace.mountId}」，下方可自由调整后保存`,
      );
    } catch (err) {
      setGenError(err instanceof Error ? err.message : "AI 义体生成失败，请检查辅助模型连接后重试");
    } finally {
      setGenerating(false);
    }
  };

  const { category, slot, defaultExclusiveGroup } = categoryAndSlotForSelection(
    activeGroup.id,
    activeMount.mountId,
    archetypeId,
  );
  const mappedRarity: economyRules.Rarity =
    GRADE_OPTIONS.find((g) => g.grade === grade)?.rarity ?? "rare";
  const isFbc = activeGroup.id === "fbc" || Boolean(activeArch?.fbcChassis);
  const isArmor = Boolean(activeArch?.armorLayer) || extraArmor;
  const activeDrive: cyberwareRules.ActiveDriveKind | undefined =
    activeArch?.activeDrive ??
    (activeBoost && category === "spineDrive" ? "sandevistan" : undefined);
  const isAccelerator =
    activeDrive === "sandevistan" ||
    (activeBoost && (category === "spineDrive" || category === "neural"));
  const isDeck = category === "cyberdeck";
  const allowedNodes = resolvedAllowedNodes();
  const primaryNodeId =
    isFbc || allowedNodes[0] === "*"
      ? "torso"
      : activeGroup.bilateral && bilateral === "right"
        ? activeGroup.bilateral[1]
        : (allowedNodes[0] ?? "torso");
  const armSide: cyberwareRules.ArmSide | undefined =
    activeGroup.id === "arms" && activeMount.mountId === "arm_frame" ? bilateral : undefined;

  const candidate: StartCyberware = {
    id: initial?.id ?? `custom-cw-${Date.now().toString(36)}`,
    name: name.trim(),
    slot,
    category,
    rarity: isFbc && grade === "military" ? "legendary" : mappedRarity,
    grade,
    worldSpawn,
    humanityCost: category === "lifestyle" ? 0 : isFbc ? 14 : powerDraw * 3,
    ability: ability.trim() || "自定义义体模块",
    archetypeId,
    nodeId: primaryNodeId,
    mountId: activeMount.mountId,
    allowedNodes: [...allowedNodes],
    powerDraw,
    volumeCost,
    ...(isArmor ? { armor: true } : {}),
    ...(isAccelerator ? { accelerator: true } : {}),
    ...(activeDrive ? { activeDrive } : {}),
    ...(isDeck ? { deckProfile: "自定义网络接入仓" } : {}),
    ...(defaultExclusiveGroup ? { exclusiveGroup: defaultExclusiveGroup } : {}),
    ...(armSide ? { armSide, defaultArmSide: armSide } : {}),
    ...(art ? { art } : {}),
    ...(customImage ? { customImage } : {}),
    custom: true,
    packId: initial?.packId ?? "local",
  };
  const installed = initial ? Object.values(rig.items).filter((i) => i.modelId === initial.id) : [];
  const incompatible = installed.find(
    (i) =>
      i.mountId !== activeMount.mountId ||
      (!allowedNodes.includes("*") && !allowedNodes.includes(i.nodeId)) ||
      (rig.chassisType !== "human" && activeArch?.carrierScope === "organic_only"),
  );
  const valid =
    !incompatible && name.trim().length > 0 && StartCyberwareSchema.safeParse(candidate).success;

  const submit = (equip: boolean) => {
    if (!valid) return;
    saveLocalCustomCyberware(candidate);
    onAccept(candidate, { equip });
  };

  return (
    <div className={styles.customForm}>
      <CellFrame />
      <div className={styles.customFormHead}>
        <strong className={styles.customFormTitle}>
          {editing ? "编辑自创义体" : "新建自创义体"} · {activeGroup.label} · {activeMount.label}
        </strong>
        <ActionButton onClick={onCancel}>返回货架</ActionButton>
      </div>

      {/* LLM 灵感生成区（与自建装备统一体验，支持锁定当前挂点、快捷灵感标签与 Ctrl+Enter 提交） */}
      <div className={styles.customDraft}>
        <label className={styles.field}>
          <span>AI 灵感生成（写 2 字以上即可，Ctrl+Enter 直接生成）</span>
          <FrameBox className={styles.inputBox}>
            <textarea
              rows={2}
              maxLength={800}
              value={inspiration}
              placeholder="例如：尾椎机械尾、盆底共感模组、隐蔽电磁腕炮、四足 FBC 机架……"
              onChange={(e) => setInspiration(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void runAiGenerate();
                }
              }}
            />
          </FrameBox>
        </label>
        {(QUICK_INSPIRATIONS[activeGroup.id] ?? QUICK_INSPIRATIONS.any) && (
          <fieldset className={styles.mpCompactMountBar} aria-label="快捷灵感参考">
            {(QUICK_INSPIRATIONS[activeGroup.id] ?? QUICK_INSPIRATIONS.any ?? []).map((idea) => (
              <button
                key={idea}
                type="button"
                className={styles.mpMountPill}
                disabled={generating}
                onClick={() => setInspiration(idea)}
              >
                + {idea}
              </button>
            ))}
          </fieldset>
        )}
        <div className={styles.slotTools}>
          <Button
            small
            primary
            disabled={generating || inspiration.trim().length < 2}
            reason="请先输入至少 2 个字或点上方快捷灵感"
            onClick={() => void runAiGenerate()}
          >
            {generating ? "AI 生成中…" : "✦ AI 生成并填入表单"}
          </Button>
          <fieldset className={styles.shelfFilter} aria-label="AI 挂点选择策略">
            <Button small pressed={lockMountForAi} onClick={() => setLockMountForAi(true)}>
              锁定当前挂点（{activeMount.label}）
            </Button>
            <Button small pressed={!lockMountForAi} onClick={() => setLockMountForAi(false)}>
              AI 自动匹配挂点
            </Button>
          </fieldset>
        </div>
        {genNotice && <p className={styles.customAiNotice}>{genNotice}</p>}
        {genError && (
          <p className={styles.error} role="alert">
            {genError}
          </p>
        )}
      </div>

      {/* 第一行：义体名称 + 自定义解剖部位 */}
      <div className={styles.customFormGrid}>
        <label className={styles.field}>
          <span>
            义体名称 *<small>{name.length} / 40</small>
          </span>
          <FrameBox className={styles.compactBox}>
            <input
              maxLength={40}
              value={name}
              placeholder="例如：黑市尾椎抓钩尾、定制盆底温控模块、双人共感神经桥…"
              onChange={(e) => setName(e.target.value)}
            />
          </FrameBox>
        </label>

        <label className={styles.field}>
          <span>自定义解剖部位</span>
          <FrameBox className={styles.compactBox}>
            <select
              value={activeGroup.id}
              aria-label="选择义体挂载解剖部位"
              onChange={(e) => handleGroupChange(e.target.value)}
            >
              {cyberwareRules.BODY_MOUNT_CATALOG.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </FrameBox>
        </label>
      </div>

      {/* 第二行：自定义具体挂点槽位（覆盖骨盆枢纽全部 7 个挂点及全身派生子挂点） */}
      <div className={styles.field}>
        <span>
          自定义挂点槽位
          <small>
            当前：{activeMount.label}（{MOUNT_KIND_LABELS[activeMount.kind]} ·{" "}
            {activeMount.operation === "modular" ? "快拆" : "手术"}）
            {activeMount.spawnedHint ? ` · ${activeMount.spawnedHint}` : ""}
          </small>
        </span>
        <fieldset className={styles.customMountGrid} aria-label="选择具体挂点槽位">
          {activeGroup.mounts.map((m) => {
            const selected = m.mountId === activeMount.mountId;
            return (
              <button
                key={m.mountId}
                type="button"
                aria-pressed={selected}
                className={styles.customMountPill}
                data-selected={selected ? "true" : undefined}
                data-spawned={m.spawnedHint ? "true" : undefined}
                onClick={() => handleMountChange(m.mountId)}
              >
                <span className={styles.customMountName}>
                  {m.spawnedHint ? "↳ " : ""}
                  {m.label}
                </span>
                <span className={styles.customMountMeta}>
                  {MOUNT_KIND_LABELS[m.kind]} · {m.operation === "modular" ? "快拆" : "手术"}
                </span>
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* 工业规格 */}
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

      {/* 效果与限制说明 */}
      <label className={styles.field}>
        <span>
          效果与代价说明（写给叙事与裁决模型）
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

      {/* 可折叠高级参数：默认收起降噪，一行摘要一目了然 */}
      <div className={styles.customAdvancedBox}>
        <button
          type="button"
          className={styles.customAdvancedToggle}
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          <span>高级参数（机制 / 功耗 / 容积 / 图标）</span>
          <span className={styles.customAdvancedSummary}>
            {powerDraw > 0 ? `⚡${powerDraw}` : "无源"} · 容积 {volumeCost} ·{" "}
            {worldSpawn ? "夜之城流通" : "仅自用"} {showAdvanced ? "▴" : "▾"}
          </span>
        </button>

        {showAdvanced && (
          <div className={styles.customAdvancedBody}>
            {activeMount.archetypeIds.length > 1 && (
              <div className={styles.field}>
                <span>
                  底层规则机制
                  <small>{activeArch?.summary ?? ""}</small>
                </span>
                <fieldset className={styles.shelfFilter} aria-label="选择底层规则机制">
                  {activeMount.archetypeIds.map((aid) => {
                    const a = cyberwareRules.archetypeOf(aid);
                    if (!a) return null;
                    return (
                      <Button
                        key={aid}
                        small
                        pressed={archetypeId === aid}
                        onClick={() => applyArchetypeDefaults(aid)}
                      >
                        {a.name}
                      </Button>
                    );
                  })}
                </fieldset>
              </div>
            )}

            {activeGroup.bilateral && (
              <div className={styles.field}>
                <span>左右侧适用范围</span>
                <fieldset className={styles.shelfFilter} aria-label="左右侧适用范围">
                  {(
                    [
                      ["both", "左右双侧通用"],
                      ["left", "仅限左侧"],
                      ["right", "仅限右侧"],
                    ] as const
                  ).map(([side, label]) => (
                    <Button
                      key={side}
                      small
                      pressed={bilateral === side}
                      onClick={() => setBilateral(side)}
                    >
                      {label}
                    </Button>
                  ))}
                </fieldset>
              </div>
            )}

            <div className={styles.field}>
              <span>
                供电消耗
                <small>
                  当前 {powerDraw > 0 ? `⚡${powerDraw}` : "无源（0）"}（超限自动待机休眠）
                </small>
              </span>
              <div className={styles.shelfFilter}>
                {POWER_OPTIONS.map((opt) => (
                  <Button
                    key={opt.value}
                    small
                    pressed={powerDraw === opt.value}
                    onClick={() => setPowerDraw(opt.value)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className={styles.field}>
              <span>
                挂点容积
                <small>占用挂点仓室空间（当前 {volumeCost}）</small>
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

            <div className={styles.toggleRow}>
              <ToggleCheck
                checked={worldSpawn}
                aria-label="登场：夜之城流通"
                onChange={setWorldSpawn}
              />
              <span>
                登场：夜之城流通
                <small>——黑市义体医生处有售、可能被 NPC 装着；关掉则仅随本角色存在</small>
              </span>
            </div>

            {!isFbc && (
              <div className={styles.field}>
                <span>附加机制标签（可选）</span>
                <fieldset className={styles.shelfFilter}>
                  <Button small pressed={extraArmor} onClick={() => setExtraArmor((v) => !v)}>
                    {extraArmor ? "✓ 提供护甲防护" : "提供护甲防护"}
                  </Button>
                  {(category === "spineDrive" || category === "neural") && (
                    <Button small pressed={activeBoost} onClick={() => setActiveBoost((v) => !v)}>
                      {activeBoost ? "✓ 解锁输入框主动加速按钮" : "解锁输入框主动加速按钮"}
                    </Button>
                  )}
                </fieldset>
              </div>
            )}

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
          </div>
        )}
      </div>

      {incompatible ? (
        <p className={styles.error} role="alert">
          新规格不兼容「{rig.nodes[incompatible.nodeId]?.label ?? incompatible.nodeId}
          」上的已装实例。请先卸下该件，或恢复原挂点和适用范围。
        </p>
      ) : isFbc && fbcWarning ? (
        <p className={styles.mpCardWarn} role="status">
          ⚠ {fbcWarning}
        </p>
      ) : null}
      <div className={styles.customFormActions}>
        <Button small onClick={onCancel}>
          取消
        </Button>
        {installed.length === 0 && (
          <Button small disabled={!valid} onClick={() => submit(false)}>
            {editing ? "仅保存修改" : "仅存入自创库"}
          </Button>
        )}
        <Button small primary disabled={!valid} onClick={() => submit(true)}>
          {installed.length > 0 ? "保存并更新装配" : "保存并装上"}
        </Button>
      </div>
    </div>
  );
}
