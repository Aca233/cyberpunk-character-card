import { buildTurnSegmentPromptInput, type ImagePromptRequest } from "@cp/core";
import { useQuery } from "@tanstack/react-query";
import { lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AspectRatio,
  api,
  type SaveImageBindings,
  type SaveImageUnbindTarget,
  turnImagesOf,
} from "../../api/client";
import { syncNpcPortraits } from "../../assets/npcPortraits";
import { useStoryPreload } from "../../assets/usePreload";
import { ImageLightbox } from "../images/GeneratedImage";
import {
  cancelImageJob,
  cancelTurnImageJobs,
  type ImageTarget,
  imageTargetKey,
  isImageJobPending,
  useImageJobs,
} from "../images/image-jobs";
import type { SaveImagesController } from "../images/SaveImagesContext";
import { imageStyleConfig, useNarrativePrefs } from "../settings/prefs";
import { syncCustomGearArtFromView } from "./art";
import { StoryDetail } from "./StoryDetail";
import { buildTurnPromptRequest } from "./StoryLog";
import type { StorySession } from "./useStorySession";

const ImageGenModal = lazy(() =>
  import("../images/ImageGenModal").then((m) => ({ default: m.ImageGenModal })),
);
const emptyBindings: SaveImageBindings = { turns: {}, npcs: {} };
interface AutoImageTask {
  readonly controller: AbortController;
  readonly saveId: string;
  readonly promptKey: string;
  readonly boundIds: string[];
}

export function useStoryMedia({ saveId, view, busy, client, warn }: StorySession) {
  const prefs = useNarrativePrefs();
  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: api.health,
    staleTime: 10_000,
    enabled: prefs.autoTurnImage,
  });
  const saveImagesQuery = useQuery({
    queryKey: ["saveImages", saveId],
    queryFn: () => api.saveImages(saveId),
    enabled: saveId !== "",
  });
  const bindings: SaveImageBindings = saveImagesQuery.data ?? emptyBindings;

  const [imageModal, setImageModal] = useState<{
    readonly saveId: string;
    readonly title: string;
    readonly subtitle?: string | undefined;
    readonly promptRequest: ImagePromptRequest;
    readonly defaultAspectRatio: AspectRatio;
    readonly bind: ImageTarget;
    readonly turnPromptKey?: string | undefined;
  } | null>(null);
  const [lightbox, setLightbox] = useState<{
    readonly id: string;
    /** 默认写实立绘的地址：没有 AI 生图时用这条看大图 */
    readonly src?: string;
    readonly title: string;
    readonly onReplace?: () => void;
    readonly replaceLabel?: string;
  } | null>(null);
  const [autoPendingTurnSeqs, setPendingTurnSeqs] = useState<ReadonlySet<number>>(() => new Set());
  const [autoTurnProgress, setAutoTurnProgress] = useState<
    Readonly<Record<number, { readonly current: number; readonly total: number }>>
  >({});
  const imageJobs = useImageJobs();
  const manualPendingTurnSeqs = useMemo(
    () =>
      new Set(
        imageJobs.flatMap((job) =>
          isImageJobPending(job) &&
          job.binding?.saveId === saveId &&
          job.binding.target.kind === "turn"
            ? [job.binding.target.seq]
            : [],
        ),
      ),
    [imageJobs, saveId],
  );
  const pendingTurnSeqs = useMemo(
    () => new Set([...autoPendingTurnSeqs, ...manualPendingTurnSeqs]),
    [autoPendingTurnSeqs, manualPendingTurnSeqs],
  );
  const turnImageProgress = useMemo(() => {
    const merged: Record<number, { readonly current: number; readonly total: number }> = {
      ...autoTurnProgress,
    };
    for (const job of imageJobs) {
      if (
        isImageJobPending(job) &&
        job.progress &&
        job.binding?.saveId === saveId &&
        job.binding.target.kind === "turn"
      ) {
        merged[job.binding.target.seq] = job.progress;
      }
    }
    return merged;
  }, [autoTurnProgress, imageJobs, saveId]);
  const turnImageErrors = useMemo(
    () =>
      Object.fromEntries(
        imageJobs.flatMap((job) =>
          job.status === "error" &&
          job.error &&
          job.binding?.saveId === saveId &&
          job.binding.target.kind === "turn"
            ? [[job.binding.target.seq, job.error]]
            : [],
        ),
      ),
    [imageJobs, saveId],
  );
  const autoAbortRef = useRef<Map<number, AutoImageTask>>(new Map());
  const baselineSeqRef = useRef<number | null>(null);
  const autoAttemptedRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    return () => {
      for (const [seq, task] of autoAbortRef.current) {
        if (task.saveId !== saveId) continue;
        task.controller.abort();
        autoAbortRef.current.delete(seq);
      }
    };
  }, [saveId]);
  useEffect(() => {
    syncCustomGearArtFromView(view);
    syncNpcPortraits(view?.npcs);
    return () => {
      syncCustomGearArtFromView(undefined);
      syncNpcPortraits(undefined);
    };
  }, [view]);
  useStoryPreload(view, bindings, client);
  const imageModalTarget = imageModal?.bind;
  const modalTurn =
    imageModalTarget?.kind === "turn"
      ? view?.turns.find((turn) => turn.seq === imageModalTarget.seq)
      : undefined;
  const imageModalVisible =
    imageModal?.saveId === saveId &&
    (imageModalTarget?.kind !== "turn" ||
      (modalTurn !== undefined &&
        JSON.stringify(buildTurnPromptRequest(modalTurn)) ===
          (imageModal.turnPromptKey ?? JSON.stringify(imageModal.promptRequest))));
  const imageContextRef = useRef({ saveId, view, enabled: prefs.autoTurnImage, bindings });
  imageContextRef.current = { saveId, view, enabled: prefs.autoTurnImage, bindings };

  const isAutoImageCurrent = useCallback((seq: number, task: AutoImageTask) => {
    const current = imageContextRef.current;
    if (
      task.controller.signal.aborted ||
      autoAbortRef.current.get(seq) !== task ||
      current.saveId !== task.saveId ||
      !current.enabled
    )
      return false;
    const currentList = turnImagesOf(current.bindings, seq);
    if (
      currentList.length !== task.boundIds.length ||
      currentList.some((id, idx) => id !== task.boundIds[idx])
    )
      return false;
    const turn = current.view?.turns.find((candidate) => candidate.seq === seq);
    return (
      turn !== undefined &&
      !turn.draft &&
      turn.unsettled === null &&
      JSON.stringify(buildTurnPromptRequest(turn)) === task.promptKey
    );
  }, []);

  const clearAutoTurnState = useCallback((seq: number) => {
    setPendingTurnSeqs((prev) => {
      if (!prev.has(seq)) return prev;
      const next = new Set(prev);
      next.delete(seq);
      return next;
    });
    setAutoTurnProgress((prev) => {
      if (!(seq in prev)) return prev;
      const { [seq]: _dropped, ...rest } = prev;
      return rest;
    });
  }, []);

  const cancelTurnAutoImage = useCallback(
    (seq: number) => {
      autoAbortRef.current.get(seq)?.controller.abort();
      autoAbortRef.current.delete(seq);
      clearAutoTurnState(seq);
    },
    [clearAutoTurnState],
  );

  const unbindImage = useCallback(
    async (target: SaveImageUnbindTarget) => {
      if (target.kind === "turn") {
        cancelTurnImageJobs(saveId, target.seq);
        cancelTurnAutoImage(target.seq);
      } else {
        cancelImageJob(imageTargetKey({ saveId, target }));
      }
      try {
        const next = await api.unbindSaveImage(saveId, target);
        client.setQueryData(["saveImages", saveId], next);
      } catch (error) {
        warn("image-unbind", error);
      }
    },
    [saveId, client, warn, cancelTurnAutoImage],
  );

  useEffect(() => {
    for (const [seq, task] of autoAbortRef.current) {
      if (manualPendingTurnSeqs.has(seq) || !isAutoImageCurrent(seq, task))
        cancelTurnAutoImage(seq);
    }
    if (!view || !saveId) return;
    const latest = view.turns.at(-1);
    if (baselineSeqRef.current === null) {
      baselineSeqRef.current = latest?.seq ?? -1;
      return;
    }
    if (
      !prefs.autoTurnImage ||
      busy ||
      !latest ||
      latest.draft ||
      latest.unsettled !== null ||
      latest.seq <= baselineSeqRef.current ||
      autoAttemptedRef.current.has(latest.seq) ||
      manualPendingTurnSeqs.has(latest.seq) ||
      turnImagesOf(bindings, latest.seq).length > 0 ||
      !healthQuery.data?.models?.image?.ready
    ) {
      return;
    }
    const seq = latest.seq;
    autoAttemptedRef.current.add(seq);
    const controller = new AbortController();
    const request = structuredClone(buildTurnPromptRequest(latest));
    const style = imageStyleConfig();
    const useAux = prefs.autoImageUseAux;
    const totalCount = prefs.imageBatchCount;
    const task: AutoImageTask = {
      controller,
      saveId,
      promptKey: JSON.stringify(request),
      boundIds: [],
    };
    autoAbortRef.current.set(seq, task);
    setPendingTurnSeqs((prev) => new Set(prev).add(seq));
    if (totalCount > 1) {
      setAutoTurnProgress((prev) => ({ ...prev, [seq]: { current: 1, total: totalCount } }));
    }

    void (async () => {
      try {
        const profiles = await api.profiles();
        if (!isAutoImageCurrent(seq, task)) return;
        if (!profiles.image) throw new Error("尚未设置文生图模型");

        for (let i = 0; i < totalCount; i++) {
          if (!isAutoImageCurrent(seq, task)) return;
          if (totalCount > 1) {
            setAutoTurnProgress((prev) => ({
              ...prev,
              [seq]: { current: i + 1, total: totalCount },
            }));
          }
          const segmentRequest =
            totalCount > 1 ? buildTurnSegmentPromptInput(request, i, totalCount) : request;
          const promptRes = await api.draftImagePrompt(
            {
              request: segmentRequest,
              useAux,
              style,
              profileName: profiles.image,
            },
            controller.signal,
          );
          if (!isAutoImageCurrent(seq, task)) return;
          if (promptRes.fallbackReason) {
            throw new Error(
              `自动配图已停止：提示词提炼失败（${promptRes.fallbackReason}），未调用文生图。可改用本地提示词后手动配图。`,
            );
          }
          const generated = await api.generateImage(
            {
              prompt: promptRes.prompt,
              negativePrompt: promptRes.negativePrompt,
              aspectRatio: "16:9",
              profileName: profiles.image,
            },
            controller.signal,
          );
          if (!isAutoImageCurrent(seq, task)) return;
          client.setQueryData(["image", generated.image.id], generated.image);
          const nextBindings = await api.bindSaveImage(
            saveId,
            i === 0
              ? { kind: "turn", seq, imageId: generated.image.id, expectedImageId: null }
              : { kind: "turn", seq, imageId: generated.image.id, append: true },
            controller.signal,
          );
          if (!isAutoImageCurrent(seq, task)) return;
          task.boundIds.push(generated.image.id);
          // 同步更新本地引用，避免下一轮循环读取到渲染前的旧 bindings
          imageContextRef.current = { ...imageContextRef.current, bindings: nextBindings };
          client.setQueryData(["saveImages", saveId], nextBindings);
        }
      } catch (error) {
        if (isAutoImageCurrent(seq, task)) {
          warn("auto-turn-image", error);
        }
      } finally {
        if (autoAbortRef.current.get(seq) === task) {
          autoAbortRef.current.delete(seq);
          if (imageContextRef.current.saveId === saveId) {
            clearAutoTurnState(seq);
          }
        }
      }
    })();
  }, [
    view,
    saveId,
    busy,
    prefs.autoTurnImage,
    prefs.autoImageUseAux,
    prefs.imageBatchCount,
    bindings,
    manualPendingTurnSeqs,
    healthQuery.data?.models?.image?.ready,
    client,
    warn,
    isAutoImageCurrent,
    cancelTurnAutoImage,
    clearAutoTurnState,
  ]);

  const saveImagesController = useMemo<SaveImagesController>(
    () => ({
      saveId,
      bindings,
      pendingTurnSeqs,
      manualPendingTurnSeqs,
      turnImageProgress,
      turnImageErrors,
      openImageModal: (options) => {
        let turnPromptKey: string | undefined;
        if (options.bind.kind === "turn") {
          const turnSeq = options.bind.seq;
          autoAttemptedRef.current.add(turnSeq);
          cancelTurnAutoImage(turnSeq);
          const sourceTurn = imageContextRef.current.view?.turns.find((t) => t.seq === turnSeq);
          if (sourceTurn) {
            turnPromptKey = JSON.stringify(buildTurnPromptRequest(sourceTurn));
          }
        }
        setImageModal({ ...structuredClone(options), saveId, turnPromptKey });
      },
      unbindImage,
      openLightbox: (id, title, options) =>
        setLightbox({
          id,
          title,
          ...(options?.src ? { src: options.src } : {}),
          ...(options?.onReplace ? { onReplace: options.onReplace } : {}),
          ...(options?.replaceLabel ? { replaceLabel: options.replaceLabel } : {}),
        }),
      cancelTurnAutoImage: (seq) => {
        cancelTurnAutoImage(seq);
        cancelTurnImageJobs(saveId, seq);
      },
    }),
    [
      saveId,
      bindings,
      pendingTurnSeqs,
      manualPendingTurnSeqs,
      turnImageProgress,
      turnImageErrors,
      unbindImage,
      cancelTurnAutoImage,
    ],
  );
  // 取消指定回合及之后回合挂起的手动/自动生图任务，避免撤回或重写后旧图继续回写
  const cancelTurnImagesFrom = useCallback(
    (fromSeq: number) => {
      const seqs = new Set<number>([fromSeq]);
      for (const turn of view?.turns ?? []) {
        if (turn.seq >= fromSeq) seqs.add(turn.seq);
      }
      for (const seq of autoAbortRef.current.keys()) {
        if (seq >= fromSeq) seqs.add(seq);
      }
      for (const seq of seqs) {
        cancelTurnImageJobs(saveId, seq);
        cancelTurnAutoImage(seq);
      }
    },
    [saveId, view?.turns, cancelTurnAutoImage],
  );
  const mediaDialogs = (
    <>
      {imageModalVisible && imageModal && (
        <StoryDetail overlay onClose={() => setImageModal(null)}>
          <ImageGenModal
            open
            title={imageModal.title}
            subtitle={imageModal.subtitle}
            promptRequest={imageModal.promptRequest}
            defaultAspectRatio={imageModal.defaultAspectRatio}
            bind={{ saveId, target: imageModal.bind }}
            onClose={() => setImageModal(null)}
            onApplied={() => {}}
          />
        </StoryDetail>
      )}
      {lightbox && (
        <ImageLightbox
          imageId={lightbox.id}
          src={lightbox.src ?? null}
          title={lightbox.title}
          onReplace={lightbox.onReplace}
          replaceLabel={lightbox.replaceLabel}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
  return { saveImagesController, cancelTurnImagesFrom, mediaDialogs };
}
