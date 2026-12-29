import { Asset, cssUrl } from "../../ui/Asset";
import { useLayer } from "../../ui/layers";
import styles from "./deck-quickbar.module.css";
import type { View } from "./view";

export type HackingView = NonNullable<View["hacking"]>;
export type HackProgram = HackingView["programs"][number];

/** 接入仓快捷栏里可点选的在场目标 */
export interface HackTarget {
  readonly key: string;
  readonly npcId?: string | undefined;
  readonly kind: "person" | "env";
  readonly name: string;
  readonly role?: string | undefined;
  readonly tone: "hostile" | "companion" | "present" | "env";
  readonly breached: boolean;
  readonly breachedVia?: string | null | undefined;
  readonly activeEffects?: readonly string[] | undefined;
  readonly netStatus?: "unchromed" | "open" | "selfIce" | "netrunner" | null | undefined;
  readonly netLabel?: string | null | undefined;
  readonly chromeSummary?: string | null | undefined;
}

const PERSON_ONLY_PROGRAM_IDS = new Set([
  "sonic-shock",
  "memory-wipe",
  "reboot-optics",
  "cripple-movement",
  "weapon-glitch",
  "overheat",
  "contagion",
  "cyberpsychosis",
  "suicide",
  "system-collapse",
]);

const ENV_COMPATIBLE_PROGRAM_IDS = new Set(["ping", "short-circuit"]);
const ENV_TEXT_HINT = /局域网|子网|终端|监控|摄像头|无人机|炮塔|门禁|设备|网络节点/;

function isProgramUsableOnEnv(prog: HackProgram): boolean {
  if (prog.requiresFoothold || prog.category === "ultimate") return false;
  if (PERSON_ONLY_PROGRAM_IDS.has(prog.id)) return false;
  if (ENV_COMPATIBLE_PROGRAM_IDS.has(prog.id)) return true;
  const text = `${prog.targetRequirement ?? ""} ${prog.effect ?? ""}`;
  return ENV_TEXT_HINT.test(text);
}

/** 仅当目标确实存在黑冰/局域内网防火墙且尚未破冰时，才显示「破冰入侵」 */
function canShowBreachAction(target: HackTarget): boolean {
  if (target.breached) return false;
  if (target.kind === "env") return true;
  return target.netStatus === "selfIce" || target.netStatus === "netrunner";
}

function buildEnvControlDraft(deckName: string, target: HackTarget): string {
  return `利用${deckName}已攻破的${target.name}内网权限，接管现场监控视野并尝试干扰安防炮塔或解锁门禁`;
}

const TARGET_TONE_LABEL: Readonly<Record<HackTarget["tone"], string>> = {
  hostile: "敌对",
  companion: "同伴",
  present: "在场",
  env: "环境",
};

function buildQuickhackDraft(deckName: string, target: HackTarget, program: HackProgram): string {
  return `启动${deckName}，对${target.name}上传「${program.name}」`;
}

function buildBreachDraft(deckName: string, target: HackTarget): string {
  if (target.kind === "env") {
    return `启动${deckName}，尝试破冰入侵${target.name}的局域内网`;
  }
  return `启动${deckName}，先对${target.name}发起破冰入侵，尝试捅穿其个人黑冰建立立足点`;
}

function thermalCellTone(
  step: number,
  heat: number,
  level: string,
): "warm" | "hot" | "critical" | "empty" {
  if (step > heat) return "empty";
  if (level === "critical" || step >= 5) return "critical";
  if (step >= 3) return "hot";
  return "warm";
}

function programCardTone(
  prog: HackProgram,
  unavailable: boolean,
): "ultimate" | "damage" | "covert" | "control" | "disabled" {
  if (unavailable) return "disabled";
  if (prog.requiresFoothold || prog.category === "ultimate") return "ultimate";
  if (prog.category === "damage") return "damage";
  if (prog.category === "covert") return "covert";
  return "control";
}

function loadLevelCount(load: string | null | undefined): number {
  switch (load) {
    case "light":
      return 1;
    case "medium":
      return 2;
    case "heavy":
      return 3;
    case "extreme":
      return 4;
    default:
      return 0;
  }
}

/** 仅提取单个最关键目标微状态，避免目标按钮塞满彩色标签 */
function primaryTargetTag(target: HackTarget): {
  readonly label: string;
  readonly kind: "breached" | "ice" | "muted";
} | null {
  if (target.breached) return { label: "已破冰", kind: "breached" };
  if (target.netStatus === "netrunner") return { label: "黑客", kind: "ice" };
  if (target.netStatus === "selfIce") return { label: "ICE", kind: "ice" };
  if (target.netStatus === "unchromed") return { label: "无义体", kind: "muted" };
  return null;
}

/** 4 格微缩热负荷刻度（替代拥挤的文字胶囊，避免挤压破解标题） */
function LoadPips({
  load,
  label,
}: {
  readonly load: string | null | undefined;
  readonly label: string | null | undefined;
}) {
  const count = loadLevelCount(load);
  if (count === 0) return null;
  const desc = label ? `热负荷：${label}` : undefined;
  return (
    <span
      className={styles.loadPips}
      data-load={load ?? undefined}
      role="img"
      aria-label={desc}
      title={desc}
    >
      {[1, 2, 3, 4].map((step) => (
        <i key={step} className={styles.loadPip} data-on={step <= count || undefined} />
      ))}
    </span>
  );
}

/**
 * 浮升在输入终端正上方的 2077 网络接入仓快捷破解面板：
 * - 顶栏：硬件型号、黑墙/常规微标、反追踪预警、无边框分段热负荷条、插槽入口与关闭；
 * - 中段：一体化目标导轨 + 单行 Kiroshi 扫描简报（消除重复姓名与嵌套框）；
 * - 主区：双斜切暗面快速破解战术卡片网格，4 格微缩热负荷刻度保证标题清晰可读。
 */
export function DeckQuickbar({
  hacking,
  targets,
  selectedKey,
  hasOptics = false,
  onSelectTarget,
  onPickDraft,
  onScanTarget,
  onScanAllTargets,
  onOpenDeckTab,
  onSetNetworkMode,
  onClose,
}: {
  readonly hacking: HackingView;
  readonly targets: readonly HackTarget[];
  readonly selectedKey: string | null;
  readonly hasOptics?: boolean | undefined;
  readonly onSelectTarget: (key: string | null) => void;
  readonly onPickDraft: (text: string) => void;
  readonly onScanTarget?: ((npcId: string) => void) | undefined;
  readonly onScanAllTargets?: (() => void) | undefined;
  readonly onOpenDeckTab?: (() => void) | undefined;
  readonly onSetNetworkMode?: ((mode: "connected" | "air_gapped") => void) | undefined;
  readonly onClose: () => void;
}) {
  const isBlackwall = hacking.blackwallCapable;
  const canHack = hacking.deckOnline && !hacking.airGapped;
  const selected = targets.find((t) => t.key === selectedKey) ?? targets[0] ?? null;
  const thermalSteps = Array.from(
    { length: Math.max(1, hacking.thermal.maxHeat) },
    (_, i) => i + 1,
  );
  const scanUrl = cssUrl("fx.scanlines");
  const overheatedRisk = hacking.thermal.level === "hot" || hacking.thermal.level === "critical";
  const unscannedNpcCount = targets.filter(
    (t) => t.kind === "person" && Boolean(t.npcId) && t.netStatus == null,
  ).length;

  // 接入全局面板层级栈：Esc 收起并屏蔽背后剧情单键（1–5 / P / O / J / T / M / H）误触发
  useLayer(onClose);

  const breachText = selected
    ? selected.netStatus === "unchromed"
      ? "纯肉体 · 无植入体与个人 ICE"
      : selected.breached
        ? selected.breachedVia
          ? `已破冰 · ${selected.breachedVia}`
          : "已建立入侵立足点"
        : selected.kind === "env"
          ? "局域内网未破冰"
          : selected.netStatus === "open"
            ? "无自我 ICE · 可直接无线破解"
            : selected.netStatus === "selfIce"
              ? "装有自我 ICE · 建议先破冰"
              : selected.netStatus === "netrunner"
                ? "敌方网络黑客 · 警惕反制"
                : hasOptics
                  ? "未扫描 · 未知是否有自我 ICE"
                  : "未装完好义眼 · 无法扫描"
    : null;

  const showIndividualScan = Boolean(
    selected &&
      selected.kind === "person" &&
      selected.netStatus == null &&
      hasOptics &&
      selected.npcId &&
      onScanTarget,
  );

  return (
    <section
      className={styles.popover}
      data-blackwall={isBlackwall || undefined}
      aria-label="网络接入仓快捷破解"
    >
      <div className={styles.surface}>
        <span className={styles.topAccent} aria-hidden="true" />
        {scanUrl && (
          <div
            className={styles.scanOverlay}
            style={{ backgroundImage: scanUrl }}
            aria-hidden="true"
          />
        )}

        <div className={styles.inner}>
          {/* 顶部战术 HUD 状态栏 */}
          <header className={styles.header}>
            <div className={styles.brand}>
              <span className={styles.brandIcon} aria-hidden="true">
                <Asset id="cyber.os" height={13} tint="currentColor" />
              </span>
              <strong className={styles.deckName}>{hacking.deckName}</strong>
              <span className={styles.kicker}>{isBlackwall ? "BLACKWALL" : "QUICKHACK"}</span>
            </div>

            <div className={styles.headerMeta}>
              {hacking.traceAlert && (
                <span
                  className={styles.traceBadge}
                  title={`检测到反向追踪信号（${hacking.traceAlert.at}）：继续高调入侵可能暴露坐标或招致敌方黑客反制`}
                >
                  <i className={styles.alertDot} aria-hidden="true" />
                  反追踪 · {hacking.traceAlert.target}
                </span>
              )}

              <div
                className={styles.thermalMeter}
                data-level={hacking.thermal.level}
                title={`神经热负荷：${hacking.thermal.label}（${hacking.thermal.heat}/${hacking.thermal.maxHeat}）`}
              >
                <span className={styles.thermalLabel}>热负荷</span>
                <span className={styles.thermalCells} aria-hidden="true">
                  {thermalSteps.map((step) => (
                    <i
                      key={step}
                      className={styles.thermalCell}
                      data-tone={thermalCellTone(step, hacking.thermal.heat, hacking.thermal.level)}
                    />
                  ))}
                </span>
                <span className={styles.thermalVal}>
                  {hacking.thermal.heat}/{hacking.thermal.maxHeat}
                </span>
              </div>

              {onOpenDeckTab && (
                <button
                  type="button"
                  className={styles.slotLink}
                  title="打开接入仓界面管理热待命芯片"
                  onClick={() => {
                    onClose();
                    onOpenDeckTab();
                  }}
                >
                  插槽 {hacking.programs.length}/{hacking.slots}
                </button>
              )}
            </div>

            <button
              type="button"
              className={styles.closeBtn}
              aria-label="关闭接入仓快捷栏"
              title="关闭（Esc）"
              onClick={onClose}
            >
              <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                <path
                  d="M2.2 2.2 9.8 9.8M9.8 2.2 2.2 9.8"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="square"
                />
              </svg>
            </button>
          </header>

          {/* 一体化目标导轨 + Kiroshi 单行读数条 */}
          <div className={styles.targetBlock}>
            <div className={styles.targetRail}>
              {targets.length === 0 ? (
                <span className={styles.emptyHint}>当前视野内未扫描到可接入目标</span>
              ) : (
                <div className={styles.targetList} role="listbox" aria-label="在场可扫描目标">
                  {targets.map((target) => {
                    const active = selected?.key === target.key;
                    const primaryTag = primaryTargetTag(target);
                    const effectCount = target.activeEffects?.length ?? 0;
                    return (
                      <button
                        key={target.key}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={styles.targetTab}
                        data-tone={target.tone}
                        data-active={active || undefined}
                        onClick={() => onSelectTarget(target.key)}
                      >
                        <span className={styles.targetDot} aria-hidden="true" />
                        <span className={styles.targetName}>{target.name}</span>
                        {primaryTag && (
                          <span className={styles.targetTag} data-kind={primaryTag.kind}>
                            {primaryTag.label}
                          </span>
                        )}
                        {effectCount > 0 && (
                          <span
                            className={styles.effectCount}
                            title={`已有 ${effectCount} 项生效中的破解`}
                          >
                            +{effectCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {hasOptics && unscannedNpcCount > 0 && onScanAllTargets && (
                <button
                  type="button"
                  className={styles.scanActionBtn}
                  title="立即用义眼扫描所有在场未扫目标（不消耗回合）"
                  onClick={onScanAllTargets}
                >
                  <Asset id="interaction.scan" tint="currentColor" height={11} />
                  <span>全扫 {unscannedNpcCount}</span>
                </button>
              )}
            </div>

            {selected && (
              <div className={styles.telemetryStrip} data-tone={selected.tone}>
                <div className={styles.telemetryMain}>
                  <span className={styles.telemetryKind}>{TARGET_TONE_LABEL[selected.tone]}</span>
                  {selected.role && <span className={styles.telemetryRole}>{selected.role}</span>}
                  {selected.netLabel && (
                    <span className={styles.telemetryMeta}>
                      <em className={styles.telemetryKey}>链路</em>
                      {selected.netLabel}
                    </span>
                  )}
                  {selected.chromeSummary && (
                    <span className={styles.telemetryMeta}>
                      <em className={styles.telemetryKey}>义体</em>
                      {selected.chromeSummary}
                    </span>
                  )}
                  <span
                    className={styles.telemetryBreach}
                    data-breached={
                      selected.breached || selected.netStatus === "open" ? "" : undefined
                    }
                    data-blocked={selected.netStatus === "unchromed" || undefined}
                  >
                    {breachText}
                  </span>
                  {showIndividualScan && (
                    <button
                      type="button"
                      className={styles.scanInlineBtn}
                      title={`立即用义眼扫描 ${selected.name}（不消耗回合）`}
                      onClick={() => {
                        if (selected.npcId && onScanTarget) onScanTarget(selected.npcId);
                      }}
                    >
                      <Asset id="interaction.scan" tint="currentColor" height={10} />
                      <span>扫描</span>
                    </button>
                  )}
                </div>

                {(selected.activeEffects?.length ?? 0) > 0 && (
                  <div className={styles.effectRow}>
                    <span className={styles.effectLabel}>生效中</span>
                    {selected.activeEffects?.map((eff) => (
                      <span key={eff} className={styles.effectPill}>
                        {eff}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 物理断网/接入仓离线拦截条 */}
          {!canHack && (
            <div
              className={styles.overloadWarn}
              data-level={hacking.airGapped ? "hot" : "critical"}
              role="status"
            >
              <i className={styles.warnDot} aria-hidden="true" />
              <span style={{ flex: 1 }}>
                {hacking.airGapped
                  ? "当前已开启物理断网（air_gapped）：免疫远程黑入，但无法无线破解或接入局域网。"
                  : (hacking.deckUnavailableReason ?? "接入仓当前离线，无法执行无线破解。")}
              </span>
              {hacking.airGapped && onSetNetworkMode && (
                <button
                  type="button"
                  className={styles.scanInlineBtn}
                  onClick={() => onSetNetworkMode("connected")}
                >
                  恢复联网
                </button>
              )}
            </div>
          )}

          {/* 过载预警条 */}
          {overheatedRisk && (
            <div className={styles.overloadWarn} data-level={hacking.thermal.level} role="status">
              <i className={styles.warnDot} aria-hidden="true" />
              <span>
                {hacking.thermal.level === "critical"
                  ? "神经热负荷过载临界，继续上传极易触发反烧与神经灼伤。"
                  : "接入仓处于高热状态，连续上传高热/极热芯片可能触发过载。"}
              </span>
            </div>
          )}

          {/* 快速破解战术卡片区 */}
          {selected &&
            (() => {
              const isUnchromed = selected.kind === "person" && selected.netStatus === "unchromed";
              const showBreach = canShowBreachAction(selected);
              const visiblePrograms =
                selected.kind === "env"
                  ? hacking.programs.filter(isProgramUsableOnEnv)
                  : hacking.programs;
              const hiddenEnvCount =
                selected.kind === "env" ? hacking.programs.length - visiblePrograms.length : 0;

              return (
                <div className={styles.programsArea}>
                  {isUnchromed ? (
                    <div className={styles.emptyPrograms}>
                      <span>
                        扫描显示「{selected.name}
                        」未安装电子义体（纯肉体），不存在个人 ICE 或可锁定无线接口。
                      </span>
                    </div>
                  ) : hacking.programs.length === 0 && !showBreach && selected.kind !== "env" ? (
                    <div className={styles.emptyPrograms}>
                      <span>热待命插槽当前为空，无法直接上传快速破解芯片。</span>
                      {onOpenDeckTab && (
                        <button
                          type="button"
                          className={styles.slotLink}
                          onClick={() => {
                            onClose();
                            onOpenDeckTab();
                          }}
                        >
                          去接入仓插装 →
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className={styles.cardGrid}>
                        {showBreach && (
                          <button
                            type="button"
                            className={styles.card}
                            data-tone={!canHack ? "disabled" : "breach"}
                            disabled={!canHack}
                            title={
                              !canHack
                                ? (hacking.deckUnavailableReason ?? "接入仓离线或已物理断网")
                                : selected.kind === "env"
                                  ? "攻破现场局域网与监控节点"
                                  : "捅穿个人黑冰建立立足点，解锁终极神经接管"
                            }
                            onClick={() =>
                              onPickDraft(buildBreachDraft(hacking.deckName, selected))
                            }
                          >
                            <span className={styles.cardSurface}>
                              <span className={styles.cardHead}>
                                <strong className={styles.cardTitle}>破冰入侵</strong>
                                <span className={styles.cardMeta}>
                                  <span className={styles.cardCat} data-cat="breach">
                                    {selected.kind === "env" ? "内网" : "破冰"}
                                  </span>
                                </span>
                              </span>
                              <p className={styles.cardDesc}>
                                {selected.kind === "env"
                                  ? "攻破现场局域网与安防节点，接管周边监控与门禁。"
                                  : "捅穿对方自我 ICE / 个人黑冰建立立足点，解锁终极破解。"}
                              </p>
                            </span>
                          </button>
                        )}

                        {selected.kind === "env" && selected.breached && (
                          <button
                            type="button"
                            className={styles.card}
                            data-tone={!canHack ? "disabled" : "control"}
                            disabled={!canHack}
                            onClick={() =>
                              onPickDraft(buildEnvControlDraft(hacking.deckName, selected))
                            }
                          >
                            <span className={styles.cardSurface}>
                              <span className={styles.cardHead}>
                                <strong className={styles.cardTitle}>接管安防与门禁</strong>
                                <span className={styles.cardMeta}>
                                  <span className={styles.cardCat} data-cat="control">
                                    内网
                                  </span>
                                </span>
                              </span>
                              <p className={styles.cardDesc}>
                                利用已攻破的局域内网权限，调取监控视野、干扰炮塔或解锁门禁。
                              </p>
                            </span>
                          </button>
                        )}

                        {visiblePrograms.map((prog) => {
                          const needBreach = prog.requiresFoothold && !selected.breached;
                          const unavailable = needBreach || !canHack;
                          const tone = programCardTone(prog, unavailable);
                          const lockHint = !canHack
                            ? hacking.airGapped
                              ? "物理断网中"
                              : "接入仓离线"
                            : needBreach
                              ? selected.netStatus === "selfIce" ||
                                selected.netStatus === "netrunner"
                                ? "需先破冰建立立足点"
                                : "需先上传常规破解建立立足点"
                              : null;
                          const tooltip = [
                            prog.effect,
                            prog.loadLabel ? `热负荷：${prog.loadLabel}` : null,
                            prog.targetRequirement ? `接口前提：${prog.targetRequirement}` : null,
                            lockHint ? `暂不可用：${lockHint}` : null,
                          ]
                            .filter(Boolean)
                            .join("\n");

                          return (
                            <button
                              key={prog.id}
                              type="button"
                              className={styles.card}
                              data-tone={tone}
                              disabled={unavailable}
                              title={tooltip}
                              onClick={() =>
                                onPickDraft(buildQuickhackDraft(hacking.deckName, selected, prog))
                              }
                            >
                              <span className={styles.cardSurface}>
                                <span className={styles.cardHead}>
                                  <strong className={styles.cardTitle}>{prog.name}</strong>
                                  <span className={styles.cardMeta}>
                                    {prog.categoryLabel && (
                                      <span
                                        className={styles.cardCat}
                                        data-cat={prog.category ?? undefined}
                                      >
                                        {prog.categoryLabel}
                                      </span>
                                    )}
                                    <LoadPips load={prog.load} label={prog.loadLabel} />
                                  </span>
                                </span>
                                {prog.effect && <p className={styles.cardDesc}>{prog.effect}</p>}
                                {(lockHint || prog.targetRequirement) && (
                                  <span
                                    className={styles.cardFoot}
                                    data-locked={Boolean(lockHint) || undefined}
                                  >
                                    {lockHint ?? prog.targetRequirement}
                                  </span>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {hiddenEnvCount > 0 && (
                        <p className={styles.filterNote}>
                          已过滤 {hiddenEnvCount} 个仅适用于义体人的芯片
                        </p>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

          <footer className={styles.footerHint}>
            <span>点击填入下方草稿 · 不会自动发送</span>
            <kbd className={styles.footerKey}>ESC</kbd>
          </footer>
        </div>
      </div>
    </section>
  );
}
