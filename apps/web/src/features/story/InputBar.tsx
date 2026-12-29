import { type TurnInput, travelRules } from "@cp/core";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { playSfx } from "../../audio/engine";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { CellFrame } from "../../ui/FrameBox";
import { ITEM_CELL_SLICE } from "../../ui/Panel";
import { useCardTilt } from "../../ui/useCardTilt";
import { DeckQuickbar, type HackingView, type HackTarget } from "./DeckQuickbar";
import mentionStyles from "./mention-menu.module.css";
import {
  type ActiveMention,
  activeMentionAtCursor,
  filterMentionItems,
  type MentionItem,
} from "./mentionItems";
import styles from "./story.module.css";

const MAX = 2000;
const WARN_AT = 1600;
const SEND_MODE_KEY = "cp.inputSendMode";
const SHADOW_SLICE = 40;

type SendMode = "enter" | "ctrlEnter";

function readSendMode(): SendMode {
  if (typeof localStorage === "undefined") return "enter";
  try {
    return localStorage.getItem(SEND_MODE_KEY) === "ctrlEnter" ? "ctrlEnter" : "enter";
  } catch {
    return "enter";
  }
}

function writeSendMode(mode: SendMode): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SEND_MODE_KEY, mode);
  } catch {
    // 隐私模式或配额受限时忽略
  }
}

function supportsFieldSizing(): boolean {
  return typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");
}

/** 剧情神经输入终端：一体化三段式布局 + 原作 notify.itemCell 九宫格壳体、map.shadowSmall 软投影与正式 Button */
export function InputBar({
  busy,
  streaming,
  stopping = false,
  disabled,
  reason,
  draft,
  travelDestination,
  onDraft,
  onSend,
  onStop,
  reply,
  onCancelReply,
  sandevistan,
  activeDrive,
  coolantCharges,
  onUseCoolant,
  onSetNetworkMode,
  hacking,
  hackTargets,
  hasOptics,
  onScanTarget,
  onScanAllTargets,
  onOpenDeckTab,
  mentionItems,
  lastSentText,
  turnAction = null,
  pendingUiActionsCount = 0,
  onUndoLast,
  onResendLast,
  onOpenRepair,
  inputRef,
}: {
  readonly busy: boolean;
  readonly streaming: boolean;
  readonly stopping?: boolean | undefined;
  readonly disabled: boolean;
  readonly reason?: string | undefined;
  readonly draft: TurnInput;
  readonly travelDestination?: string | undefined;
  readonly onDraft: (draft: Partial<TurnInput>) => void;
  readonly onSend: (input: TurnInput) => void;
  readonly onStop: () => void;
  /** 正在回复的消息 */
  readonly reply?: { readonly name: string; readonly text: string } | undefined;
  readonly onCancelReply?: (() => void) | undefined;
  /** 角色已安装且未损坏的加速义体 */
  readonly sandevistan?:
    | {
        readonly id: string;
        readonly name: string;
        readonly warning?: string | null;
        readonly kind?: string;
      }
    | null
    | undefined;
  /** 主动主驱完整状态（含冷却与不可用原因） */
  readonly activeDrive?:
    | {
        readonly id: string;
        readonly name: string;
        readonly kind: string;
        readonly kindLabel: string;
        readonly status: "可用" | "受限" | "暂不可用" | "不可用";
        readonly usable: boolean;
        readonly reason: string | null;
        readonly warning: string | null;
        readonly cooldownMinutes: number;
        readonly recentUses: number;
      }
    | null
    | undefined;
  /** 可用冷却液剂数 */
  readonly coolantCharges?: number | undefined;
  /** 消耗 1 剂冷却液立即解除主驱冷却 */
  readonly onUseCoolant?: (() => void) | undefined;
  /** 快捷切换物理断网/联网状态 */
  readonly onSetNetworkMode?: ((mode: "connected" | "air_gapped") => void) | undefined;
  /** 角色已安装且完好的网络接入仓 */
  readonly hacking?: HackingView | null | undefined;
  /** 当前在场可点选的破解目标 */
  readonly hackTargets?: readonly HackTarget[] | undefined;
  /** 是否装有完好义眼（用于在接入仓内就地扫描未扫目标） */
  readonly hasOptics?: boolean | undefined;
  /** 在接入仓快捷栏内即时扫描单个目标（不消耗回合） */
  readonly onScanTarget?: ((npcId: string) => void) | undefined;
  /** 在接入仓快捷栏内即时全扫在场目标（不消耗回合） */
  readonly onScanAllTargets?: (() => void) | undefined;
  /** 打开左上角「接入仓」独立页签 */
  readonly onOpenDeckTab?: (() => void) | undefined;
  /** `@` 快捷引用候选（人物、义体、随身物、委托、地点） */
  readonly mentionItems?: readonly MentionItem[] | undefined;
  /** 本存档最近一条玩家发出的自由行动（空框按 ↑ 调回） */
  readonly lastSentText?: string | undefined;
  /** 正在执行的回合撤回/重发操作 */
  readonly turnAction?: "undo" | "resend" | null | undefined;
  /** 上回合之后尚未入账正文的界面操作数，用于提示将一并退回 */
  readonly pendingUiActionsCount?: number | undefined;
  /** 退回上回合（将原输入填回输入框） */
  readonly onUndoLast?: (() => void) | undefined;
  /** 用原输入重发，成功后才替换上回合 */
  readonly onResendLast?: (() => void) | undefined;
  /** 打开手动调整/修复变量面板 */
  readonly onOpenRepair?: (() => void) | undefined;
  /** 外部快捷键（如 /）聚焦用 */
  readonly inputRef?: RefObject<HTMLTextAreaElement | null> | undefined;
}) {
  const area = useRef<HTMLTextAreaElement | null>(null);
  const [sendMode, setSendMode] = useState<SendMode>(readSendMode);
  const [expanded, setExpanded] = useState(false);
  const [deckOpen, setDeckOpen] = useState(false);
  const [selectedTargetKey, setSelectedTargetKey] = useState<string | null>(null);
  const [mention, setMention] = useState<ActiveMention | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [confirmTurnAction, setConfirmTurnAction] = useState<"undo" | "resend" | null>(null);
  const tilt = useCardTilt<HTMLDivElement>({
    disabled: disabled || expanded || busy,
    maxRotate: 4.8,
    shadowShift: 4.5,
    pressDepth: 6,
  });

  const setAreaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      area.current = node;
      if (inputRef) inputRef.current = node;
    },
    [inputRef],
  );

  const text = draft.text.trim();
  const len = text.length;
  const tooLong = len > MAX;
  const nearLimit = !tooLong && len >= WARN_AT;
  const boostAvailable = sandevistan != null;
  const boostOn = boostAvailable && draft.sandevistan === true;
  const deckAvailable = hacking != null;
  const activeDeckOpen = deckAvailable && deckOpen;
  const actionPending = turnAction !== null;
  const canSend = !busy && !actionPending && !disabled && text !== "" && !tooLong;
  const hasRawText = draft.text !== "";
  const mentionMatches = useMemo(
    () => (mention && mentionItems?.length ? filterMentionItems(mentionItems, mention.query) : []),
    [mention, mentionItems],
  );
  const mentionOpen = mention !== null && (mentionItems?.length ?? 0) > 0;
  const clampedMentionIndex =
    mentionMatches.length > 0 ? Math.min(mentionIndex, mentionMatches.length - 1) : 0;

  const syncMention = useCallback(
    (nextText: string, caret: number | null) => {
      if (!mentionItems?.length || caret === null) {
        setMention(null);
        return;
      }
      const found = activeMentionAtCursor(nextText, caret);
      setMention(found);
      if (found) setMentionIndex(0);
    },
    [mentionItems],
  );

  const applyMention = useCallback(
    (item: MentionItem) => {
      if (!mention) return;
      const before = draft.text.slice(0, mention.start);
      const after = draft.text.slice(mention.end);
      const nextText = `${before}${item.insertText}${after}`;
      const nextCaret = before.length + item.insertText.length;
      onDraft({ text: nextText });
      setMention(null);
      setMentionIndex(0);
      requestAnimationFrame(() => {
        const el = area.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [draft.text, mention, onDraft],
  );

  const triggerMentionButton = useCallback(() => {
    const el = area.current;
    if (!el) return;
    if (mentionOpen) {
      setMention(null);
      el.focus();
      return;
    }
    const start = el.selectionStart ?? draft.text.length;
    const end = el.selectionEnd ?? draft.text.length;
    const nextText = `${draft.text.slice(0, start)}@${draft.text.slice(end)}`;
    const nextCaret = start + 1;
    onDraft({ text: nextText });
    setMention({ start, end: nextCaret, query: "" });
    setMentionIndex(0);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }, [draft.text, mentionOpen, onDraft]);

  useEffect(() => {
    if (!confirmTurnAction) return;
    if (busy || actionPending || (!onUndoLast && !onResendLast)) {
      setConfirmTurnAction(null);
      return;
    }
    const timer = window.setTimeout(() => setConfirmTurnAction(null), 4500);
    return () => window.clearTimeout(timer);
  }, [confirmTurnAction, busy, actionPending, onUndoLast, onResendLast]);

  // 加速义体损坏或卸下时自动取消未发送草稿里的开关
  useEffect(() => {
    if (!boostAvailable && draft.sandevistan === true) {
      onDraft({ sandevistan: false });
    }
  }, [boostAvailable, draft.sandevistan, onDraft]);

  // 接入仓卸下或损毁时收起快捷栏；目标离场时清除选中项
  useEffect(() => {
    if (!deckAvailable && deckOpen) {
      setDeckOpen(false);
      setSelectedTargetKey(null);
    }
  }, [deckAvailable, deckOpen]);

  useEffect(() => {
    if (
      selectedTargetKey !== null &&
      !(hackTargets ?? []).some((t) => t.key === selectedTargetKey)
    ) {
      setSelectedTargetKey(null);
    }
  }, [hackTargets, selectedTargetKey]);

  // 兼容不支持 field-sizing: content 的浏览器：按内容自动调整高度
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || supportsFieldSizing()) return;
    if (expanded || draft.text === "") {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft.text, expanded]);

  // 点选「回复」或外部写入草稿时，把焦点放进输入框并将光标移至末尾
  const last = useRef(draft.text);
  const lastReplyTo = useRef(draft.replyTo);
  useEffect(() => {
    const textInjected =
      draft.text !== last.current && document.activeElement !== area.current && draft.text !== "";
    const replySelected = draft.replyTo !== undefined && draft.replyTo !== lastReplyTo.current;
    if (textInjected || replySelected) {
      const el = area.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    }
    last.current = draft.text;
    lastReplyTo.current = draft.replyTo;
  }, [draft.text, draft.replyTo]);

  const pickDefaultTargetKey = useCallback(() => {
    const list = hackTargets ?? [];
    const hostile = list.find((t) => t.tone === "hostile");
    return hostile?.key ?? list[0]?.key ?? null;
  }, [hackTargets]);

  const toggleDeckOpen = () => {
    setDeckOpen((open) => {
      const next = !open;
      setSelectedTargetKey(next ? pickDefaultTargetKey() : null);
      return next;
    });
  };
  const toggleSendMode = () => {
    setSendMode((prev) => {
      const next: SendMode = prev === "enter" ? "ctrlEnter" : "enter";
      writeSendMode(next);
      return next;
    });
  };

  const send = () => {
    if (!canSend) return;
    if (mention) setMention(null);
    if (expanded) setExpanded(false);
    if (deckOpen) {
      setDeckOpen(false);
      setSelectedTargetKey(null);
    }
    onSend({
      text,
      ...(draft.mode !== undefined ? { mode: draft.mode } : {}),
      ...(draft.travel !== undefined ? { travel: draft.travel } : {}),
      ...(reply && draft.replyTo !== undefined ? { replyTo: draft.replyTo } : {}),
      ...(boostOn ? { sandevistan: true } : {}),
    });
  };

  const applyHackDraft = (line: string) => {
    onDraft({
      text: draft.text.trim() ? `${draft.text}\n${line}` : line,
    });
    setDeckOpen(false);
    setSelectedTargetKey(null);
    requestAnimationFrame(() => {
      const el = area.current;
      if (el) {
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    });
  };

  const clearDraft = () => {
    setMention(null);
    onDraft({ text: "", travel: undefined, mode: undefined });
    area.current?.focus();
  };

  if (disabled) {
    return (
      <div className={styles.inputLocked} role="status" aria-live="polite">
        <NineSlice
          id="map.shadowSmall"
          tint="rgb(0 0 0 / 44%)"
          slice={SHADOW_SLICE}
          className={styles.composerShadow}
        />
        <CellFrame />
        <Asset id="notify.attention" height={14} tint="var(--cp-red)" />
        <span id="story-input-hint" className={styles.inputLockedText}>
          {reason ?? "当前存档已结束，仅供回看"}
        </span>
      </div>
    );
  }

  const placeholder = reply
    ? `回复 ${reply.name}（可直接答应接活、谈条件或回绝…）`
    : boostOn && sandevistan
      ? `写下启动 ${sandevistan.name} 后的行动…`
      : busy
        ? "正在推演本轮剧情，可先起草下一步行动…"
        : "写下你的行动、对白或想法…";

  const sendDisabledReason = busy
    ? "正在推演当前回合，可先起草下一步行动"
    : actionPending
      ? turnAction === "undo"
        ? "正在退回上一回合，请稍候"
        : "正在重新发送上一回合，请稍候"
      : tooLong
        ? `已超过 ${MAX} 字上限，请精简后再发送`
        : text === ""
          ? "输入你的行动或对白"
          : undefined;

  const scanUrl = cssUrl("fx.scanlines");

  return (
    <form
      className={styles.inputBar}
      data-busy={busy || undefined}
      data-boost={boostOn || undefined}
      data-deck={activeDeckOpen || undefined}
      data-reply={reply ? "" : undefined}
      data-invalid={tooLong || undefined}
      data-expanded={expanded || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {activeDeckOpen && hacking && (
        <DeckQuickbar
          hacking={hacking}
          targets={hackTargets ?? []}
          selectedKey={selectedTargetKey}
          hasOptics={hasOptics}
          onSelectTarget={setSelectedTargetKey}
          onPickDraft={applyHackDraft}
          onScanTarget={onScanTarget}
          onScanAllTargets={onScanAllTargets}
          onOpenDeckTab={onOpenDeckTab}
          onSetNetworkMode={onSetNetworkMode}
          onClose={() => {
            setDeckOpen(false);
            setSelectedTargetKey(null);
          }}
        />
      )}

      {mentionOpen && (
        <div className={mentionStyles.menu} role="listbox" aria-label="快捷引用候选">
          <div className={mentionStyles.header}>
            <span>{"NETLINK // @快捷引用"}</span>
            <span className={mentionStyles.headerHint}>↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
          </div>
          {mentionMatches.length > 0 ? (
            <ul className={mentionStyles.list}>
              {mentionMatches.map((item, idx) => (
                <li key={item.key}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === clampedMentionIndex}
                    data-active={idx === clampedMentionIndex || undefined}
                    className={mentionStyles.option}
                    onMouseEnter={() => setMentionIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMention(item);
                    }}
                  >
                    <span className={mentionStyles.kindTag} data-kind={item.kind}>
                      {item.kindLabel}
                    </span>
                    <span className={mentionStyles.main}>
                      <span className={mentionStyles.label}>{item.label}</span>
                      <span className={mentionStyles.sub}>{item.subtitle}</span>
                    </span>
                    {item.badge && <span className={mentionStyles.badge}>{item.badge}</span>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className={mentionStyles.empty}>
              没有匹配「{mention?.query}」的人物、义体、物品或地点
            </div>
          )}
        </div>
      )}

      <div className={styles.composerShell} {...tilt}>
        <NineSlice
          id="map.shadowSmall"
          tint="rgb(0 0 0 / 48%)"
          slice={SHADOW_SLICE}
          className={styles.composerShadow}
        />
        <NineSlice
          id="notify.itemCellBg"
          tint="var(--composer-fill)"
          slice={ITEM_CELL_SLICE}
          className={styles.composerBg}
        />
        <NineSlice
          id="notify.itemCellBg"
          tint="transparent"
          slice={ITEM_CELL_SLICE}
          className={styles.composerGlare}
        />
        {scanUrl && (
          <NineSlice
            id="notify.itemCellBg"
            tint="transparent"
            slice={ITEM_CELL_SLICE}
            className={styles.composerScan}
            style={{ backgroundImage: scanUrl }}
          />
        )}
        <NineSlice
          id="notify.itemCellFg"
          tint="var(--composer-line)"
          slice={ITEM_CELL_SLICE}
          className={styles.composerFg}
        />

        {busy && <span className={styles.composerSweep} aria-hidden="true" />}

        <div className={styles.composerBody}>
          {boostOn && sandevistan && (
            <div className={styles.boostBanner} role="status">
              <span className={styles.boostTag}>
                {sandevistan.kind === "berserk" ? "狂暴" : "神经加速"}
              </span>
              <span className={styles.boostBannerText}>
                <b>{sandevistan.name}</b> · {sandevistan.warning ?? "将在本次行动中启动"}
              </span>
              <button
                type="button"
                className={styles.replyClose}
                aria-label="取消主驱启动"
                title="取消超频"
                onClick={() => {
                  onDraft({ sandevistan: false });
                  area.current?.focus();
                }}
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
            </div>
          )}

          {draft.travel && (
            <div className={styles.replyBanner}>
              <span className={styles.replyTag}>路线</span>
              <span className={styles.replyText}>
                <b>{travelRules.TRAVEL_MODE_LABELS[draft.travel.mode]}</b> →{" "}
                {travelDestination ??
                  mentionItems?.find((item) => item.key === `place:${draft.travel?.to}`)?.label ??
                  draft.travel.to}
              </span>
              <button
                type="button"
                className={styles.replyClose}
                onClick={() => {
                  onDraft({ travel: undefined });
                  area.current?.focus();
                }}
                aria-label="取消出行路线"
                title="取消出行路线，保留文字"
              >
                ×
              </button>
            </div>
          )}

          {reply && (
            <div className={styles.replyBanner}>
              <span className={styles.replyTag}>REPLY</span>
              <span className={styles.replyText}>
                回复 <b>{reply.name}</b>：{reply.text}
              </span>
              {onCancelReply && (
                <button
                  type="button"
                  className={styles.replyClose}
                  onClick={onCancelReply}
                  aria-label="取消回复"
                  title="取消回复"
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
              )}
            </div>
          )}

          <div className={styles.editorWrap}>
            <span className={styles.promptBar} aria-hidden="true" />
            <textarea
              ref={setAreaRef}
              className={styles.textarea}
              rows={expanded ? 6 : 1}
              value={draft.text}
              placeholder={placeholder}
              aria-label="你的行动"
              aria-invalid={tooLong || undefined}
              onChange={(e) => {
                const next = e.target.value;
                onDraft({ text: next });
                syncMention(next, e.target.selectionStart);
              }}
              onClick={(e) => syncMention(e.currentTarget.value, e.currentTarget.selectionStart)}
              onKeyUp={(e) => {
                if (
                  e.key === "ArrowLeft" ||
                  e.key === "ArrowRight" ||
                  e.key === "Home" ||
                  e.key === "End"
                ) {
                  syncMention(e.currentTarget.value, e.currentTarget.selectionStart);
                }
              }}
              onBlur={() => {
                // 让选项点击优先通过 onMouseDown 触发，随后再收起浮层
                setMention(null);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (mentionOpen) {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setMention(null);
                    return;
                  }
                  if (mentionMatches.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionIndex((i) => (i + 1) % mentionMatches.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionIndex(
                        (i) => (i - 1 + mentionMatches.length) % mentionMatches.length,
                      );
                      return;
                    }
                    if (
                      (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) ||
                      e.key === "Tab"
                    ) {
                      e.preventDefault();
                      const chosen = mentionMatches[clampedMentionIndex];
                      if (chosen) applyMention(chosen);
                      return;
                    }
                  }
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  if (confirmTurnAction !== null) {
                    setConfirmTurnAction(null);
                  } else if (activeDeckOpen) {
                    setDeckOpen(false);
                    setSelectedTargetKey(null);
                  } else if (expanded) {
                    setExpanded(false);
                  } else {
                    e.currentTarget.blur();
                  }
                  return;
                }
                if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "e") {
                  e.preventDefault();
                  setExpanded((v) => !v);
                  return;
                }
                if (
                  e.key === "ArrowUp" &&
                  !e.shiftKey &&
                  !e.ctrlKey &&
                  !e.metaKey &&
                  !e.altKey &&
                  draft.text === "" &&
                  lastSentText
                ) {
                  e.preventDefault();
                  onDraft({ text: lastSentText, travel: undefined, mode: undefined });
                  const target = e.currentTarget;
                  requestAnimationFrame(() => {
                    const end = target.value.length;
                    target.setSelectionRange(end, end);
                  });
                  return;
                }
                if (e.key === "Enter") {
                  if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    send();
                    return;
                  }
                  if (sendMode === "enter" && !e.shiftKey && !e.altKey) {
                    e.preventDefault();
                    send();
                  }
                }
              }}
            />
          </div>

          <div className={styles.composerFooter}>
            <div className={styles.footerLeft}>
              {boostAvailable && sandevistan ? (
                <Button
                  small
                  pressed={boostOn}
                  onClick={() => {
                    const next = !boostOn;
                    if (next) playSfx("sandevistan");
                    onDraft({ sandevistan: next });
                    area.current?.focus();
                  }}
                >
                  <span
                    className={styles.boostBtnInner}
                    title={`${sandevistan.name}（${sandevistan.kind === "berserk" ? "狂暴" : "神经加速"}）${activeDrive?.recentUses ? ` · 近1小时已启 ${activeDrive.recentUses} 次` : ""}`}
                  >
                    <Asset id="cyber.os" height={12} tint="currentColor" />
                    <span>{sandevistan.name}</span>
                    {sandevistan.warning ? (
                      <span>再开反噬</span>
                    ) : (
                      boostOn && <span className={styles.boostLiveTag}>待启动</span>
                    )}
                  </span>
                </Button>
              ) : activeDrive ? (
                <>
                  <Button small disabled reason={activeDrive.reason ?? activeDrive.status}>
                    <span
                      className={styles.boostBtnInner}
                      title={activeDrive.reason ?? activeDrive.status}
                    >
                      <Asset id="cyber.os" height={12} tint="currentColor" />
                      <span>
                        {activeDrive.name} ·{" "}
                        {activeDrive.status === "暂不可用"
                          ? `冷却 ${activeDrive.cooldownMinutes}分`
                          : activeDrive.status}
                      </span>
                    </span>
                  </Button>
                  {activeDrive.status === "暂不可用" &&
                    (coolantCharges ?? 0) > 0 &&
                    onUseCoolant && (
                      <Button small disabled={busy} onClick={() => onUseCoolant()}>
                        <span title="消耗 1 剂冷却液立即解除主驱冷却（不清除神经反噬记录）">
                          {`注液冷却 (${coolantCharges})`}
                        </span>
                      </Button>
                    )}
                </>
              ) : null}

              {deckAvailable && hacking && (
                <Button small pressed={activeDeckOpen} onClick={toggleDeckOpen}>
                  <span
                    className={styles.boostBtnInner}
                    title={[
                      `${hacking.deckName} · 热负荷 ${hacking.thermal.label}（${hacking.thermal.heat}/${hacking.thermal.maxHeat}）`,
                      hacking.airGapped ? "已开启物理断网（无法无线破解）" : null,
                      !hacking.deckOnline && !hacking.airGapped
                        ? (hacking.deckUnavailableReason ?? "接入仓当前离线")
                        : null,
                      hacking.traceAlert
                        ? `反追踪警报：${hacking.traceAlert.target}（${hacking.traceAlert.at}）`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <Asset id="cyber.os" height={12} tint="currentColor" />
                    <span>{hacking.deckName}</span>
                    {hacking.airGapped ? (
                      <span className={styles.deckBtnMeter} data-level="hot">
                        已断网
                      </span>
                    ) : !hacking.deckOnline ? (
                      <span className={styles.deckBtnAlert}>离线</span>
                    ) : (
                      hacking.thermal.heat > 0 && (
                        <span className={styles.deckBtnMeter} data-level={hacking.thermal.level}>
                          {hacking.thermal.level === "critical"
                            ? `过载 ${hacking.thermal.heat}/${hacking.thermal.maxHeat}`
                            : `${hacking.thermal.heat}/${hacking.thermal.maxHeat}`}
                        </span>
                      )
                    )}
                    {hacking.traceAlert && <span className={styles.deckBtnAlert}>反追踪</span>}
                  </span>
                </Button>
              )}

              {tooLong ? (
                <span className={styles.footerAlert} role="alert">
                  超出上限，精简 {len - MAX} 字后发送
                </span>
              ) : busy ? (
                <span className={styles.footerStatus}>
                  <i className={styles.statusDot} aria-hidden="true" />
                  <span>推演中 · 可预写下一步</span>
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    className={`${styles.metaLink} ${styles.desktopOnly}`}
                    title={
                      sendMode === "enter"
                        ? "Enter 发送 · Shift+Enter 换行（点击切换为 Ctrl+Enter 发送）"
                        : "Ctrl+Enter 发送 · Enter 换行（点击切换为 Enter 发送）"
                    }
                    onClick={toggleSendMode}
                  >
                    {sendMode === "enter" ? "Enter 发送" : "Ctrl+Enter 发送"}
                  </button>
                  {(mentionItems?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      className={styles.metaLink}
                      data-active={mentionOpen || undefined}
                      title="输入 @ 或点击此处，快速引用在场人物、义体、物品、委托或地点"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        triggerMentionButton();
                      }}
                    >
                      @ 引用
                    </button>
                  )}
                  {(onUndoLast || onResendLast || onOpenRepair) && (
                    <span className={styles.turnQuickActions}>
                      {onUndoLast &&
                        (confirmTurnAction === "undo" ? (
                          <span className={styles.regenConfirm}>
                            <button
                              type="button"
                              className={`${styles.regenerate} ${styles.regenDanger}`}
                              disabled={actionPending}
                              onClick={() => {
                                setConfirmTurnAction(null);
                                onUndoLast();
                              }}
                            >
                              {turnAction === "undo" ? "退回中…" : "确认退回上回合"}
                            </button>
                            <button
                              type="button"
                              className={styles.regenerate}
                              disabled={actionPending}
                              onClick={() => setConfirmTurnAction(null)}
                            >
                              取消
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className={`${styles.metaLink} ${styles.turnActionLink}`}
                            disabled={actionPending}
                            title={
                              pendingUiActionsCount > 0
                                ? `退回上一回合及之后的 ${pendingUiActionsCount} 项界面操作，并将原输入填回输入框`
                                : "退回上一回合，恢复到上回合前的状态并将原输入填回输入框"
                            }
                            onClick={() => setConfirmTurnAction("undo")}
                          >
                            <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
                              <path
                                d="M5.2 3.2 2 6.2l3.2 3M2.4 6.2H8.8a3 3 0 1 1 0 6H6.2"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.4"
                                strokeLinecap="square"
                                strokeLinejoin="miter"
                              />
                            </svg>
                            <span>{turnAction === "undo" ? "退回中…" : "退回上回合"}</span>
                          </button>
                        ))}
                      {onResendLast &&
                        (confirmTurnAction === "resend" ? (
                          <span className={styles.regenConfirm}>
                            <button
                              type="button"
                              className={`${styles.regenerate} ${styles.regenDanger}`}
                              disabled={actionPending}
                              onClick={() => {
                                setConfirmTurnAction(null);
                                onResendLast();
                              }}
                            >
                              {turnAction === "resend" ? "重发中…" : "确认重发 · 成功后替换"}
                            </button>
                            <button
                              type="button"
                              className={styles.regenerate}
                              disabled={actionPending}
                              onClick={() => setConfirmTurnAction(null)}
                            >
                              取消
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className={`${styles.metaLink} ${styles.turnActionLink}`}
                            disabled={actionPending}
                            title={
                              pendingUiActionsCount > 0
                                ? `上一回合后有 ${pendingUiActionsCount} 项界面操作。重发成功保存后才替换原回合`
                                : "用原输入重新生成，成功保存后才替换上一回合"
                            }
                            onClick={() => setConfirmTurnAction("resend")}
                          >
                            <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
                              <path
                                d="M11.6 6.8A4.6 4.6 0 1 1 10.3 3.6M11.4 1.8v2.6H8.8"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.4"
                                strokeLinecap="square"
                                strokeLinejoin="miter"
                              />
                            </svg>
                            <span>{turnAction === "resend" ? "重发中…" : "重新发送"}</span>
                          </button>
                        ))}
                      {onOpenRepair && (
                        <button
                          type="button"
                          className={`${styles.metaLink} ${styles.turnActionLink}`}
                          disabled={actionPending}
                          title="手动调整欧元、伤势、时间、位置、战斗或直接编辑世界变量 JSON（不消耗模型调用）"
                          onClick={onOpenRepair}
                        >
                          <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
                            <path
                              d="M9.6 2.2a2.8 2.8 0 0 0-3.4 3.6L2.4 9.6l2 2 3.8-3.8a2.8 2.8 0 0 0 3.6-3.4l-1.5 1.5-1.7-1.7 1-2Z"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.25"
                              strokeLinecap="square"
                              strokeLinejoin="miter"
                            />
                          </svg>
                          <span>变量修复</span>
                        </button>
                      )}
                    </span>
                  )}
                  <span className={styles.shortcutNote} aria-hidden="true">
                    · / 聚焦 · Esc 退出
                  </span>
                </>
              )}
            </div>

            <div className={styles.footerRight}>
              {len > 0 && (
                <span
                  className={styles.charMeter}
                  data-warn={nearLimit || undefined}
                  data-over={tooLong || undefined}
                >
                  {nearLimit || tooLong ? `${len}/${MAX}` : `${len} 字`}
                </span>
              )}

              {hasRawText && (
                <button type="button" className={styles.metaLink} onClick={clearDraft}>
                  清空
                </button>
              )}

              <button
                type="button"
                className={styles.metaLink}
                data-active={expanded || undefined}
                aria-pressed={expanded}
                title={expanded ? "收起编辑区（Alt+E）" : "展开长文编辑区（Alt+E）"}
                onClick={() => {
                  setExpanded((v) => !v);
                  area.current?.focus();
                }}
              >
                <span className={styles.expandInner}>
                  <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
                    {expanded ? (
                      <path
                        d="M2.5 4.5 6 8 9.5 4.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="square"
                      />
                    ) : (
                      <path
                        d="M2.5 7.5 6 4 9.5 7.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="square"
                      />
                    )}
                  </svg>
                  <span>{expanded ? "收起" : "展开"}</span>
                </span>
              </button>

              <span className={styles.footerAction}>
                {/* 停止可在点击内完成；分开节点，避免复用为 submit 后触发同一次点击的默认提交。 */}
                {busy || streaming ? (
                  <Button
                    key="stop"
                    small
                    onClick={onStop}
                    disabled={stopping}
                    reason={stopping ? "正在停止当前回合" : undefined}
                  >
                    {stopping ? "正在停止…" : "停止生成"}
                  </Button>
                ) : (
                  <Button
                    key="send"
                    type="submit"
                    primary
                    small
                    keyId="key.enter"
                    disabled={!canSend}
                    reason={sendDisabledReason}
                  >
                    发送
                  </Button>
                )}
              </span>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
