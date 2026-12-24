import { characterRules, type cyberwareRules, type PlayerAction } from "@cp/core";
import { useState } from "react";
import { Button } from "../../ui/Button";
import { CellFrame } from "../../ui/FrameBox";
import { BiomonitorPanel, HostDossierCard } from "./BiomonitorPanel";
import { BodyRigTerminal } from "./BodyRigTerminal";
import { ContentMediaList, InlineContentText } from "./ContentMedia";
import mediaStyles from "./content-media.module.css";
import { type HabitAction, Habits } from "./Habits";
import { NewsBody } from "./NewsPanel";
import neural from "./neural.module.css";
import { type PhoneActions, PhoneBody, UnreadBadge } from "./Phone";
import styles from "./story.module.css";
import type { View } from "./view";

/**
 * 神经界面里由旧左侧栏拆出来的几页（2077-interface-plan.md 第五节第 4 条）：
 * 人物、义体、消息、联系人、资料与超梦档案；物品栏与追踪面板已迁至独立模块 InventoryPage / TrackerPanel。
 */

/** 人物（P）：3.0 生物检测读数、角色主板与习惯（无桌面端数值属性栏） */
export function CharacterPage({
  view,
  onHabit,
  onTrauma,
  onOpenNeuralChip,
  onActionDraft,
  busy,
}: {
  readonly view: View;
  readonly onHabit?: ((action: HabitAction, text: string) => void) | undefined;
  readonly onTrauma?:
    | ((action: Extract<PlayerAction, { type: "trauma" }>) => Promise<void>)
    | undefined;
  readonly onOpenNeuralChip?: ((carrierId?: string) => void) | undefined;
  readonly onActionDraft?: ((text: string) => void) | undefined;
  readonly busy?: boolean | undefined;
}) {
  const { character } = view;
  const firstWithAbility = character.traits.find((t) => Boolean(t.ability));
  const [activeTraitKey, setActiveTraitKey] = useState<string | null>(
    firstWithAbility ? `${firstWithAbility.slot}-${firstWithAbility.label}` : null,
  );
  const activeTrait =
    character.traits.find((t) => `${t.slot}-${t.label}` === activeTraitKey) ??
    firstWithAbility ??
    null;

  const origins = character.traits.filter((t) => t.slot === "origin");
  const modules = character.traits.filter((t) => t.slot !== "origin");

  const bindTrait = (t: View["character"]["traits"][number]) => {
    const key = `${t.slot}-${t.label}`;
    return {
      key,
      selected: activeTrait ? `${activeTrait.slot}-${activeTrait.label}` === key : false,
      title: t.ability || undefined,
      onClick: () => setActiveTraitKey(key),
      onMouseEnter: () => {
        if (t.ability) setActiveTraitKey(key);
      },
      onFocus: () => {
        if (t.ability) setActiveTraitKey(key);
      },
    };
  };

  return (
    <div className={styles.characterRoot}>
      {character.name === null && (
        <p className={styles.dim}>这是未绑定角色的旧存档。新建存档时可以选择自己的角色。</p>
      )}
      <BiomonitorPanel
        view={view}
        onTrauma={onTrauma}
        onOpenNeuralChip={onOpenNeuralChip}
        onActionDraft={onActionDraft}
        busy={busy}
      />

      {character.traits.length > 0 && (
        <section className={styles.traitSection} aria-label="角色主板">
          <div className={styles.traitBoard}>
            {origins.map((t) => {
              const { key, selected, ...interactive } = bindTrait(t);
              return (
                <button
                  key={key}
                  type="button"
                  className={styles.originPlaque}
                  aria-pressed={selected}
                  {...interactive}
                >
                  <small className={styles.originStamp}>
                    {characterRules.TRAIT_LABELS[t.slot]}
                  </small>
                  <span className={styles.originLabel}>{t.label}</span>
                </button>
              );
            })}
            {origins.length > 0 && modules.length > 0 && (
              <span className={styles.traitSep} aria-hidden />
            )}
            {modules.length > 0 && (
              <ul className={styles.traits}>
                {modules.map((t) => {
                  const { key, selected, ...interactive } = bindTrait(t);
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        className={styles.traitChip}
                        data-slot={t.slot}
                        aria-pressed={selected}
                        {...interactive}
                      >
                        <i className={styles.traitDot} aria-hidden />
                        <small className={styles.traitKind}>
                          {characterRules.TRAIT_LABELS[t.slot]}
                        </small>
                        <span className={styles.traitLabel}>{t.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {activeTrait?.ability && (
            <div className={styles.traitDetail} data-slot={activeTrait.slot} role="status">
              <div className={styles.traitDetailHead}>
                <small
                  className={activeTrait.slot === "origin" ? styles.originStamp : styles.traitKind}
                >
                  {characterRules.TRAIT_LABELS[activeTrait.slot]}
                </small>
                <b>{activeTrait.label}</b>
              </div>
              <p className={styles.traitDetailText}>{activeTrait.ability}</p>
            </div>
          )}
        </section>
      )}
      <HostDossierCard brief={character.brief} />
      {character.deeds.length > 0 && (
        <section className={styles.habits} aria-label="外界知道的事">
          <h4 className={styles.habitsTitle}>外界知道的事 · {character.reputationLabel}</h4>
          <ul className={styles.habitList}>
            {[...character.deeds].reverse().map((deed) => {
              const scope =
                deed.reach === "city"
                  ? deed.reachLabel
                  : deed.district
                    ? `${deed.district}·${deed.reachLabel}`
                    : deed.reachLabel;
              const meta =
                deed.knownBy.length > 0 ? `${scope} · ${deed.knownBy.join("、")}` : scope;
              return (
                <li key={deed.id} className={styles.habitItem}>
                  <span className={styles.habitText}>{deed.summary}</span>
                  <small>{meta}</small>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <Habits habits={character.habits} offers={character.habitOffers} onHabit={onHabit} />
    </div>
  );
}

/** 义体诊断终端（挂点制 BodyRig：三合一遥测 + 三图层解剖图 + 挂点挂载树 + 隐患抽屉 + AI 简报透视窗） */
export function CyberwarePage({
  view,
  busy = false,
  onRipperdoc,
  onOpenDeck,
  onActionDraft,
  onRigConfig,
  onRigInstall,
  onRigRemove,
  onUseSuppressant,
}: {
  readonly view: View;
  readonly busy?: boolean | undefined;
  readonly onRipperdoc: (focus?: {
    readonly category?: cyberwareRules.CyberwareCategoryId | "installed" | "parts" | undefined;
    readonly installedId?: string | undefined;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
  }) => void;
  readonly onOpenDeck?: (() => void) | undefined;
  readonly onActionDraft?: ((text: string) => void) | undefined;
  readonly onRigConfig?:
    | ((action: Extract<PlayerAction, { type: "cyberwareRigConfig" }>) => Promise<void>)
    | undefined;
  readonly onRigInstall?:
    | ((action: Extract<PlayerAction, { type: "cyberwareRigInstall" }>) => Promise<void>)
    | undefined;
  readonly onRigRemove?:
    | ((action: Extract<PlayerAction, { type: "cyberwareRigRemove" }>) => Promise<void>)
    | undefined;
  readonly onUseSuppressant?: (() => Promise<void>) | undefined;
}) {
  const [dosing, setDosing] = useState(false);
  const suppressantCount = view.inventory.suppressantCount;
  const neuralBad = !view.humanity.suppressed && view.humanity.stage !== "stable";

  const handleSuppressant = async () => {
    if (!onUseSuppressant || busy || dosing) return;
    setDosing(true);
    try {
      await onUseSuppressant();
    } finally {
      setDosing(false);
    }
  };

  return (
    <div className={neural.cyberPage}>
      {neuralBad && suppressantCount > 0 && onUseSuppressant && (
        <div className={neural.loadAlertStrip}>
          <Button small disabled={busy || dosing} onClick={() => void handleSuppressant()}>
            {dosing ? "注射中…" : `注射神经压制剂（余 ${suppressantCount}）`}
          </Button>
        </div>
      )}

      <BodyRigTerminal
        view={view}
        busy={busy}
        onRipperdoc={onRipperdoc}
        onOpenDeck={onOpenDeck}
        onActionDraft={onActionDraft}
        onRigConfig={onRigConfig}
        onRigInstall={onRigInstall}
        onRigRemove={onRigRemove}
      />

      {view.ripperdocDebts.length > 0 && (
        <section className={neural.cyberExtraBlock} aria-label="义体诊所欠款">
          <div className={neural.cyberExtraHead}>
            <span className={neural.v2BlockCode}>{"DEBT // 义体赊账"}</span>
            <span className={neural.cyberExtraHint}>
              共 {view.ripperdocDebts.length} 笔，总计{" "}
              {view.ripperdocDebts.reduce((sum, d) => sum + d.amount, 0).toLocaleString("en-US")} €
            </span>
          </div>
          <ul className={neural.cyberExtraList}>
            {view.ripperdocDebts.map((debt) => (
              <li
                key={`${debt.docId}-${debt.due}`}
                className={neural.cyberExtraItem}
                data-warn={debt.overdue || undefined}
              >
                <strong>{debt.docName}</strong>
                <span>{debt.amount.toLocaleString("en-US")} €</span>
                <small>{debt.overdue ? `已逾期 · ${debt.due}` : `期限：${debt.due}`}</small>
              </li>
            ))}
          </ul>
        </section>
      )}

      {view.cyberwareParts.length > 0 && (
        <section className={neural.cyberExtraBlock} aria-label="未安装随身义体实物">
          <div className={neural.cyberExtraHead}>
            <span className={neural.v2BlockCode}>{"LOOSE // 未装义体实物"}</span>
            <span className={neural.cyberExtraHint}>
              共 {view.cyberwareParts.length} 件，可带去义体医生诊所安装或快拆直装
            </span>
          </div>
          <ul className={neural.cyberExtraList}>
            {view.cyberwareParts.map((part) => (
              <li
                key={part.id}
                className={neural.cyberExtraItem}
                data-warn={part.condition === "damaged" || undefined}
                title={part.ability ?? part.source}
              >
                <strong>{part.name}</strong>
                <span>{part.condition === "damaged" ? "受损需修" : "完好未装"}</span>
                <small>{part.source}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

type MessagesTab = "dm" | "news";

/** 消息（T）：私信和新闻；页签由外层 PinTabs 承载 */
export function MessagesPage({
  view,
  visible,
  onReply,
  onMessageNpc,
  onSendChat,
  onReadThread,
  onReadCall,
  onAnswerCall,
  onAcceptJob,
  chatSending,
  pendingChat,
  busy,
  onLocatePlace,
  onOpenRipperdoc,
  onOpenPeople,
  focusContact,
  onConsumeFocus,
  initialTab = "dm",
}: {
  readonly view: View;
  readonly visible: boolean;
  readonly initialTab?: MessagesTab;
} & PhoneActions) {
  const actions: PhoneActions = {
    onReply,
    onMessageNpc,
    onSendChat,
    onReadThread,
    onReadCall,
    onAnswerCall,
    onAcceptJob,
    chatSending,
    pendingChat,
    busy,
    onLocatePlace,
    onOpenRipperdoc,
    onOpenPeople,
    focusContact,
    onConsumeFocus,
  };
  return initialTab === "dm" ? (
    <PhoneBody view={view} visible={visible} {...actions} />
  ) : (
    <NewsBody view={view} />
  );
}

/** 资料与超梦回看档案：只保留「情报」与「超梦」两栏；随身实体芯片与 2 个神经插槽归属物品栏。 */
export function ShardsPanel({
  view,
  onReadShard,
}: {
  readonly view: View;
  /** 打开已归档原文：仅标记界面已浏览 */
  readonly onReadShard: (id: number) => void;
}) {
  const [tab, setTab] = useState<"archive" | "braindance">("archive");
  const archiveCount = view.shards.list.length;
  const bdCount = view.braindance.works.length;
  return (
    <div className={mediaStyles.archive}>
      <nav className={mediaStyles.tabs} aria-label="资料分区">
        <Button small pressed={tab === "archive"} onClick={() => setTab("archive")}>
          情报 · {archiveCount}
          {view.shards.unread > 0 ? `（${view.shards.unread} 新）` : ""}
        </Button>
        <Button small pressed={tab === "braindance"} onClick={() => setTab("braindance")}>
          超梦 · {bdCount}
          {view.braindance.active ? " · 进行中" : ""}
        </Button>
      </nav>
      {tab === "archive" ? (
        <ChipArchive view={view} onReadShard={onReadShard} />
      ) : (
        <BraindanceArchive view={view} />
      )}
    </div>
  );
}

const ARCHIVE_SEARCH_THRESHOLD = 6;

/** 情报归档：保留读过的芯片原文与多媒体，条目达到阈值后显示轻量筛选框。 */
function ChipArchive({
  view,
  onReadShard,
}: {
  readonly view: View;
  readonly onReadShard: (id: number) => void;
}) {
  const shards = view.shards.list;
  const [query, setQuery] = useState("");
  const [pickedId, setPickedId] = useState<number | null>(null);

  const showSearch = shards.length >= ARCHIVE_SEARCH_THRESHOLD;
  const keyword = showSearch ? query.trim().toLocaleLowerCase() : "";
  const filteredShards = keyword
    ? shards.filter((s) =>
        `${s.title}\n${s.from ?? ""}\n${s.kindLabel}\n${s.text}`
          .toLocaleLowerCase()
          .includes(keyword),
      )
    : shards;
  const selectedShard =
    (pickedId !== null ? filteredShards.find((s) => s.id === pickedId) : undefined) ??
    filteredShards[0] ??
    null;

  const openShard = (id: number, read: boolean) => {
    setPickedId(id);
    if (!read) onReadShard(id);
  };

  if (shards.length === 0) {
    return (
      <div className={styles.phoneEmpty}>
        <p className={styles.dim}>
          还没有已读情报。随身实体芯片与神经插槽请在「物品栏」查看；读过的芯片原文会永久留档在这里，哪怕把实体芯片交给别人也能回看。
        </p>
      </div>
    );
  }

  const listItems = (
    <ul className={`${styles.contactList} ${styles.dbList}`} aria-label="情报目录">
      {filteredShards.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            className={styles.contact}
            aria-pressed={selectedShard?.id === s.id}
            onClick={() => openShard(s.id, s.read)}
          >
            <span className={styles.contactName}>
              <b>{s.title}</b>
              <small className={styles.dim}>
                {s.kindLabel}
                {s.from ? ` · ${s.from}` : ` · ${s.at}`}
              </small>
            </span>
            {!s.read && <UnreadBadge>新</UnreadBadge>}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className={styles.dbSplit}>
      {showSearch ? (
        <div className={mediaStyles.archiveSide}>
          <div className={mediaStyles.archiveSearch}>
            <CellFrame />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPickedId(null);
              }}
              placeholder="筛选标题、来源或正文…"
              aria-label="筛选情报"
              className={mediaStyles.archiveSearchInput}
            />
            {query && (
              <button
                type="button"
                className={mediaStyles.archiveSearchClear}
                aria-label="清空筛选"
                onClick={() => {
                  setQuery("");
                  setPickedId(null);
                }}
              >
                ×
              </button>
            )}
          </div>
          {filteredShards.length > 0 ? (
            listItems
          ) : (
            <p className={mediaStyles.archiveNoMatch}>没有匹配「{query.trim()}」的情报。</p>
          )}
        </div>
      ) : (
        listItems
      )}

      <article className={styles.dbReader}>
        {selectedShard ? (
          <>
            <h3 className={styles.dbReaderTitle}>{selectedShard.title}</h3>
            <p className={styles.dim}>
              {selectedShard.kindLabel}
              {selectedShard.from && ` · 来源：${selectedShard.from}`} · {selectedShard.at}
            </p>
            <p className={styles.factionReason}>
              <InlineContentText text={selectedShard.text} />
            </p>
            <ContentMediaList media={selectedShard.media ?? []} />
          </>
        ) : (
          <p className={styles.dim}>
            {keyword ? "没有匹配当前关键词的情报。" : "从左侧选择一条情报查看原文。"}
          </p>
        )}
      </article>
    </div>
  );
}

function tierBadgeClass(tier: string): string {
  const base = mediaStyles.badge ?? "";
  if (tier === "xbd") return `${base} ${mediaStyles.badgeDanger ?? ""}`.trim();
  if (tier === "raw" || tier === "sensory") return `${base} ${mediaStyles.badgeWarn ?? ""}`.trim();
  return base;
}

/** 超梦台：展示当前活跃超梦会话、分级徽章、三层感官轨道扫描状态、已揭示线索卡与片段回看。 */
function BraindanceArchive({ view }: { readonly view: View }) {
  const { active, works, discoveries } = view.braindance;
  const [pickedWork, setPickedWork] = useState<string | null>(active?.work ?? null);
  const currentWork = works.find((w) => w.id === pickedWork) ?? works[0] ?? null;
  const workDiscoveries = currentWork ? discoveries.filter((d) => d.work === currentWork.id) : [];

  return (
    <div
      style={{
        display: "grid",
        gridTemplateRows: active ? "auto minmax(0, 1fr)" : "minmax(0, 1fr)",
        minHeight: 0,
        height: "100%",
      }}
    >
      {active && (
        <section className={mediaStyles.slotStrip} aria-label="当前播放超梦">
          <div className={mediaStyles.slotHeader}>
            <strong>
              正在体验：《{active.title}》 · {active.modeLabel}
            </strong>
            <span className={tierBadgeClass(active.tier)}>{active.tierLabel}</span>
          </div>
          <p className={styles.dim}>
            录制者：{active.recorder} · 进度 {active.watchedMinutes}/{active.durationMinutes} 分钟 ·
            开始于 {active.startedAt}
          </p>
          <div className={mediaStyles.layerGrid}>
            {active.layers.map((layer) => (
              <div
                key={layer.layer}
                className={`${mediaStyles.layerCell} ${
                  layer.total > 0 && layer.found >= layer.total ? mediaStyles.layerCellDone : ""
                }`}
              >
                <strong>{layer.label}</strong>
                <span className={styles.dim}>
                  {layer.total > 0 ? `已扫描线索 ${layer.found}/${layer.total}` : "无隐藏线索"}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {!currentWork ? (
        <div className={styles.phoneEmpty}>
          <p className={styles.dim}>
            还没有体验或扫描过的超梦卷轴。前往丽姿酒吧、洋子芯片铺或佩戴超梦花环播放后，定稿片段与三层轨道线索会留在这里。
          </p>
        </div>
      ) : (
        <div className={styles.dbSplit}>
          <ul className={`${styles.contactList} ${styles.dbList}`} aria-label="超梦卷轴目录">
            {works.map((work) => {
              const foundTotal = work.layers.reduce((sum, l) => sum + l.found, 0);
              const clueTotal = work.layers.reduce((sum, l) => sum + l.total, 0);
              return (
                <li key={work.id}>
                  <button
                    type="button"
                    className={styles.contact}
                    aria-pressed={work.id === currentWork.id}
                    onClick={() => setPickedWork(work.id)}
                  >
                    <span className={styles.contactName}>
                      <b>{work.title}</b>
                      <span className={mediaStyles.badgeRow}>
                        <span className={tierBadgeClass(work.tier)}>{work.tierLabel}</span>
                        {clueTotal > 0 && (
                          <span className={mediaStyles.badge}>
                            线索 {foundTotal}/{clueTotal}
                          </span>
                        )}
                        {work.passages.length > 0 && (
                          <span className={mediaStyles.badge}>
                            已回看 {work.passages.length} 段
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <article className={styles.dbReader} key={currentWork.id}>
            <h3 className={styles.dbReaderTitle}>{currentWork.title}</h3>
            <div className={mediaStyles.badgeRow}>
              <span className={tierBadgeClass(currentWork.tier)}>{currentWork.tierLabel}</span>
              <span className={styles.dim}>
                录制者：{currentWork.recorder} · 时长 {currentWork.durationMinutes} 分钟
              </span>
            </div>
            <p className={styles.factionReason}>{currentWork.synopsis}</p>
            {currentWork.xbdRisk && (
              <p className={mediaStyles.error}>神经警示：{currentWork.xbdRisk}</p>
            )}

            {currentWork.layers.some((l) => l.total > 0) && (
              <section className={mediaStyles.group}>
                <h4 className={mediaStyles.groupTitle}>三层感官轨道扫描状态</h4>
                <div className={mediaStyles.layerGrid}>
                  {currentWork.layers.map((layer) => (
                    <div
                      key={layer.layer}
                      className={`${mediaStyles.layerCell} ${
                        layer.total > 0 && layer.found >= layer.total
                          ? mediaStyles.layerCellDone
                          : ""
                      }`}
                    >
                      <strong>{layer.label}</strong>
                      <span className={styles.dim}>
                        {layer.total > 0 ? `${layer.found}/${layer.total}` : "—"}
                      </span>
                    </div>
                  ))}
                </div>
                {workDiscoveries.length > 0 ? (
                  <ul className={mediaStyles.clueList} aria-label="已揭示线索">
                    {workDiscoveries.map((clue) => (
                      <li key={`${clue.work}:${clue.detail}`} className={mediaStyles.clueItem}>
                        <div className={mediaStyles.badgeRow}>
                          <span className={mediaStyles.badge}>{clue.layerLabel}</span>
                          <span className={styles.dim}>{clue.at}</span>
                        </div>
                        <p style={{ margin: "4px 0 0" }}>{clue.finding}</p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className={styles.dim}>尚未在编辑模式下扫描出轨道线索。</p>
                )}
              </section>
            )}

            {currentWork.passages.length > 0 && (
              <section className={mediaStyles.group}>
                <h4 className={mediaStyles.groupTitle}>已体验片段回看</h4>
                {currentWork.passages.map((passage) => (
                  <div key={passage.id} className={mediaStyles.group}>
                    <p className={styles.dim}>{passage.label}</p>
                    <p className={styles.factionReason}>
                      <InlineContentText text={passage.text} />
                    </p>
                    <ContentMediaList media={passage.media ?? []} />
                  </div>
                ))}
              </section>
            )}
          </article>
        </div>
      )}
    </div>
  );
}
