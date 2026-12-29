import type { ReactNode } from "react";
import { cssUrl, NineSlice } from "../../ui/Asset";
import { ITEM_CELL_SLICE, Panel } from "../../ui/Panel";
import { Portrait } from "../../ui/Portrait";
import { useCardTilt } from "../../ui/useCardTilt";
import { useSaveImages } from "../images/SaveImagesContext";
import { characterPortraitOf } from "./art";
import {
  BlockShadow,
  CardBorderFx,
  CardGlare,
  Grow,
  isNestedInteractive,
  type PeekState,
  QH_CELL_SLICE,
  useLinger,
  useResizing,
} from "./CornerFrame";
import styles from "./corners.module.css";
import { usePeek } from "./peek";
import { neuroTelemetry, type View, woundTelemetry } from "./view";
export type BioTabId = "character" | "deck" | "cyberware" | "chronicle";

/** A 生物监测（3.1）：紧凑斜切 HUD 卡片（血条/神经稳态/硬件一行，点击整卡或按 P 展开） */
export function BioMonitor({
  view,
  peek,
  full,
  tabs,
  wide = false,
  diag = false,
  onOpenTab,
}: {
  readonly view: View;
  readonly peek: PeekState;
  /** 钉住（点块或按 P）时块里放的完整人物/义体页 */
  readonly full: ReactNode;
  /** 展开后顶栏放人物/义体切换页签 */
  readonly tabs?: ReactNode;
  /** 义体页签：展开时朝中列加宽，人体和两侧部位格照原作排开，不挤成长条（第十二节第 11 条） */
  readonly wide?: boolean;
  /** 人物/生物检测页签：展开时中幅加宽以并排展示生理躯体扫描与遥测卡 */
  readonly diag?: boolean;
  /** 点击紧急告警时直接展开到指定页签 */
  readonly onOpenTab?: ((tab: BioTabId) => void) | undefined;
}) {
  const {
    health,
    combat,
    character,
    hacking,
    sandevistan,
    humanity,
    psychosis,
    trauma,
    time,
    cyberware,
  } = view;
  const brokenCount = cyberware.filter((c) => c.broken).length;
  const wound = woundTelemetry(health, combat, cyberware);
  const low = wound.tone === "bad" || wound.tone === "dead" || health.condition !== "up";
  const neuro = neuroTelemetry(humanity, psychosis);
  const saveImages = useSaveImages();
  const portraitId = saveImages?.bindings.playerPortrait ?? character.portrait ?? null;
  const defaultPortrait = characterPortraitOf(character);
  const p = usePeek("bio", peek.expand, peek.setExpand);
  const tilt = useCardTilt<HTMLDivElement>({
    disabled: p.open,
    maxRotate: 5.8,
    shadowShift: 5,
    restRy: 7.5,
  });
  // 整块收起时等内容收完再变回原宽；还开着时切页签直接跟着变，宽度由 CSS 过渡
  const lingeredWide = useLinger(wide && p.open);
  const lingeredDiag = useLinger(diag && p.open);
  const wideOn = p.open ? wide : lingeredWide;
  const diagOn = p.open ? diag && !wide : !wideOn && lingeredDiag;
  const resizing = useResizing(wideOn || diagOn, p.open);

  const deckTone =
    hacking?.thermal.level === "critical" || hacking?.traceAlert
      ? "bad"
      : hacking?.thermal.level === "hot"
        ? "warn"
        : undefined;
  const deckStatusTitle = hacking
    ? [
        hacking.deckName,
        `热负荷：${hacking.thermal.label}（${hacking.thermal.heat}/${hacking.thermal.maxHeat}）`,
        `已插装 ${hacking.programs.length}/${hacking.slots} 枚程序`,
        hacking.traceAlert ? `反追踪警报：${hacking.traceAlert.target}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  const urgentAlert: {
    readonly label: string;
    readonly tone: "bad" | "warn";
    readonly title: string;
    readonly target?: BioTabId;
  } | null = hacking?.traceAlert
    ? {
        label: "反追踪",
        tone: "bad",
        title: `检测到反向追踪信号（${hacking.traceAlert.target} · ${hacking.traceAlert.at}）：点击查看接入仓`,
        target: "deck",
      }
    : hacking?.thermal.level === "critical"
      ? {
          label: `过载 ${hacking.thermal.heat}/${hacking.thermal.maxHeat}`,
          tone: "bad",
          title: "接入仓神经热负荷达到过载临界，继续硬发破解会反烧大脑",
          target: "deck",
        }
      : health.lostLimbs.length > 0
        ? {
            label: "肢体缺损",
            tone: "bad",
            title: `缺损部位：${health.lostLimbs.join("、")}`,
            target: "character",
          }
        : brokenCount > 0
          ? {
              label: `义体损毁 ×${brokenCount}`,
              tone: "bad",
              title: "有义体已损毁，需前往义体医生检修，点击打开义体页",
              target: "cyberware",
            }
          : time.blackLaceWithdrawal
            ? {
                label: "黑蕾丝戒断",
                tone: "bad",
                title: "黑蕾丝停药戒断中，神经反应受损",
                target: "character",
              }
            : trauma.active && !trauma.coverage.ok
              ? {
                  label: "TT受阻",
                  tone: "warn",
                  title: `创伤小组救援受阻：${trauma.coverage.why}`,
                  target: "character",
                }
              : time.fatigued
                ? {
                    label: "疲劳",
                    tone: "warn",
                    title: "连续熬夜导致疲劳，需休息恢复",
                    target: "character",
                  }
                : null;

  const neuroStageTag = psychosis.blackoutOpen
    ? `${humanity.stageLabel}·盲区`
    : psychosis.suppressant.until
      ? `${humanity.stageLabel}·阻断`
      : psychosis.suppressant.withdrawal
        ? `${humanity.stageLabel}·戒断`
        : humanity.stageLabel;

  const primaryWound = wound.items[0];
  const vitalLabel = primaryWound
    ? `${primaryWound.partLabel}${primaryWound.tierLabel}${wound.items.length > 1 ? ` +${wound.items.length - 1}` : ""}`
    : wound.tone === "ok"
      ? wound.scars.length > 0
        ? `无伤 · 疤${wound.scars.length}`
        : "完好"
      : `${wound.title}${health.painSuppressed && wound.level === 2 ? " · 镇痛" : ""}`;
  const vitalTitle = primaryWound
    ? wound.items
        .slice(0, 3)
        .map((item) => `${item.partLabel}${item.tierLabel}（${item.cause} · ${item.careTag}）`)
        .join(" / ")
    : wound.scars.length > 0
      ? `机能完好 · 旧疤：${wound.scars.map((s) => s.summary).join("；")}`
      : "体征平稳，无活动创伤";

  const installedCyberCount = cyberware.filter((c) => !c.broken).length;
  // 右侧硬件槽：按角色核心装备优先显示 接入仓 > 斯安威斯坦 > 创伤小组 > 义体数
  const hardwareStat: {
    readonly key: string;
    readonly value: string;
    readonly tone: "cyan" | "warn" | "bad" | "sandy" | "good" | undefined;
    readonly title: string;
  } = hacking
    ? hacking.airGapped
      ? {
          key: "接入仓",
          value: "已断网",
          tone: "warn",
          title: `${hacking.deckName} · 已开启物理断网（免疫远程黑入，无法无线破解）`,
        }
      : {
          key: hacking.thermal.heat > 0 ? "热负荷" : "接入仓",
          value:
            hacking.thermal.heat > 0
              ? `${hacking.thermal.heat}/${hacking.thermal.maxHeat}`
              : `${hacking.programs.length}/${hacking.slots} 槽`,
          tone: deckTone ?? "cyan",
          title: deckStatusTitle ?? hacking.deckName,
        }
    : sandevistan
      ? {
          key: "操作系统",
          value: sandevistan.kind === "berserk" ? "狂暴中枢" : "斯安威斯坦",
          tone: "sandy",
          title: `${sandevistan.kindLabel}已装机：${sandevistan.name}`,
        }
      : view.bodyRig.activeDrive
        ? {
            key: view.bodyRig.activeDrive.kind === "berserk" ? "狂暴中枢" : "主驱",
            value:
              view.bodyRig.activeDrive.status === "暂不可用"
                ? `冷却 ${view.bodyRig.activeDrive.cooldownMinutes}分`
                : view.bodyRig.activeDrive.status,
            tone: view.bodyRig.activeDrive.status === "暂不可用" ? "warn" : "bad",
            title: view.bodyRig.activeDrive.reason ?? view.bodyRig.activeDrive.name,
          }
        : trauma.active
          ? {
              key: "创伤小组",
              value: trauma.coverage.ok ? trauma.tierLabel : "受阻",
              tone: trauma.coverage.ok ? "good" : "warn",
              title: trauma.coverage.ok
                ? `创伤小组 ${trauma.tierLabel} 保障待命`
                : `创伤小组救援受阻：${trauma.coverage.why}`,
            }
          : {
              key: "义体",
              value: `${installedCyberCount} 件`,
              tone: brokenCount > 0 ? "bad" : undefined,
              title:
                brokenCount > 0
                  ? `已装 ${installedCyberCount} 件义体，另有 ${brokenCount} 件损毁待修`
                  : `当前已装机 ${installedCyberCount} 件义体`,
            };

  const neuroTitle = `神经稳态 ${humanity.current}/100 · ${neuro.summary}${
    psychosis.suppressant.until
      ? ` · 免疫抑剂至 ${psychosis.suppressant.until}`
      : psychosis.suppressant.withdrawal
        ? " · 停药戒断中"
        : ""
  }`;
  const neuroCellCount = 12;
  const activeNeuroCells = Math.max(
    0,
    Math.min(neuroCellCount, Math.round((humanity.current / 100) * neuroCellCount)),
  );
  const vitalCellLine =
    wound.tone === "bad" || wound.tone === "dead"
      ? "rgb(255 0 60 / 62%)"
      : wound.tone === "hurt"
        ? "rgb(255 156 66 / 54%)"
        : wound.tone === "warn"
          ? "rgb(252 238 10 / 48%)"
          : "rgb(255 97 88 / 32%)";
  const hwCellLine =
    hardwareStat.tone === "bad"
      ? "rgb(255 0 60 / 62%)"
      : hardwareStat.tone === "warn" || hardwareStat.tone === "sandy"
        ? "rgb(252 238 10 / 46%)"
        : hardwareStat.tone === "good"
          ? "rgb(63 230 160 / 46%)"
          : "rgb(94 246 255 / 34%)";
  const neuroGaugeTone = neuro.tone === "bad" ? "bad" : neuro.tone === "warn" ? "warn" : "ok";

  const openOrToggle = (tab: BioTabId) => {
    if (onOpenTab) {
      onOpenTab(tab);
    } else {
      p.toggle();
    }
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: 块里套着面板和按钮，不能整个换成 button
    <div
      className={`${styles.block} ${styles.bio}`}
      data-layer="os"
      data-low={low || undefined}
      data-open={p.open || undefined}
      data-wide={wideOn || undefined}
      data-diag={diagOn || undefined}
      data-resizing={resizing || undefined}
      role="button"
      tabIndex={0}
      aria-expanded={p.open}
      aria-label={`生物监测，点击${p.open ? "收起" : "展开"}，按 P 或 Esc 收起`}
      onClick={(event) => {
        if (isNestedInteractive(event.target, event.currentTarget)) return;
        if (
          event.target instanceof Element &&
          event.target.closest(`.${styles.grow}`) &&
          !event.target.closest(`.${styles.bioDrawerMeta}`)
        ) {
          return;
        }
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
      <Panel
        as="section"
        line="var(--cp-red)"
        className={styles.bioPanel}
        surface={<CardGlare maskId="notify.itemCellBg" slice={ITEM_CELL_SLICE} tone="red" />}
        borderFx={
          <CardBorderFx
            maskId="notify.itemCellFg"
            slice={ITEM_CELL_SLICE}
            tone={low ? "danger" : "red"}
            phase={-0.6}
            urgent={low || neuro.tone === "bad" || urgentAlert?.tone === "bad"}
          />
        }
      >
        {/* 常态：2077 生物监测终端卡——顶部系统标尺、主体头像/代号+体征/硬件双切角读数格、底部 12 格神经稳态刻槽 */}
        <div className={styles.bioHud}>
          <div className={styles.bioHudInner}>
            <div className={styles.bioHudBar}>
              <span className={styles.bioCodeTag}>KIROSHI {"//"} BIOMON</span>
              <span
                className={styles.bioBarLine}
                style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
                aria-hidden
              />
              {urgentAlert &&
                (urgentAlert.target && onOpenTab ? (
                  <button
                    type="button"
                    className={styles.bioUrgent}
                    data-tone={urgentAlert.tone}
                    title={urgentAlert.title}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (urgentAlert.target) openOrToggle(urgentAlert.target);
                    }}
                  >
                    {urgentAlert.label}
                  </button>
                ) : (
                  <span
                    className={styles.bioUrgent}
                    data-tone={urgentAlert.tone}
                    title={urgentAlert.title}
                  >
                    {urgentAlert.label}
                  </span>
                ))}
              <kbd className={styles.bioKeyHint}>P</kbd>
            </div>

            <div className={styles.bioTopRow}>
              <span
                className={styles.bioEmblemWrap}
                title={`${character.name ?? "宿主"} · 外界风声 ${character.reputationLabel}：${character.reputationSummary}`}
              >
                <Portrait
                  imageId={portraitId}
                  assetId={defaultPortrait}
                  name={character.name ?? "宿主"}
                  size="lg"
                  line={low ? "var(--cp-danger)" : "rgb(255 97 88 / 72%)"}
                  tint="var(--cp-surface-strong)"
                />
              </span>

              <div className={styles.bioIdentCol}>
                <div className={styles.bioNameRow}>
                  <b className={styles.bioCallsign}>{character.name ?? "宿主"}</b>
                  <span className={styles.bioCred} title={character.reputationSummary}>
                    {character.reputationLabel}
                  </span>
                  {trauma.active && (
                    <span
                      className={styles.bioTtTag}
                      data-blocked={!trauma.coverage.ok || undefined}
                      title={
                        trauma.coverage.ok
                          ? `创伤小组 ${trauma.tierLabel} 保障待命`
                          : `创伤小组受阻：${trauma.coverage.why}`
                      }
                    >
                      TT·{trauma.tierLabel}
                    </span>
                  )}
                  <kbd className={styles.bioCompactKey}>P</kbd>
                </div>

                <div className={styles.bioCells}>
                  <div className={styles.bioCell} data-tone={wound.tone} title={vitalTitle}>
                    <NineSlice
                      id="qh.cellBg"
                      tint={low ? "rgb(36 9 16 / 86%)" : "rgb(14 14 23 / 78%)"}
                      slice={QH_CELL_SLICE}
                      className={styles.bioCellFrame}
                    />
                    <NineSlice
                      id="qh.cellFg"
                      tint={vitalCellLine}
                      slice={QH_CELL_SLICE}
                      className={styles.bioCellFrame}
                    />
                    <span className={styles.bioCellKey}>体征</span>
                    <strong className={styles.bioCellVal}>{vitalLabel}</strong>
                  </div>

                  <div
                    className={styles.bioCell}
                    data-tone={hardwareStat.tone}
                    title={hardwareStat.title}
                  >
                    <NineSlice
                      id="qh.cellBg"
                      tint={
                        hardwareStat.tone === "bad" ? "rgb(36 9 16 / 86%)" : "rgb(14 16 26 / 78%)"
                      }
                      slice={QH_CELL_SLICE}
                      className={styles.bioCellFrame}
                    />
                    <NineSlice
                      id="qh.cellFg"
                      tint={hwCellLine}
                      slice={QH_CELL_SLICE}
                      className={styles.bioCellFrame}
                    />
                    <span className={styles.bioCellKey}>{hardwareStat.key}</span>
                    <strong className={styles.bioCellVal}>{hardwareStat.value}</strong>
                  </div>
                </div>
              </div>
            </div>

            <div className={styles.bioNeuroStrip} data-tone={neuroGaugeTone} title={neuroTitle}>
              <div className={styles.bioNeuroHead}>
                <span className={styles.bioNeuroKey}>NEURO {"//"} 神经稳态</span>
                <span className={styles.bioNeuroVal}>
                  <em className={styles.bioNeuroStage}>{neuroStageTag}</em>
                  <b className={styles.bioNeuroScore}>{humanity.current}</b>
                </span>
              </div>
              <div className={styles.bioNeuroGauge} aria-hidden="true">
                {Array.from({ length: neuroCellCount }, (_, idx) => {
                  const active = idx < activeNeuroCells;
                  return (
                    <span
                      // biome-ignore lint/suspicious/noArrayIndexKey: 12 格固定神经稳态刻槽
                      key={idx}
                      className={styles.bioNeuroCell}
                      data-on={active || undefined}
                      data-tone={active ? neuroGaugeTone : undefined}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <Grow
          open={p.open}
          line="var(--cp-red)"
          head={
            <header className={styles.bioDrawerHead}>
              {tabs ?? <span className={styles.bioDrawerTitle}>人物</span>}
              <span className={styles.bioDrawerMeta}>
                {character.name && <em>{character.name}</em>}
                <kbd title="快捷键 P 或 Esc 收起，Q/E 切换页签">ESC</kbd>
              </span>
            </header>
          }
        >
          {full}
        </Grow>
      </Panel>
    </div>
  );
}
