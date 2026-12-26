import { useLayoutEffect, useMemo, useRef } from "react";
import { useNavigate, useParams } from "react-router";
import { ApiError } from "../../api/client";
import { Button } from "../../ui/Button";
import { SaveImagesProvider } from "../images/SaveImagesContext";
import { EmptyState } from "../status/StatusParts";
import { CityBackdrop } from "./CityBackdrop";
import { Banner } from "./Corners";
import { SceneTransitionBanner } from "./SceneTransitionBanner";
import { StoryBackground } from "./StoryBackground";
import { StoryDock } from "./StoryDock";
import { StoryHud, unreadCounts } from "./StoryHud";
import { StoryLog } from "./StoryLog";
import { StoryOverlays } from "./StoryOverlays";
import { StoryRecovery } from "./StoryRecovery";
import styles from "./story.module.css";
import hud from "./story-hud.module.css";
import { useStoryAudio } from "./useStoryAudio";
import { useStoryInput } from "./useStoryInput";
import { useStoryMedia } from "./useStoryMedia";
import { useStoryPanels } from "./useStoryPanels";
import { useStoryPhone } from "./useStoryPhone";
import { useStorySession } from "./useStorySession";
import { useStoryTurns } from "./useStoryTurns";
import { trackTelemetry, type View } from "./view";

/** 人性干扰的强度：0 没有，1 轻度失真，2 边缘干扰，3 临界/发作/戒断高危；压制剂压住日常噪点 */
function glitchLevel(view: View): 0 | 1 | 2 | 3 {
  const { humanity, psychosis } = view;
  if (psychosis.blackoutOpen || psychosis.episodeHere) return 3;
  if (humanity.suppressed) return psychosis.suppressant.withdrawal ? 1 : 0;
  if (humanity.current === 0 || psychosis.suppressant.withdrawal) return 3;
  if (humanity.current < 20) return 2;
  if (humanity.current < 40) return 1;
  return 0;
}

/** 剧情主界面：左右夜之城角块 HUD、中列连续叙事流、底部选项与神经输入终端 */
export function StoryScreen() {
  const { saveId = "" } = useParams();
  // 切档即释放上一份会话的订阅、队列、面板和引用，避免逐个重置时短暂串档。
  return <StoryRoute key={saveId} saveId={saveId} />;
}
function StoryRoute({ saveId }: { saveId: string }) {
  const navigate = useNavigate();
  const session = useStorySession(saveId);
  const { story, query, view, settled, rivalsDone, toasts } = session;
  const { saveImagesController, cancelTurnImagesFrom, mediaDialogs } = useStoryMedia(session);
  const phone = useStoryPhone(session);
  const panels = useStoryPanels(session);
  const {
    onMark,
    atMap,
    atEsc,
    atDoc,
    atShop,
    atAutofixer,
    person,
    atEndStory,
    atRepair,
    focusMode,
    scan,
    narrow,
    expand,
  } = panels;
  const input = useStoryInput(session, panels);
  const turns = useStoryTurns(
    session,
    cancelTurnImagesFrom,
    input.focusInputEnd,
    panels.setAtRepair,
  );
  const { pendingTurn, turnAction, undoTurn, regenerate } = turns;
  const track = useMemo(() => (view ? trackTelemetry(view) : null), [view]);
  const column = useRef<HTMLElement>(null);
  const mobilePanel = narrow && (expand !== null || atMap);
  const blockColumn = mobilePanel || atEsc || atRepair;
  useLayoutEffect(() => {
    const main = column.current;
    if (!blockColumn || !main) return;
    // 先记下触发按钮；直接渲染 inert 会让浏览器在记录前就移走焦点。
    const trigger = document.activeElement;
    main.inert = true;
    return () => {
      main.inert = false;
      if (
        trigger instanceof HTMLElement &&
        main.contains(trigger) &&
        document.activeElement === document.body
      )
        trigger.focus({ preventScroll: true });
    };
  }, [blockColumn]);
  useStoryAudio({
    saveId,
    view,
    atEsc,
    overlayOpen:
      atEsc ||
      atMap ||
      atDoc ||
      atShop !== null ||
      atAutofixer ||
      person !== null ||
      atEndStory ||
      atRepair,
    scan,
    settledCount: settled.length,
    rivalsCount: rivalsDone.length,
    latestToasts: toasts,
  });
  if (query.isPending) {
    return (
      <div className={styles.center}>
        <span className={styles.loading}>正在读取存档…</span>
      </div>
    );
  }
  if (query.isError || !view || !track) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    return (
      <div className={styles.center}>
        <EmptyState
          text={
            missing
              ? "找不到这个存档，可能已经被删掉了"
              : `读取存档失败：${query.error instanceof Error ? query.error.message : "未知错误"}`
          }
          action={<Button onClick={() => navigate("/menu")}>回主菜单</Button>}
        />
      </div>
    );
  }
  const glitch = glitchLevel(view);
  const draftBoost = view.sandevistan != null && story.draftBoost;
  const screenBoost =
    draftBoost ||
    (story.phase !== "idle" &&
      (story.boost !== null ||
        (story.pending?.kind === "input" && story.pending.input.sandevistan === true)));
  const currentDistrict =
    view.names.district ?? view.travel.destinations.find((d) => d.here)?.district ?? null;
  const counts = unreadCounts(view);
  const currentLocationName = view.names.location ?? view.location ?? "夜之城";
  return (
    <SaveImagesProvider value={saveImagesController}>
      <div
        className={`${styles.screen} ${hud.play}`}
        data-mobile-panel={mobilePanel || undefined}
        data-stage={view.humanity.stage}
        data-glitch={glitch || undefined}
        data-boost={screenBoost || undefined}
        data-focus={focusMode || undefined}
      >
        <CityBackdrop
          location={view.location}
          locationName={view.names.location}
          district={currentDistrict}
          period={view.time.period}
        />
        <StoryHud
          session={session}
          panels={panels}
          phone={phone}
          view={view}
          track={track}
          counts={counts}
        />
        <main ref={column} className={styles.column}>
          {narrow && !focusMode && (
            <div className={hud.location}>
              <button type="button" onClick={() => panels.pinBlock("scene")}>
                <b>{currentLocationName}</b>
                <span>
                  {view.calls?.incoming ? "来电" : view.combat.active ? "交战" : "附近"} ›
                </span>
              </button>
              <time>{view.time.text}</time>
              <button type="button" aria-pressed={scan} onClick={panels.toggleScan}>
                扫描
              </button>
            </div>
          )}
          <SceneTransitionBanner saveId={saveId} view={view} />
          {/* 横幅：潜网、闪回、神经异常，同时只出一个 */}
          <Banner view={view} />
          <StoryBackground session={session} />
          <StoryLog
            view={view}
            saveId={saveId}
            turnAction={turnAction}
            onRegenerate={
              pendingTurn || view.death || view.ended ? undefined : () => void regenerate()
            }
            onUndo={pendingTurn || (view.ended && !view.death) ? undefined : undoTurn}
            onMark={onMark}
            openingGuide={{ onSendPrompt: input.onSendPrompt }}
          />
          <StoryRecovery session={session} turns={turns} view={view} />
          <StoryDock
            session={session}
            turns={turns}
            view={view}
            input={input}
            panels={panels}
            activeTrackCount={track.activeCount + track.offeredCount}
            unreadBadgeCount={counts.total}
          />
        </main>
        <StoryOverlays
          session={session}
          view={view}
          panels={panels}
          input={input}
          pendingTurn={pendingTurn}
        />
        {mediaDialogs}
      </div>
    </SaveImagesProvider>
  );
}
