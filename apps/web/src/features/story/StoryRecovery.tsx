import { useNavigate } from "react-router";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { useStory } from "./store";
import styles from "./story.module.css";
import type { StorySession } from "./useStorySession";
import type { StoryTurns } from "./useStoryTurns";
import type { View } from "./view";

const resumeHint = {
  prepared: "准备已保存，继续会调用模型生成正文。",
  narrated: "正文已保存。继续时按需调用同步模型，不重写正文。",
  extracted: "同步结果已保存，继续将核对并保存，不重新生成正文。",
};

export function StoryRecovery({
  session,
  turns,
  view,
}: {
  session: StorySession;
  turns: StoryTurns;
  view: View;
}) {
  const navigate = useNavigate();
  const { story, saveId, busy } = session;
  const { failure } = story;
  const {
    activeCheckpoint,
    retryPending,
    retry,
    clearCheckpoint,
    discardAndRetry,
    canCommitManual,
    commitCheckpointManual,
    requestRewrite,
    checkpointAction,
    checkpointActionError,
    confirmCheckpointAction,
    closeCheckpointAction,
  } = turns;
  const draft = useStory((s) => (checkpointAction ? s.draft : undefined));
  const hint = activeCheckpoint ? resumeHint[activeCheckpoint.stage] : null;
  return (
    <>
      {failure &&
        (failure.kind === "stopped" ||
          failure.kind === "rejected" ||
          failure.kind === "lost" ||
          failure.kind === "refresh") && (
          <div className={styles.notice} data-kind={failure.kind} role="status">
            <span>
              {failure.message}
              {failure.kind !== "refresh" && activeCheckpoint ? hint : ""}
            </span>
            {failure.kind !== "refresh" && (failure.retryable || activeCheckpoint) && (
              <Button onClick={retry}>{activeCheckpoint ? "从断点重试" : "重新发送"}</Button>
            )}
            {failure.kind !== "refresh" && activeCheckpoint && (
              <Button onClick={discardAndRetry}>放弃断点并从头重试</Button>
            )}
            {failure.kind !== "refresh" && canCommitManual && (
              <Button onClick={() => void commitCheckpointManual(true)}>跳过同步并手动修复</Button>
            )}
            {failure.kind !== "refresh" && activeCheckpoint && (
              <Button onClick={() => void clearCheckpoint()}>丢弃断点</Button>
            )}
            {failure.kind === "refresh" && (
              <Button onClick={() => window.location.reload()}>重新载入</Button>
            )}
            <Button onClick={story.dismiss}>知道了</Button>
          </div>
        )}

      {!busy && view.checkpointError && (
        <div className={styles.notice} data-kind="error" role="alert">
          <span>{view.checkpointError}</span>
          <Button onClick={() => void clearCheckpoint()}>丢弃损坏断点</Button>
        </div>
      )}

      {!busy && !failure && activeCheckpoint && (
        <div className={styles.notice} data-kind="stopped" role="status">
          <span>
            {hint}
            ·「
            {activeCheckpoint.input.text.length > 36
              ? `${activeCheckpoint.input.text.slice(0, 36)}…`
              : activeCheckpoint.input.text}
            」
          </span>
          <Button primary onClick={retry}>
            {activeCheckpoint.stage === "narrated" ? "继续同步" : "从断点继续"}
          </Button>
          <Button onClick={discardAndRetry}>放弃断点并从头重试</Button>
          {canCommitManual && (
            <Button onClick={() => void commitCheckpointManual(true)}>跳过同步，直接保存</Button>
          )}
          <Button onClick={() => void clearCheckpoint()}>丢弃断点</Button>
        </div>
      )}
      {failure?.kind === "unavailable" && (
        <Dialog
          title="模型没有配好"
          tone="warning"
          onClose={story.dismiss}
          actions={
            <>
              <Button
                primary
                onClick={() => {
                  story.dismiss();
                  navigate("/settings", {
                    state: { from: `/play/${encodeURIComponent(saveId)}` },
                  });
                }}
              >
                去设置
              </Button>
              <Button onClick={story.dismiss}>关闭</Button>
            </>
          }
        >
          <p>{failure.message}</p>
          <p>你的输入还留在输入框里，配好以后可以直接重发。</p>
        </Dialog>
      )}
      {failure?.kind === "blocked" && (
        <Dialog
          title="这一轮被安全过滤拦下了"
          tone="danger"
          onClose={story.dismiss}
          actions={
            <>
              {retryPending && (
                <Button primary onClick={retry}>
                  {activeCheckpoint ? "从断点重试" : "原样重试"}
                </Button>
              )}
              <Button onClick={requestRewrite}>改写后发送</Button>
              {activeCheckpoint && <Button onClick={discardAndRetry}>放弃断点并从头重试</Button>}
            </>
          }
        >
          <p>{failure.message}</p>
          {activeCheckpoint && <p>{hint}</p>}
          <p>
            这一轮没有写进存档。原样重试可能再次触发拦截，建议换个说法，或到设置里检查当前方案的安全选项。
          </p>
        </Dialog>
      )}
      {failure?.kind === "error" && (
        <Dialog
          title={failure.code ? "断点保存失败" : "生成出错"}
          tone="danger"
          onClose={story.dismiss}
          actions={
            <>
              {retryPending && (failure.retryable || activeCheckpoint) && (
                <Button primary onClick={retry}>
                  {activeCheckpoint ? "从断点重试" : "重试"}
                </Button>
              )}
              {activeCheckpoint && <Button onClick={discardAndRetry}>放弃断点并从头重试</Button>}
              {canCommitManual && (
                <Button onClick={() => void commitCheckpointManual(true)}>
                  跳过同步并手动修复
                </Button>
              )}
              <Button onClick={story.dismiss}>关闭</Button>
            </>
          }
        >
          <p>{failure.message}</p>
          {activeCheckpoint && <p>{hint}</p>}
          {!failure.retryable && !failure.code && (
            <p>
              请按上方错误说明检查模型连接与输出设置。
              {activeCheckpoint ? "调整后可从断点重试，继续完成剩余步骤。" : "调整后再重试。"}
            </p>
          )}
        </Dialog>
      )}
      {checkpointAction && (
        <Dialog
          title={
            checkpointAction.kind === "rewrite" ? "放弃当前断点并改写？" : "放弃断点并重新开始？"
          }
          tone="warning"
          onClose={closeCheckpointAction}
          actions={
            <>
              <Button
                primary
                onClick={() => void confirmCheckpointAction()}
                disabled={busy}
                reason={busy ? "当前回合仍在处理" : undefined}
              >
                {checkpointAction.kind === "rewrite" ? "确认放弃并恢复原稿" : "确认放弃并重试"}
              </Button>
              <Button onClick={closeCheckpointAction}>保留断点</Button>
            </>
          }
        >
          {checkpointAction.kind === "rewrite" ? (
            <>
              <p>
                {checkpointAction.checkpoint
                  ? `将放弃存档版本 ${checkpointAction.checkpoint.baseVersion} 的 ${checkpointAction.checkpoint.stage} 断点。`
                  : "将恢复上次失败行动作为草稿，不删除存档内容。"}
                {checkpointAction.pending.regenerateFrom !== undefined
                  ? "这次重发的候选尚未成功，不会删除原有回合；改写后将作为新行动发送。"
                  : "不会自动发送，请先改写输入再手动发送。"}
              </p>
              {JSON.stringify(draft) !== JSON.stringify(checkpointAction.pending.input) && (
                <p>确认后会用断点中的完整行动替换当前输入框草稿（包括回复、路线和加速选项）。</p>
              )}
            </>
          ) : (
            <>
              <p>
                将清除当前断点并从准备阶段重新尝试原行动。
                {checkpointAction.pending.regenerateFrom !== undefined
                  ? "原回合会保留，只有新候选成功后才替换。"
                  : "此前生成过程不会复用。"}
              </p>
              {draft &&
                draft.text.trim() !== "" &&
                draft.text.trim() !== checkpointAction.pending.input.text.trim() && (
                  <p>已有其他草稿会保留在输入框，不覆盖；这次重试按原行动提交。</p>
                )}
            </>
          )}
          {checkpointActionError && <p role="alert">{checkpointActionError}</p>}
        </Dialog>
      )}
    </>
  );
}
