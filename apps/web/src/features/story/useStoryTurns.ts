import { useCallback, useRef, useState } from "react";
import { api } from "../../api/client";
import { type Pending, pendingFromCheckpoint, useStory } from "./store";
import type { StorySession } from "./useStorySession";
import type { View } from "./view";

type CheckpointAction =
  | {
      readonly kind: "rewrite";
      readonly pending: Pending;
      readonly checkpoint?: NonNullable<View["checkpoint"]>;
    }
  | {
      readonly kind: "discard-retry";
      readonly pending: Pending;
      readonly checkpoint: NonNullable<View["checkpoint"]>;
    };

function activeCheckpointOf(view: View | undefined) {
  return view?.checkpoint?.baseVersion === view?.version ? view?.checkpoint : undefined;
}
export function useStoryTurns(
  {
    saveId,
    saveContext,
    saveContextRef,
    story,
    busy,
    client,
    view,
    version,
    resolveLatestVersion,
    suppressDiffRef,
    notifyInfo,
    warn,
    refresh,
    refreshTurn,
  }: StorySession,
  cancelTurnImagesFrom: (seq: number) => void,
  focusInputEnd: () => void,
  setAtRepair: (open: boolean) => void,
) {
  const { submit: submitStory, clearTransient, restoreDraft } = story;
  const [checkpointAction, setCheckpointAction] = useState<CheckpointAction | null>(null);
  const [checkpointActionError, setCheckpointActionError] = useState<string | null>(null);
  // 退回上回合 / 重新发送的进行中互斥状态，防止连点重复请求
  const [turnAction, setTurnAction] = useState<"undo" | "resend" | null>(null);
  const turnActionRef = useRef<"undo" | "resend" | null>(null);
  // 夜之城难度死亡后重来：作废这个场景的回合，回到场景开头
  const restart = useCallback(async () => {
    try {
      const baseVersion = await resolveLatestVersion();
      if (baseVersion === null) return;
      await api.restart(saveId, baseVersion);
      suppressDiffRef.current = true;
    } catch (error) {
      warn("restart", error);
    }
    await refresh();
  }, [saveId, resolveLatestVersion, refresh, warn, suppressDiffRef]);
  // 重新发送上一轮：生成候选，沿用原输入和目标；候选未成功前不替换原轮
  const regenerate = useCallback(async () => {
    if (busy || turnActionRef.current !== null) return;
    turnActionRef.current = "resend";
    setTurnAction("resend");
    try {
      const baseVersion = await resolveLatestVersion();
      if (baseVersion === null) return;
      const r = await api.regenerate(saveId, baseVersion);
      if (saveContextRef.current !== saveContext) return;
      await submitStory(saveId, r.version, r.pending, refreshTurn);
    } catch (error) {
      if (saveContextRef.current !== saveContext) return;
      warn("regenerate", error);
      await refresh();
    } finally {
      if (saveContextRef.current === saveContext) {
        turnActionRef.current = null;
        setTurnAction(null);
      }
    }
  }, [
    busy,
    saveId,
    saveContext,
    saveContextRef,
    resolveLatestVersion,
    submitStory,
    refreshTurn,
    refresh,
    warn,
  ]);

  // 退回上回合（或指定历史回合之前）：作废目标回合及之后所有记录，并将原输入填回输入框便于修改重发
  const undoTurn = useCallback(
    async (fromSeq?: number) => {
      if (busy || turnActionRef.current !== null) return;
      turnActionRef.current = "undo";
      setTurnAction("undo");
      try {
        const baseVersion = await resolveLatestVersion();
        if (baseVersion === null) return;
        const cachedTurns =
          client.getQueryData<View>(["state", saveId])?.turns ?? view?.turns ?? [];
        const targetIndex =
          fromSeq !== undefined
            ? cachedTurns.findIndex((t) => t.seq === fromSeq)
            : cachedTurns.length - 1;
        const trailingTurns = targetIndex >= 0 ? cachedTurns.length - 1 - targetIndex : 0;
        const r = await api.undoTurn(saveId, baseVersion, fromSeq);
        if (saveContextRef.current !== saveContext) return;
        cancelTurnImagesFrom(r.fromSeq);
        clearTransient(saveId);
        const restoredText = r.input?.text?.trim() ?? "";
        if (restoredText !== "") {
          restoreDraft(saveId, {
            ...r.input,
            text: restoredText,
          });
          focusInputEnd();
        }
        suppressDiffRef.current = true;
        await refresh();
        if (saveContextRef.current !== saveContext) return;
        if (trailingTurns > 0) {
          notifyInfo(
            "undo",
            restoredText !== ""
              ? `已退回第 ${r.fromSeq + 1} 轮及后续 ${trailingTurns} 轮，原输入已填回输入框`
              : `已退回第 ${r.fromSeq + 1} 轮及后续 ${trailingTurns} 轮`,
          );
        } else {
          notifyInfo(
            "undo",
            restoredText !== "" ? "已退回上回合，原输入已填回输入框" : "已退回上回合",
          );
        }
      } catch (error) {
        if (saveContextRef.current !== saveContext) return;
        warn("undo", error);
        await refresh();
      } finally {
        if (saveContextRef.current === saveContext) {
          turnActionRef.current = null;
          setTurnAction(null);
        }
      }
    },
    [
      busy,
      client,
      saveId,
      saveContext,
      saveContextRef,
      view?.turns,
      resolveLatestVersion,
      cancelTurnImagesFrom,
      suppressDiffRef,
      clearTransient,
      focusInputEnd,
      restoreDraft,
      refresh,
      notifyInfo,
      warn,
    ],
  );
  const retry = useCallback(() => {
    const currentView = client.getQueryData<View>(["state", saveId]) ?? view;
    const checkpoint = activeCheckpointOf(currentView);
    const pending = checkpoint ? pendingFromCheckpoint(checkpoint) : story.pending;
    if (pending) void submitStory(saveId, currentView?.version ?? version, pending, refreshTurn);
  }, [client, saveId, view, story.pending, version, submitStory, refreshTurn]);
  const clearCheckpoint = useCallback(async () => {
    try {
      await api.clearCheckpoint(saveId);
      if (saveContextRef.current !== saveContext) return;
      clearTransient(saveId);
      await refresh();
    } catch (error) {
      if (saveContextRef.current !== saveContext) return;
      warn("clear-checkpoint", error);
      await refresh().catch((refreshError: unknown) =>
        warn("clear-checkpoint-refresh", refreshError),
      );
    }
  }, [saveId, saveContext, saveContextRef, clearTransient, refresh, warn]);
  const commitCheckpointManual = useCallback(
    async (openRepairAfter = false) => {
      if (busy || turnActionRef.current !== null) return;
      try {
        const baseVersion = await resolveLatestVersion();
        if (baseVersion === null) return;
        await api.commitCheckpointManual(saveId, baseVersion);
        if (saveContextRef.current !== saveContext) return;
        clearTransient(saveId);
        await refresh();
        if (saveContextRef.current !== saveContext) return;
        notifyInfo(
          "manual-commit",
          openRepairAfter
            ? "已跳过同步并保存正文，可直接在下方手动调整变量"
            : "已跳过自动同步并保存正文（如需改数值可点「变量修复」）",
        );
        if (openRepairAfter) setAtRepair(true);
      } catch (error) {
        if (saveContextRef.current !== saveContext) return;
        warn("manual-commit", error);
        await refresh();
      }
    },
    [
      busy,
      saveId,
      saveContext,
      saveContextRef,
      resolveLatestVersion,
      clearTransient,
      refresh,
      notifyInfo,
      warn,
      setAtRepair,
    ],
  );
  const discardAndRetry = useCallback(() => {
    if (busy || turnActionRef.current !== null) return;
    const currentView = client.getQueryData<View>(["state", saveId]) ?? view;
    const checkpoint = activeCheckpointOf(currentView);
    if (!checkpoint) {
      warn("discard-retry", new Error("当前没有可放弃的有效断点；已保留原稿，请刷新状态后重试。"));
      void refresh();
      return;
    }
    setCheckpointActionError(null);
    setCheckpointAction({
      kind: "discard-retry",
      pending: pendingFromCheckpoint(checkpoint),
      checkpoint,
    });
  }, [busy, client, saveId, view, warn, refresh]);

  const requestRewrite = useCallback(() => {
    const currentView = client.getQueryData<View>(["state", saveId]) ?? view;
    const checkpoint = activeCheckpointOf(currentView);
    const pending = checkpoint ? pendingFromCheckpoint(checkpoint) : story.pending;
    if (!pending) {
      const error = new Error("找不到可恢复的原行动；输入框中的草稿保持不变。请刷新状态后再试。");
      setCheckpointActionError(error.message);
      warn("rewrite-checkpoint", error);
      return;
    }
    setCheckpointActionError(null);
    setCheckpointAction({
      kind: "rewrite",
      pending,
      ...(checkpoint ? { checkpoint } : {}),
    });
  }, [client, saveId, view, story.pending, warn]);

  const confirmCheckpointAction = useCallback(async () => {
    const action = checkpointAction;
    if (busy || !action || saveContextRef.current !== saveContext) return;
    setCheckpointActionError(null);
    try {
      const fresh = await api.state(saveId);
      if (saveContextRef.current !== saveContext) return;
      client.setQueryData(["state", saveId], fresh);
      const expected = action.checkpoint;
      const live = fresh.checkpoint;
      if (expected) {
        const unchanged =
          live !== undefined &&
          live.baseVersion === expected.baseVersion &&
          live.stage === expected.stage &&
          fresh.version === expected.baseVersion &&
          live.updatedAt === expected.updatedAt &&
          live.regenerateFrom === expected.regenerateFrom &&
          JSON.stringify(live.input) === JSON.stringify(expected.input);
        if (!unchanged) {
          setCheckpointActionError(
            "断点或存档版本已经变化，未做任何修改；原稿仍在。请关闭后刷新状态。",
          );
          return;
        }
        const result = await api.clearCheckpoint(saveId);
        if (!result.cleared) throw new Error("断点已变化或不再存在，未能确认放弃；原稿已保留。");
        if (saveContextRef.current !== saveContext) return;
      } else if (live?.baseVersion === fresh.version) {
        setCheckpointActionError("新断点已经出现，未做任何修改；原稿仍在。请关闭后刷新状态。");
        return;
      }

      if (action.kind === "rewrite") {
        clearTransient(saveId);
        restoreDraft(saveId, action.pending.input);
        setCheckpointAction(null);
        await refresh();
        if (saveContextRef.current === saveContext) focusInputEnd();
        return;
      }

      clearTransient(saveId);
      const currentDraft = useStory.getState().draft;
      if (currentDraft.text.trim() === "") restoreDraft(saveId, action.pending.input);
      await refresh();
      if (saveContextRef.current !== saveContext) return;
      const latest = client.getQueryData<View>(["state", saveId]);
      if (!latest)
        throw new Error(
          "断点已放弃，但无法读取最新存档版本；请刷新后再试。原行动仍保留在输入框中。",
        );
      setCheckpointAction(null);
      await submitStory(saveId, latest.version, action.pending, refreshTurn);
    } catch (error) {
      if (saveContextRef.current !== saveContext) return;
      const message = error instanceof Error ? error.message : String(error);
      setCheckpointActionError(`${message} 原稿已保留，未发送新的行动。`);
      warn(action.kind === "rewrite" ? "rewrite-checkpoint" : "discard-checkpoint", error);
      await refresh().catch((refreshError: unknown) =>
        warn("checkpoint-action-refresh", refreshError),
      );
    }
  }, [
    checkpointAction,
    busy,
    saveContext,
    saveContextRef,
    saveId,
    client,
    clearTransient,
    restoreDraft,
    refresh,
    refreshTurn,
    submitStory,
    warn,
    focusInputEnd,
  ]);
  const activeCheckpoint = activeCheckpointOf(view);
  const retryPending = activeCheckpoint ? pendingFromCheckpoint(activeCheckpoint) : story.pending;
  const canCommitManual =
    !busy &&
    activeCheckpoint?.regenerateFrom === undefined &&
    (activeCheckpoint?.stage === "narrated" || activeCheckpoint?.stage === "extracted");
  const pendingTurn = !busy && Boolean(activeCheckpoint || view?.checkpointError);
  function closeCheckpointAction() {
    setCheckpointAction(null);
    setCheckpointActionError(null);
  }
  return {
    retryPending,
    canCommitManual,
    pendingTurn,
    activeCheckpoint,
    checkpointAction,
    checkpointActionError,
    closeCheckpointAction,
    turnAction,
    restart,
    regenerate,
    undoTurn,
    retry,
    clearCheckpoint,
    commitCheckpointManual,
    discardAndRetry,
    requestRewrite,
    confirmCheckpointAction,
  };
}
export type StoryTurns = ReturnType<typeof useStoryTurns>;
