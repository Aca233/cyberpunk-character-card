import type { PlayerAction, TurnInput } from "@cp/core";
import { lazy } from "react";
import {
  BioMonitor,
  type BioTabId as BioTab,
  CornerSide,
  HoloCall,
  PinTabs,
  Present,
  Track,
  Unread,
  Weapon,
  Zone,
} from "./Corners";
import { DivePanel } from "./DivePanel";
import neuralStyles from "./neural.module.css";
import { StoryDetail } from "./StoryDetail";
import { StorySheet } from "./StorySheet";
import styles from "./story-hud.module.css";
import { Toasts } from "./Toasts";
import type { StoryPanels, UnreadTab } from "./useStoryPanels";
import type { useStoryPhone } from "./useStoryPhone";
import type { StorySession } from "./useStorySession";
import type { TrackTelemetry, View } from "./view";

const StoryInventory = lazy(() => import("./StoryInventory"));
const CharacterPage = lazy(() =>
  import("./NeuralPages").then((m) => ({ default: m.CharacterPage })),
);
const CyberwarePage = lazy(() =>
  import("./NeuralPages").then((m) => ({ default: m.CyberwarePage })),
);
const CyberdeckPage = lazy(() =>
  import("./CyberdeckPage").then((m) => ({ default: m.CyberdeckPage })),
);
const ChronicleBody = lazy(() =>
  import("./ChroniclePanel").then((m) => ({ default: m.ChronicleBody })),
);
const PeopleBody = lazy(() => import("./PeoplePanel").then((m) => ({ default: m.PeopleBody })));
const ShardsPanel = lazy(() => import("./NeuralPages").then((m) => ({ default: m.ShardsPanel })));
const MessagesPage = lazy(() => import("./NeuralPages").then((m) => ({ default: m.MessagesPage })));
const FactionsBody = lazy(() =>
  import("./FactionsPanel").then((m) => ({ default: m.FactionsBody })),
);
const TrackerPanel = lazy(() =>
  import("./TrackerPanel").then((m) => ({ default: m.TrackerPanel })),
);

export function unreadCounts(view: View) {
  const { feedUnread, unread } = view.phone;
  const messages = unread + feedUnread.messages.filter((id) => id.startsWith("phone:call:")).length;
  const news = feedUnread.news.length + feedUnread.street.length;
  const shards = view.shards.unread;
  return { messages, news, shards, total: messages + news + shards };
}
export function StoryHud({
  view,
  panels,
  session,
  phone,
  track,
  counts,
}: {
  view: View;
  panels: StoryPanels;
  session: StorySession;
  phone: ReturnType<typeof useStoryPhone>;
  track: TrackTelemetry;
  counts: ReturnType<typeof unreadCounts>;
}) {
  const { story, busy, act, toasts, dropToast } = session;
  const {
    bioTab,
    setBioTab,
    openBioTab,
    peek,
    expand,
    closePinned,
    openNeuralInventory,
    openMap,
    focusPlace,
    openPhoneChatWith,
    unreadTab,
    setUnreadTab,
    focusPhoneContact,
    consumeFocusPhoneContact,
    scan,
    scanAllPresent,
    toggleScan,
    intactEye,
    focusMode,
    setDocFocus,
    setAtDoc,
    setAtShop,
    setAtAutofixer,
    setBuyingHome,
    locked,
    personActions,
    draftAction,
    acceptJob,
    payRent,
    openClinic,
    openMessages,
    narrow,
  } = panels;
  const { sendPhoneChat, readThread, readCall, readNews, chatSending, pendingChat } = phone;
  // 钉住块时块里放的完整内容：页签放进 BioMonitor 展开顶栏，不再上下叠两道标题
  const effectiveBioTab: BioTab = bioTab === "deck" && !view.hacking ? "character" : bioTab;
  const deckTabBadge =
    view.hacking && (view.hacking.thermal.level === "critical" || Boolean(view.hacking.traceAlert))
      ? 1
      : 0;
  const characterTabs = (
    <PinTabs<BioTab>
      tabs={[
        ["character", "人物", 0],
        ...(view.hacking ? ([["deck", "接入仓", deckTabBadge]] as const) : []),
        ["cyberware", "义体", view.cyberware.filter((c) => c.broken).length],
        ["chronicle", "履历", 0],
      ]}
      value={effectiveBioTab}
      onChange={setBioTab}
    />
  );
  const deckLoadHandler = locked
    ? undefined
    : (action: Extract<PlayerAction, { type: "deckLoad" }>) => act(action, "deckLoad", true);
  const scanEnvironment =
    draftAction && intactEye
      ? () => {
          draftAction(
            `启动${intactEye.name}扫描周围环境，排查监控探头、警报炮塔、陷阱地雷、掩体弱点与墙后/暗处潜在伏兵。`,
          );
        }
      : undefined;
  const characterFull = (
    <div className={neuralStyles.pinBody}>
      {/* 按页签重新挂载，切页签时新内容淡入 */}
      <div key={effectiveBioTab} className={neuralStyles.pinPane}>
        {effectiveBioTab === "deck" ? (
          <CyberdeckPage view={view} busy={busy} onDeckLoad={deckLoadHandler} />
        ) : effectiveBioTab === "cyberware" ? (
          <CyberwarePage
            view={view}
            busy={busy}
            onRipperdoc={(focus) => {
              setDocFocus(focus);
              setAtDoc(true);
            }}
            onOpenDeck={view.hacking ? () => setBioTab("deck") : undefined}
            onActionDraft={draftAction}
            onRigConfig={locked ? undefined : (action) => act(action, "cyberwareRig", true)}
            onRigInstall={locked ? undefined : (action) => act(action, "cyberwareRig", true)}
            onRigRemove={locked ? undefined : (action) => act(action, "cyberwareRig", true)}
            onUseSuppressant={
              locked ? undefined : () => act({ type: "useSuppressant" }, "suppressant", true)
            }
          />
        ) : effectiveBioTab === "chronicle" ? (
          <ChronicleBody view={view} />
        ) : (
          <CharacterPage
            view={view}
            busy={busy}
            onOpenNeuralChip={openNeuralInventory}
            onActionDraft={draftAction}
            onTrauma={locked ? undefined : (action) => act(action, "trauma", true)}
            onHabit={
              busy
                ? undefined
                : (action, text) => void act({ type: "habit", action, text }, "habit")
            }
          />
        )}
      </div>
    </div>
  );
  // 未读块往上长，页签放在底下挨着常态那一行，切频道或看芯片时手不用伸到块顶上（用户定的）
  const unreadTabs = (
    <PinTabs<UnreadTab>
      tabs={[
        ["messages", "消息", counts.messages],
        ["people", "人物", 0],
        ["news", "新闻", counts.news],
        ["factions", "势力", 0],
        ["shards", "资料", counts.shards],
      ]}
      value={unreadTab}
      onChange={(t) => {
        setUnreadTab(t);
        if (t === "news") void readNews();
      }}
    />
  );
  const unreadFull = (
    <div key={unreadTab} className={`${neuralStyles.pinBody} ${neuralStyles.pinPane}`}>
      {unreadTab === "people" ? (
        <PeopleBody
          view={view}
          onOpenChat={openPhoneChatWith}
          onLocatePlace={focusPlace}
          {...personActions}
        />
      ) : unreadTab === "shards" ? (
        <ShardsPanel
          view={view}
          onReadShard={(id) => void act({ type: "readShards", ids: [id] }, "shards")}
        />
      ) : unreadTab === "factions" ? (
        <FactionsBody view={view} onDraftAction={draftAction} />
      ) : (
        <MessagesPage
          key={unreadTab}
          view={view}
          visible={expand === "unread"}
          initialTab={unreadTab === "news" ? "news" : "dm"}
          onSendChat={sendPhoneChat}
          onReadThread={readThread}
          onReadCall={readCall}
          onAnswerCall={
            locked
              ? undefined
              : (id, answer) => void act({ type: "answerCall", id, answer }, "call")
          }
          onAcceptJob={acceptJob}
          chatSending={chatSending}
          pendingChat={pendingChat}
          busy={busy}
          onReply={
            locked
              ? undefined
              : (id) => {
                  story.setDraft({ replyTo: id });
                  closePinned();
                }
          }
          onMessageNpc={
            locked
              ? undefined
              : (_id, name) => {
                  draftAction?.(`给 ${name} 发私信：`);
                  story.setDraft({ replyTo: undefined } as Partial<TurnInput>);
                }
          }
          onLocatePlace={focusPlace}
          onOpenRipperdoc={openClinic}
          onOpenPeople={() => setUnreadTab("people")}
          focusContact={focusPhoneContact}
          onConsumeFocus={consumeFocusPhoneContact}
        />
      )}
    </div>
  );
  const trackFull = (
    <div className={neuralStyles.pinBody}>
      <div className={neuralStyles.pinPane}>
        <TrackerPanel
          view={view}
          onLocatePlace={focusPlace}
          onAcceptJob={acceptJob}
          onPayRent={payRent}
          onOpenRipperdoc={openClinic}
          onOpenChat={openPhoneChatWith}
          onOpenMap={openMap}
          onDraftAction={draftAction}
        />
      </div>
    </div>
  );

  const details = (
    <StoryDetail key={expand} onClose={closePinned}>
      {expand === "bio" ? (
        characterFull
      ) : expand === "weapon" ? (
        <StoryInventory view={view} session={session} panels={panels} />
      ) : expand === "unread" ? (
        unreadFull
      ) : expand === "track" ? (
        trackFull
      ) : null}
    </StoryDetail>
  );
  const call = (
    <HoloCall
      view={view}
      disabled={locked}
      onAnswer={(id, answer) => void act({ type: "answerCall", id, answer }, "call")}
      onOpenPhone={openMessages}
    />
  );
  const present = (
    <Present
      view={view}
      scan={scan}
      peek={peek}
      {...personActions}
      onScanAll={locked ? undefined : () => void scanAllPresent()}
      onScanEnv={scanEnvironment}
      onToggleScan={toggleScan}
    />
  );
  const zone = (
    <Zone
      view={view}
      onMap={openMap}
      onShop={setAtShop}
      onRipperdoc={openClinic}
      onAutofixer={() => setAtAutofixer(true)}
      onBuyHome={locked ? undefined : setBuyingHome}
      onPayRent={payRent}
    />
  );
  const dive = view.hacking?.dive && (
    <DivePanel dive={view.hacking.dive} health={view.health} combat={view.combat} />
  );
  const notices = <Toasts toasts={toasts} onDone={dropToast} />;
  if (narrow)
    return (
      <>
        {toasts.length > 0 && <div className={styles.toasts}>{notices}</div>}
        {expand && (
          <StorySheet panels={panels}>
            {expand === "bio" ? characterTabs : expand === "unread" ? unreadTabs : null}
            {expand === "scene" || expand.startsWith("person:") ? (
              <div className={styles.scene}>
                {!expand.startsWith("person:") && (
                  <>
                    {call}
                    {zone}
                  </>
                )}
                {present}
                {!expand.startsWith("person:") && dive}
              </div>
            ) : (
              details
            )}
          </StorySheet>
        )}
      </>
    );
  return (
    <>
      <CornerSide side="left" quiet={focusMode}>
        <BioMonitor
          view={view}
          peek={peek}
          tabs={characterTabs}
          full={details}
          wide={effectiveBioTab === "cyberware"}
          diag={effectiveBioTab !== "cyberware"}
          onOpenTab={openBioTab}
        />
        {call}
        {present}
        <Unread view={view} peek={peek} full={details} tabs={unreadTabs} counts={counts} />
      </CornerSide>
      <CornerSide side="right" quiet={focusMode}>
        {zone}
        {dive}
        <Track view={view} peek={peek} full={details} track={track}>
          {notices}
        </Track>
        <Weapon view={view} peek={peek} full={details} />
      </CornerSide>
    </>
  );
}
