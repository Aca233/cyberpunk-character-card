import type { PlayerAction } from "@cp/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ApiError, api, newRequestId } from "../../api/client";
import { followLocalBackground } from "../../api/transport";
import type { EndedNemesis, SettledJob } from "./Settlement";
import { useStory } from "./store";
import { diffViews, type Toast, type View } from "./view";

interface StorySaveContext {
  readonly saveId: string;
  readonly readFeed: Set<string>;
  readingPromise: Promise<void> | null;
  readVersion: number | null;
  readError: string | null;
}

/** 只订阅会影响整个会话的状态。输入草稿和流式正文由各自的消费端订阅。 */
export function useStorySession(saveId: string) {
  const saveContext = useMemo<StorySaveContext>(
    () => ({
      saveId,
      readFeed: new Set(),
      readingPromise: null,
      readVersion: null,
      readError: null,
    }),
    [saveId],
  );
  const saveContextRef = useRef<StorySaveContext | null>(saveContext);
  saveContextRef.current = saveContext;
  useEffect(() => {
    saveContextRef.current = saveContext;
    return () => {
      if (saveContextRef.current === saveContext) saveContextRef.current = null;
    };
  }, [saveContext]);
  const client = useQueryClient();
  const story = useStory(
    useShallow((s) => ({
      phase: s.phase,
      stopping: s.stopping,
      boost: s.boost,
      pending: s.pending,
      failure: s.failure,
      draftBoost: s.draft.sandevistan === true,
      enter: s.enter,
      submit: s.submit,
      stop: s.stop,
      setDraft: s.setDraft,
      restoreDraft: s.restoreDraft,
      clearTransient: s.clearTransient,
      dismiss: s.dismiss,
    })),
  );
  const { enter } = story;
  useEffect(() => enter(saveId), [enter, saveId]);

  const query = useQuery({
    queryKey: ["state", saveId],
    queryFn: () => api.state(saveId),
    enabled: saveId !== "",
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
  const view = query.data;
  const refresh = useCallback(
    () => client.refetchQueries({ queryKey: ["state", saveId], exact: true }),
    [client, saveId],
  );
  const refreshTurn = useCallback(
    () =>
      client.refetchQueries({ queryKey: ["state", saveId], exact: true }, { throwOnError: true }),
    [client, saveId],
  );
  useEffect(() => {
    if (view?.activeTurnId && query.isSuccess && query.isFetchedAfterMount && !query.isFetching) {
      useStory.getState().reconnect(saveId, view, refreshTurn);
    }
  }, [saveId, view, query.isSuccess, query.isFetchedAfterMount, query.isFetching, refreshTurn]);

  // 新的一轮写进存档后，和上一次看到的状态比，在右侧常驻列出变化通知，点一下即收起
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const previous = useRef<{ saveId: string; view: View } | null>(null);
  const suppressDiffRef = useRef(false);
  // 委托结束后排队弹出的结算卡
  const [settled, setSettled] = useState<readonly SettledJob[]>([]);
  const closeSettlement = useCallback(() => setSettled((q) => q.slice(1)), []);
  // 了结宿敌后排队弹出的结算卡，在委托结算卡之后
  const [rivalsDone, setRivalsDone] = useState<readonly EndedNemesis[]>([]);
  const closeRival = useCallback(() => setRivalsDone((q) => q.slice(1)), []);
  useEffect(() => {
    if (!view) return;
    const prevEntry = previous.current;
    previous.current = { saveId, view };
    if (!prevEntry || prevEntry.saveId !== saveId) {
      suppressDiffRef.current = false;
      return;
    }
    const prev = prevEntry.view;
    if (suppressDiffRef.current || view.totalTurns < prev.totalTurns) {
      suppressDiffRef.current = false;
      return;
    }
    const fresh = diffViews(prev, view);
    if (fresh.length > 0) {
      setToasts((t) => [...t, ...fresh].slice(-6));
    }
    const wasOpen = new Set(prev.jobs.list.filter((j) => j.open).map((j) => j.id));
    const closed = view.jobs.list.filter(
      (j) => !j.open && j.settlement !== null && wasOpen.has(j.id),
    );
    if (closed.length > 0) setSettled((q) => [...q, ...closed]);
    const wasEnded = new Set(prev.nemesesEnded.map((n) => n.npc));
    const ended = view.nemesesEnded.filter((n) => !wasEnded.has(n.npc));
    if (ended.length > 0) setRivalsDone((q) => [...q, ...ended]);
  }, [saveId, view]);
  const dropToast = useCallback(
    (key: string) => setToasts((t) => t.filter((x) => x.key !== key)),
    [],
  );

  const version = view?.version ?? 0;
  const busy = story.phase !== "idle";
  const warn = useCallback((key: string, error: unknown) => {
    const text = error instanceof Error ? error.message : String(error);
    const toast: Toast = { key: `${key}-${Date.now()}`, icon: "notify.warning", text, tone: "bad" };
    setToasts((t) => [...t, toast].slice(-6));
  }, []);

  const notifyInfo = useCallback((key: string, text: string) => {
    const toast: Toast = {
      key: `${key}-${Date.now()}`,
      icon: "notify.attention",
      text,
      tone: "info",
    };
    setToasts((t) => [...t, toast].slice(-6));
  }, []);

  useEffect(() => {
    if (!saveId) return;
    let active = true;
    let queued = false;
    let refreshing = false;
    const current = () => active && saveContextRef.current === saveContext;
    const refreshBackground = () => {
      if (!current()) return;
      queued = true;
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        try {
          // cancelRefetch:false 会复用正在飞行的读取。若通知晚于它，等它完成再读一次。
          const filter = { queryKey: ["state", saveId], exact: true };
          while (current() && queued) {
            queued = client.isFetching(filter) > 0;
            await client.refetchQueries(filter, { cancelRefetch: false, throwOnError: true });
          }
        } catch (error) {
          if (current()) warn("background-refresh", error);
        } finally {
          refreshing = false;
        }
      })();
    };
    const unsubscribe = followLocalBackground(saveId, refreshBackground, (reason) => {
      if (current()) warn("background-subscription", reason);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, saveContext, saveId, warn]);

  // 界面操作统一走这里：不调用模型，失败时用提示条说明原因，之后刷新状态。
  // rethrow 时刷新后把错误抛回去，让确认框或表单留着
  const act = useCallback(
    async (action: PlayerAction, key: string, rethrow = false) => {
      try {
        await api.action(saveId, { requestId: newRequestId(), baseVersion: version, action });
      } catch (error) {
        warn(key, error);
        if (rethrow) {
          await refresh();
          throw error;
        }
      }
      await refresh();
    },
    [saveId, version, refresh, warn],
  );
  const resolveLatestVersion = useCallback(async (): Promise<number | null> => {
    if (saveContext.readingPromise !== null) {
      await saveContext.readingPromise;
    }
    if (saveContextRef.current !== saveContext) return null;
    return Math.max(
      version,
      saveContext.readVersion ?? version,
      client.getQueryData<View>(["state", saveId])?.version ?? version,
    );
  }, [client, saveContext, saveId, version]);

  return {
    saveId,
    saveContext,
    saveContextRef,
    query,
    client,
    story,
    view,
    version,
    busy,
    refresh,
    refreshTurn,
    resolveLatestVersion,
    act,
    warn,
    notifyInfo,
    toasts,
    dropToast,
    settled,
    closeSettlement,
    rivalsDone,
    closeRival,
    suppressDiffRef,
  };
}
export type StorySession = ReturnType<typeof useStorySession>;
