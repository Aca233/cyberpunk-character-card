import { useMutation } from "@tanstack/react-query";
import { api } from "../../api/client";
import { Button } from "../../ui/Button";
import styles from "./story-hud.module.css";
import type { StorySession } from "./useStorySession";
import { BACKGROUND_TRACKS, type BackgroundTrack, type BackgroundTrackState } from "./view";

const labels = { macro: "城市动态", social: "人物动态", summary: "场景摘要" } satisfies Record<
  BackgroundTrack,
  string
>;

/** 各轨单独等待，收到通知只刷新快照，禁止自动重试被拦截的请求。 */
function PausedTrack({
  track,
  state,
  session,
}: {
  track: BackgroundTrack;
  state: BackgroundTrackState;
  session: StorySession;
}) {
  const { saveId, saveContextRef, saveContext, refreshTurn, busy, view } = session;
  const retry = useMutation({
    retry: false,
    mutationFn: async () => {
      await api.retryBackground(saveId, track);
      if (saveContextRef.current === saveContext) await refreshTurn();
    },
  });
  const locked = busy || !!view?.activeTurnId || !!view?.checkpointError || !!view?.checkpoint;
  const label = labels[track];
  return (
    <div className={styles.paused}>
      <details>
        <summary>
          {label}
          {state.status === "blocked" ? "被拦截" : "未完成"}
          {state.pending > 1 ? ` · ${state.pending} 项` : ""}
        </summary>
        <p>{state.error ?? "未收到有效结果。"} 正文已保存，重试只重新调用此项后台任务。</p>
      </details>
      <Button
        small
        disabled={locked || retry.isPending}
        reason={locked ? "请先处理当前回合或断点" : undefined}
        onClick={() => retry.mutate()}
      >
        {retry.isPending ? "重试中…" : `重试${label}`}
      </Button>
      {retry.isError && <p role="alert">{retry.error.message}</p>}
    </div>
  );
}
export function StoryBackground({ session }: { session: StorySession }) {
  const bg = session.view?.background;
  if (!bg || bg.status === "idle") return null;
  const paused = BACKGROUND_TRACKS.filter((key) =>
    ["error", "blocked"].includes(bg.tracks[key].status),
  );
  return (
    <div className={styles.background} role="status">
      {paused.length
        ? paused.map((key) => (
            <PausedTrack key={key} track={key} state={bg.tracks[key]} session={session} />
          ))
        : !session.busy && <span>后台更新中 · 可继续行动</span>}
    </div>
  );
}
