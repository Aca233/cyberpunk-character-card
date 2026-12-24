import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { Portrait } from "../../ui/Portrait";
import { useCardTilt } from "../../ui/useCardTilt";
import { useSaveImages } from "../images/SaveImagesContext";
import { portraitOf } from "./art";
import {
  BlockShadow,
  CardBorderFx,
  CardGlare,
  CELL_SLICE,
  Grow,
  isNestedInteractive,
  type PeekState,
  TOOLTIP_SLICE,
  useLinger,
} from "./CornerFrame";
import styles from "./corners.module.css";
import {
  type CombatFoe,
  NpcPortrait,
  npcRelationTag,
  Profile,
  profileTone,
  threatOfHumanity,
} from "./Profile";
import { usePeek } from "./peek";
import { npcWoundSummary, type View } from "./view";

/** 左中最多列几个人，再多的进联系人 */
const PRESENT_MAX = 8;
type Npc = View["npcs"][number];
type Fixer = View["jobs"]["fixers"][number];

interface PersonBadge {
  readonly label: string;
  readonly tone: "cyan" | "yellow" | "red" | "danger";
  readonly solid?: boolean;
}

function personBadges(
  person: Npc,
  fixer: Fixer | undefined,
  foe: CombatFoe | undefined,
  breached = false,
): PersonBadge[] {
  const badges: PersonBadge[] = [];
  if (foe) {
    badges.push({ label: foe.stateLabel, tone: "danger", solid: true });
  }
  if (person.nemesis && !person.nemesis.ended) {
    badges.push({ label: "宿敌", tone: "red", solid: true });
  }
  if (breached) {
    badges.push({ label: "已破冰", tone: "cyan" });
  }
  if (person.following) {
    badges.push({ label: "同行", tone: "yellow" });
  }
  if (fixer) {
    badges.push({ label: "中间人", tone: "yellow" });
  }
  const scanChrome = person.body?.scan?.chrome ?? [];
  if (scanChrome.some((c) => c.netTag === "deck")) {
    badges.push({ label: "接入仓", tone: "cyan" });
  }
  if (scanChrome.some((c) => c.netTag === "selfIce")) {
    badges.push({ label: "自我 ICE", tone: "yellow" });
  }
  // 具象创口在 .personWound 单独一行展示部位与原因；仅当只有模糊等级时兜底用小牌提示
  const hasDetailedWounds = (person.body?.injuries?.length ?? 0) > 0;
  const wound = !hasDetailedWounds && person.body ? npcWoundSummary(person.body) : null;
  if (wound?.badge) {
    const high = wound.threat === "high";
    badges.push({
      label: wound.badge,
      tone: high ? "danger" : "yellow",
      solid: high,
    });
  }
  return badges.slice(0, 3);
}

/** 展开某人时顶部快切条里的目标项 */
interface QuickSwitchTarget {
  readonly id: string;
  readonly name: string;
  readonly tone: "hostile" | "nemesis" | "ally" | undefined;
}

interface PersonHackStatus {
  readonly breached: boolean;
  readonly breachedVia?: string | null | undefined;
  readonly activeEffects: readonly string[];
}

/** S 里的一个人：鼠标停在名字格上展开人物档案，点击固定/取消固定 */
function PresentPerson({
  person,
  fixer,
  foe,
  hackStatus,
  index,
  scan,
  groupOpen,
  hasOptics,
  peek,
  switchTargets,
  onScan,
  onCompanion,
  onSetRelation,
  onDraftAction,
}: {
  readonly person: Npc;
  readonly fixer?: Fixer | undefined;
  readonly foe?: CombatFoe | undefined;
  readonly hackStatus?: PersonHackStatus | undefined;
  readonly index: number;
  readonly scan: boolean;
  readonly groupOpen: boolean;
  readonly hasOptics: boolean;
  readonly peek: PeekState;
  readonly switchTargets: readonly QuickSwitchTarget[];
  readonly onScan?: ((id: string) => void) | undefined;
  readonly onCompanion?: ((id: string, following: boolean) => void) | undefined;
  readonly onSetRelation?: ((id: string, text: string) => void | Promise<void>) | undefined;
  readonly onDraftAction?: ((text: string) => void) | undefined;
}) {
  const s = person.body?.scan ?? null;
  const injuries = person.body?.injuries ?? [];
  const wound = npcWoundSummary(person.body);
  const p = usePeek(`person:${person.id}`, peek.expand, peek.setExpand);
  // 义眼扫描模式开启时让给扫描卡
  const open = p.open && !scan;
  // 名字格展开时加宽：收起时等档案收完再缩回原宽，不在收到一半时把档案挤成窄条；同组已展开时候选槽位直接就位
  const lingeredOpen = useLinger(open);
  const wideOn = open || (groupOpen && !scan) || lingeredOpen;
  const tone = profileTone(person, foe);
  const subLabel = foe
    ? [
        foe.gang ?? (person.met ? person.role : "敌对目标"),
        foe.carry.length > 0 ? `可拾取 ${foe.carry.length} 件` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : person.met
      ? `${person.role}${person.faction && person.faction !== "无" ? ` · ${person.faction}` : ""}`
      : person.nemesis
        ? "交过手 · 底细不明"
        : "底细不明";
  const badges = personBadges(person, fixer, foe, hackStatus?.breached);
  const humanityThreat = s ? threatOfHumanity(s.humanityStage) : undefined;
  const scanAlert =
    Boolean(foe) || wound.threat === "high" || humanityThreat === "high" || s?.threat === "high";
  const scanStatusText = s
    ? s.threatLabel
    : foe
      ? injuries.length > 0
        ? `${foe.stateLabel} · ${wound.headline}`
        : wound.badge
          ? `${foe.stateLabel} · ${wound.badge}`
          : foe.stateLabel
      : injuries.length > 0
        ? wound.headline
        : (wound.badge ?? (person.alive ? "存活" : "死亡"));
  const scanStatusThreat = s ? s.threat : foe || wound.threat === "high" ? "high" : wound.threat;
  const netThreat =
    s?.netStatus === "open"
      ? "low"
      : s?.netStatus === "selfIce" || s?.netStatus === "netrunner"
        ? "high"
        : undefined;
  const scanWoundText =
    injuries.length > 0
      ? injuries
          .slice(0, 2)
          .map((inj) => `${inj.partLabel}${inj.tierLabel}（${inj.cause}）`)
          .join("；")
      : null;
  const chromePreview =
    s && s.chrome.length > 0
      ? `${s.chrome
          .slice(0, 2)
          .map((c) => c.name)
          .join(" / ")}${s.chrome.length > 2 ? ` +${s.chrome.length - 2}` : ""}`
      : "";
  const primaryTip = s?.tips[0] ?? null;
  const tilt = useCardTilt<HTMLDivElement>({
    disabled: open || wideOn,
    maxRotate: 5.2,
    shadowShift: 4,
  });
  return (
    // biome-ignore lint/a11y/useSemanticElements: 名字格里套着九宫格和展开面板，不能换成 button
    <div
      className={styles.person}
      style={{ "--i": index } as CSSProperties}
      data-open={wideOn || undefined}
      data-active={open || (groupOpen && !scan) || undefined}
      data-tone={tone}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      aria-label={`${person.name}，${subLabel}${wound.detail ? `，${wound.detail}` : ""}，点击${p.open ? "收起" : "展开"}，按 Esc 收起`}
      onClick={(event) => {
        if (isNestedInteractive(event.target, event.currentTarget)) return;
        if (event.target instanceof Element && event.target.closest(`.${styles.grow}`)) return;
        p.toggle();
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          p.toggle();
        }
      }}
      {...tilt}
    >
      <BlockShadow />
      <NineSlice
        id="map.filterCellBg"
        tint="var(--person-bg, var(--cp-surface))"
        slice={CELL_SLICE}
      />
      <CardGlare
        maskId="map.filterCellBg"
        slice={CELL_SLICE}
        tone={
          tone === "hostile" || tone === "nemesis" ? "red" : tone === "ally" ? "yellow" : "cyan"
        }
      />
      <NineSlice id="map.filterCellFg" tint="var(--person-line)" slice={CELL_SLICE} />
      <CardBorderFx
        maskId="map.filterCellFg"
        slice={CELL_SLICE}
        tone={
          tone === "hostile" || tone === "nemesis" ? "danger" : tone === "ally" ? "yellow" : "cyan"
        }
        phase={-1.4}
        urgent={tone === "hostile" || tone === "nemesis"}
      />
      <NineSlice
        id="panel.glowLeft"
        tint="var(--person-glow, rgb(94 246 255 / 12%))"
        slice={[16, 20, 16, 20]}
        className={styles.personGlow}
      />
      <NineSlice
        id="cyber.cellRarity"
        tint="var(--person-rail, var(--cp-cyan))"
        slice={0}
        className={styles.personRail}
      />
      {/* 常态的名字格：折叠时隐藏并滑入完整档案，避免头像和名字上下重复 */}
      <div className={styles.personSummary}>
        <div className={`${styles.inner} ${styles.personRow}`}>
          <span className={styles.personFaceWrap}>
            <NpcPortrait npc={person} size="md" line="var(--face-line, var(--person-line))" />
            {s && <i className={styles.personScanDot} title="已通过义眼扫描" aria-hidden />}
          </span>
          <span className={styles.personText}>
            <span className={styles.personHead}>
              <b className={styles.personName}>{person.name}</b>
              {person.met && person.alias && <em className={styles.personAlias}>{person.alias}</em>}
            </span>
            <small className={styles.personSub} data-tone={foe ? "hostile" : undefined}>
              {subLabel}
            </small>
            {injuries.length > 0 && wound.detail && (
              <small className={styles.personWound} data-threat={wound.threat} title={wound.detail}>
                {wound.detail}
              </small>
            )}
            {badges.length > 0 && (
              <span className={styles.personBadges}>
                {badges.map((b) => (
                  <span
                    key={b.label}
                    className={styles.personBadge}
                    data-tone={b.tone}
                    data-solid={b.solid || undefined}
                  >
                    <b>{b.label}</b>
                  </span>
                ))}
              </span>
            )}
          </span>
          <span className={styles.personSide}>
            {(() => {
              const relTag = npcRelationTag(person);
              if (!relTag) return null;
              return (
                <span className={styles.personAffinityWrap} title={relTag.title}>
                  <span className={styles.personAffinity} data-tone={relTag.tone}>
                    {relTag.label}
                  </span>
                </span>
              );
            })()}
            <span className={styles.personActions}>
              {hasOptics && onScan && !s && (
                <button
                  type="button"
                  className={styles.personIconBtn}
                  title={`义眼扫描 ${person.name}`}
                  aria-label={`义眼扫描 ${person.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onScan(person.id);
                  }}
                >
                  <Asset id="interaction.scan" tint="currentColor" height={12} />
                </button>
              )}
              {onDraftAction && (
                <button
                  type="button"
                  className={styles.personIconBtn}
                  title={
                    foe
                      ? `向 ${person.name} 发起战术行动`
                      : person.following
                        ? `向同行伙伴 ${person.name} 示意配合`
                        : `与 ${person.name} 互动`
                  }
                  aria-label={`与 ${person.name} 互动`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDraftAction(
                      foe
                        ? `盯紧 ${person.name}，`
                        : person.following
                          ? `向同行的 ${person.name} 示意配合：`
                          : `转向 ${person.name}，`,
                    );
                  }}
                >
                  ▸
                </button>
              )}
            </span>
          </span>
        </div>
      </div>
      <span className={styles.scanCard} data-alert={scanAlert || undefined} aria-hidden={!scan}>
        <NineSlice id="map.tooltipBg" tint="var(--cp-panel-strong)" slice={TOOLTIP_SLICE} />
        <NineSlice
          id="map.tooltipFg"
          tint={scanAlert ? "var(--cp-danger)" : "var(--cp-cyan)"}
          slice={TOOLTIP_SLICE}
        />
        <span
          className={styles.scanLines}
          style={{ backgroundImage: cssUrl("fx.scanlines") }}
          aria-hidden
        />
        <span className={`${styles.inner} ${styles.scanInner}`}>
          <span className={styles.scanTop}>
            <em className={styles.scanBrand}>{s ? "KIROSHI // 已建档" : "KIROSHI // 未扫描"}</em>
            <em className={styles.scanThreatPill} data-threat={scanStatusThreat}>
              {scanStatusText}
            </em>
          </span>
          {scanWoundText && (
            <span className={styles.scanWound} data-threat={wound.threat}>
              创伤 · {scanWoundText}
            </span>
          )}
          {s ? (
            <>
              <span className={styles.scanGrid}>
                <span className={styles.scanCell}>
                  <small>骇入链路</small>
                  <em data-threat={netThreat}>{s.netLabel}</em>
                </span>
                <span className={styles.scanCell}>
                  <small>神经稳态</small>
                  <em data-threat={humanityThreat}>{s.humanityStage}</em>
                </span>
              </span>
              <span className={styles.scanMeta}>
                植入体 <em>{s.chrome.length}</em> 件{chromePreview && ` · ${chromePreview}`}
              </span>
              {primaryTip && <span className={styles.scanTip}>{primaryTip}</span>}
              {onDraftAction && (
                <span className={styles.scanActions}>
                  <button
                    type="button"
                    className={styles.scanQuickBtn}
                    onClick={(event) => {
                      event.stopPropagation();
                      const lead = primaryTip ?? `${s.threatLabel}，${s.netLabel}`;
                      onDraftAction(`利用义眼刚扫出的 ${person.name} 情报（${lead}），`);
                    }}
                  >
                    按情报行动
                  </button>
                </span>
              )}
            </>
          ) : (
            <span className={styles.scanUnscannedRow}>
              <span className={styles.scanMeta}>
                {hasOptics
                  ? `${person.met ? "已建档" : "底细不明"} · 立即透视义体与防线`
                  : "未装完好义眼 · 无法扫描"}
              </span>
              {hasOptics && onScan && (
                <button
                  type="button"
                  className={styles.scanQuickBtn}
                  onClick={(event) => {
                    event.stopPropagation();
                    onScan(person.id);
                  }}
                >
                  义眼扫描
                </button>
              )}
            </span>
          )}
        </span>
      </span>
      {/* 瞄着谁就只看谁：展开时隐藏其他列表项，页签+目标快切+关闭合为单行顶条 */}
      <Grow
        open={open}
        head={null}
        line={
          tone === "hostile"
            ? "var(--cp-danger)"
            : tone === "nemesis"
              ? "var(--cp-red)"
              : tone === "ally"
                ? "var(--cp-yellow)"
                : "var(--cp-cyan)"
        }
      >
        <Profile
          npc={person}
          fixer={fixer}
          foe={foe}
          hackStatus={hackStatus}
          embedded
          headerSlot={
            <>
              {switchTargets.length > 1 && (
                <nav className={styles.personQuickSwitch} aria-label="切换在场目标">
                  {switchTargets.map((target) => {
                    const active = target.id === person.id;
                    return (
                      <button
                        key={target.id}
                        type="button"
                        className={styles.personSwitchBtn}
                        data-tone={target.tone}
                        aria-current={active ? "true" : undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (!active) {
                            peek.setExpand(`person:${target.id}`);
                          }
                        }}
                      >
                        <i aria-hidden />
                        <span>{target.name}</span>
                      </button>
                    );
                  })}
                </nav>
              )}
              <button
                type="button"
                className={styles.personHeadBtn}
                title="收起在场人物档案（Esc）"
                onClick={(event) => {
                  event.stopPropagation();
                  p.close();
                }}
              >
                <span>收起</span>
                <kbd className={styles.personHeadKey}>ESC</kbd>
              </button>
            </>
          }
          onScan={hasOptics ? onScan : undefined}
          onCompanion={onCompanion}
          onSetRelation={onSetRelation}
          onDraftAction={onDraftAction}
        />
      </Grow>
    </div>
  );
}

/** 无独立人物卡但在交战中的场内敌手（杂兵或临时对手） */
function PresentFoe({
  foe,
  index,
  scan,
  onDraftAction,
}: {
  readonly foe: CombatFoe;
  readonly index: number;
  readonly scan: boolean;
  readonly onDraftAction?: ((text: string) => void) | undefined;
}) {
  const saveImages = useSaveImages();
  const dead = foe.state === "dead" || foe.state === "fled";
  const sub = [
    foe.gang ?? "敌对目标",
    foe.carry.length > 0 ? `可拾取：${foe.carry.map((i) => i.name).join("、")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const tierThreat =
    foe.tier === "legend" || foe.tier === "elite"
      ? "high"
      : foe.tier === "veteran"
        ? "even"
        : "low";
  const tilt = useCardTilt<HTMLDivElement>({
    maxRotate: 5.2,
    shadowShift: 4,
  });
  return (
    <div
      className={styles.person}
      style={{ "--i": index } as CSSProperties}
      data-tone="hostile"
      {...tilt}
    >
      <BlockShadow />
      <NineSlice
        id="map.filterCellBg"
        tint="var(--person-bg, var(--cp-surface))"
        slice={CELL_SLICE}
      />
      <CardGlare maskId="map.filterCellBg" slice={CELL_SLICE} tone="red" />
      <NineSlice id="map.filterCellFg" tint="var(--person-line)" slice={CELL_SLICE} />
      <CardBorderFx
        maskId="map.filterCellFg"
        slice={CELL_SLICE}
        tone="danger"
        phase={-0.9}
        urgent={!dead}
      />
      <NineSlice
        id="panel.glowLeft"
        tint="var(--person-glow, rgb(255 0 60 / 18%))"
        slice={[16, 20, 16, 20]}
        className={styles.personGlow}
      />
      <NineSlice
        id="cyber.cellRarity"
        tint="var(--person-rail, var(--cp-danger))"
        slice={0}
        className={styles.personRail}
      />
      <div className={styles.personSummary}>
        <div className={`${styles.inner} ${styles.personRow}`}>
          <span className={styles.personFaceWrap}>
            {/* 有卡的敌手用本人立绘（foe.npc 是人物卡 id）；杂兵没有卡，退回首字 */}
            <Portrait
              imageId={foe.npc ? (saveImages?.bindings.npcs[foe.npc] ?? null) : null}
              assetId={portraitOf(foe.npc, { name: foe.name })}
              name={foe.name}
              size="md"
              dead={dead}
              line="var(--cp-danger)"
              tint="rgb(24 10 14 / 86%)"
            />
          </span>
          <span className={styles.personText}>
            <span className={styles.personHead}>
              <b className={styles.personName}>{foe.name}</b>
            </span>
            <small className={styles.personSub} data-tone="hostile">
              {sub}
            </small>
            <span className={styles.personBadges}>
              <span className={styles.personBadge} data-tone="danger" data-solid>
                <b>{foe.stateLabel}</b>
              </span>
              <span
                className={styles.personBadge}
                data-tone={tierThreat === "high" ? "danger" : "yellow"}
              >
                <b>{foe.tierLabel}</b>
              </span>
            </span>
          </span>
          <span className={styles.personSide}>
            {!dead && onDraftAction ? (
              <span className={styles.personActions}>
                <button
                  type="button"
                  className={styles.personIconBtn}
                  title={`盯紧 ${foe.name} 并行动`}
                  aria-label={`盯紧 ${foe.name} 并行动`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDraftAction(`瞄准 ${foe.name}，`);
                  }}
                >
                  ▸
                </button>
              </span>
            ) : (
              <span className={styles.personState}>{dead ? "脱离" : "交战"}</span>
            )}
          </span>
        </div>
      </div>
      <span className={styles.scanCard} data-alert={!dead || undefined} aria-hidden={!scan}>
        <NineSlice id="map.tooltipBg" tint="var(--cp-panel-strong)" slice={TOOLTIP_SLICE} />
        <NineSlice
          id="map.tooltipFg"
          tint={dead ? "var(--cp-cyan)" : "var(--cp-danger)"}
          slice={TOOLTIP_SLICE}
        />
        <span
          className={styles.scanLines}
          style={{ backgroundImage: cssUrl("fx.scanlines") }}
          aria-hidden
        />
        <span className={`${styles.inner} ${styles.scanInner}`}>
          <span className={styles.scanTop}>
            <em className={styles.scanBrand}>{"KIROSHI // 敌对目标"}</em>
            <em className={styles.scanThreatPill} data-threat={tierThreat}>
              {foe.tierLabel}
            </em>
          </span>
          <span className={styles.scanMeta}>
            状态 <em data-threat={dead ? "low" : "high"}>{foe.stateLabel}</em>
            {foe.gang ? ` · ${foe.gang}` : ""}
          </span>
          {foe.carry.length > 0 && (
            <span className={styles.scanTip}>
              可拾取：{foe.carry.map((i) => i.name).join("、")}
            </span>
          )}
        </span>
      </span>
    </div>
  );
}

type PresentGroupKey = "hostile" | "companion" | "present";

interface PresentEntry {
  readonly group: PresentGroupKey;
  readonly key: string;
  readonly npc?: Npc | undefined;
  readonly foe?: CombatFoe | undefined;
}

const PRESENT_GROUP_META: Readonly<
  Record<PresentGroupKey, { readonly code: string; readonly label: string }>
> = {
  hostile: { code: "HOSTILE", label: "敌对交战" },
  companion: { code: "ALLY", label: "同行伙伴" },
  present: { code: "SCENE", label: "现场人员" },
};

/** S 在场的人：义眼叠加层。按敌对/同行/在场分组，整合人物档案与 Kiroshi 扫描卡 */
export function Present({
  view,
  scan,
  peek,
  onScan,
  onScanAll,
  onScanEnv,
  onToggleScan,
  onCompanion,
  onSetRelation,
  onDraftAction,
}: {
  readonly view: View;
  readonly scan: boolean;
  readonly peek: PeekState;
  /** 档案与扫描卡里的「扫描」按钮：点一下立刻用义眼扫，不调模型 */
  readonly onScan?: ((id: string) => void) | undefined;
  /** 一键扫描全部未扫在场目标 */
  readonly onScanAll?: (() => void) | undefined;
  /** 用当前安装的义眼模型起草一次环境/埋伏/监控扫描行动 */
  readonly onScanEnv?: (() => void) | undefined;
  /** 点击顶栏 TAB 按钮切换扫描视图 */
  readonly onToggleScan?: (() => void) | undefined;
  /** 切换人物随行同行/暂别留守 */
  readonly onCompanion?: ((id: string, following: boolean) => void) | undefined;
  /** 直接补充或修改已结识人物的关系定性 */
  readonly onSetRelation?: ((id: string, text: string) => void | Promise<void>) | undefined;
  /** 按扫描情报生成输入框草稿 */
  readonly onDraftAction?: ((text: string) => void) | undefined;
}) {
  const foes = view.combat.active?.foes ?? [];
  const foeOf = (n: Npc) => foes.find((f) => f.npc === n.id || f.id === n.id || f.name === n.name);
  const herePeople = view.npcs.filter((n) => n.here && n.alive);
  const extraFoes = foes.filter(
    (f) => !herePeople.some((n) => f.npc === n.id || f.id === n.id || f.name === n.name),
  );
  const hostileEntries: PresentEntry[] = [
    ...herePeople
      .filter((n) => Boolean(foeOf(n)))
      .map((n): PresentEntry => ({ group: "hostile", key: `npc:${n.id}`, npc: n, foe: foeOf(n) })),
    ...extraFoes.map((f): PresentEntry => ({ group: "hostile", key: `foe:${f.id}`, foe: f })),
  ];
  const companionEntries: PresentEntry[] = herePeople
    .filter((n) => !foeOf(n) && n.following)
    .map((n): PresentEntry => ({ group: "companion", key: `npc:${n.id}`, npc: n }));
  const regularEntries: PresentEntry[] = herePeople
    .filter((n) => !foeOf(n) && !n.following)
    .map((n): PresentEntry => ({ group: "present", key: `npc:${n.id}`, npc: n }));

  const allEntries = [...hostileEntries, ...companionEntries, ...regularEntries];
  const intactEye = view.cyberware.find((c) => c.slot === "eyes" && !c.broken) ?? null;
  const hackStatusOf = (npc: Npc): PersonHackStatus | undefined => {
    if (!view.hacking) return undefined;
    const hit = view.hacking.breachedTargets.find((b) => b.npc === npc.id || b.target === npc.name);
    const isBreached = Boolean(hit);
    const activeEffects = [
      ...new Set(
        view.hacking.activeEffects
          .filter((e) => {
            if (e.target !== npc.name) return false;
            if (isBreached && e.categoryLabel === null && /破冰|breach/i.test(e.label)) {
              return false;
            }
            return true;
          })
          .map((e) => e.label),
      ),
    ];
    if (!isBreached && activeEffects.length === 0) return undefined;
    return {
      breached: isBreached,
      breachedVia: hit?.via ?? null,
      activeEffects,
    };
  };
  const unscannedCount = herePeople.filter((n) => !n.body?.scan).length;
  const totalCount = allEntries.length;
  const shownEntries = allEntries.slice(0, PRESENT_MAX);
  const open = shownEntries.some((e) => e.npc && peek.expand === `person:${e.npc.id}`);
  const [ready, setReady] = useState(false);
  const wasOpenRef = useRef(false);
  const switching = wasOpenRef.current && open;
  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 550);
    return () => window.clearTimeout(t);
  }, []);
  useEffect(() => {
    wasOpenRef.current = open;
  }, [open]);
  if (totalCount === 0 && !scan) return null;

  const overflow = totalCount - shownEntries.length;
  const distinctGroups = new Set(shownEntries.map((e) => e.group));
  const showGroupHeaders = distinctGroups.size > 1 || hostileEntries.length > 0;
  const switchTargets: readonly QuickSwitchTarget[] = shownEntries
    .filter((e): e is PresentEntry & { readonly npc: Npc } => Boolean(e.npc))
    .map((e) => ({
      id: e.npc.id,
      name: e.npc.name,
      tone: profileTone(e.npc, e.foe),
    }));

  const injuredAllies = (view.combat.active?.allies ?? []).filter(
    (ally) => ally.condition !== "up",
  ).length;
  const summaryBits = [
    hostileEntries.length > 0 ? `交战 ${hostileEntries.length}` : null,
    companionEntries.length > 0
      ? `同行 ${companionEntries.length}${injuredAllies > 0 ? ` · ${injuredAllies} 负伤` : ""}`
      : null,
  ].filter(Boolean);

  return (
    <section
      className={`${styles.block} ${styles.present}`}
      data-layer="optics"
      data-scan={scan || undefined}
      data-open={open || undefined}
      data-switching={switching || undefined}
      data-ready={ready || open || undefined}
      data-combat={hostileEntries.length > 0 || undefined}
      aria-label="在场的人"
    >
      <header className={styles.label}>
        <Asset id="interaction.scan" tint="currentColor" height={17} />
        <span className={styles.labelTitle}>
          {scan ? (intactEye ? `KIROSHI · ${intactEye.name}` : "未装完好义眼") : "在场目标"}
        </span>
        {totalCount > 0 && (
          <em className={styles.presentCount}>
            {overflow > 0 ? `${shownEntries.length}/${totalCount}` : totalCount}
          </em>
        )}
        {summaryBits.length > 0 && !scan && (
          <span className={styles.presentMeta}>{summaryBits.join(" · ")}</span>
        )}
        <span
          className={styles.labelLine}
          style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
          aria-hidden
        />
        {onToggleScan && !open ? (
          <button
            type="button"
            className={styles.labelScanBtn}
            data-active={scan || undefined}
            aria-pressed={scan}
            title="按 Tab 或点击切换 Kiroshi 义眼扫描（开启时自动扫描在场目标）"
            onClick={onToggleScan}
          >
            {scan ? "SCAN ●" : "TAB"}
          </button>
        ) : (
          <kbd className={styles.labelHint}>{scan ? "SCAN" : open ? "ESC" : "TAB"}</kbd>
        )}
      </header>
      {scan && !open && (
        <div className={styles.scanToolbar}>
          {intactEye ? (
            <>
              {unscannedCount > 0 && onScanAll && (
                <button type="button" className={styles.scanToolbarBtn} onClick={onScanAll}>
                  全扫目标（{unscannedCount}）
                </button>
              )}
              {onScanEnv && (
                <button type="button" className={styles.scanToolbarBtn} onClick={onScanEnv}>
                  扫描环境 / 监控 / 伏兵
                </button>
              )}
            </>
          ) : (
            <span className={styles.scanToolbarNote}>
              未装完好义眼：前往义体医生安装或修复后解锁扫描
            </span>
          )}
        </div>
      )}
      {totalCount > 0 && (
        <ul className={styles.presentList}>
          {shownEntries.map((entry, idx) => {
            const prevGroup = idx > 0 ? shownEntries[idx - 1]?.group : null;
            const renderGroupHeader = showGroupHeaders && entry.group !== prevGroup && !open;
            const groupMeta = PRESENT_GROUP_META[entry.group];
            const isSlotOpen = Boolean(entry.npc && peek.expand === `person:${entry.npc.id}`);
            return (
              <li
                key={entry.key}
                className={styles.presentSlot}
                data-open={isSlotOpen || undefined}
              >
                {renderGroupHeader && (
                  <div className={styles.presentGroupHead} data-group={entry.group} aria-hidden>
                    <em>{groupMeta.code}</em>
                    <span>{groupMeta.label}</span>
                    <i />
                  </div>
                )}
                {entry.npc ? (
                  <PresentPerson
                    person={entry.npc}
                    fixer={view.jobs.fixers.find((f) => f.id === entry.npc?.id)}
                    foe={entry.foe}
                    hackStatus={hackStatusOf(entry.npc)}
                    index={idx}
                    scan={scan}
                    groupOpen={open}
                    hasOptics={Boolean(intactEye)}
                    peek={peek}
                    switchTargets={switchTargets}
                    onScan={onScan}
                    onCompanion={onCompanion}
                    onSetRelation={onSetRelation}
                    onDraftAction={onDraftAction}
                  />
                ) : entry.foe ? (
                  <PresentFoe
                    foe={entry.foe}
                    index={idx}
                    scan={scan}
                    onDraftAction={onDraftAction}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {overflow > 0 && (
        <p className={styles.presentMore}>另有 {overflow} 人在场 · 全部人物见「人物」</p>
      )}
    </section>
  );
}
