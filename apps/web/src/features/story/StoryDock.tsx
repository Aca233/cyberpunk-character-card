import type { TurnInput } from "@cp/core";
import { useMemo } from "react";
import { Button } from "../../ui/Button";
import { KeyBar, KeyHint } from "../../ui/KeyHint";
import { useKeyboardInset } from "../../ui/useKeyboardInset";
import type { HackTarget } from "./DeckQuickbar";
import { InputBar } from "./InputBar";
import { buildMentionItems } from "./mentionItems";
import { ChoiceList } from "./StoryLog";
import { useStory } from "./store";
import styles from "./story.module.css";
import hud from "./story-hud.module.css";
import type { StoryInput } from "./useStoryInput";
import type { StoryPanels } from "./useStoryPanels";
import type { StorySession } from "./useStorySession";
import type { StoryTurns } from "./useStoryTurns";
import type { View } from "./view";

export function StoryDock({
  view,
  session,
  panels,
  turns,
  input,
  activeTrackCount,
  unreadBadgeCount,
}: {
  view: View;
  session: StorySession;
  panels: StoryPanels;
  turns: StoryTurns;
  input: StoryInput;
  activeTrackCount: number;
  unreadBadgeCount: number;
}) {
  const { story, busy } = session;
  const draft = useStory((s) => s.draft);
  const { turnAction, undoTurn, regenerate, restart, pendingTurn } = turns;
  const { choose, send, inputRef } = input;
  const {
    intactEye,
    openBioTab,
    openDeckTab,
    personActions,
    scanAllPresent,
    narrow,
    expand,
    pinBlock,
    showGear,
    openMap,
    atMap,
    scan,
    toggleScan,
    focusMode,
    setFocusMode,
    atEsc,
    setAtEsc,
    locked,
  } = panels;
  // 软键盘弹出时把底部输入栏顶到键盘上方（移动端）
  const keyboardInset = useKeyboardInset();
  const mentionItems = useMemo(() => buildMentionItems(view), [view]);

  const hackTargets: readonly HackTarget[] = useMemo(() => {
    if (!view?.hacking) return [];
    const breached = view.hacking.breachedTargets;
    const allEffects = view.hacking.activeEffects;
    const breachOf = (name: string, npcId?: string | null) =>
      breached.find((b) => (npcId && b.npc === npcId) || b.target === name);
    const effectsOf = (name: string, isBreached: boolean): readonly string[] => [
      ...new Set(
        allEffects
          .filter((e) => {
            if (e.target !== name) return false;
            if (isBreached && e.categoryLabel === null && /破冰|breach/i.test(e.label)) {
              return false;
            }
            return true;
          })
          .map((e) => e.label),
      ),
    ];
    const foes = (view.combat.active?.foes ?? []).filter(
      (f) => f.state !== "dead" && f.state !== "fled",
    );
    const foeOf = (n: (typeof view.npcs)[number]) =>
      foes.find((f) => f.npc === n.id || f.id === n.id || f.name === n.name);
    const herePeople = view.npcs.filter((n) => n.here && n.alive);
    const extraFoes = foes.filter(
      (f) => !herePeople.some((n) => f.npc === n.id || f.id === n.id || f.name === n.name),
    );
    const toNpcTarget = (
      n: (typeof view.npcs)[number],
      tone: "hostile" | "companion" | "present",
    ): HackTarget => {
      const hit = breachOf(n.name, n.id);
      const scanInfo = n.body?.scan;
      const isBreached = Boolean(hit);
      const activeEffects = effectsOf(n.name, isBreached);
      return {
        key: `npc:${n.id}`,
        npcId: n.id,
        kind: "person",
        name: n.name,
        role: n.role || undefined,
        tone,
        breached: isBreached,
        breachedVia: hit?.via ?? null,
        activeEffects: activeEffects.length > 0 ? activeEffects : undefined,
        netStatus: scanInfo?.netStatus ?? null,
        netLabel: scanInfo?.netLabel ?? null,
        chromeSummary: scanInfo?.chrome.length
          ? scanInfo.chrome
              .slice(0, 3)
              .map((c) => c.name)
              .join("、")
          : null,
      };
    };
    const hostiles: HackTarget[] = [
      ...herePeople.filter((n) => Boolean(foeOf(n))).map((n) => toNpcTarget(n, "hostile")),
      ...extraFoes.map((f): HackTarget => {
        const hit = breachOf(f.name, f.npc);
        const isBreached = Boolean(hit);
        const activeEffects = effectsOf(f.name, isBreached);
        return {
          key: `foe:${f.id}`,
          kind: "person",
          name: f.name,
          role: [f.tierLabel, f.stateLabel].filter(Boolean).join(" · ") || undefined,
          tone: "hostile",
          breached: isBreached,
          breachedVia: hit?.via ?? null,
          activeEffects: activeEffects.length > 0 ? activeEffects : undefined,
        };
      }),
    ];
    const companions = herePeople
      .filter((n) => !foeOf(n) && n.following)
      .map((n) => toNpcTarget(n, "companion"));
    const regulars = herePeople
      .filter((n) => !foeOf(n) && !n.following)
      .map((n) => toNpcTarget(n, "present"));
    const envTarget: HackTarget = {
      key: "env:local",
      kind: "env",
      name: `${view.names.location}现场设备/监控`,
      role: "摄像头、炮塔、门禁与局域节点",
      tone: "env",
      breached: view.hacking.breaches.length > 0,
      breachedVia: view.hacking.breaches[0]?.name ?? null,
    };
    return [...hostiles, ...companions, ...regulars, envTarget];
  }, [view]);
  const lastSentText = useMemo(() => {
    const turns = view?.turns;
    if (!turns) return undefined;
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i];
      if (!turn || turn.draft) continue;
      const candidate = turn.input?.text?.trim();
      if (candidate) return candidate;
    }
    return undefined;
  }, [view?.turns]);
  return (
    <div
      className={styles.dock}
      data-keyboard={keyboardInset > 0 || undefined}
      style={keyboardInset > 0 ? { paddingBottom: `${keyboardInset + 6}px` } : undefined}
    >
      {view.offers.choices.length > 0 && !busy && !pendingTurn && !view.death && !view.ended && (
        <ChoiceList choices={view.offers.choices} locked={false} onChoose={choose} />
      )}
      {view.death && (
        <div className={styles.notice} data-kind="dead" role="alert">
          <span>
            {view.death.canRestart
              ? "你死了。可以从这个场景开头重来一次：这个场景发生的事全部作废，所有抉择从这一刻重新推演，履历里记一笔“重来过”。"
              : "你死了。这个场景已经重来过一次，这一次是真的死了；存档到此为止，只能回看。"}
          </span>
          {view.turns.length > 0 && !pendingTurn && (
            <Button onClick={() => void undoTurn()} disabled={busy || turnAction !== null}>
              {turnAction === "undo" ? "退回中…" : "退回上回合"}
            </Button>
          )}
          {view.death.canRestart && (
            <Button onClick={() => void restart()} disabled={busy || turnAction !== null}>
              从场景开头重来
            </Button>
          )}
        </div>
      )}
      {view.ended && !view.death && (
        <div className={styles.notice} data-kind="dead" role="status">
          <span>
            {view.ended.how === "retired" ? "你离开了这一行，活着走出了夜之城。" : "故事停在这里。"}
            {view.ended.epitaph && `「${view.ended.epitaph}」`}
            这份存档已封存，只能留作回看。
          </span>
          <Button onClick={() => openBioTab("chronicle")}>看履历</Button>
        </div>
      )}
      <InputBar
        busy={busy}
        streaming={story.phase === "streaming"}
        stopping={story.stopping}
        disabled={pendingTurn || view.death !== null || view.ended !== null}
        reason={
          view.death !== null
            ? "角色已经死亡"
            : view.ended !== null
              ? "这个角色的故事已经结束"
              : pendingTurn
                ? "请先继续或丢弃未完成的回合"
                : undefined
        }
        draft={draft}
        travelDestination={
          view.travel.destinations.find((destination) => destination.id === draft.travel?.to)?.name
        }
        onDraft={story.setDraft}
        reply={
          draft.replyTo === undefined
            ? undefined
            : view.phone.messages.find((m) => m.id === draft.replyTo)
        }
        onCancelReply={() => story.setDraft({ replyTo: undefined } as Partial<TurnInput>)}
        sandevistan={view.sandevistan}
        activeDrive={view.bodyRig.activeDrive}
        coolantCharges={view.bodyRig.telemetry.coolantCharges}
        onUseCoolant={
          locked
            ? undefined
            : () =>
                void session.act(
                  { type: "cyberwareRigConfig", action: "useCoolant" },
                  "cyberwareRig",
                  true,
                )
        }
        onSetNetworkMode={
          locked
            ? undefined
            : (mode) =>
                void session.act(
                  { type: "cyberwareRigConfig", action: "setNetworkMode", mode },
                  "cyberwareRig",
                  true,
                )
        }
        hacking={view.hacking}
        hackTargets={hackTargets}
        hasOptics={Boolean(intactEye)}
        onScanTarget={personActions.onScan}
        onScanAllTargets={locked ? undefined : () => void scanAllPresent()}
        onOpenDeckTab={view.hacking ? openDeckTab : undefined}
        mentionItems={mentionItems}
        lastSentText={lastSentText}
        turnAction={turnAction}
        pendingUiActionsCount={view.pendingUiActions?.length ?? 0}
        onUndoLast={
          view.turns.length > 0 && !pendingTurn && !view.ended ? () => void undoTurn() : undefined
        }
        onResendLast={
          view.turns.length > 0 && !pendingTurn && !view.death && !view.ended
            ? () => void regenerate()
            : undefined
        }
        inputRef={inputRef}
        onSend={send}
        onStop={() => void story.stop()}
      />
      <div className={hud.shortcuts}>
        <KeyBar>
          <KeyHint
            keyId="key.p"
            label="人物"
            active={expand === "bio"}
            onClick={() => pinBlock("bio")}
          />
          <KeyHint
            keyId="key.o"
            label="装备"
            active={expand === "weapon"}
            onClick={() => showGear("carried")}
          />
          <KeyHint
            keyId="key.j"
            label="追踪"
            active={expand === "track"}
            badge={activeTrackCount}
            onClick={() => pinBlock("track")}
          />
          <KeyHint keyId="key.m" label="地图" active={atMap} onClick={openMap} />
          <KeyHint
            keyId="key.t"
            label="消息"
            active={expand === "unread"}
            badge={unreadBadgeCount}
            onClick={() => pinBlock("unread")}
          />
          {!narrow && (
            <>
              <KeyHint
                keyId="key.tab"
                label="扫描"
                active={scan}
                title="按 Tab 或点击切换 Kiroshi 义眼扫描（开启时自动扫描在场目标）"
                onClick={toggleScan}
              />
              <KeyHint
                keyText="H"
                label={focusMode ? "还原 HUD" : "沉浸"}
                active={focusMode}
                title="柔和隐去两侧 HUD 卡片，专注阅读剧情"
                onClick={() => setFocusMode((v) => !v)}
              />
            </>
          )}
          <KeyHint keyId="key.esc" label="菜单" active={atEsc} onClick={() => setAtEsc(true)} />
        </KeyBar>
      </div>
    </div>
  );
}
