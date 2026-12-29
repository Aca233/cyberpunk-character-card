import {
  buildTurnSegmentPromptInput,
  extractThoughtFromText,
  parseSpeechBlocks,
  type SpeechBlock,
  sanitizePresetNarrative,
  stripSpeechMarks,
  type TurnCheckpointSummary,
  type TurnImagePromptInput,
} from "@cp/core";
import { useQuery } from "@tanstack/react-query";
import {
  type CSSProperties,
  createContext,
  Fragment,
  memo,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { useShallow } from "zustand/react/shallow";
import { api, turnImagesOf } from "../../api/client";
import type { AssetId } from "../../assets";
import { Asset } from "../../ui/Asset";
import { Portrait } from "../../ui/Portrait";
import { useCardTilt } from "../../ui/useCardTilt";
import { GeneratedImage } from "../images/GeneratedImage";
import { useSaveImages } from "../images/SaveImagesContext";
import { useNarrativePrefs } from "../settings/prefs";
import { useSpoilerView } from "../settings/SpoilerBadge";
import { characterPortraitOf, portraitOf } from "./art";
import { ContentMediaList } from "./ContentMedia";
import mediaStyles from "./content-media.module.css";
import { type DialoguePart, dialogueParagraphs as paragraphs } from "./dialogue";
import entityHoverStyles from "./entity-hover.module.css";
import { GenerationSteps } from "./GenerationSteps";
import { buildGearMatcher, type GearMatcher, type InlineGearItem, splitGear } from "./inlineGear";
import { LiveStageBar } from "./LiveStageBar";
import { OpeningGuide, type OpeningGuideActions } from "./OpeningGuide";
import { loadReadingSpot, persistReadingSpot } from "./readingSpot";
import {
  resolveActor,
  type SpeechActor,
  type SpeechActorIndex,
  speechActorsOf,
} from "./speechActors";
import { useStory } from "./store";
import styles from "./story.module.css";
import { ThoughtBlock } from "./ThoughtBlock";
import { useStoryHistory } from "./useStoryHistory";
import {
  type Choice,
  districtIcon,
  formatInput,
  type GlossMatcher,
  glossMatcher,
  type Speaker,
  speakersOf,
  splitSlang,
  splitSpeakers,
  type Turn,
  type View,
} from "./view";

/** 合并已保存/流式思维链与正文内联思考标签（兼容旧存档残留标签），保持正文阅读纯净。 */
function splitDisplayThought(
  text: string,
  savedThought?: string | null,
): { readonly body: string; readonly thought: string } {
  const inline = extractThoughtFromText(text);
  const thought = [savedThought?.trim() ?? "", inline.thought]
    .filter((part) => part !== "")
    .join("\n\n");
  return { body: sanitizePresetNarrative(inline.body), thought };
}

/** 高频步骤增量只更新这个面板，不让请求全文变化带着历史正文重绘。 */
function CurrentGenerationSteps({
  saveId,
  checkpoint,
}: {
  readonly saveId: string;
  readonly checkpoint?: TurnCheckpointSummary | undefined;
}) {
  const live = useStory(
    useShallow((s) => ({
      saveId: s.saveId,
      phase: s.phase,
      steps: s.generationSteps,
    })),
  );
  if (live.saveId !== saveId) return null;
  // 事件流已经包含本次恢复和失败前的过程，不和旧断点拼接，也不重复读取。
  if (live.steps.length > 0) return <GenerationSteps steps={live.steps} />;
  if (live.phase !== "idle" || !checkpoint?.hasGenerationSteps) return null;
  return (
    <GenerationSteps key={`${saveId}:${checkpoint.updatedAt}`} saveId={saveId} seq="checkpoint" />
  );
}

/** 黑话术语表只取一次；select 是模块级函数，react-query 会缓存编好的正则 */
function useGlossary() {
  return useQuery({
    queryKey: ["glossary"],
    queryFn: api.glossary,
    staleTime: Number.POSITIVE_INFINITY,
    select: glossMatcher,
  }).data;
}

/** 点了正文里的人名或地名：人物开档案，地点开地图并选中 */
export type OnMark = (mark: Speaker) => void;

interface GearHoverState {
  readonly item: InlineGearItem;
  readonly rect: DOMRect;
}

type OnGearHover = (next: GearHoverState | null) => void;

interface MarkHoverState {
  readonly speaker: Speaker;
  readonly rect: DOMRect;
}

type OnMarkHover = (next: MarkHoverState | null) => void;

const MarkHoverContext = createContext<OnMarkHover | null>(null);

/** 悬浮在正文人名或地名上方的全息迷你档案卡，Portal 到 body 避免被滚动容器裁剪 */
function EntityHoverCard({ hover, view }: { readonly hover: MarkHoverState; readonly view: View }) {
  const saveImages = useSaveImages();
  const { speaker, rect } = hover;
  const margin = 12;
  const width = Math.min(308, Math.max(220, window.innerWidth - margin * 2));
  const centerX = rect.left + rect.width / 2;
  const left = Math.max(margin, Math.min(window.innerWidth - width - margin, centerX - width / 2));
  const preferBelow = rect.top < 220 && window.innerHeight - rect.bottom > rect.top;
  const rawTop = preferBelow ? rect.bottom + 8 : rect.top - 8;
  const top = preferBelow
    ? Math.min(window.innerHeight - margin - 140, Math.max(margin, rawTop))
    : Math.max(margin + 140, Math.min(window.innerHeight - margin, rawTop));

  const style: CSSProperties = {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    transform: preferBelow ? "translateY(0)" : "translateY(-100%)",
  };

  if (speaker.npc !== undefined) {
    const npc = view.npcs.find((n) => n.id === speaker.npc);
    if (!npc) return null;
    const statusPill = !npc.alive
      ? { label: "已故", tone: "dead" as const }
      : npc.following
        ? { label: "同行中", tone: "good" as const }
        : npc.here
          ? { label: "当前在场", tone: "good" as const }
          : npc.met
            ? { label: "已见面", tone: undefined }
            : { label: "仅听说", tone: "warn" as const };
    const meta = [npc.role, npc.faction].filter(Boolean).join(" · ");
    const desc =
      npc.relation ??
      npc.doing ??
      (npc.met ? "已建立面识的夜之城人物。" : "目前仅从传闻中听说过其名号。");
    const placeLine = npc.here
      ? "就在你身边"
      : (npc.lastPlace ?? npc.homePlace)
        ? `最近位置：${npc.lastPlace ?? npc.homePlace}`
        : "行踪未知";

    return createPortal(
      <aside
        className={entityHoverStyles.card}
        data-kind="npc"
        data-dead={!npc.alive || undefined}
        style={style}
        role="tooltip"
      >
        <div className={entityHoverStyles.head}>
          <Portrait
            imageId={saveImages?.bindings.npcs[npc.id] ?? null}
            assetId={portraitOf(npc.id, {
              name: npc.name,
              pronoun: npc.pronoun,
              portraitId: npc.portraitId,
            })}
            name={npc.name}
            size="sm"
            dead={!npc.alive}
            line={npc.alive ? "var(--cp-cyan)" : "var(--cp-danger)"}
            tint="var(--cp-surface)"
          />
          <div className={entityHoverStyles.titleWrap}>
            <div className={entityHoverStyles.kickerRow}>
              <span className={entityHoverStyles.kicker}>{"DOSSIER // NPC"}</span>
              <span className={entityHoverStyles.pill} data-tone={statusPill.tone}>
                {statusPill.label}
              </span>
              {view.phone.contacts.some((c) => c.npc === npc.id || c.from === npc.id) && (
                <span className={entityHoverStyles.pill}>已连线</span>
              )}
            </div>
            <strong className={entityHoverStyles.name}>{npc.name}</strong>
            {meta && <span className={entityHoverStyles.meta}>{meta}</span>}
          </div>
        </div>
        <p className={entityHoverStyles.desc}>{desc}</p>
        <div className={entityHoverStyles.foot}>
          <span>{placeLine}</span>
          <span>点击查看档案</span>
        </div>
      </aside>,
      document.body,
    );
  }

  if (speaker.place !== undefined) {
    const dest = view.travel.destinations.find((d) => d.id === speaker.place);
    if (!dest) return null;
    const statusPill = dest.here
      ? { label: "当前所在", tone: "good" as const }
      : !dest.firstVisit
        ? { label: "已到访", tone: undefined }
        : { label: "未踏足", tone: "warn" as const };
    const meta = [dest.district, dest.sub, dest.kind].filter(Boolean).join(" · ");
    const routeHint =
      dest.routes.length > 0
        ? `可达路线：${dest.routes.map((r) => `${r.label} ${r.minutes}分`).join(" / ")}`
        : null;

    return createPortal(
      <aside className={entityHoverStyles.card} data-kind="place" style={style} role="tooltip">
        <div className={entityHoverStyles.head}>
          <div className={entityHoverStyles.iconBox}>
            <Asset id={districtIcon(dest.id)} height={24} tint="var(--cp-success)" />
          </div>
          <div className={entityHoverStyles.titleWrap}>
            <div className={entityHoverStyles.kickerRow}>
              <span className={entityHoverStyles.kicker}>{"MAP // LOCATION"}</span>
              <span className={entityHoverStyles.pill} data-tone={statusPill.tone}>
                {statusPill.label}
              </span>
              {dest.metro && <span className={entityHoverStyles.pill}>近地铁</span>}
            </div>
            <strong className={entityHoverStyles.name}>{dest.name}</strong>
            {meta && <span className={entityHoverStyles.meta}>{meta}</span>}
          </div>
        </div>
        {routeHint && <p className={entityHoverStyles.desc}>{routeHint}</p>}
        <div className={entityHoverStyles.foot}>
          <span>{dest.here ? "当前位于此地" : "可从地图规划路线"}</span>
          <span>点击地图定位</span>
        </div>
      </aside>,
      document.body,
    );
  }

  if (speaker.area !== undefined) {
    const area = speaker.area;
    return createPortal(
      <aside className={entityHoverStyles.card} data-kind="area" style={style} role="tooltip">
        <div className={entityHoverStyles.head}>
          <div className={entityHoverStyles.iconBox}>
            <Asset id={districtIcon(area.id)} height={24} tint="var(--cp-success)" />
          </div>
          <div className={entityHoverStyles.titleWrap}>
            <div className={entityHoverStyles.kickerRow}>
              <span className={entityHoverStyles.kicker}>{"MAP // SECTOR"}</span>
              <span className={entityHoverStyles.pill} data-tone="good">
                {area.level === "district" ? "城区" : "街区"}
              </span>
            </div>
            <strong className={entityHoverStyles.name}>{area.name}</strong>
          </div>
        </div>
        <div className={entityHoverStyles.foot}>
          <span>夜之城区域坐标</span>
          <span>点击地图聚焦</span>
        </div>
      </aside>,
      document.body,
    );
  }

  return null;
}

/** 悬浮在正文武器/义体名上方的赛博信息卡，Portal 到 body 以免被滚动容器裁剪 */
function GearHoverCard({ hover }: { readonly hover: GearHoverState }) {
  const { item, rect } = hover;
  const margin = 12;
  const width = Math.min(304, Math.max(220, window.innerWidth - margin * 2));
  const centerX = rect.left + rect.width / 2;
  const left = Math.max(margin, Math.min(window.innerWidth - width - margin, centerX - width / 2));
  const preferBelow = rect.top < 210 && window.innerHeight - rect.bottom > rect.top;
  const rawTop = preferBelow ? rect.bottom + 8 : rect.top - 8;
  const top = preferBelow
    ? Math.min(window.innerHeight - margin - 140, Math.max(margin, rawTop))
    : Math.max(margin + 140, Math.min(window.innerHeight - margin, rawTop));

  const style: CSSProperties = {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    transform: preferBelow ? "translateY(0)" : "translateY(-100%)",
  };

  return createPortal(
    <aside
      className={styles.gearCard}
      data-kind={item.kind}
      data-rarity={item.rarity}
      data-iconic={item.iconic || undefined}
      style={style}
      role="tooltip"
    >
      <div className={styles.gearCardHead}>
        {item.art && (
          <div className={styles.gearCardThumb}>
            <Asset id={item.art} height={38} />
          </div>
        )}
        <div className={styles.gearCardTitleWrap}>
          <div className={styles.gearCardTags}>
            <span className={styles.gearCardType}>
              {item.kind === "weapon" ? "WEAPON" : "CYBERWARE"}
            </span>
            {item.statusTag && <span className={styles.gearCardStatus}>{item.statusTag}</span>}
          </div>
          <strong className={styles.gearCardName}>{item.name}</strong>
          <span className={styles.gearCardMeta}>
            {[item.categoryLabel, item.weaponTypeLabel, item.rarityLabel]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      </div>
      <p className={styles.gearCardDesc}>{item.ability}</p>
    </aside>,
    document.body,
  );
}

/**
 * 正文行内标记：人名青色可点开档案，地名绿色可点开地图，自己黄色；
 * 武器橙红色、义体紫罗兰色，悬停或键盘聚焦显示详情卡片与描述；
 * 黑话带虚线下划线与零延迟赛博释义浮层，正文原样不改。
 */
function InlineText({
  text,
  speakers,
  onMark,
  glossary,
  gearMatcher,
  onGearHover,
}: {
  readonly text: string;
  readonly speakers: readonly Speaker[];
  readonly onMark?: OnMark | undefined;
  readonly glossary: GlossMatcher | null | undefined;
  readonly gearMatcher: GearMatcher | null | undefined;
  readonly onGearHover?: OnGearHover | undefined;
}) {
  const onMarkHover = useContext(MarkHoverContext);
  return (
    <>
      {splitSpeakers(text, speakers).map((part, i) => {
        const s = part.speaker;
        const isPlace = s?.place !== undefined || s?.area !== undefined;
        if (s && onMark && (s.npc !== undefined || isPlace)) {
          return (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: 同一段里的片段按顺序排，不会重排
              key={i}
              type="button"
              className={`${styles.speaker} ${styles.mark}`}
              data-place={isPlace || undefined}
              onMouseEnter={(e) =>
                onMarkHover?.({ speaker: s, rect: e.currentTarget.getBoundingClientRect() })
              }
              onMouseLeave={() => onMarkHover?.(null)}
              onFocus={(e) =>
                onMarkHover?.({ speaker: s, rect: e.currentTarget.getBoundingClientRect() })
              }
              onBlur={() => onMarkHover?.(null)}
              onClick={() => {
                onMarkHover?.(null);
                onMark(s);
              }}
            >
              {part.text}
            </button>
          );
        }
        return s ? (
          <b
            // biome-ignore lint/suspicious/noArrayIndexKey: 同一段里的片段按顺序排，不会重排
            key={i}
            className={styles.speaker}
            data-self={s.self || undefined}
            data-place={isPlace || undefined}
          >
            {part.text}
          </b>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: 同一段里的片段按顺序排，不会重排
          <Fragment key={i}>
            {splitGear(part.text, gearMatcher).map((seg, g) =>
              seg.gear ? (
                <button
                  // biome-ignore lint/suspicious/noArrayIndexKey: 同一段里的片段按顺序排，不会重排
                  key={g}
                  type="button"
                  className={styles.gearMention}
                  data-kind={seg.gear.kind}
                  data-iconic={seg.gear.iconic || undefined}
                  aria-label={`${seg.gear.name}（${seg.gear.categoryLabel}）：${seg.gear.ability}`}
                  onMouseEnter={(e) =>
                    onGearHover?.({
                      item: seg.gear as InlineGearItem,
                      rect: e.currentTarget.getBoundingClientRect(),
                    })
                  }
                  onMouseLeave={() => onGearHover?.(null)}
                  onFocus={(e) =>
                    onGearHover?.({
                      item: seg.gear as InlineGearItem,
                      rect: e.currentTarget.getBoundingClientRect(),
                    })
                  }
                  onBlur={() => onGearHover?.(null)}
                >
                  {seg.text}
                </button>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: 同上
                <Fragment key={g}>
                  {splitSlang(seg.text, glossary).map((bit, j) =>
                    bit.meaning ? (
                      <abbr
                        // biome-ignore lint/suspicious/noArrayIndexKey: 同上
                        key={j}
                        className={styles.slang}
                        data-meaning={bit.meaning}
                        aria-label={`${bit.text}：${bit.meaning}`}
                      >
                        {bit.text}
                      </abbr>
                    ) : (
                      bit.text
                    ),
                  )}
                </Fragment>
              ),
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** 台词统一上色，行内的人物、地点、武器、义体与术语保留原有交互。 */
function Paragraph({
  text,
  speakers,
  onMark,
  gearMatcher,
  onGearHover,
}: {
  readonly text: readonly DialoguePart[];
  readonly speakers: readonly Speaker[];
  readonly onMark?: OnMark | undefined;
  readonly gearMatcher?: GearMatcher | null | undefined;
  readonly onGearHover?: OnGearHover | undefined;
}) {
  const glossary = useGlossary();
  return (
    <p>
      {text.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 正文片段按原文顺序展示，不会重排
        <span key={i} className={part.dialogue ? styles.dialogue : undefined}>
          <InlineText
            text={part.text}
            speakers={speakers}
            onMark={onMark}
            glossary={glossary}
            gearMatcher={gearMatcher}
            onGearHover={onGearHover}
          />
        </span>
      ))}
    </p>
  );
}

/** 说话卡片：头像 + 名字 + 渠道标签 + 台词面板；面板里的行内交互与正文完全一致。 */
function SpeechCard({
  block,
  actor,
  character,
  speakers,
  onMark,
  gearMatcher,
  onGearHover,
}: {
  readonly block: SpeechBlock;
  readonly actor: SpeechActor;
  readonly character: View["character"];
  readonly speakers: readonly Speaker[];
  readonly onMark?: OnMark | undefined;
  readonly gearMatcher?: GearMatcher | null | undefined;
  readonly onGearHover?: OnGearHover | undefined;
}) {
  const glossary = useGlossary();
  const saveImages = useSaveImages();
  const self = actor.kind === "player";
  const name = actor.name;
  const channelLabel =
    block.channel === "电话" ? "通话中" : block.channel === "消息" ? "消息" : undefined;

  const portrait =
    actor.kind === "player" ? (
      <Portrait
        imageId={saveImages?.bindings.playerPortrait ?? character.portrait ?? null}
        assetId={characterPortraitOf(character)}
        name={name}
        size="lg"
        line="var(--cp-yellow)"
        tint="var(--cp-surface)"
      />
    ) : actor.kind === "npc" ? (
      <Portrait
        imageId={saveImages?.bindings.npcs[actor.id] ?? null}
        assetId={portraitOf(actor.id, {
          name: actor.name,
          pronoun: actor.pronoun,
          portraitId: actor.portraitId,
        })}
        name={name}
        size="lg"
        dead={!actor.alive}
        line="var(--cp-cyan)"
        tint="var(--cp-surface)"
        {...(onMark ? { onOpen: () => onMark({ name, self: false, npc: actor.npc }) } : {})}
      />
    ) : (
      <Portrait name={name} size="lg" line="var(--cp-text-faint)" tint="var(--cp-surface)" />
    );

  return (
    <div
      className={styles.speech}
      data-channel={block.channel}
      data-self={self || undefined}
      data-unknown={actor.kind === "unknown" || undefined}
    >
      {portrait}
      <div className={styles.speechBody}>
        <div className={styles.speechHead}>
          <span className={styles.speechName}>{name}</span>
          {channelLabel && <span className={styles.speechChannel}>{channelLabel}</span>}
        </div>
        <p className={styles.speechPanel}>
          <InlineText
            text={block.text}
            speakers={speakers}
            onMark={onMark}
            glossary={glossary}
            gearMatcher={gearMatcher}
            onGearHover={onGearHover}
          />
        </p>
      </div>
    </div>
  );
}

/**
 * 一轮正文：旁白段落照旧整宽排版，模型标注过的说话内容渲染成卡片。
 * 没标注的内容（旧存档、模型漏标）走原有 Paragraph，引号台词仍是行内暖金色。
 */
function StoryBlocks({
  text,
  view,
  actors,
  speakers,
  onMark,
  gearMatcher,
  onGearHover,
}: {
  readonly text: string;
  readonly view: View;
  readonly actors: SpeechActorIndex;
  readonly speakers: readonly Speaker[];
  readonly onMark?: OnMark | undefined;
  readonly gearMatcher?: GearMatcher | null | undefined;
  readonly onGearHover?: OnGearHover | undefined;
}) {
  const blocks = useMemo(() => parseSpeechBlocks(text), [text]);
  const cards = useNarrativePrefs().dialogueCards;
  if (!cards || !blocks.some((b) => b.kind === "speech")) {
    return (
      <>
        {paragraphs(text).map((p, i) => (
          <Paragraph
            // biome-ignore lint/suspicious/noArrayIndexKey: 正文段落按原文顺序展示，不会重排
            key={i}
            text={p}
            speakers={speakers}
            onMark={onMark}
            gearMatcher={gearMatcher}
            onGearHover={onGearHover}
          />
        ))}
      </>
    );
  }
  return (
    <>
      {blocks.map((block, i) =>
        block.kind === "speech" ? (
          <SpeechCard
            // biome-ignore lint/suspicious/noArrayIndexKey: 说话块按原文顺序展示，不会重排
            key={i}
            block={block}
            actor={resolveActor(actors, block.speaker, view.character.name)}
            character={view.character}
            speakers={speakers}
            onMark={onMark}
            gearMatcher={gearMatcher}
            onGearHover={onGearHover}
          />
        ) : (
          <Fragment
            // biome-ignore lint/suspicious/noArrayIndexKey: 同上
            key={i}
          >
            {paragraphs(block.text).map((p, j) => (
              <Paragraph
                // biome-ignore lint/suspicious/noArrayIndexKey: 旁白段落按原文顺序展示，不会重排
                key={j}
                text={p}
                speakers={speakers}
                onMark={onMark}
                gearMatcher={gearMatcher}
                onGearHover={onGearHover}
              />
            ))}
          </Fragment>
        ),
      )}{" "}
    </>
  );
}

/** 只读该轮正文与结算时保存的视觉资料，重绘时不借用当前世界。 */
export function buildTurnPromptRequest(turn: Turn): TurnImagePromptInput {
  return {
    kind: "turn",
    // 说话标记是界面渲染协议，生图模型不需要
    sceneText: stripSpeechMarks(turn.text),
    actionText: turn.input.text.trim(),
    location: turn.imageContext?.location ?? "",
    district: turn.imageContext?.district ?? "",
    timeText: turn.imageContext?.timeText ?? "",
    weather: turn.imageContext?.weather ?? "",
    characters: turn.imageContext?.characters ?? [],
    instruction: "",
  };
}

function UiActionsStrip({
  actions,
  pending = false,
}: {
  readonly actions: readonly { readonly seq: number; readonly summary: string }[];
  readonly pending?: boolean;
}) {
  if (actions.length === 0) return null;
  return (
    <aside
      className={styles.uiActions}
      data-pending={pending || undefined}
      aria-label={pending ? "待写进下一条正文的界面操作" : "本轮前界面操作"}
    >
      <span className={styles.uiActionsTag}>
        {pending ? "已结算 · 将写入下一条正文" : "界面操作"}
      </span>
      <ul className={styles.uiActionsList}>
        {actions.map((action) => (
          <li key={action.seq}>{action.summary}</li>
        ))}
      </ul>
    </aside>
  );
}

const MAX_TURN_ILLUSTRATIONS = 8;

/** 计算每张插图应当紧跟在哪一段正文后面（单图沉底；多图按段落比例均匀穿插，最后一张落在文末） */
function computeInterleaveSlots(paragraphCount: number, imageCount: number): Map<number, number[]> {
  const map = new Map<number, number[]>();
  if (imageCount <= 0) return map;
  const lastParagraph = Math.max(0, paragraphCount - 1);
  if (imageCount === 1 || paragraphCount <= 1) {
    map.set(
      lastParagraph,
      Array.from({ length: imageCount }, (_, i) => i),
    );
    return map;
  }
  for (let i = 0; i < imageCount; i++) {
    const afterIndex =
      i === imageCount - 1
        ? lastParagraph
        : Math.min(
            lastParagraph,
            Math.max(0, Math.round(((i + 1) * paragraphCount) / imageCount) - 1),
          );
    const bucket = map.get(afterIndex);
    if (bucket) bucket.push(i);
    else map.set(afterIndex, [i]);
  }
  return map;
}

const TurnBlock = memo(function TurnBlock({
  archived,
  turn,
  view,
  saveId,
  speakers,
  actors,
  gearMatcher,
  onGearHover,
  onRegenerate,
  onUndo,
  turnAction,
  trailingCount,
  onMark,
  articleRef,
}: {
  readonly turn: Turn;
  readonly view: View;
  readonly saveId: string;
  readonly speakers: readonly Speaker[];
  readonly actors: SpeechActorIndex;
  readonly gearMatcher: GearMatcher | null;
  readonly onGearHover: OnGearHover;
  /** 只有最后一轮、没在生成时才有 */
  readonly onRegenerate?: (() => void) | undefined;
  /** 退回回合：撤回本轮（若为历史楼层则连同其后的楼层一并撤回） */
  readonly archived: boolean;
  readonly onUndo?: (() => Promise<void>) | undefined;
  /** 当前全局正在执行的撤回/重发状态 */
  readonly turnAction?: "undo" | "resend" | null | undefined;
  /** 本楼之后还有多少轮有效正文（0 表示本楼是最后一楼） */
  readonly trailingCount: number;
  /** 点了正文里的人名或地名 */
  readonly onMark?: OnMark | undefined;
  /** 最新已保存楼层，用于流式正文交接时保持阅读位置 */
  readonly articleRef?: RefObject<HTMLElement | null> | undefined;
}) {
  const prefs = useNarrativePrefs();
  const [undoing, setUndoing] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const actionBusy = undoing || turnAction != null;
  const saveImages = useSaveImages();
  const turnImageIds = saveImages ? turnImagesOf(saveImages.bindings, turn.seq) : [];
  const autoPending = saveImages?.pendingTurnSeqs.has(turn.seq) ?? false;
  const imageProgress = saveImages?.turnImageProgress[turn.seq];
  const imageError = saveImages?.turnImageErrors[turn.seq];

  useEffect(() => {
    if (!confirmRegen) return;
    const t = window.setTimeout(() => setConfirmRegen(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmRegen]);

  useEffect(() => {
    if (!confirmUndo) return;
    const t = window.setTimeout(() => setConfirmUndo(false), 5000);
    return () => window.clearTimeout(t);
  }, [confirmUndo]);

  const attachedMedia = turn.media?.map((group) => (
    <section className={mediaStyles.group} key={group.id} aria-label={group.title}>
      <h3 className={mediaStyles.groupTitle}>
        {group.source === "chip" ? "芯片" : "超梦"} · {group.title}
      </h3>
      <ContentMediaList media={group.media} />
    </section>
  ));

  const openWholeTurnIllustration = () => {
    if (!saveImages) return;
    saveImages.openImageModal({
      title:
        turnImageIds.length > 0
          ? `重绘 #${turn.seq + 1} 场景插图`
          : `为 #${turn.seq + 1} 生成场景插图`,
      subtitle: turn.sceneTitle ?? view.names.location ?? undefined,
      defaultAspectRatio: "16:9",
      bind: { kind: "turn", seq: turn.seq },
      promptRequest: buildTurnPromptRequest(turn),
    });
  };

  const openSlotRedraw = (slot: number, total: number) => {
    if (!saveImages) return;
    const base = buildTurnPromptRequest(turn);
    saveImages.openImageModal({
      title:
        total > 1
          ? `重绘 #${turn.seq + 1} 场景分镜 ${slot + 1}/${total}`
          : `重绘 #${turn.seq + 1} 场景插图`,
      subtitle: turn.sceneTitle ?? view.names.location ?? undefined,
      defaultAspectRatio: "16:9",
      bind: { kind: "turn", seq: turn.seq, slot },
      promptRequest: total > 1 ? buildTurnSegmentPromptInput(base, slot, total) : base,
    });
  };

  const openAppendIllustration = () => {
    if (!saveImages) return;
    const base = buildTurnPromptRequest(turn);
    const nextTotal = Math.min(4, turnImageIds.length + 1);
    saveImages.openImageModal({
      title: `为 #${turn.seq + 1} 追加插图（第 ${turnImageIds.length + 1} 张）`,
      subtitle: turn.sceneTitle ?? view.names.location ?? undefined,
      defaultAspectRatio: "16:9",
      bind: { kind: "turn", seq: turn.seq, append: true },
      promptRequest: buildTurnSegmentPromptInput(base, nextTotal - 1, nextTotal),
    });
  };

  const display = useMemo(
    () => splitDisplayThought(turn.text, turn.thought),
    [turn.text, turn.thought],
  );
  // 插图穿插按块计数：有卡片时说话块和旁白块一样各占一个位置
  const bodyBlocks = useMemo(() => parseSpeechBlocks(display.body), [display.body]);
  // 关掉卡片开关、或这一轮没有标注时，整轮退回原来的纯段落排版
  const useCards = prefs.dialogueCards && bodyBlocks.some((b) => b.kind === "speech");
  const legacyParagraphs = useMemo(
    () => (useCards ? [] : paragraphs(display.body)),
    [useCards, display.body],
  );
  const bodyUnits = useCards ? bodyBlocks : legacyParagraphs;
  const blockCount = Math.max(1, bodyUnits.length);
  const interleaveMap = useMemo(
    () => computeInterleaveSlots(blockCount, turnImageIds.length),
    [blockCount, turnImageIds.length],
  );

  const renderIllustration = (slot: number) => {
    const id = turnImageIds[slot];
    if (!id) return null;
    const total = turnImageIds.length;
    const label = total > 1 ? `场景分镜 ${slot + 1}/${total}` : "场景插图";
    return (
      <figure key={`${turn.seq}-img-${slot}-${id}`} className={styles.turnIllustration}>
        <button
          type="button"
          className={styles.turnIllusButton}
          title="点击查看大图"
          onClick={() => saveImages?.openLightbox(id, `#${turn.seq + 1} ${label}`)}
        >
          <GeneratedImage
            imageId={id}
            alt={`第 ${turn.seq + 1} 轮${label}`}
            className={styles.turnIllusImg}
          />
        </button>
        <figcaption className={styles.turnIllusFoot}>
          <span>{label}</span>
          {!archived && (
            <span className={styles.turnIllusActions}>
              <button
                type="button"
                className={styles.regenerate}
                onClick={() => openSlotRedraw(slot, total)}
              >
                重绘
              </button>
              <button
                type="button"
                className={styles.regenerate}
                onClick={() => void saveImages?.unbindImage({ kind: "turn", seq: turn.seq, slot })}
              >
                移除
              </button>
            </span>
          )}
        </figcaption>
      </figure>
    );
  };

  const renderBodyWithIllustrations = () => {
    if (useCards) {
      if (bodyBlocks.length === 0) {
        return turnImageIds.map((_, slot) => renderIllustration(slot));
      }
      return bodyBlocks.map((block, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 段落按正文顺序排，不会重排
        <Fragment key={`${turn.seq}-${i}`}>
          {block.kind === "speech" ? (
            <SpeechCard
              block={block}
              actor={resolveActor(actors, block.speaker, view.character.name)}
              character={view.character}
              speakers={speakers}
              onMark={onMark}
              gearMatcher={gearMatcher}
              onGearHover={onGearHover}
            />
          ) : (
            paragraphs(block.text).map((p, j) => (
              <Paragraph
                // biome-ignore lint/suspicious/noArrayIndexKey: 旁白段落按原文顺序展示，不会重排
                key={j}
                text={p}
                speakers={speakers}
                onMark={onMark}
                gearMatcher={gearMatcher}
                onGearHover={onGearHover}
              />
            ))
          )}
          {interleaveMap.get(i)?.map((slot) => renderIllustration(slot))}
        </Fragment>
      ));
    }
    if (legacyParagraphs.length === 0) {
      return turnImageIds.map((_, slot) => renderIllustration(slot));
    }
    return legacyParagraphs.map((p, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: 段落按正文顺序排，不会重排
      <Fragment key={`${turn.seq}-${i}`}>
        <Paragraph
          text={p}
          speakers={speakers}
          onMark={onMark}
          gearMatcher={gearMatcher}
          onGearHover={onGearHover}
        />
        {interleaveMap.get(i)?.map((slot) => renderIllustration(slot))}
      </Fragment>
    ));
  };

  return (
    <article
      ref={articleRef}
      className={styles.turn}
      data-seq={turn.seq}
      data-boost={turn.sandevistan || undefined}
    >
      <p className={styles.turnMark}>
        <span>#{turn.seq + 1}</span>
        {turn.sceneTitle && <b>{turn.sceneTitle}</b>}
      </p>
      {prefs.sceneTitles && turn.sceneTitle && (
        <p className={styles.sceneTitle}>{turn.sceneTitle}</p>
      )}
      {turn.uiActions && turn.uiActions.length > 0 && <UiActionsStrip actions={turn.uiActions} />}
      {turn.input.text.trim() !== "" && (
        <p
          className={styles.input}
          data-mode={turn.input.mode}
          data-boost={turn.sandevistan || undefined}
        >
          {formatInput(turn.input, view.bodyRig.activeDrive?.kind)}
        </p>
      )}
      {turn.sandevistan && (
        <p className={styles.boostLine}>
          <span>
            {view.bodyRig.activeDrive?.kind === "berserk"
              ? "BERSERK // 狂暴爆发"
              : "SANDEVISTAN // 斯安威斯坦超频"}
          </span>
        </p>
      )}
      {turn.episode && (
        <p className={styles.episode} data-severity={turn.episode.severity}>
          <strong>{turn.episode.severity === "severe" ? "// 神经突触过载" : "// 神经飘移"}</strong>{" "}
          · {turn.episode.trigger}
        </p>
      )}
      {turn.lostControl && (
        <p className={styles.lostControl}>
          <strong>[失控]</strong> 你想：{turn.lostControl.intent}；实际：{turn.lostControl.actual}
        </p>
      )}
      {display.thought !== "" && <ThoughtBlock thought={display.thought} />}
      {turn.blackout ? (
        <details className={styles.blackout}>
          <summary className={styles.blackoutTitle}>
            [记忆缺失] 这一段角色记不起来；展开看回合日志里的原文
          </summary>
          {renderBodyWithIllustrations()}
          {attachedMedia}
        </details>
      ) : (
        <>
          {renderBodyWithIllustrations()}
          {attachedMedia}
        </>
      )}
      {prefs.spoilers && turn.hasGenerationSteps && (
        <GenerationSteps saveId={saveId} seq={turn.seq} />
      )}
      {!archived && autoPending && (
        <div className={styles.turnIllusPending} role="status">
          <span>
            {imageProgress && imageProgress.total > 1
              ? `正在后台绘制本回合第 ${imageProgress.current}/${imageProgress.total} 张分镜插图…`
              : "正在后台绘制本回合场景插图…"}
          </span>
          <span className={styles.turnIllusActions}>
            {saveImages?.manualPendingTurnSeqs.has(turn.seq) && (
              <button
                type="button"
                className={styles.regenerate}
                onClick={openWholeTurnIllustration}
              >
                查看进度
              </button>
            )}
            <button
              type="button"
              className={styles.regenerate}
              onClick={() => saveImages?.cancelTurnAutoImage(turn.seq)}
            >
              取消
            </button>
          </span>
        </div>
      )}
      {!archived && !autoPending && imageError && (
        <div className={styles.turnIllusPending} role="status">
          <span>插图未能采用：{imageError}</span>
          <button type="button" className={styles.regenerate} onClick={openWholeTurnIllustration}>
            查看详情
          </button>
        </div>
      )}
      <footer className={styles.turnMeta} data-latest={trailingCount === 0 || undefined}>
        {turn.unsettled && (
          <span className={styles.unsettled} title={turn.unsettled}>
            {turn.draft ? "正文尚未生成完整（草稿）" : "本轮状态同步未完成"}
            <span className={styles.unsettledDetail}>：{turn.unsettled}</span>
          </span>
        )}
        {onRegenerate &&
          (confirmRegen ? (
            <span className={styles.regenConfirm}>
              <button
                type="button"
                className={`${styles.regenerate} ${styles.regenDanger}`}
                disabled={actionBusy}
                onClick={() => {
                  setConfirmRegen(false);
                  onRegenerate();
                }}
              >
                {turnAction === "resend" ? "重发中…" : "确认重发 · 成功后替换"}
              </button>
              <button
                type="button"
                className={styles.regenerate}
                disabled={actionBusy}
                onClick={() => setConfirmRegen(false)}
              >
                取消
              </button>
            </span>
          ) : (
            <button
              type="button"
              className={styles.regenerate}
              disabled={actionBusy}
              onClick={() => {
                setConfirmUndo(false);
                setConfirmRegen(true);
              }}
              title="用原输入重新生成，成功保存后才替换这一轮"
            >
              {turnAction === "resend" ? "重发中…" : "重新发送"}
            </button>
          ))}
        {onUndo &&
          (confirmUndo ? (
            <span className={styles.regenConfirm}>
              <button
                type="button"
                className={`${styles.regenerate} ${styles.regenDanger}`}
                disabled={actionBusy}
                onClick={async () => {
                  setUndoing(true);
                  setConfirmUndo(false);
                  try {
                    await onUndo();
                  } finally {
                    setUndoing(false);
                  }
                }}
              >
                {undoing || turnAction === "undo"
                  ? "退回中…"
                  : trailingCount > 0
                    ? `确认退回此轮及后 ${trailingCount} 轮`
                    : "确认退回上回合"}
              </button>
              <button
                type="button"
                className={styles.regenerate}
                disabled={actionBusy}
                onClick={() => setConfirmUndo(false)}
              >
                取消
              </button>
            </span>
          ) : (
            <button
              type="button"
              className={styles.regenerate}
              disabled={actionBusy}
              onClick={() => {
                setConfirmRegen(false);
                setConfirmUndo(true);
              }}
              title={
                trailingCount > 0
                  ? `退回本轮及之后的 ${trailingCount} 轮记录，并将本轮原输入填回输入框`
                  : "退回本轮并恢复到上回合状态，原输入填回输入框"
              }
            >
              {undoing ? "退回中…" : trailingCount > 0 ? "退回至此之前" : "退回上回合"}
            </button>
          ))}
        {!archived && saveImages && turnImageIds.length === 0 && !autoPending && (
          <button
            type="button"
            className={styles.regenerate}
            onClick={openWholeTurnIllustration}
            title="由文生图模型为这一轮剧情绘制场景插图"
          >
            生成插图
          </button>
        )}
        {!archived &&
          saveImages &&
          turnImageIds.length > 0 &&
          turnImageIds.length < MAX_TURN_ILLUSTRATIONS &&
          !autoPending && (
            <button
              type="button"
              className={styles.regenerate}
              onClick={openAppendIllustration}
              title="在本轮正文穿插追加一张新的场景分镜插图"
            >
              ＋ 追加插图
            </button>
          )}
        {turn.dropped > 0 && !turn.unsettled && (
          <span
            className={styles.dropped}
            title="部分生成内容或旧记忆引用未通过系统校验，已跳过；实际结算以已保存的账目为准"
          >
            本轮有内容未采用（{turn.dropped} 条）
          </span>
        )}
        <ContextLink saveId={saveId} seq={turn.seq} />
      </footer>
    </article>
  );
});

/** 正在流式生成的这一轮：独立订阅高频 text/thought 状态，避免每个 token 重绘整页与历史回合 */
function LiveTurn({
  view,
  speakers,
  actors,
  gearMatcher,
  onGearHover,
  onContentUpdate,
  articleRef,
  suppressed,
}: {
  readonly view: View;
  readonly speakers: readonly Speaker[];
  readonly actors: SpeechActorIndex;
  readonly gearMatcher: GearMatcher | null;
  readonly onGearHover: OnGearHover;
  readonly onContentUpdate: () => void;
  readonly articleRef: RefObject<HTMLElement | null>;
  /** 新回合已写进 view.turns、等待 store 切回 idle 的那一帧隐藏，避免新旧两块同帧叠加导致高度跳变 */
  readonly suppressed: boolean;
}) {
  const live = useStory(
    useShallow((s) => ({
      phase: s.phase,
      text: s.text,
      thought: s.thought,
      boost: s.boost,
      pending: s.pending,
      stage: s.stage,
      stageTrace: s.stageTrace,
    })),
  );
  const generating = live.phase !== "idle" && !suppressed;
  const liveBoosting =
    live.boost !== null ||
    (live.pending?.kind === "input" && live.pending.input.sandevistan === true);
  const liveDisplay = useMemo(
    () => (generating ? splitDisplayThought(live.text, live.thought) : { body: "", thought: "" }),
    [generating, live.text, live.thought],
  );

  const liveScrollKey = `${live.text.length}:${live.thought.length}:${live.stage?.stage ?? ""}:${live.stageTrace.length}`;
  useLayoutEffect(() => {
    if (!generating || !liveScrollKey) return;
    onContentUpdate();
  }, [generating, liveScrollKey, onContentUpdate]);

  if (!generating) return null;

  return (
    <article
      ref={articleRef}
      className={styles.turn}
      data-live
      data-boost={liveBoosting || undefined}
    >
      {view.pendingUiActions && view.pendingUiActions.length > 0 && (
        <UiActionsStrip actions={view.pendingUiActions} />
      )}
      {live.pending?.kind === "input" && (
        <p
          className={styles.input}
          data-mode={live.pending.input.mode}
          data-boost={liveBoosting || undefined}
        >
          {formatInput(live.pending.input, view.bodyRig.activeDrive?.kind)}
        </p>
      )}
      {live.pending?.regenerateFrom !== undefined && (
        <p className={styles.dim}>正在重发，成功保存后才替换原回合。</p>
      )}
      {liveBoosting && (
        <p className={styles.boostLine}>
          <span>
            {view.bodyRig.activeDrive?.kind === "berserk"
              ? `BERSERK // ${view.bodyRig.activeDrive.name}爆发`
              : `SANDEVISTAN // ${live.boost?.name ?? view.bodyRig.activeDrive?.name ?? "斯安威斯坦"}超频`}
          </span>
        </p>
      )}
      {liveDisplay.thought !== "" && (
        <ThoughtBlock thought={liveDisplay.thought} streaming={liveDisplay.body === ""} />
      )}
      <StoryBlocks
        text={liveDisplay.body}
        view={view}
        actors={actors}
        speakers={speakers}
        gearMatcher={gearMatcher}
        onGearHover={onGearHover}
      />
      <span className={styles.caret} aria-hidden />
      <LiveStageBar stage={live.stage} trace={live.stageTrace} />
    </article>
  );
}

/** 右侧楼层目录：一条竖向锚点条，悬停展开各楼标题，点击跳转；当前所在楼层高亮。 */
function FloorRail({
  turns,
  earlier,
  currentSeq,
  onJump,
}: {
  readonly turns: readonly Turn[];
  /** 归档在更早、没加载进来的轮数；这一段没法跳转 */
  readonly earlier: number;
  readonly currentSeq: number | null;
  readonly onJump: (seq: number) => void;
}) {
  if (turns.length < 2) return null;
  return (
    <nav className={styles.floorRail} aria-label="楼层目录">
      <ol className={styles.floorRailList}>
        {earlier > 0 && (
          <li className={styles.floorRailArchived} title={`更早的 ${earlier} 轮可在正文顶部加载`}>
            <span>+{earlier}</span>
          </li>
        )}
        {turns.map((t) => {
          const title = t.sceneTitle ?? firstLineOf(t.text);
          return (
            <li key={t.seq}>
              <button
                type="button"
                className={styles.floorRailItem}
                data-current={t.seq === currentSeq || undefined}
                title={`#${t.seq + 1} ${title}`}
                aria-label={`跳到第 ${t.seq + 1} 轮：${title}`}
                aria-current={t.seq === currentSeq ? "true" : undefined}
                onClick={() => onJump(t.seq)}
              >
                <i className={styles.floorRailTick} aria-hidden />
                <span className={styles.floorRailNum}>#{t.seq + 1}</span>
                <span className={styles.floorRailTitle}>{title}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** 目录条里显示的一行标题：优先场景标题，没有就取正文第一句 */
function firstLineOf(text: string): string {
  const plain = stripSpeechMarks(text).replace(/\s+/g, " ").trim();
  const first = plain.split(/[。！？…\n]/)[0] ?? "";
  const cut = [...first].slice(0, 14).join("");
  return cut === "" ? "（无正文）" : cut;
}

/** 正文：已写进存档的各轮，加上正在生成的这一轮；新轮开始时将开头带入视野后停住，输出完毕不跳转到底部 */
export function StoryLog({
  view,
  saveId,
  turnAction,
  onRegenerate,
  onUndo,
  onMark,
  openingGuide,
}: {
  readonly view: View;
  readonly saveId: string;
  /** 正在执行的回合撤回/重发操作 */
  readonly turnAction?: "undo" | "resend" | null | undefined;
  /** 重新发送最后一轮；角色死了时不给 */
  readonly onRegenerate?: (() => void) | undefined;
  /** 退回回合：撤回指定 seq 及之后的所有记录 */
  readonly onUndo?: ((fromSeq: number) => Promise<void>) | undefined;
  /** 点了正文里的人名或地名；正在生成的这一轮还在变，不给点 */
  readonly onMark?: OnMark | undefined;
  /** 0 轮新档开局引导快捷动作 */
  readonly openingGuide?: OpeningGuideActions | undefined;
}) {
  const generating = useStory((s) => s.saveId === saveId && s.phase !== "idle");
  const { open: showGeneration } = useSpoilerView();
  const box = useRef<HTMLDivElement>(null);
  const { turns, earlier, load, loading, error } = useStoryHistory(saveId, view, box);
  const liveArticleRef = useRef<HTMLElement | null>(null);
  const lastTurnArticleRef = useRef<HTMLElement | null>(null);
  // manual: 不自动滚动；reveal-start: 新回合开头进视口后自动停住；follow-bottom: 用户主动点「跟随最新生成」时贴底
  const scrollModeRef = useRef<"manual" | "reveal-start" | "follow-bottom">("manual");
  const lastScrollTopRef = useRef(0);
  const prevGeneratingRef = useRef(false);
  const liveStartVersionRef = useRef<number | null>(null);
  const readingAnchorTopRef = useRef<number | null>(null);
  const readingAnchorVisibleRef = useRef(false);
  const [atBottom, setAtBottom] = useState(true);
  const [currentSeq, setCurrentSeq] = useState<number | null>(null);

  if (generating && liveStartVersionRef.current === null) {
    liveStartVersionRef.current = view.version;
  }
  const liveSuppressed =
    generating &&
    liveStartVersionRef.current !== null &&
    view.version !== liveStartVersionRef.current;

  const syncAtBottom = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setAtBottom((prev) => (prev === near ? prev : near));
  }, []);

  const captureReadingAnchor = useCallback(() => {
    const el = box.current;
    const article = liveArticleRef.current ?? lastTurnArticleRef.current;
    if (!el || !article) return;
    const boxRect = el.getBoundingClientRect();
    const articleRect = article.getBoundingClientRect();
    readingAnchorTopRef.current = articleRect.top - boxRect.top;
    readingAnchorVisibleRef.current =
      articleRect.bottom > boxRect.top && articleRect.top < boxRect.bottom;
  }, []);

  const preserveReadingAnchor = useCallback(() => {
    const el = box.current;
    const article = lastTurnArticleRef.current;
    const previousTop = readingAnchorTopRef.current;
    if (!el) return;
    if (scrollModeRef.current === "follow-bottom") {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      captureReadingAnchor();
      syncAtBottom();
      return;
    }
    if (!article || previousTop === null || !readingAnchorVisibleRef.current) return;
    const boxTop = el.getBoundingClientRect().top;
    const nextTop = article.getBoundingClientRect().top - boxTop;
    const delta = nextTop - previousTop;
    if (Math.abs(delta) > 1) {
      el.scrollTop += delta;
      lastScrollTopRef.current = el.scrollTop;
    }
    captureReadingAnchor();
  }, [captureReadingAnchor, syncAtBottom]);

  // 当前所在楼层：判定线避开 .log 顶部 2.5rem 渐隐遮罩（与 handleLiveUpdate 的 44px 一致）
  const locateCurrentFloor = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const boxTop = el.getBoundingClientRect().top;
    const articles = el.querySelectorAll<HTMLElement>("article[data-seq]");
    let found: number | null = null;
    for (const article of articles) {
      if (article.getBoundingClientRect().top - boxTop <= 44) {
        found = Number(article.dataset.seq);
      } else {
        break;
      }
    }
    setCurrentSeq((prev) => (prev === found ? prev : found));
  }, []);

  // 把当前阅读位置记进 localStorage，下次打开这份存档回到这里
  const rememberReadingSpot = useCallback(() => {
    const el = box.current;
    if (!el || !saveId) return;
    const article = el.querySelector<HTMLElement>(`article[data-seq="${currentSeq}"]`);
    if (!article) return;
    const boxTop = el.getBoundingClientRect().top;
    const rect = article.getBoundingClientRect();
    const offset = boxTop + 44 - rect.top;
    const ratio = rect.height > 0 ? Math.min(1, Math.max(0, offset / rect.height)) : 0;
    persistReadingSpot(saveId, { seq: currentSeq as number, ratio });
  }, [currentSeq, saveId]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      const top = el.scrollTop;
      const near = el.scrollHeight - top - el.clientHeight < 48;
      if (top < lastScrollTopRef.current - 4) {
        scrollModeRef.current = "manual";
      }
      lastScrollTopRef.current = top;
      captureReadingAnchor();
      setAtBottom((prev) => (prev === near ? prev : near));
      // 楼层判定和落盘都节流到下一帧，别在滚动里同步量布局
      if (frame === 0) {
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          locateCurrentFloor();
        });
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0) {
        scrollModeRef.current = "manual";
      }
    };
    const onTouchStart = () => {
      scrollModeRef.current = "manual";
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
    };
  }, [captureReadingAnchor, locateCurrentFloor]);

  // 当前楼层一变就记一次位置（用户停下滚动时自然落盘）
  useEffect(() => {
    rememberReadingSpot();
  }, [rememberReadingSpot]);

  // 打开或切换存档时回到上次读到的位置；没有记录才落到最新
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !saveId) return;
    scrollModeRef.current = "manual";
    const spot = loadReadingSpot(saveId);
    const article = spot ? el.querySelector<HTMLElement>(`article[data-seq="${spot.seq}"]`) : null;
    if (spot && article) {
      const boxTop = el.getBoundingClientRect().top;
      const rect = article.getBoundingClientRect();
      // 同样避开顶部渐隐遮罩
      el.scrollTop += rect.top - boxTop - 44 + rect.height * spot.ratio;
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastScrollTopRef.current = el.scrollTop;
    captureReadingAnchor();
    locateCurrentFloor();
    syncAtBottom();
  }, [saveId, captureReadingAnchor, locateCurrentFloor, syncAtBottom]);

  const handleLiveUpdate = useCallback(() => {
    const el = box.current;
    if (!el) return;
    if (scrollModeRef.current === "follow-bottom") {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      captureReadingAnchor();
      syncAtBottom();
      return;
    }
    if (scrollModeRef.current === "reveal-start") {
      const liveEl = liveArticleRef.current;
      const bottomTop = Math.max(0, el.scrollHeight - el.clientHeight);
      if (liveEl) {
        const liveTop =
          liveEl.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
        // 顶部留出 44px，刚好避开 .log 顶部 2.5rem 渐隐遮罩，让新回合开头稳稳停在最上方可读区
        const maxTopForStart = Math.max(0, liveTop - 44);
        const target = Math.min(bottomTop, maxTopForStart);
        if (target > el.scrollTop) {
          el.scrollTop = target;
          lastScrollTopRef.current = el.scrollTop;
        }
        if (el.scrollTop >= maxTopForStart - 2 && bottomTop > maxTopForStart) {
          scrollModeRef.current = "manual";
        }
      } else if (bottomTop > el.scrollTop) {
        el.scrollTop = bottomTop;
        lastScrollTopRef.current = el.scrollTop;
      }
    }
    captureReadingAnchor();
    syncAtBottom();
  }, [captureReadingAnchor, syncAtBottom]);

  // 仅在新回合开始生成时把开头带入视野；输出完毕时停留在当前阅读位置，绝不跳转到底部
  useLayoutEffect(() => {
    const wasGenerating = prevGeneratingRef.current;
    prevGeneratingRef.current = generating;
    if (generating && !wasGenerating) {
      scrollModeRef.current = "reveal-start";
      handleLiveUpdate();
      return;
    }
    if (!generating && wasGenerating) {
      const turnWasCommitted =
        liveStartVersionRef.current !== null && view.version !== liveStartVersionRef.current;
      if (turnWasCommitted) preserveReadingAnchor();
      scrollModeRef.current = "manual";
      liveStartVersionRef.current = null;
    }
    syncAtBottom();
  }, [generating, handleLiveUpdate, preserveReadingAnchor, syncAtBottom, view.version]);

  // 新楼写入存档时，LiveTurn 会被 TurnBlock 替换；保持最新楼层在视口中的相对位置。
  useLayoutEffect(() => {
    if (generating && liveSuppressed) preserveReadingAnchor();
  }, [generating, liveSuppressed, preserveReadingAnchor]);

  // 回合数或断点状态变化时仅刷新「回到最新」按钮显隐，不强行滚到底部
  const contentSig = `${turns.length}:${view.checkpoint?.updatedAt ?? ""}:${view.offers.read ?? ""}`;
  useLayoutEffect(() => {
    if (contentSig) syncAtBottom();
  }, [contentSig, syncAtBottom]);

  const scrollToBottom = () => {
    const el = box.current;
    if (!el) return;
    scrollModeRef.current = generating ? "follow-bottom" : "manual";
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  // 点目录跳到某一楼：停在楼顶下方 44px，避开顶部渐隐遮罩
  const jumpToFloor = useCallback((seq: number) => {
    const el = box.current;
    if (!el) return;
    const article = el.querySelector<HTMLElement>(`article[data-seq="${seq}"]`);
    if (!article) return;
    scrollModeRef.current = "manual";
    const target =
      article.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 44;
    el.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }, []);

  // 删楼、改写、重新生成都会让记下的位置失效；那一楼没了就别硬跳
  useEffect(() => {
    if (!saveId) return;
    const spot = loadReadingSpot(saveId);
    if (spot && spot.seq >= (turns[0]?.seq ?? 0) && !turns.some((t) => t.seq === spot.seq)) {
      persistReadingSpot(saveId, null);
    }
  }, [saveId, turns]);

  const [gearHover, setGearHover] = useState<GearHoverState | null>(null);
  const onGearHover = useCallback<OnGearHover>((next) => setGearHover(next), []);
  const [markHover, setMarkHover] = useState<MarkHoverState | null>(null);
  const onMarkHover = useCallback<OnMarkHover>((next) => setMarkHover(next), []);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const hide = () => {
      setGearHover(null);
      setMarkHover(null);
    };
    el.addEventListener("scroll", hide, { passive: true });
    return () => el.removeEventListener("scroll", hide);
  }, []);

  const glossary = useGlossary();
  const speakers = useMemo(() => speakersOf(view), [view]);
  const actors = useMemo(() => speechActorsOf(view), [view]);
  const gearMatcher = useMemo(
    () => buildGearMatcher(view, new Set(speakers.map((s) => s.name))),
    [view, speakers],
  );
  const cpDisplay = useMemo(
    () =>
      !generating && view.checkpoint && view.checkpoint.baseVersion === view.version
        ? splitDisplayThought(
            view.checkpoint.narrativePreview ?? "",
            view.checkpoint.thoughtPreview,
          )
        : null,
    [generating, view.checkpoint, view.version],
  );

  return (
    <MarkHoverContext.Provider value={onMarkHover}>
      <div className={styles.logShell}>
        <div className={styles.log} ref={box} aria-live="polite" aria-busy={generating}>
          <div className={styles.logInner}>
            {earlier > 0 && (
              <button
                type="button"
                className={styles.earlier}
                disabled={loading || generating}
                onClick={load}
                title={error?.message}
              >
                <span>ARCHIVE</span>
                {loading
                  ? "正在读取…"
                  : error
                    ? "读取失败，点击重试"
                    : `加载更早的剧情 · 还剩 ${earlier} 轮`}
              </button>
            )}
            {view.turns.length === 0 && !generating && (
              <OpeningGuide
                view={view}
                busy={generating}
                actions={openingGuide ?? {}}
                onMark={onMark}
                onMarkHover={onMarkHover}
              />
            )}
            {turns.map((t, i) => {
              const trailingCount = turns.length - 1 - i;
              const archived = trailingCount >= view.turns.length;
              return (
                <TurnBlock
                  key={`${saveId}:${t.seq}`}
                  archived={archived}
                  turn={t}
                  view={view}
                  saveId={saveId}
                  speakers={speakers}
                  actors={actors}
                  gearMatcher={gearMatcher}
                  onGearHover={onGearHover}
                  onRegenerate={trailingCount === 0 && !generating ? onRegenerate : undefined}
                  onUndo={!archived && onUndo && !generating ? () => onUndo(t.seq) : undefined}
                  turnAction={turnAction}
                  trailingCount={trailingCount}
                  onMark={onMark}
                  articleRef={trailingCount === 0 ? lastTurnArticleRef : undefined}
                />
              );
            })}

            {!generating && view.pendingUiActions && view.pendingUiActions.length > 0 && (
              <UiActionsStrip actions={view.pendingUiActions} pending />
            )}

            {!generating && view.offers.read && (
              <aside className={styles.read} aria-label="局势感知">
                <span className={styles.readTag}>{"KIROSHI // 局势感知"}</span>
                <p className={styles.readText}>
                  <InlineText
                    text={view.offers.read}
                    speakers={speakers}
                    onMark={onMark}
                    glossary={glossary}
                    gearMatcher={gearMatcher}
                    onGearHover={onGearHover}
                  />
                </p>
              </aside>
            )}

            {!generating &&
              view.checkpoint &&
              view.checkpoint.baseVersion === view.version &&
              cpDisplay &&
              (cpDisplay.body !== "" || cpDisplay.thought !== "") && (
                <article className={styles.turn} data-live>
                  <p className={styles.input} data-mode={view.checkpoint.input.mode}>
                    {formatInput(view.checkpoint.input)}
                  </p>
                  {cpDisplay.thought !== "" && <ThoughtBlock thought={cpDisplay.thought} />}
                  <StoryBlocks
                    text={cpDisplay.body}
                    view={view}
                    actors={actors}
                    speakers={speakers}
                    onMark={onMark}
                    gearMatcher={gearMatcher}
                    onGearHover={onGearHover}
                  />
                  <p className={styles.dim}>
                    {view.checkpoint.stage === "extracted"
                      ? "已提取状态，待核对保存"
                      : "正文已保留，状态待同步"}
                    {view.checkpoint.regenerateFrom !== undefined && " · 重发成功后才替换原回合"}
                  </p>
                </article>
              )}

            <LiveTurn
              view={view}
              speakers={speakers}
              actors={actors}
              gearMatcher={gearMatcher}
              onGearHover={onGearHover}
              onContentUpdate={handleLiveUpdate}
              articleRef={liveArticleRef}
              suppressed={!generating || liveSuppressed}
            />
            {showGeneration && (
              <CurrentGenerationSteps
                saveId={saveId}
                checkpoint={
                  view.checkpoint?.baseVersion === view.version ? view.checkpoint : undefined
                }
              />
            )}
          </div>
        </div>
        <FloorRail turns={turns} earlier={earlier} currentSeq={currentSeq} onJump={jumpToFloor} />
        {gearHover && <GearHoverCard hover={gearHover} />}
        {markHover && <EntityHoverCard hover={markHover} view={view} />}
        {!atBottom && (
          <button
            type="button"
            className={styles.scrollBottomBtn}
            data-live={generating || undefined}
            onClick={scrollToBottom}
          >
            {generating ? "↓ 跟随最新生成" : "↓ 回到最新"}
          </button>
        )}
      </div>
    </MarkHoverContext.Provider>
  );
}

const KEYS: readonly AssetId[] = ["key.1", "key.2", "key.3", "key.4"];

function ChoiceRow({
  choice,
  index,
  locked,
  onChoose,
}: {
  readonly choice: Choice;
  readonly index: number;
  readonly locked: boolean;
  readonly onChoose: (index: number) => void;
}) {
  const key = KEYS[index];
  const tilt = useCardTilt<HTMLButtonElement>({
    disabled: locked,
    maxRotate: 4,
    shadowShift: 3,
  });
  return (
    <li style={{ "--i": index } as CSSProperties}>
      <button
        type="button"
        className={styles.choice}
        disabled={locked}
        onClick={() => onChoose(index)}
        {...tilt}
      >
        {key ? (
          <Asset id={key} tint="currentColor" height={20} />
        ) : (
          <span className={styles.num}>{index + 1}</span>
        )}
        {choice.source && <span className={styles.source}>{choice.source}</span>}
        <span className={styles.choiceText}>{choice.text}</span>
        <span className={styles.choiceArrow} aria-hidden>
          ▸
        </span>
      </button>
    </li>
  );
}

/** 行动选项：纯直觉行动列表，数字键 1–4 直选 */
export function ChoiceList({
  choices,
  locked,
  onChoose,
}: {
  readonly choices: readonly Choice[];
  readonly locked: boolean;
  readonly onChoose: (index: number) => void;
}) {
  return (
    <ol className={styles.choices}>
      {choices.map((c, i) => (
        <ChoiceRow
          // biome-ignore lint/suspicious/noArrayIndexKey: 选项的位置对应数字键，位置就是身份
          key={`${i}-${c.text}`}
          choice={c}
          index={i}
          locked={locked}
          onChoose={onChoose}
        />
      ))}
    </ol>
  );
}

/** 上下文是剧透调试视图：打开「显示剧透」或后端开发模式时才给入口 */
function ContextLink({ saveId, seq }: { readonly saveId: string; readonly seq: number }) {
  const { open } = useSpoilerView();
  if (!open) return null;
  return (
    <Link
      to={`/settings?tab=context&save=${encodeURIComponent(saveId)}&seq=${seq}`}
      state={{ from: `/play/${encodeURIComponent(saveId)}` }}
    >
      查看上下文
    </Link>
  );
}
