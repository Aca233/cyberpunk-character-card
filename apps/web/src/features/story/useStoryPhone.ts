import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, newRequestId } from "../../api/client";
import type { PhoneSendResult } from "./Phone";
import { useStory } from "./store";
import type { StorySession } from "./useStorySession";
import type { View } from "./view";

export function useStoryPhone({
  saveId,
  saveContext,
  saveContextRef,
  client,
  version,
  busy,
  query,
  view,
  refresh,
  warn,
  resolveLatestVersion,
}: StorySession) {
  // 只在实际打开内容时标已读；生成或等待断点恢复期间仅排队，避免已读操作使已保存正文失效。
  const readPhoneFeed = useCallback(
    (feed: readonly string[]) => {
      if (saveContextRef.current !== saveContext) return;
      for (const id of feed) saveContext.readFeed.add(id);
      if (saveContext.readingPromise !== null || saveContext.readFeed.size === 0) return;
      const shouldDefer = () => {
        const currentStory = useStory.getState();
        const currentView = client.getQueryData<View>(["state", saveId]);
        return (
          currentStory.saveId !== saveId ||
          currentStory.phase !== "idle" ||
          !currentView ||
          client.getQueryState(["state", saveId])?.fetchStatus !== "idle" ||
          Boolean(currentView.checkpointError) ||
          currentView.checkpoint?.baseVersion === currentView.version
        );
      };
      if (shouldDefer()) return;
      saveContext.readError = null;
      const drain = async () => {
        let nextVersion = Math.max(
          version,
          saveContext.readVersion ?? version,
          client.getQueryData<View>(["state", saveId])?.version ?? version,
        );
        let retriedConflict = false;
        while (saveContextRef.current === saveContext && saveContext.readFeed.size > 0) {
          if (shouldDefer()) return;
          nextVersion = Math.max(
            nextVersion,
            client.getQueryData<View>(["state", saveId])?.version ?? nextVersion,
          );
          const batch = [...saveContext.readFeed];
          saveContext.readFeed.clear();
          try {
            const result = await api.action(saveId, {
              requestId: newRequestId(),
              baseVersion: nextVersion,
              action: { type: "readMessages", feed: batch },
            });
            if (saveContextRef.current !== saveContext) return;
            nextVersion = result.version;
            saveContext.readVersion = result.version;
          } catch (error) {
            for (const id of batch) saveContext.readFeed.add(id);
            if (
              error instanceof ApiError &&
              error.status === 409 &&
              (error.body.code === "checkpoint_pending" || error.body.code === "checkpoint_corrupt")
            ) {
              await refresh();
              return;
            }
            const currentVersion = error instanceof ApiError ? error.body.version : undefined;
            if (
              error instanceof ApiError &&
              error.status === 409 &&
              typeof currentVersion === "number" &&
              Number.isInteger(currentVersion) &&
              currentVersion > nextVersion &&
              !retriedConflict &&
              saveContextRef.current === saveContext
            ) {
              nextVersion = currentVersion;
              retriedConflict = true;
              continue;
            }
            throw error;
          }
          retriedConflict = false;
          await refresh();
        }
      };
      const pending = drain()
        .catch(async (error: unknown) => {
          if (saveContextRef.current !== saveContext) return;
          saveContext.readError = error instanceof Error ? error.message : String(error);
          warn("phone", error);
          await refresh().catch(() => {});
        })
        .finally(() => {
          if (saveContext.readingPromise === pending) saveContext.readingPromise = null;
        });
      saveContext.readingPromise = pending;
    },
    [client, saveId, saveContext, saveContextRef, version, refresh, warn],
  );
  const deferReadFeed =
    busy ||
    query.fetchStatus !== "idle" ||
    Boolean(view?.checkpointError) ||
    view?.checkpoint?.baseVersion === version;
  useEffect(() => {
    if (!deferReadFeed) readPhoneFeed([]);
  }, [deferReadFeed, readPhoneFeed]);
  const readThread = useCallback(
    (unreadIds: readonly number[]) => readPhoneFeed(unreadIds.map((id) => `phone:message:${id}`)),
    [readPhoneFeed],
  );
  const readCall = useCallback(
    (id: number) => readPhoneFeed([`phone:call:${id}`]),
    [readPhoneFeed],
  );
  // 手机窗口内轻量直聊：先等已读版本落库再取最新 version，失败时吐司提示并就地回显原因与还原草稿
  const [pendingChat, setPendingChat] = useState<{
    readonly contact: string;
    readonly text: string;
  } | null>(null);
  const sendingChat = useRef(false);
  const chatSending = pendingChat?.contact ?? null;
  const sendPhoneChat = useCallback(
    async (contact: string, text: string): Promise<PhoneSendResult> => {
      if (sendingChat.current) {
        return { ok: false, error: "上一条私信还在发送中，请稍候" };
      }
      sendingChat.current = true;
      setPendingChat({ contact, text });
      try {
        readPhoneFeed([]);
        const baseVersion = await resolveLatestVersion();
        if (baseVersion === null) {
          return { ok: false, error: "存档已经切换，这条私信未发送" };
        }
        if (saveContext.readError !== null && saveContext.readFeed.size > 0) {
          throw new Error(saveContext.readError);
        }
        await api.phoneChat(saveId, {
          requestId: newRequestId(),
          baseVersion,
          contact,
          text,
        });
        await refresh();
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warn("phone-chat", error);
        await refresh();
        return { ok: false, error: message };
      } finally {
        sendingChat.current = false;
        setPendingChat(null);
      }
    },
    [saveId, saveContext, resolveLatestVersion, readPhoneFeed, refresh, warn],
  );
  // 切到消息页的新闻栏：把新闻播报和听说过的街头传闻一并标成已读
  const unreadNews = view?.phone.feedUnread.news;
  const unreadStreet = view?.phone.feedUnread.street;
  const readNews = useCallback(() => {
    const ids = [...(unreadNews ?? []), ...(unreadStreet ?? [])];
    if (ids.length === 0) return;
    readPhoneFeed(ids);
  }, [readPhoneFeed, unreadNews, unreadStreet]);
  return { readThread, readCall, sendPhoneChat, readNews, chatSending, pendingChat };
}
