import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import type { AssetId } from "../../assets";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { CellFrame } from "../../ui/FrameBox";
import { ITEM_CELL_SLICE, Panel } from "../../ui/Panel";
import { useCardTilt } from "../../ui/useCardTilt";
import { shopPoiIconOf, weaponHudIconOf } from "./art";
import styles from "./corners.module.css";
import { NpcPortrait } from "./Profile";
import { usePeek } from "./peek";
import {
  displayItemName,
  districtIcon,
  locationLabel,
  type TrackTelemetry,
  type View,
} from "./view";
import { weaponPreview } from "./weaponPreview";

/**
 * 四角（2077-interface-plan.md 第九节）：A 生物监测左上、S 在场的人左中、G 未读左下、
 * B 地点右上、C 追踪右中、H 随身武器与物品栏右下，横幅在中列顶上。
 * 点击卡片或按快捷键（P/J/T/O）就地朝屏幕中间展开、盖在中列上，块本身不动；悬停仅触发 3D 按压质感，不自动展开。
 * 素材和切法照 U0 视觉稿 NeuralMock，不用 CSS 画边框
 */

import {
  BlockShadow,
  CardBorderFx,
  CardGlare,
  CELL_SLICE,
  Grow,
  isNestedInteractive,
  PANEL_SLICE,
  type PeekState,
  SLOT_SLICE,
  useLinger,
  useResizing,
} from "./CornerFrame";

export { BioMonitor, type BioTabId } from "./BioMonitor";
export { CornerSide, PinTabs } from "./CornerFrame";
export { Present } from "./PresentTargets";

/** 追踪最多几条；展开后列全部 */
const TRACK_MAX = 1;
/** G 未读：map.panel 侧板，整合消息 / 新闻 / 芯片三个入口；收起时显示未读计数，点开或按 T 读详情 */
export function Unread({
  counts,
  view,
  peek,
  full,
  tabs,
}: {
  readonly view: View;
  readonly peek: PeekState;
  readonly counts: { messages: number; news: number; shards: number; total: number };
  /** 钉住（点块或按 T）时块里放的消息、新闻与芯片 */
  readonly full: ReactNode;
  /** 消息、新闻、芯片页签：块往上长，页签放在底下挨着常态那一行，不跟内容一起滚走（用户定的） */
  readonly tabs?: ReactNode;
}) {
  const p = usePeek("unread", peek.expand, peek.setExpand);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (p.open) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && rootRef.current?.contains(active)) {
      active.blur();
    }
  }, [p.open]);
  // 未读面板展开时总是加宽；整块收起时等内容收完再变回原宽
  const lingered = useLinger(p.open);
  const wideOn = p.open || lingered;
  const resizing = useResizing(wideOn, p.open);
  const items: readonly { readonly label: string; readonly icon: AssetId; readonly n: number }[] = [
    { label: "消息", icon: "notify.attention", n: counts.messages },
    { label: "新闻", icon: "notify.journal", n: counts.news },
    { label: "资料", icon: "interaction.jackIn", n: counts.shards },
  ];
  const shown = items.filter((i) => i.n > 0);
  // 一直显示：这里就是消息与芯片的入口，读完了也要找得到
  const newest = view.phone.messages.find((m) => !m.read) ?? null;
  const totalUnread = counts.total;
  const tilt = useCardTilt<HTMLDivElement>({
    disabled: p.open,
    maxRotate: 5.8,
    shadowShift: 5,
    restRy: 7.5,
  });
  return (
    // biome-ignore lint/a11y/useSemanticElements: 块里套着九宫格和展开面板，不能整个换成 button
    <div
      ref={rootRef}
      className={`${styles.block} ${styles.unread}`}
      data-layer="os"
      data-open={p.open || undefined}
      data-wide={wideOn || undefined}
      data-resizing={resizing || undefined}
      aria-label={`未读消息，点击${p.open ? "收起" : "展开"}，按 T 或 Esc 收起`}
      role="button"
      tabIndex={0}
      aria-expanded={p.open}
      onClick={(event) => {
        if (isNestedInteractive(event.target, event.currentTarget)) return;
        // 点击展开正文区（选联系人、复制消息、漏点按钮或输入框边缘）不顺手关闭；点外框或底栏再切换收起
        if (event.target instanceof Element && event.target.closest(`.${styles.grow}`)) {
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
      <NineSlice
        id="map.panelBg"
        tint={p.open ? "var(--cp-panel-strong)" : "var(--cp-surface)"}
        slice={PANEL_SLICE}
      />
      <CardGlare maskId="map.panelBg" slice={PANEL_SLICE} tone="red" />
      <NineSlice id="map.panelFg" tint="var(--cp-red)" slice={PANEL_SLICE} />
      <CardBorderFx maskId="map.panelFg" slice={PANEL_SLICE} tone="red" phase={-3.4} />
      <div className={`${styles.inner} ${styles.unreadInner}`}>
        <Grow
          open={p.open}
          head={null}
          title="消息 · 资料"
          hint={p.open ? "ESC" : "T"}
          line="var(--cp-red)"
        >
          {full}
        </Grow>
        {p.open && tabs ? (
          <div className={styles.unreadTabs}>
            {tabs}
            <span className={styles.unreadTabMeta}>
              <span className={styles.unreadTabStat} data-active={totalUnread > 0 || undefined}>
                {totalUnread > 0 ? `未读 ${totalUnread}` : "全部已读"}
              </span>
              <button
                type="button"
                className={styles.unreadCloseBtn}
                title="收起消息终端（Esc / T）"
                onClick={p.toggle}
              >
                ESC
              </button>
            </span>
          </div>
        ) : (
          <>
            <div className={styles.unreadCounts}>
              {shown.length === 0 ? (
                <span className={styles.unreadIdle}>
                  <Asset id="notify.attention" tint="var(--cp-red-dim)" height={15} />
                  <span>通讯终端 · 无未读</span>
                </span>
              ) : (
                shown.map((i) => (
                  <span key={i.label} className={styles.unreadChip}>
                    <Asset id={i.icon} tint="var(--cp-red)" height={16} />
                    <span>{i.label}</span>
                    <b>{i.n}</b>
                  </span>
                ))
              )}
              <kbd className={styles.unreadKey}>T</kbd>
            </div>
            {newest && (
              <p className={styles.unreadLatest}>
                <b>{newest.name}</b>
                {newest.text}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** 地点块下面常态最多列几条威胁，再多的写「还有几个」，去地图里看 */
const ZONE_THREAT_MAX = 3;

/** 地点服务条：NineSlice CellFrame + 左侧状态竖条 + POI 图标 + 店名 + 业态标签 */
function ZoneServiceBar({
  icon,
  name,
  tag,
  blackMarket,
  onClick,
}: {
  readonly icon: AssetId;
  readonly name: string;
  readonly tag: string;
  readonly blackMarket?: boolean;
  readonly onClick: () => void;
}) {
  const tilt = useCardTilt<HTMLButtonElement>({
    maxRotate: 4.2,
    shadowShift: 3,
  });
  return (
    <button
      type="button"
      className={styles.zoneService}
      data-black-market={blackMarket || undefined}
      onClick={onClick}
      {...tilt}
    >
      <CellFrame
        surface={
          <CardGlare
            maskId="map.filterCellBg"
            slice={CELL_SLICE}
            tone={blackMarket ? "yellow" : "cyan"}
          />
        }
        borderFx={
          <CardBorderFx
            maskId="map.filterCellFg"
            slice={CELL_SLICE}
            tone={blackMarket ? "yellow" : "cyan"}
            phase={-3.1}
          />
        }
      />
      <NineSlice
        id="cyber.cellRarity"
        tint="var(--service-rail, var(--cp-cyan))"
        slice={0}
        className={styles.zoneServiceRail}
      />
      <Asset id={icon} height={15} tint="currentColor" className={styles.zoneServiceIcon} />
      <span className={styles.zoneServiceName}>{name}</span>
      <span className={styles.zoneServiceTag}>{tag}</span>
      <span className={styles.zoneServiceGo} aria-hidden>
        ▸
      </span>
    </button>
  );
}

/**
 * B 地点、时间、热度：义眼叠加层，原作 zone_update 的框。
 * 不再悬停展开（用户定的，计划第十二节第 9 条）：威胁常态就列在框下面，没人盯上就不占地方；
 * 点地点框或按 Enter / 空格打开大地图，同 M 键。
 */
export function Zone({
  view,
  onMap,
  onShop,
  onRipperdoc,
  onAutofixer,
  onBuyHome,
  onPayRent,
}: {
  readonly view: View;
  readonly onMap: () => void;
  readonly onShop: (id: string) => void;
  readonly onRipperdoc: () => void;
  readonly onAutofixer?: (() => void) | undefined;
  readonly onBuyHome?: ((id: string) => void) | undefined;
  readonly onPayRent?: ((id: string) => void) | undefined;
}) {
  const { heat, stealth } = view;
  const bounty = heat.bounties.reduce((sum, b) => sum + b.reward, 0);
  // NCPD 警星与基础悬赏金额已在地点卡内部显示，外部威胁条不再重复列 NCPD 星级，避免右上角满屏星星
  const threats = [...view.threats]
    .filter((t) => t.id !== "heat:ncpd" && !(t.id.startsWith("heat:bounty:") && t.who === "悬赏"))
    .sort((a, b) => b.level - a.level);
  const shownThreats = threats.slice(0, ZONE_THREAT_MAX);
  const homesForSaleHere = view.safehouse.forSale.filter((h) => !h.locked);
  const homesNeedingRent = view.safehouse.homes.filter(
    (h) => h.tenure === "rented" && (h.locked || h.rentDue),
  );
  const hasServices =
    view.shops.length > 0 ||
    Boolean(view.ripperdoc) ||
    Boolean(view.travel.autofixer && onAutofixer) ||
    (homesForSaleHere.length > 0 && Boolean(onBuyHome)) ||
    (homesNeedingRent.length > 0 && Boolean(onPayRent));
  const tilt = useCardTilt<HTMLDivElement>({
    maxRotate: 5.8,
    shadowShift: 5,
  });
  return (
    <div className={`${styles.block} ${styles.zone}`} data-layer="optics">
      {/* biome-ignore lint/a11y/useSemanticElements: 地点框里套着原作框和威胁列表，不能整个换成 button */}
      <div
        className={styles.zoneHit}
        aria-label="地点，打开地图"
        role="button"
        tabIndex={0}
        onClick={onMap}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onMap();
          }
        }}
        {...tilt}
      >
        <div className={styles.zoneHead}>
          <BlockShadow />
          <Asset
            id="hud.zoneFrame"
            tint="var(--cp-yellow)"
            height={96}
            className={styles.zoneFrame}
          />
          <Asset
            id="hud.zoneFrame"
            tint="transparent"
            height={96}
            style={{ ["--border-delay" as string]: "-1.8s" } as CSSProperties}
            className={`${styles.zoneFrame} ${styles.cardBorderFx} ${styles.borderFxYellow}${heat.pursuit === "dispatch" || heat.pursuit === "lockdown" || heat.pursuit === "maxtac" || heat.pursuit === "netwatch" || stealth.level >= 2 ? ` ${styles.borderFxUrgent}` : ""}`}
          />
          <div className={styles.zoneText}>
            <div className={styles.zoneTitleRow}>
              <b>{view.names.location ?? locationLabel(view.location)}</b>
              <kbd className={styles.zoneKeyHint}>M</kbd>
            </div>
            <span className={styles.zoneMeta}>
              <time>{view.time.text}</time>
              <span aria-hidden>·</span>
              <span>{view.time.periodLabel}</span>
              <span aria-hidden>·</span>
              <span title={view.weather.note}>{view.weather.label}</span>
            </span>
            <span className={styles.heat}>
              {heat.pursuit !== "none" ? (
                <small
                  title={`当前街头执法态势：${heat.pursuitLabel}${heat.lastSeen ? `（最近目击 ${heat.lastSeen}）` : ""}`}
                >
                  {`▲ ${heat.pursuitLabel}`}
                </small>
              ) : heat.warrants.length > 0 ? (
                <small
                  title={`NCPD 数据库挂有 ${heat.warrants.length} 条未销通缉档案（${heat.warrants.map((w) => `${w.severityLabel}：${w.reason}`).join("；")}）`}
                >
                  {`▲ 在逃案底 ×${heat.warrants.length}`}
                </small>
              ) : bounty === 0 && stealth.level === 0 ? (
                <span className={styles.starsEmpty}>无布控</span>
              ) : null}
              {heat.pursuit !== "none" && heat.warrants.length > 0 && (
                <small
                  title={`未销通缉档案：${heat.warrants.map((w) => `${w.severityLabel}：${w.reason}`).join("；")}`}
                >
                  {` · 案底 ×${heat.warrants.length}`}
                </small>
              )}
              {bounty > 0 && <small>{` 悬赏 ${bounty.toLocaleString("en-US")} €$`}</small>}
              {stealth.level > 0 && (
                <small
                  data-alert={stealth.level}
                  title={`当前地点警戒：${stealth.label}（${stealth.level}/3）｜入侵安保链路或记忆擦除可降档`}
                >
                  {` ◆ ${stealth.label}`}
                </small>
              )}
            </span>
          </div>
          {/* 原作地区徽章自带颜色，有的没有透明底，不能当蒙版染色 */}
          <Asset id={districtIcon(view.names.district ?? view.location)} height={44} />
        </div>
        {/* 非 NCPD 外部威胁（敌对势力/仇家/赏金猎人）收进紧贴地点卡下沿的轻量战术条，不再用星号与警星混淆 */}
        {shownThreats.length > 0 && (
          <div className={styles.zoneThreats}>
            <ul className={styles.zoneThreatList} aria-label="威胁">
              {shownThreats.map((t) => (
                <li key={t.id} data-level={t.level} title={t.reason}>
                  <span className={styles.zoneThreatStars}>
                    {t.level >= 5 ? "极危" : t.level >= 4 ? "高危" : t.level >= 3 ? "警戒" : "敌意"}
                  </span>
                  <b>{t.who}</b>
                  <small>{t.sourceLabel}</small>
                </li>
              ))}
              {threats.length > ZONE_THREAT_MAX && (
                <li className={styles.zoneThreatMore}>
                  还有 {threats.length - ZONE_THREAT_MAX} 个，点开地图看
                </li>
              )}
            </ul>
          </div>
        )}
        {(view.hacking?.breaches.length ?? 0) > 0 && (
          <div className={styles.zoneThreats}>
            <ul className={styles.zoneThreatList} aria-label="已控内网">
              {view.hacking?.breaches.map((b) => (
                <li
                  key={`${b.name}-${b.at}`}
                  title={`已攻破内网（${b.at}）：${b.gains.join("、")}`}
                >
                  <b>{b.name}</b>
                  <small>{b.gains.join("/")}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {hasServices && (
        <section className={styles.zoneServices} aria-label="当前地点服务与商家">
          {view.shops.map((shop) => (
            <ZoneServiceBar
              key={shop.id}
              icon={shopPoiIconOf(shop.kind)}
              name={shop.name}
              tag={shop.blackMarket ? "黑市" : "商店"}
              blackMarket={shop.blackMarket}
              onClick={() => onShop(shop.id)}
            />
          ))}
          {view.ripperdoc && (
            <ZoneServiceBar
              icon="map.poi.ripperdoc"
              name={view.ripperdoc.name}
              tag={
                view.ripperdoc.mood?.lock
                  ? "拒诊"
                  : view.ripperdoc.blackMarket
                    ? "黑市"
                    : "义体诊所"
              }
              blackMarket={Boolean(view.ripperdoc.blackMarket || view.ripperdoc.mood?.lock)}
              onClick={onRipperdoc}
            />
          )}
          {view.travel.autofixer && onAutofixer && (
            <ZoneServiceBar
              icon="map.poi.autofixer"
              name={view.travel.autofixer.name}
              tag="购车终端"
              onClick={onAutofixer}
            />
          )}
          {onBuyHome &&
            homesForSaleHere.map((home) => (
              <ZoneServiceBar
                key={home.id}
                icon="map.poi.apartment"
                name={home.name}
                tag={`${home.price.toLocaleString("en-US")} €`}
                onClick={() => onBuyHome(home.id)}
              />
            ))}
          {onPayRent &&
            homesNeedingRent.map((home) => (
              <ZoneServiceBar
                key={`rent-${home.id}`}
                icon="map.poi.apartment"
                name={`${home.name} · ${home.locked ? "缴租解锁" : "续缴房租"}`}
                tag={`${(home.rentAmount ?? 1200).toLocaleString("en-US")} €`}
                blackMarket={home.locked}
                onClick={() => onPayRent(home.id)}
              />
            ))}
        </section>
      )}
    </div>
  );
}

/** C 追踪：统一展示在办事项/约定、临期账务与待接风声；展开后可直达地图定位、接单、缴租或写入行动框，children 是 D 系统通知 */
export function Track({
  view,
  track,
  peek,
  full,
  children,
}: {
  readonly view: View;
  readonly peek: PeekState;
  readonly track: TrackTelemetry;
  /** 钉住（点块或按 J）时块里放的完整内容 */
  readonly full: ReactNode;
  readonly children?: ReactNode;
}) {
  const p = usePeek("track", peek.expand, peek.setExpand);

  const rows = track.preview.slice(0, TRACK_MAX);
  const totalShown = track.activeCount + track.offeredCount;
  const idle = totalShown === 0;
  const statusPill =
    track.overdueCount > 0
      ? ({ tone: "bad", label: `超期 ${track.overdueCount}` } as const)
      : track.activeCount > 0
        ? ({ tone: "warn", label: `在办 ${track.activeCount}` } as const)
        : track.offeredCount > 0
          ? ({ tone: "cyan", label: `待决 ${track.offeredCount}` } as const)
          : ({ tone: "muted", label: "无待办" } as const);
  const eddiesText = view.money.eddies.toLocaleString("en-US");
  const tilt = useCardTilt<HTMLDivElement>({
    disabled: p.open,
    maxRotate: 5.8,
    shadowShift: 5,
  });

  return (
    <div
      className={`${styles.block} ${styles.track}`}
      data-layer="optics"
      data-open={p.open || undefined}
      data-idle={idle || undefined}
    >
      {
        // biome-ignore lint/a11y/useSemanticElements: 追踪框里套着可展开详情，不能整个换成 button
        <div
          className={styles.trackHit}
          role="button"
          tabIndex={0}
          aria-expanded={p.open}
          aria-label={`追踪，点击${p.open ? "收起" : "展开"}，按 J 切换，按 Esc 收起`}
          onClick={(event) => {
            if (isNestedInteractive(event.target, event.currentTarget)) return;
            if (event.target instanceof Element && event.target.closest(`.${styles.grow}`)) {
              return;
            }
            p.toggle();
          }}
          onKeyDown={(event) => {
            if (
              event.target === event.currentTarget &&
              (event.key === "Enter" || event.key === " ")
            ) {
              event.preventDefault();
              p.toggle();
            }
          }}
          {...tilt}
        >
          <BlockShadow />
          <Panel
            as="section"
            line="var(--cp-yellow)"
            surface={<CardGlare maskId="notify.itemCellBg" slice={ITEM_CELL_SLICE} tone="yellow" />}
            borderFx={
              <CardBorderFx
                maskId="notify.itemCellFg"
                slice={ITEM_CELL_SLICE}
                tone="yellow"
                phase={-3.7}
              />
            }
          >
            <div className={styles.trackHead}>
              <span className={styles.trackHeadLeft}>
                {p.open && (
                  <Asset
                    id="notify.journal"
                    tint="var(--cp-yellow)"
                    height={16}
                    className={styles.trackHeadIcon}
                  />
                )}
                <h2 className={styles.trackTitle}>追踪</h2>
                {p.open && <span className={styles.trackKicker}>{"OBJECTIVE // LOG"}</span>}
                <span className={styles.trackStatus} data-tone={statusPill.tone}>
                  {statusPill.label}
                </span>
              </span>
              {p.open ? (
                <span className={styles.trackHeadRight}>
                  <span className={styles.trackCash} title={`当前随身欧元：${eddiesText} €`}>
                    <Asset id="notify.cash" tint="var(--cp-yellow)" height={13} />
                    <b>{eddiesText}</b>
                  </span>
                  <button
                    type="button"
                    className={styles.trackCloseBtn}
                    title="收起追踪面板（Esc / J）"
                    onClick={p.toggle}
                  >
                    ESC
                  </button>
                </span>
              ) : (
                <kbd className={styles.trackKeyHint}>J</kbd>
              )}
            </div>
            {/* 常态摘要在展开后收进 0fr，腾出纵向空间；空闲态保持极简，仅留标题栏 */}
            {!idle && (
              <div className={styles.trackSummary}>
                <div className={styles.trackSummaryInner}>
                  <ul className={styles.trackList}>
                    {rows.map((r) => {
                      const loc =
                        r.location && !r.progress?.includes(r.location) ? r.location : null;
                      const sub = [r.sourceLabel, r.progress, loc].filter(Boolean).join(" · ");
                      return (
                        <li
                          key={r.id}
                          data-overdue={r.status === "overdue" || undefined}
                          data-offered={r.status === "offered" || undefined}
                        >
                          <Asset
                            id={r.icon}
                            tint={
                              r.status === "overdue"
                                ? "var(--cp-danger)"
                                : r.status === "offered"
                                  ? "var(--cp-cyan)"
                                  : "var(--cp-yellow)"
                            }
                            height={20}
                          />
                          <span className={styles.trackItemText}>
                            <span className={styles.trackItemTop}>
                              <b>{r.title}</b>
                              {r.dueLabel && (
                                <time data-overdue={r.status === "overdue" || undefined}>
                                  {r.dueLabel}
                                </time>
                              )}
                            </span>
                            {sub && <small>{sub}</small>}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {totalShown > rows.length && (
                    <p className={styles.trackMore}>
                      +{totalShown - rows.length} 项待办与风声 · 按 J 展开操作
                    </p>
                  )}
                </div>
              </div>
            )}
            <Grow open={p.open} line="var(--cp-yellow)">
              {full}
            </Grow>
          </Panel>
        </div>
      }
      {children}
    </div>
  );
}

/**
 * H 武器和快速破解：武器格同原 Hud（hud.slot*），快速破解用现有轮盘。
 * 悬停或按 O 钉住时，框朝中列平滑加宽、往上长出完整物品栏，常驻武器读数稳在底部。
 */
function ChargePips({
  label,
  charges,
  max,
  tone,
}: {
  readonly label: string;
  readonly charges: number;
  readonly max: number;
  readonly tone: "heal" | "nade";
}) {
  const cappedMax = Math.min(Math.max(max, 1), 6);
  return (
    <span className={styles.slotCharge} data-tone={tone} title={`${label} ${charges}/${max}`}>
      <em className={styles.slotChargeLabel}>{label}</em>
      <span className={styles.slotPips} aria-hidden>
        {Array.from({ length: cappedMax }, (_, i) => (
          <i
            // biome-ignore lint/suspicious/noArrayIndexKey: 充能格按序号排布
            key={i}
            className={styles.slotPip}
            data-filled={i < charges || undefined}
          />
        ))}
      </span>
      <b className={styles.slotChargeNum}>
        {charges}/{max}
      </b>
    </span>
  );
}

const MAX_HUD_WEAPONS = 3;

/** 装备面板顶栏携带负担刻度条（按 carryUnits / carryMax 分段显示，支持超重告警） */
export function LoadMeter({
  units,
  max,
  level,
  label,
}: {
  readonly units: number;
  readonly max: number;
  readonly level: "light" | "burdened" | "overloaded";
  readonly label: string;
}) {
  const segCount = Math.max(1, Math.min(12, max));
  const filled =
    units <= 0
      ? 0
      : Math.min(segCount, Math.max(1, Math.round((units / Math.max(1, max)) * segCount)));
  return (
    <span
      className={styles.weaponLoad}
      data-level={level}
      title={`随身负担：${label}（${units}/${max} 分值；小武器 1、中短武器 2、大件武器 4）`}
    >
      <span className={styles.weaponLoadLabel}>{label}</span>
      <span className={styles.weaponLoadTrack} aria-hidden>
        {Array.from({ length: segCount }, (_, i) => (
          <i
            // biome-ignore lint/suspicious/noArrayIndexKey: 固定格数进度刻度
            key={i}
            className={styles.weaponLoadSeg}
            data-on={i < filled || undefined}
          />
        ))}
      </span>
      <b className={styles.weaponLoadNum}>
        {units}/{max}
      </b>
    </span>
  );
}

/** H 随身武器与物品栏：平权并排显示随身武器缩略格，底行展示治疗/手雷充能格与欧元；点击或按 O 展开 */
export function Weapon({
  view,
  peek,
  full,
}: {
  readonly view: View;
  readonly peek: PeekState;
  /** 展开区里的完整物品栏 */
  readonly full: ReactNode;
}) {
  const { inventory, money } = view;
  const eddiesText = money.eddies.toLocaleString("en-US");
  const p = usePeek("weapon", peek.expand, peek.setExpand);
  const tilt = useCardTilt<HTMLDivElement>({
    disabled: p.open,
    maxRotate: 5.8,
    shadowShift: 5,
    restRy: -7.5,
  });
  const wideOn = useLinger(p.open);
  const weapons = inventory.carriedWeapons;
  const soleWeapon = weapons.length === 1 ? weapons[0] : undefined;
  const { shown: shownWeapons, extra: extraWeapons } = weaponPreview(inventory, MAX_HUD_WEAPONS);
  const lootCount = view.combat.loot.reduce((sum, group) => sum + group.items.length, 0);
  const weaponMeta = (w: (typeof weapons)[number]) => {
    const detail = inventory.details?.[w.id];
    const baseId = w.baseId ?? detail?.baseId ?? w.id;
    const name = displayItemName(view.names.items, w.id, baseId);
    const modCount = Object.values(w.weaponState?.mods ?? {}).filter(Boolean).length;
    return {
      name,
      subLabel: detail?.subLabel,
      rarity: detail?.rarity ?? inventory.rarity[w.id],
      icon: weaponHudIconOf(baseId, detail?.subLabel),
      tip: [
        name,
        inventory.heldWeapons?.includes(w.id) ? "当前持用" : null,
        detail?.subLabel,
        detail?.rarityLabel,
        modCount > 0 ? `已装 ${modCount} 件改装` : null,
        w.noise === "silent" &&
        !detail?.subLabel?.includes("刀剑") &&
        !detail?.subLabel?.includes("钝器")
          ? "已消音"
          : null,
        w.bulky ? "大件" : null,
      ]
        .filter(Boolean)
        .join(" · "),
    };
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: 块里套着物品栏展开按钮，不能整个换成 button
    <div
      className={`${styles.block} ${styles.weapon}`}
      data-layer="os"
      data-open={p.open || undefined}
      data-wide={wideOn || undefined}
      aria-label={`武器、物品栏与车辆，点击${p.open ? "收起" : "展开"}，按 O 或 Esc 收起`}
      role="button"
      tabIndex={0}
      aria-expanded={p.open}
      onClick={(event) => {
        if (isNestedInteractive(event.target, event.currentTarget)) return;
        if (p.open && event.target instanceof Element && event.target.closest(`.${styles.grow}`)) {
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
      <div className={styles.slot}>
        <BlockShadow />
        <NineSlice
          id="hud.slotBg"
          tint={p.open ? "var(--cp-panel-strong)" : "var(--cp-surface)"}
          slice={SLOT_SLICE}
        />
        <CardGlare maskId="hud.slotBg" slice={SLOT_SLICE} tone="cyan" />
        <NineSlice id="hud.slotFg" tint="rgb(94 246 255 / 80%)" slice={SLOT_SLICE} />
        <CardBorderFx
          maskId="hud.slotFg"
          slice={SLOT_SLICE}
          tone="cyan"
          phase={-2.8}
          urgent={Boolean(view.combat.active)}
        />
        <Grow open={p.open} line="var(--cp-cyan)">
          {full}
        </Grow>
        <div className={styles.inner}>
          <span className={styles.slotMain}>
            {!p.open &&
              (weapons.length === 0 ? (
                <span className={styles.slotHead}>
                  <Asset id="weapon.fists" tint="var(--cp-cyan)" height={22} alt="徒手" />
                  <b>徒手</b>
                </span>
              ) : soleWeapon ? (
                (() => {
                  const meta = weaponMeta(soleWeapon);
                  return (
                    <div
                      className={styles.slotWeaponSingle}
                      data-rarity={meta.rarity ?? undefined}
                      data-bulky={soleWeapon.bulky || undefined}
                      title={meta.tip}
                    >
                      <span className={styles.slotWeaponRail} aria-hidden />
                      <span className={styles.slotWeaponSingleText}>
                        <b>
                          {meta.name}
                          {soleWeapon.count > 1 && (
                            <small className={styles.slotWeaponCount}> ×{soleWeapon.count}</small>
                          )}
                        </b>
                        {meta.subLabel && <small className={styles.slotSub}>{meta.subLabel}</small>}
                      </span>
                      <Asset
                        id={meta.icon}
                        tint="var(--cp-cyan)"
                        height={28}
                        className={styles.slotWeaponArt}
                      />
                    </div>
                  );
                })()
              ) : (
                <ul className={styles.slotWeapons} aria-label="随身武器">
                  {shownWeapons.map((w) => {
                    const meta = weaponMeta(w);
                    return (
                      <li
                        key={w.id}
                        className={styles.slotWeapon}
                        data-rarity={meta.rarity ?? undefined}
                        data-bulky={w.bulky || undefined}
                        title={meta.tip}
                      >
                        <span className={styles.slotWeaponRail} aria-hidden />
                        <Asset
                          id={meta.icon}
                          tint="var(--cp-cyan)"
                          height={20}
                          className={styles.slotWeaponArt}
                        />
                        <span className={styles.slotWeaponName}>
                          {meta.name}
                          {w.count > 1 && (
                            <small className={styles.slotWeaponCount}> ×{w.count}</small>
                          )}
                        </span>
                      </li>
                    );
                  })}
                  {extraWeapons.length > 0 && (
                    <li
                      className={styles.slotWeaponMore}
                      title={extraWeapons
                        .map((w) => displayItemName(view.names.items, w.id, w.baseId))
                        .join("、")}
                    >
                      +{extraWeapons.length}
                    </li>
                  )}
                </ul>
              ))}
            <span className={styles.slotFoot}>
              <span className={styles.slotCharges}>
                {p.open && (
                  <small className={styles.slotLine}>
                    {weapons.length > 0 ? `${weapons.length} 把武器` : "徒手"}
                  </small>
                )}
                {inventory.healing ? (
                  <ChargePips
                    label="治疗"
                    charges={inventory.healing.charges}
                    max={inventory.healing.max}
                    tone="heal"
                  />
                ) : (
                  <small className={styles.slotEmptyCharge}>无治疗</small>
                )}
                {inventory.grenade ? (
                  <ChargePips
                    label="手雷"
                    charges={inventory.grenade.charges}
                    max={inventory.grenade.max}
                    tone="nade"
                  />
                ) : (
                  <small className={styles.slotEmptyCharge}>无手雷</small>
                )}
                {inventory.loadout.carryLevel !== "light" && (
                  <span className={styles.slotOverload}>{inventory.loadout.carryLabel}</span>
                )}
                {lootCount > 0 && (
                  <span
                    className={styles.slotLoot}
                    title={`当前战场遗留 ${lootCount} 件战利品，按 O 展开拾取`}
                  >
                    战利品 {lootCount}
                  </span>
                )}
              </span>
              <span className={styles.slotFootMeta}>
                <span className={styles.slotCash} title={`随身欧元：${eddiesText} 欧元`}>
                  <Asset id="notify.cash" tint="var(--cp-yellow)" height={11} />
                  <strong>{eddiesText}</strong>
                </span>
                <kbd className={styles.slotHint}>{p.open ? "ESC" : "O"}</kbd>
              </span>
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

const HOLO_SLICE = [4, 20, 20, 4] as const;

/** 全息来电 HUD（仅在有来电呼入时出现在左栏，照原作左上角全息头像+声波条） */
export function HoloCall({
  view,
  onOpenPhone,
  onAnswer,
  disabled = false,
}: {
  readonly view: View;
  readonly onOpenPhone: () => void;
  readonly onAnswer?: ((id: number, answer: boolean) => void) | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const incoming = view.calls?.incoming;
  const tilt = useCardTilt<HTMLElement>({
    maxRotate: 5.8,
    shadowShift: 5,
    restRy: 7.5,
  });
  if (!incoming) return null;
  const npc = view.npcs.find((n) => n.id === incoming.from);
  const caller = {
    id: incoming.from,
    name: incoming.name,
    ...(npc?.pronoun ? { pronoun: npc.pronoun } : {}),
    portraitId: npc?.portraitId ?? null,
    met: npc?.met ?? true,
    alive: npc?.alive ?? true,
  };
  const scanlineImg = cssUrl("fx.scanlines");

  return (
    <section
      className={`${styles.block} ${styles.holocall}`}
      data-layer="optics"
      aria-label={`全息来电：${incoming.name}`}
      {...tilt}
    >
      <BlockShadow />
      <NineSlice id="dialog.lineSelect" tint="var(--cp-surface-strong)" slice={HOLO_SLICE} />
      <CardGlare maskId="dialog.lineSelect" slice={HOLO_SLICE} tone="cyan" />
      <CardBorderFx maskId="dialog.lineSelect" slice={HOLO_SLICE} tone="cyan" phase={-0.3} urgent />
      <NineSlice
        id="panel.glowLeft"
        tint="rgb(94 246 255 / 22%)"
        slice={[16, 20, 16, 20]}
        className={styles.holoGlow}
      />
      <div className={`${styles.inner} ${styles.holoStack}`}>
        <button
          type="button"
          className={styles.holoHead}
          onClick={onOpenPhone}
          aria-label={`全息来电：${incoming.name}，打开通讯终端`}
        >
          <span className={styles.holoFaceWrap}>
            <NpcPortrait npc={caller} size="md" line="var(--cp-cyan)" />
            {scanlineImg && (
              <span
                className={styles.holoScan}
                style={{ backgroundImage: scanlineImg }}
                aria-hidden
              />
            )}
          </span>
          <span className={styles.holoMeta}>
            <small>{"HOLOCALL // 来电接入"}</small>
            <b>{incoming.name}</b>
            <span>{incoming.statusLabel}</span>
          </span>
          <span className={styles.holoWave} aria-hidden>
            <i />
            <i />
            <i />
            <i />
          </span>
        </button>
        {onAnswer && (
          <div className={styles.holoActions}>
            <button
              type="button"
              className={`${styles.holoBtn} ${styles.holoAccept}`}
              disabled={disabled}
              onClick={() => onAnswer(incoming.id, true)}
            >
              接通
            </button>
            <button
              type="button"
              className={`${styles.holoBtn} ${styles.holoDecline}`}
              disabled={disabled}
              onClick={() => onAnswer(incoming.id, false)}
            >
              挂断
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** 横幅：潜网、闪回、神经过载/戒断/义体排异，同时只出一个（交战目标已由左侧在场目标面板分组呈现） */
export function Banner({ view }: { readonly view: View }) {
  const { character, humanity, psychosis } = view;
  const dive = view.hacking?.dive ?? null;
  if (dive) {
    return (
      <Panel as="section" line="var(--cp-netwatch)" className={styles.banner}>
        <div className={styles.bannerRow} role="status" data-layer="deck">
          <Asset id="interaction.hack" tint="var(--cp-cyan)" height={26} />
          <b>潜网</b>
          <span>
            第 {dive.layer}/{dive.layers} 层 · {dive.label}
          </span>
          <small>
            肉身躺在{dive.chair}，{dive.guard}守着
          </small>
        </div>
      </Panel>
    );
  }
  if (character.flashback) {
    const f = character.flashback;
    return (
      <Panel as="section" line="var(--voice-past)" className={styles.banner}>
        <div className={styles.bannerRow} role="status">
          <b>闪回</b>
          <span>{f.past}</span>
          <small>
            第 {f.turn}/{f.turns} 轮
          </small>
        </div>
      </Panel>
    );
  }
  if (psychosis.blackoutOpen) {
    return (
      <Panel as="section" line="var(--cp-red)" className={styles.banner}>
        <div className={styles.bannerRow} role="status">
          <Asset id="notify.warning" tint="var(--cp-red)" height={26} />
          <b>神经过载</b>
          <span>记忆区段正在丢失——你的手在动，意识却像隔着磨砂玻璃</span>
        </div>
      </Panel>
    );
  }
  if (psychosis.suppressant.withdrawal) {
    return (
      <Panel as="section" line="var(--cp-red)" className={styles.banner}>
        <div className={styles.bannerRow} role="status">
          <Asset id="notify.warning" tint="var(--cp-red)" height={26} />
          <b>戒断反应</b>
          <span>冷汗浸透领口，视神经底层泛起噪点——停药太久了</span>
        </div>
      </Panel>
    );
  }
  if (humanity.current === 0 && !humanity.suppressed) {
    return (
      <Panel as="section" line="var(--voice-humanity)" className={styles.banner}>
        <div className={styles.bannerRow} role="status">
          <Asset id="notify.attention" tint="var(--voice-humanity)" height={26} />
          <b>义体排异</b>
          <span>金属与神经的接缝在尖叫；委托与街道照旧转动，只是理智已悬在刀尖上</span>
        </div>
      </Panel>
    );
  }
  return null;
}
