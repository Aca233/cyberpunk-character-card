import { useRef, useState } from "react";
import { assetUrl } from "../../assets";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { CellFrame } from "../../ui/FrameBox";
import { Portrait } from "../../ui/Portrait";
import { useSaveImages } from "../images/SaveImagesContext";
import { characterPortraitOf } from "./art";
import styles from "./biomonitor.module.css";
import { type TraumaAction, TraumaMembership } from "./TraumaMembership";
import {
  type BodyPart,
  displayItemName,
  neuroTelemetry,
  type View,
  type WoundTelemetry,
  type WoundTone,
  woundTelemetry,
} from "./view";

const NEURO_CELL_COUNT = 20;

/** 伤势排序用：越严重越靠前 */
const WOUND_TONE_RANK: Readonly<Record<WoundTone, number>> = {
  ok: 0,
  warn: 1,
  hurt: 2,
  bad: 3,
  dead: 4,
};

const BODY_ZONES: Readonly<
  Record<BodyPart, { readonly label: string; readonly top: string; readonly left: string }>
> = {
  head: { label: "头", top: "9%", left: "50%" },
  face: { label: "脸", top: "15%", left: "50%" },
  chest: { label: "胸口", top: "30%", left: "50%" },
  belly: { label: "肚子", top: "44%", left: "50%" },
  "right-arm": { label: "右臂", top: "39%", left: "34%" },
  "left-arm": { label: "左臂", top: "39%", left: "66%" },
  "right-leg": { label: "右腿", top: "71%", left: "43%" },
  "left-leg": { label: "左腿", top: "71%", left: "57%" },
};

const ARMOR_LEVEL_LABELS: Readonly<Record<"light" | "ballistic" | "heavy", string>> = {
  light: "轻型防护",
  ballistic: "防弹护甲",
  heavy: "重型装甲",
};

const ARMOR_ZONE_CONFIG = [
  { key: "head", label: "头部", slots: ["head", "face"] },
  { key: "torso", label: "躯干", slots: ["outer", "inner"] },
  { key: "limbs", label: "四肢", slots: ["legs", "feet"] },
] as const;

const TONE_PRIORITY: Readonly<Record<WoundTone, number>> = {
  ok: 0,
  warn: 1,
  hurt: 2,
  bad: 3,
  dead: 4,
};

function isBodyPart(zone: string): zone is BodyPart {
  return zone in BODY_ZONES;
}

type SystemAlert = "ok" | "warn" | "bad";
type NeuroCellKind = "active" | "reserve" | "chrome";

interface HostDossierEntry {
  readonly key: string;
  readonly label: string;
  readonly body: string;
}

interface HostDossier {
  readonly subtitle: string | null;
  readonly entries: readonly HostDossierEntry[];
}

/** 从简介里剥掉「主板（…）」等模型提示词长块，只保留简明身份标头与结构化的外貌/过往/性格/本事条目 */
function parseHostDossier(brief: string | null): HostDossier {
  if (!brief) return { subtitle: null, entries: [] };
  const rawLines = brief
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const cutIndex = rawLines.findIndex((line) => line.startsWith("主板（"));
  const visibleLines = cutIndex === -1 ? rawLines : rawLines.slice(0, cutIndex);
  if (visibleLines.length === 0) return { subtitle: null, entries: [] };

  const [first = "", ...rest] = visibleLines;
  const subtitle = first
    .replace(/^(?:TA|他|她)[，,]\s*/, "")
    .replace(/[，,]\s*出身[:：]\s*/g, " · ")
    .replace(/^出身[:：]\s*/, "")
    .trim();
  const entries: HostDossierEntry[] = rest
    .filter((line) => !line.startsWith("说话方式："))
    .map((line, index) => {
      const match = /^([^：:]{1,8})[：:]\s*(.+)$/.exec(line);
      if (match?.[1] && match[2]) {
        return { key: `${match[1]}-${index}`, label: match[1].trim(), body: match[2].trim() };
      }
      return { key: `note-${index}`, label: "档案", body: line };
    });
  return {
    subtitle: subtitle || null,
    entries,
  };
}

/** 切角折叠式宿主背景档案卡：默认收起为 1 行摘要，展开后以 2×2 结构化网格展示外貌/过往/性格/本事 */
export function HostDossierCard({ brief }: { readonly brief: string | null }) {
  const dossier = parseHostDossier(brief);
  const [open, setOpen] = useState(false);
  if (dossier.entries.length === 0) return null;

  return (
    <article className={styles.dossierCard} data-open={open || undefined}>
      <CellFrame />
      <button
        type="button"
        className={styles.dossierToggle}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className={styles.dossierHeadLeft}>
          <span className={styles.cardLabel}>HOST-FILE {"//"} 宿主背景档案</span>
          {!open && (
            <span className={styles.dossierPreviewTags} aria-hidden="true">
              {dossier.entries.map((entry) => (
                <span key={entry.key} className={styles.dossierPreviewChip}>
                  {entry.label}
                </span>
              ))}
            </span>
          )}
        </span>
        <span className={styles.dossierToggleCue}>{open ? "收起 ▴" : "展开 ▾"}</span>
      </button>
      {open && (
        <div className={styles.dossierGrid}>
          {dossier.entries.map((entry) => (
            <div key={entry.key} className={styles.dossierCell}>
              <span className={styles.dossierCellLabel}>{entry.label}</span>
              <p className={styles.dossierCellBody}>{entry.body}</p>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function bodyLayers(view: View, wound: WoundTelemetry) {
  const { health, humanity, psychosis, time, cyberware } = view;
  const brokenCount = cyberware.filter((c) => c.broken).length;
  const injured = wound.tone !== "ok";
  const severeWound = wound.tone === "bad" || wound.tone === "dead" || wound.tone === "hurt";

  const skeletalAlert: SystemAlert =
    health.lostLimbs.length > 0 ? "bad" : brokenCount > 0 ? "warn" : "ok";
  const vascularAlert: SystemAlert =
    severeWound || health.condition !== "up" || time.blackLaceWithdrawal
      ? "bad"
      : injured
        ? "warn"
        : "ok";
  const nervousAlert: SystemAlert =
    psychosis.blackoutOpen || humanity.current < 20 || psychosis.suppressant.withdrawal
      ? "bad"
      : humanity.glitchZone || time.fatigued
        ? "warn"
        : "ok";
  const immuneAlert: SystemAlert =
    psychosis.suppressant.withdrawal || wound.tone === "bad" || wound.tone === "dead"
      ? "bad"
      : time.fatigued || psychosis.suppressant.dependent
        ? "warn"
        : "ok";

  const alerts: readonly SystemAlert[] = [skeletalAlert, vascularAlert, nervousAlert, immuneAlert];
  const scanAlert: SystemAlert = alerts.includes("bad")
    ? "bad"
    : alerts.includes("warn")
      ? "warn"
      : "ok";

  return {
    skeletalAlert,
    vascularAlert,
    nervousAlert,
    immuneAlert,
    scanAlert,
    skinOpacity: 0.45,
    immuneOpacity: humanity.suppressed || immuneAlert !== "ok" ? 0.85 : 0.36,
    skeletonOpacity: skeletalAlert === "ok" ? 0.6 : 0.96,
    nervousOpacity: nervousAlert === "ok" ? 0.65 : 1,
    circulatoryOpacity: vascularAlert === "ok" ? 0.58 : 1,
  };
}

interface NeuroCell {
  readonly step: number;
  readonly kind: NeuroCellKind;
}

function buildNeuroCells(humanity: View["humanity"]): readonly NeuroCell[] {
  const step = 100 / NEURO_CELL_COUNT;
  return Array.from({ length: NEURO_CELL_COUNT }, (_, idx) => {
    const upper = (idx + 1) * step;
    const midpoint = idx * step + step / 2;
    const kind: NeuroCellKind =
      humanity.current > 0 && midpoint <= humanity.current
        ? "active"
        : humanity.cap > 0 && upper <= humanity.cap
          ? "reserve"
          : "chrome";
    return { step: upper, kind };
  });
}

/**
 * 3.0 生物检测核心终端面板：
 * 顶栏展示头像、身份、个人神经芯片槽与创伤/救援状态；
 * 左栏叠加全息生理图层与街头名声；右栏呈现创伤监测、20 格神经稳态阵列、外设与代谢调度
 */
export function BiomonitorPanel({
  view,
  onTrauma,
  onOpenNeuralChip,
  onActionDraft,
  busy,
}: {
  readonly view: View;
  readonly onTrauma?: ((action: TraumaAction) => Promise<void>) | undefined;
  readonly onOpenNeuralChip?: ((carrierId?: string) => void) | undefined;
  readonly onActionDraft?: ((text: string) => void) | undefined;
  readonly busy?: boolean | undefined;
}) {
  const {
    health,
    combat,
    character,
    humanity,
    psychosis,
    trauma,
    hacking,
    sandevistan,
    time,
    inventory,
    shards,
  } = view;
  const [membershipOpen, setMembershipOpen] = useState(false);
  const [selectedPart, setSelectedPart] = useState<BodyPart | null>(null);
  const [hoveredPart, setHoveredPart] = useState<BodyPart | null>(null);
  const [rescuePending, setRescuePending] = useState(false);
  const [rescueError, setRescueError] = useState<string | null>(null);
  // 神经稳态 / 外设代谢两块默认收起：躯体扫描是这一页的视觉重点，其余信息按需展开
  const [systemsOpen, setSystemsOpen] = useState(false);
  const rescueRunning = useRef(false);
  const callRescue = async () => {
    if (!onTrauma || busy || rescueRunning.current || !trauma.rescue.ok) return;
    rescueRunning.current = true;
    setRescuePending(true);
    setRescueError(null);
    try {
      await onTrauma({ type: "trauma", action: "rescue" });
    } catch (cause) {
      setRescueError(cause instanceof Error ? cause.message : "救援呼叫未完成，请稍后重试");
    } finally {
      rescueRunning.current = false;
      setRescuePending(false);
    }
  };
  const wound = woundTelemetry(health, combat, view.cyberware);
  const neuro = neuroTelemetry(humanity, psychosis);
  const layers = bodyLayers(view, wound);
  const cells = buildNeuroCells(humanity);
  // 伤势一览：未处理的排前面，同级按严重度，扫一眼就知道「哪几处还没处理、最重的是哪处」
  const woundSorted = [...wound.items].sort((a, b) => {
    if (a.treated !== b.treated) return a.treated ? 1 : -1;
    return WOUND_TONE_RANK[b.tone] - WOUND_TONE_RANK[a.tone];
  });
  const untreatedCount = wound.items.filter((item) => !item.treated).length;
  const worstUntreated = woundSorted.find((item) => !item.treated) ?? null;
  const dossier = parseHostDossier(character.brief);
  const saveImages = useSaveImages();
  const portraitId = saveImages?.bindings.playerPortrait ?? character.portrait ?? null;
  const defaultPortrait = characterPortraitOf(character);
  const lightboxSrc = defaultPortrait ? assetUrl(defaultPortrait) : undefined;
  const origins = character.traits.filter((t) => t.slot === "origin");
  const modules = character.traits.filter((t) => t.slot !== "origin");
  const openPortraitModal = () => {
    if (!saveImages) return;
    saveImages.openImageModal({
      title: portraitId ? "AI 重绘主角立绘" : "AI 生成主角立绘",
      ...(character.name ? { subtitle: character.name } : {}),
      defaultAspectRatio: "3:4",
      bind: { kind: "character" },
      promptRequest: {
        kind: "character",
        name: character.name ?? "Merc",
        alias: character.visual?.alias ?? "",
        pronoun: character.visual?.pronoun ?? "TA",
        origin: origins[0]?.label ?? "",
        look: character.visual?.look ?? "",
        outfit: inventory.clothing
          .map((item) => displayItemName(view.names.items, item.id))
          .join("、"),
        wounds: [
          health.wound,
          ...health.injuries.map((injury) => `${injury.partLabel ?? ""} ${injury.cause}`),
        ]
          .filter(Boolean)
          .join("；")
          .slice(0, 2000),
        personality: "",
        skills: modules.map((m) => m.label).join("、"),
        cyberware: view.cyberware.map((c) => c.name),
        gear: inventory.carriedWeapons
          .map((w) => displayItemName(view.names.items, w.id))
          .slice(0, 6),
        instruction: "",
      },
    });
  };

  const activePins = new Map<BodyPart, { tone: WoundTone; labels: string[] }>();
  for (const item of wound.items) {
    if (!isBodyPart(item.zone)) continue;
    const prev = activePins.get(item.zone);
    if (!prev) {
      activePins.set(item.zone, { tone: item.tone, labels: [`${item.headline}（${item.cause}）`] });
    } else {
      if (TONE_PRIORITY[item.tone] > TONE_PRIORITY[prev.tone]) prev.tone = item.tone;
      prev.labels.push(`${item.headline}（${item.cause}）`);
    }
  }
  const scarParts = new Set(wound.scars.map((s) => s.part));
  const scarPins = [...scarParts].filter((p) => !activePins.has(p));
  const effectiveSelectedPart =
    selectedPart && (activePins.has(selectedPart) || scarParts.has(selectedPart))
      ? selectedPart
      : null;
  const focusedPart = hoveredPart ?? effectiveSelectedPart;
  const togglePart = (part: BodyPart) => {
    setSelectedPart((prev) => (prev === part ? null : part));
  };

  const hasStress = time.fatigued || time.blackLaceWithdrawal || inventory.bulky.overloaded;
  const neuralSlots = shards.slots;
  const emptyNeuralSlots = Math.max(0, neuralSlots.max - neuralSlots.used);
  const slottableCarried = shards.carried.filter(
    (chip) =>
      !chip.slotted &&
      !chip.encrypted &&
      (chip.category === "skill" || (chip.category === "behavior" && shards.hasBehaviorChrome)),
  );
  const firstSlottableCarrier = slottableCarried[0]?.carrier;

  return (
    <section className={styles.root} aria-label="生物检测">
      {/* 顶部总控状态条：左头像身份 + 右侧状态与个人神经芯片槽 */}
      <header className={styles.banner} data-tone={wound.tone}>
        <CellFrame />
        <div className={styles.bannerBrand}>
          {portraitId || defaultPortrait || saveImages ? (
            <button
              type="button"
              className={styles.bannerAvatar}
              disabled={!portraitId && !defaultPortrait && !saveImages}
              title={
                portraitId || defaultPortrait
                  ? "点击查看大图；大图里可 AI 重绘 / 更换立绘"
                  : saveImages
                    ? "点击生成或上传角色立绘"
                    : `外界风声 · ${character.reputationLabel}：${character.reputationSummary}`
              }
              onClick={() => {
                // 点头像先看大图（有 AI 图看 AI 图，没有就看默认立绘）；灯箱里再给「重绘 / 更换」
                if (portraitId || defaultPortrait) {
                  saveImages?.openLightbox(
                    portraitId ?? "",
                    `${character.name ?? "主角"} · 人物立绘`,
                    {
                      ...(lightboxSrc ? { src: lightboxSrc } : {}),
                      onReplace: openPortraitModal,
                      replaceLabel: "✦ AI 重绘 / 更换立绘",
                    },
                  );
                } else {
                  openPortraitModal();
                }
              }}
            >
              <Portrait
                imageId={portraitId}
                assetId={defaultPortrait}
                name={character.name ?? "宿主"}
                size="xl"
                line="var(--cp-red-dim)"
                tint="var(--cp-surface-strong)"
              />
            </button>
          ) : (
            <span
              className={styles.bannerCrest}
              title={`外界风声 · ${character.reputationLabel}：${character.reputationSummary}`}
            >
              <Asset id="hud.levelFrame" tint="var(--cp-red)" height={34} />
              <Asset
                id="notify.streetCred"
                tint="var(--cp-red)"
                height={16}
                className={styles.bannerCrestIcon}
              />
            </span>
          )}
          <div className={styles.bannerTitle}>
            <span className={styles.bannerCode}>KIROSHI OPTICS {"//"} BIOMONITOR</span>
            <div className={styles.bannerHostRow}>
              <strong className={styles.bannerName}>{character.name ?? "未建档宿主"}</strong>
              {dossier.subtitle && <span className={styles.bannerSub}>{dossier.subtitle}</span>}
            </div>
            {saveImages && (
              <div className={styles.bannerActions}>
                <Button small onClick={openPortraitModal}>
                  {portraitId ? "重绘 / 换图" : "生成 / 上传立绘"}
                </Button>
                {saveImages.bindings.playerPortrait && (
                  <Button small onClick={() => void saveImages.unbindImage({ kind: "character" })}>
                    恢复建档
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className={styles.bannerSide}>
          <div className={styles.bannerPills}>
            <span className={styles.statusPill} data-tone={wound.tone}>
              <NineSlice
                id="cyber.gaugeLabel"
                tint={
                  wound.tone === "bad" || wound.tone === "dead"
                    ? "rgb(255 0 60 / 22%)"
                    : wound.tone === "warn" || wound.tone === "hurt"
                      ? "rgb(252 238 10 / 16%)"
                      : "rgb(94 246 255 / 15%)"
                }
                slice={4}
              />
              {wound.code}
            </span>
            {trauma.active && (
              <span
                className={styles.ttPill}
                data-ok={trauma.coverage.ok || undefined}
                data-blocked={!trauma.coverage.ok || undefined}
                title={trauma.coverage.ok ? "创伤小组救援保障待命" : trauma.coverage.why}
              >
                <NineSlice id="cyber.gaugeLabel" tint="rgb(255 255 255 / 8%)" slice={4} />
                TT {trauma.tierLabel}
                {trauma.coverage.ok ? "" : " · 受限"}
              </span>
            )}
            {trauma.rescue.ok && (
              <Button
                small
                primary
                disabled={busy || rescuePending || !onTrauma}
                reason="正在处理行动，请稍候"
                onClick={() => void callRescue()}
              >
                {rescuePending ? "救援呼叫中…" : "呼叫紧急救援"}
              </Button>
            )}
          </div>

          <section className={styles.neuralDock} aria-label="个人神经芯片槽">
            <CellFrame />
            <div className={styles.neuralDockHead}>
              <span className={styles.neuralDockTitle}>
                神经芯片槽 <b>{`${neuralSlots.used}/${neuralSlots.max}`}</b>
              </span>
              <span
                className={styles.neuralReaderBadge}
                data-ready={shards.hasReader || undefined}
                title={
                  shards.hasReader
                    ? "已携带隔离芯片读写器，可离线沙盒查毒、刻录副本并配合网络接入仓破译"
                    : "未携带隔离芯片读写器，直插未知来源或加密芯片存在风险"
                }
              >
                {shards.hasReader ? "读写器就绪" : "无读写器"}
              </span>
            </div>
            <div className={styles.neuralSlotRow}>
              {neuralSlots.items.map((slot) => {
                const slotName = displayItemName(view.names.items, slot.carrier);
                const tipLines = [
                  `${slot.title}（${slot.categoryLabel}）`,
                  slot.protocol ? `协议：${slot.protocol}` : null,
                  slot.ability ? `能力：${slot.ability}` : null,
                  `接入于 ${slot.at}`,
                  onOpenNeuralChip ? "点击前往随身物品栏查看详情" : null,
                ]
                  .filter(Boolean)
                  .join("\n");
                return (
                  <div key={slot.carrier} className={styles.neuralSlot} data-filled="">
                    <button
                      type="button"
                      className={styles.neuralSlotMain}
                      title={tipLines}
                      disabled={!onOpenNeuralChip}
                      onClick={() => onOpenNeuralChip?.(slot.carrier)}
                    >
                      <strong className={styles.neuralSlotName}>{slot.title}</strong>
                      <span className={styles.neuralSlotSub}>
                        {slot.protocol ?? slot.categoryLabel}
                      </span>
                    </button>
                    {onActionDraft && (
                      <button
                        type="button"
                        className={styles.neuralSlotEject}
                        title={`拔出「${slotName}」`}
                        aria-label={`从神经槽拔出${slotName}`}
                        onClick={() => onActionDraft(`从颈后个人神经槽拔出${slotName}`)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                );
              })}
              {Array.from({ length: emptyNeuralSlots }, (_, index) => {
                const slotNo = neuralSlots.used + index + 1;
                const hasCandidates = slottableCarried.length > 0;
                return (
                  <div
                    // biome-ignore lint/suspicious/noArrayIndexKey: 空神经槽按序号占位
                    key={`empty-slot-${index}`}
                    className={styles.neuralSlot}
                    data-empty=""
                    data-ready={hasCandidates || undefined}
                  >
                    <button
                      type="button"
                      className={styles.neuralSlotMain}
                      disabled={!onOpenNeuralChip}
                      title={
                        hasCandidates
                          ? `随身有 ${slottableCarried.length} 枚可插入的技能/行为芯片，点击打开随身物品栏`
                          : "颈后个人神经芯片槽（空置），可插入技能或行为协议芯片；点击打开芯片分类"
                      }
                      onClick={() => onOpenNeuralChip?.(firstSlottableCarrier)}
                    >
                      <span className={styles.neuralSlotEmptyTitle}>神经槽 #{slotNo}</span>
                      <span className={styles.neuralSlotSub}>
                        {hasCandidates
                          ? `可插 ${slottableCarried.length} 枚芯片`
                          : "空闲 · 技能/行为"}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </header>

      {rescueError && (
        <p className={styles.rescueError} role="alert">
          {rescueError}
        </p>
      )}

      {/* 主体：顶部「生理解剖 + 创伤档案」整卡 + 下方双栏（左神经稳态 / 右外设代谢） */}
      <div className={styles.stack}>
        <article className={styles.vitalCard} data-tone={wound.tone}>
          <CellFrame />
          <div className={styles.cardHead}>
            <span className={styles.cardLabel}>VITAL-MAP {"//"} 躯体扫描与创伤档案</span>
            <div className={styles.vitalHeadRight}>
              <span className={styles.cardValue} data-tone={wound.tone}>
                {wound.title}
                {health.painSuppressed && wound.level === 2 ? " · 镇痛阻断" : ""}
              </span>
              <span className={styles.scanLive} data-alert={layers.scanAlert}>
                <i aria-hidden="true" />
                {layers.scanAlert === "bad"
                  ? "ALERT"
                  : layers.scanAlert === "warn"
                    ? "STRAIN"
                    : "SCAN OK"}
              </span>
            </div>
          </div>

          {/* 伤势焦点条：把「有几处没处理、最重的是哪处」提到最显眼的位置，
              不用去下面那串列表里逐条找 */}
          {wound.items.length > 0 && (
            <div className={styles.vitalFocus} data-tone={wound.tone} role="status">
              <span className={styles.vitalFocusCount}>
                <b>{untreatedCount > 0 ? untreatedCount : wound.items.length}</b>
                <small>{untreatedCount > 0 ? "处待处理" : "处已处理"}</small>
              </span>
              <span className={styles.vitalFocusText}>
                {worstUntreated ? (
                  <>
                    <b>
                      {worstUntreated.partLabel} · {worstUntreated.tierLabel}
                    </b>
                    <span>{worstUntreated.careNote}</span>
                  </>
                ) : (
                  <>
                    <b>全部已处理 · 共 {wound.items.length} 处</b>
                    <span>{wound.items[0]?.careNote ?? wound.title}</span>
                  </>
                )}
              </span>
              {/* 处理进度：已处理 / 总数，一眼看出恢复到什么程度 */}
              <span
                className={styles.vitalFocusProgress}
                role="img"
                aria-label={`伤势处理进度：${wound.items.length - untreatedCount}/${wound.items.length} 已处理`}
              >
                <i
                  style={{
                    width: `${Math.round(
                      ((wound.items.length - untreatedCount) / wound.items.length) * 100,
                    )}%`,
                  }}
                />
              </span>
            </div>
          )}

          <div className={styles.vitalBody}>
            <div className={styles.bodyCol}>
              <div className={styles.bodyStage}>
                <span
                  className={styles.scanGridBg}
                  style={{ backgroundImage: cssUrl("fx.grid") }}
                  aria-hidden="true"
                />
                <span className={styles.bodyReticle} aria-hidden="true" />
                {(wound.tone === "bad" ||
                  wound.tone === "dead" ||
                  layers.nervousAlert === "bad") && (
                  <Asset
                    id="hud.damageGlow"
                    tint="var(--cp-danger)"
                    height={234}
                    className={styles.bodyGlow}
                    aria-hidden="true"
                  />
                )}
                <Asset
                  id="cyber.bodySkin"
                  height={222}
                  className={styles.bodyLayer}
                  style={{ opacity: layers.skinOpacity }}
                  aria-hidden="true"
                />
                <Asset
                  id="cyber.bodyImmune"
                  height={222}
                  className={styles.bodyLayer}
                  style={{ opacity: layers.immuneOpacity }}
                  aria-hidden="true"
                />
                <Asset
                  id="cyber.bodySkeleton"
                  height={222}
                  className={styles.bodyLayer}
                  style={{ opacity: layers.skeletonOpacity }}
                  aria-hidden="true"
                />
                <Asset
                  id="cyber.bodyNervous"
                  height={222}
                  className={styles.bodyLayer}
                  style={{
                    opacity: layers.nervousOpacity,
                    filter:
                      layers.nervousAlert === "bad"
                        ? "drop-shadow(0 0 6px rgb(255 0 60 / 80%))"
                        : layers.nervousAlert === "warn"
                          ? "drop-shadow(0 0 4px rgb(252 238 10 / 60%))"
                          : undefined,
                  }}
                  aria-hidden="true"
                />
                <Asset
                  id="cyber.bodyCirculatory"
                  height={222}
                  className={styles.bodyLayer}
                  style={{
                    opacity: layers.circulatoryOpacity,
                    filter:
                      layers.vascularAlert === "bad"
                        ? "drop-shadow(0 0 6px rgb(255 0 60 / 80%))"
                        : undefined,
                  }}
                  aria-hidden="true"
                />
                {scarPins.map((part) => {
                  const pos = BODY_ZONES[part];
                  const active = focusedPart === part;
                  return (
                    <button
                      key={`scar-${part}`}
                      type="button"
                      className={styles.scarPin}
                      data-active={active || undefined}
                      aria-pressed={effectiveSelectedPart === part}
                      aria-label={`定位${pos.label}创疤`}
                      style={{ top: pos.top, left: pos.left }}
                      title={`${pos.label} · 永久留疤`}
                      onMouseEnter={() => setHoveredPart(part)}
                      onMouseLeave={() => setHoveredPart((prev) => (prev === part ? null : prev))}
                      onFocus={() => setHoveredPart(part)}
                      onBlur={() => setHoveredPart((prev) => (prev === part ? null : prev))}
                      onClick={() => togglePart(part)}
                    />
                  );
                })}
                {[...activePins.entries()].map(([part, info]) => {
                  const pos = BODY_ZONES[part];
                  const active = focusedPart === part;
                  return (
                    <button
                      key={`pin-${part}`}
                      type="button"
                      className={styles.zonePin}
                      data-tone={info.tone}
                      data-active={active || undefined}
                      aria-pressed={effectiveSelectedPart === part}
                      aria-label={`定位${pos.label}伤势：${info.labels.join("；")}`}
                      style={{ top: pos.top, left: pos.left }}
                      title={`${pos.label}：${info.labels.join("；")}`}
                      onMouseEnter={() => setHoveredPart(part)}
                      onMouseLeave={() => setHoveredPart((prev) => (prev === part ? null : prev))}
                      onFocus={() => setHoveredPart(part)}
                      onBlur={() => setHoveredPart((prev) => (prev === part ? null : prev))}
                      onClick={() => togglePart(part)}
                    />
                  );
                })}
                <span className={styles.scanBeam} aria-hidden="true" />
              </div>

              <div className={styles.credLine} title={character.reputationSummary}>
                <small>外界风声</small>
                <span>{character.reputationLabel}</span>
              </div>
            </div>

            <div className={styles.vitalContent}>
              <div className={styles.vitalSystems}>
                <span className={styles.sysDot} data-alert={layers.vascularAlert}>
                  循环/体征
                </span>
                <span className={styles.sysDot} data-alert={layers.nervousAlert}>
                  中枢神经
                </span>
                <span className={styles.sysDot} data-alert={layers.skeletalAlert}>
                  骨骼/义肢
                </span>
                <span className={styles.sysDot} data-alert={layers.immuneAlert}>
                  免疫代谢
                </span>
                {effectiveSelectedPart && (
                  <button
                    type="button"
                    className={styles.bodyFocusClear}
                    onClick={() => setSelectedPart(null)}
                  >
                    {BODY_ZONES[effectiveSelectedPart].label} ×
                  </button>
                )}
              </div>

              {/* 护甲三格压成一行：只留「部位 + 档位」，穿的具体护具名放进悬停提示，
                  免得三格各占两行、抢掉伤势列表的视觉空间 */}
              <section className={styles.armorBar} aria-label="当前部位护甲防护">
                {ARMOR_ZONE_CONFIG.map((zone) => {
                  const level = view.inventory.gearEffects.protection[zone.key];
                  const tierLabel = level ? ARMOR_LEVEL_LABELS[level] : "无护甲";
                  const wornNames = view.inventory.clothing
                    .filter(
                      (item) =>
                        (zone.slots as readonly string[]).includes(item.slot) ||
                        (zone.key === "limbs" &&
                          item.effectTags.some(
                            (tag) => tag.includes("四肢") || tag.includes("全身"),
                          )),
                    )
                    .map((item) =>
                      displayItemName(
                        view.names.items,
                        item.id,
                        view.inventory.details?.[item.id]?.baseId,
                      ),
                    );
                  const uniqueNames = [...new Set(wornNames)];
                  return (
                    <div
                      key={zone.key}
                      className={styles.armorZone}
                      data-level={level ?? "none"}
                      title={`${zone.label}防护：${tierLabel}${uniqueNames.length > 0 ? `\n当前穿着：${uniqueNames.join("、")}` : ""}`}
                    >
                      <span className={styles.armorZoneLabel}>{zone.label}</span>
                      <span className={styles.armorTier}>{tierLabel}</span>
                    </div>
                  );
                })}
              </section>

              {wound.items.length > 0 ? (
                <>
                  <ul className={styles.traumaList}>
                    {woundSorted.map((item) => {
                      // 列表本身不再可点；只有从人体图上的标记悬停时，对应这行才亮一下，方便对号
                      const highlighted = isBodyPart(item.zone) && focusedPart === item.zone;
                      const inner = (
                        <>
                          <span className={styles.traumaRowHead}>
                            <span className={styles.traumaPart}>{item.partLabel}</span>
                            <span className={styles.traumaTier}>{item.tierLabel}</span>
                            <span
                              className={styles.traumaTag}
                              data-treated={item.treated || undefined}
                            >
                              {item.careTag}
                            </span>
                          </span>
                          <span className={styles.traumaCause}>{item.cause}</span>
                          {/* 处理进度直接写出来：原来只在悬停提示里，看不到恢复得怎么样 */}
                          <span className={styles.traumaCare}>{item.careNote}</span>
                        </>
                      );
                      return (
                        <li
                          key={item.id}
                          className={styles.traumaItem}
                          data-tone={item.tone}
                          data-untreated={!item.treated || undefined}
                          data-highlighted={highlighted || undefined}
                          title={`${item.headline}（${item.cause}）\n${item.careNote}`}
                        >
                          <div className={styles.traumaStatic}>{inner}</div>
                        </li>
                      );
                    })}
                  </ul>
                  {wound.level >= 2 && <p className={styles.cardNote}>{wound.impact}</p>}
                </>
              ) : (
                <p className={styles.traumaClear}>{wound.impact}</p>
              )}

              {health.painSuppressed && (
                <div className={styles.chipRow}>
                  <span className={styles.alertChip} data-kind="suppress">
                    {wound.level >= 3
                      ? "镇痛药效难以压住当前重创"
                      : "医疗针镇痛生效 · 暂蔽创痛，仍须清创缝合"}
                  </span>
                </div>
              )}

              {wound.scars.length > 0 && (
                <div className={styles.scarList}>
                  {wound.scars.map((s) => {
                    const highlighted = focusedPart === s.part;
                    const dimmed =
                      effectiveSelectedPart !== null && s.part !== effectiveSelectedPart;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className={styles.scarChip}
                        data-highlighted={highlighted || undefined}
                        data-dimmed={dimmed || undefined}
                        aria-pressed={effectiveSelectedPart === s.part}
                        onMouseEnter={() => setHoveredPart(s.part)}
                        onMouseLeave={() =>
                          setHoveredPart((prev) => (prev === s.part ? null : prev))
                        }
                        onFocus={() => setHoveredPart(s.part)}
                        onBlur={() => setHoveredPart((prev) => (prev === s.part ? null : prev))}
                        onClick={() => togglePart(s.part)}
                      >
                        {s.summary}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </article>

        <button
          type="button"
          className={styles.systemsToggle}
          aria-expanded={systemsOpen}
          onClick={() => setSystemsOpen((prev) => !prev)}
        >
          <span className={styles.systemsToggleLabel}>
            NEURAL &amp; LINK {"//"} 神经稳态 · 外设代谢
          </span>
          <span className={styles.systemsToggleSummary}>
            <span data-tone={neuro.tone}>
              {humanity.stageLabel} · {neuro.alertCode}
            </span>
            <i aria-hidden="true">·</i>
            <span>
              {hacking
                ? hacking.airGapped
                  ? "DECK AIR-GAPPED"
                  : "DECK ONLINE"
                : sandevistan
                  ? sandevistan.kind === "berserk"
                    ? "BERSERK READY"
                    : "SANDY READY"
                  : "BASELINE"}
            </span>
          </span>
          <span className={styles.systemsToggleCue}>{systemsOpen ? "收起 ▴" : "展开 ▾"}</span>
        </button>

        {systemsOpen && (
          <div className={styles.bottomGrid}>
            {/* 卡 2：神经稳态感知 */}
            <article className={styles.card} data-tone={neuro.tone}>
              <CellFrame />
              <div className={styles.cardHead}>
                <span className={styles.cardLabel}>NEURAL {"//"} 神经稳态感知</span>
                <span className={styles.cardValue} data-tone={neuro.tone}>
                  {humanity.stageLabel} · {neuro.alertCode}
                </span>
              </div>
              <div
                className={styles.neuroGaugeWrap}
                title={`${humanity.stageLabel} · ${neuro.summary}`}
              >
                <div
                  className={styles.neuroMatrix}
                  role="img"
                  aria-label={`神经稳态：${humanity.stageLabel}`}
                >
                  {cells.map((cell) => (
                    <span
                      key={cell.step}
                      className={styles.neuroCell}
                      data-kind={cell.kind}
                      data-tone={neuro.tone}
                      data-suppress={humanity.suppressed || undefined}
                    />
                  ))}
                </div>
                <span className={styles.neuroThreshold} title="感官失真临界阈值" aria-hidden />
              </div>
              <div className={styles.neuroMeta}>
                <b>{neuro.summary}</b>
                <span>{neuro.loadNote}</span>
              </div>
              {(psychosis.suppressant.until ||
                psychosis.suppressant.dependent ||
                psychosis.blackoutOpen ||
                psychosis.blackouts.length > 0 ||
                psychosis.lostControl > 0) && (
                <div className={styles.chipRow}>
                  {psychosis.suppressant.until && (
                    <span className={styles.alertChip} data-kind="suppress">
                      免疫抑剂至 {psychosis.suppressant.until}
                      {psychosis.suppressant.tolerant ? "（耐药半衰）" : ""}
                    </span>
                  )}
                  {!psychosis.suppressant.until && psychosis.suppressant.withdrawal && (
                    <span className={styles.alertChip}>抑剂停药戒断 · 焦躁手颤</span>
                  )}
                  {!psychosis.suppressant.until &&
                    !psychosis.suppressant.withdrawal &&
                    psychosis.suppressant.dependent && (
                      <span className={styles.alertChip} data-kind="warn">
                        免疫抑剂已成瘾依赖
                      </span>
                    )}
                  {psychosis.blackoutOpen && (
                    <span className={styles.alertChip}>当前时段存在记忆盲区</span>
                  )}
                  {psychosis.blackouts.length > 0 && (
                    <span className={styles.alertChip} data-kind="warn">
                      近期曾出现记忆断片
                    </span>
                  )}
                  {psychosis.lostControl > 0 && (
                    <span className={styles.alertChip} data-kind="warn">
                      曾出现短暂意识失控
                    </span>
                  )}
                </div>
              )}
            </article>

            {/* 卡 3：外设硬件、创伤小组与代谢负重 */}
            <article className={styles.card}>
              <CellFrame />
              <div className={styles.cardHead}>
                <span className={styles.cardLabel}>LINK {"//"} 神经外设 · 救援 · 代谢</span>
                <span className={styles.cardValue}>
                  {hacking
                    ? hacking.airGapped
                      ? "DECK AIR-GAPPED"
                      : "DECK ONLINE"
                    : sandevistan
                      ? sandevistan.kind === "berserk"
                        ? "BERSERK READY"
                        : "SANDY READY"
                      : "BASELINE"}
                </span>
              </div>
              <div className={styles.subRows}>
                {hacking && (
                  <div className={styles.subRow} title={hacking.profile ?? undefined}>
                    <span className={styles.subKey}>{hacking.deckName}</span>
                    <span className={styles.subVal} data-tone="cyan">
                      {[...hacking.traitLabels, hacking.selfIce ? "自我 ICE" : null]
                        .filter(Boolean)
                        .join(" · ") || "硬件在线"}
                    </span>
                  </div>
                )}
                {sandevistan && (
                  <div className={styles.subRow}>
                    <span className={styles.subKey}>{sandevistan.name}</span>
                    <span className={styles.subVal} data-tone="cyan">
                      {sandevistan.kind === "berserk"
                        ? "狂暴就绪 · 连启引发反噬"
                        : "加速就绪 · 连启引发反噬"}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  className={`${styles.subRow} ${styles.ttManage}`}
                  aria-haspopup="dialog"
                  aria-expanded={membershipOpen}
                  aria-label="创伤小组会籍服务"
                  disabled={rescuePending}
                  onClick={() => setMembershipOpen(true)}
                >
                  <span className={styles.subKey}>创伤小组</span>
                  <span
                    className={styles.subVal}
                    data-tone={
                      trauma.active
                        ? trauma.coverage.ok
                          ? "ok"
                          : "warn"
                        : trauma.lapsed
                          ? "bad"
                          : undefined
                    }
                  >
                    {trauma.active
                      ? `${trauma.tierLabel} · ${trauma.coverage.ok ? "保障有效" : "当前受限"}`
                      : trauma.lapsed
                        ? "会籍已到期"
                        : "未开通"}
                  </span>
                  <span className={styles.ttAction}>{trauma.active ? "管理会籍" : "查看方案"}</span>
                </button>
                <div className={styles.subRow}>
                  <span className={styles.subKey}>生理负荷</span>
                  <span className={styles.subVal} data-tone={hasStress ? "warn" : undefined}>
                    {[
                      time.fatigued ? "连续未眠 · 动作与反应发滞" : null,
                      time.blackLaceWithdrawal ? "黑蕾丝停药戒断" : null,
                      inventory.bulky.overloaded
                        ? "重型装备超载 · 翻墙/潜行/闪避受阻"
                        : inventory.bulky.count > 0
                          ? "携带显眼长件 · 节律正常"
                          : "行装轻便 · 节律正常",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
              </div>
            </article>
          </div>
        )}
      </div>

      {membershipOpen && (
        <TraumaMembership
          view={view}
          onTrauma={onTrauma}
          busy={busy || rescuePending}
          onClose={() => setMembershipOpen(false)}
        />
      )}
    </section>
  );
}
