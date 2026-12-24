import {
  type GenerationStep,
  type GenerationStepDelta,
  type TurnCheckpointSummary,
  type TurnEvent,
  type TurnInput,
  TurnInputSchema,
  type TurnRequest,
  TurnRequestSchema,
} from "@cp/core";
import { create } from "zustand";
import { ApiError, api, newRequestId, type Regenerated } from "../../api/client";
import { followTurn } from "../../api/events";
import { playSfx } from "../../audio";
import { beginProgress, type EndCategory, type ProgressHandle } from "../../progress";
import { spoilersOn } from "../settings/prefs";
import { resumePrompt } from "./resume-connection";
import type { View } from "./view";

/**
 * 一轮生成的进度：提交 → 事件流（正文逐字、阶段推进）→ 终止事件 → 刷新存档状态。
 * 出错、被拦截、停止时玩家的输入留在输入框里，可以原样重试
 */

export type Pending = Regenerated;

/** 断点重试和清断点重跑都要保留替换目标，尤其是第一个回合（seq = 0）。 */
export function pendingFromCheckpoint({
  input,
  regenerateFrom,
}: Pick<TurnCheckpointSummary, "input" | "regenerateFrom">): Pending {
  return { kind: "input", input, ...(regenerateFrom !== undefined ? { regenerateFrom } : {}) };
}

type PendingStepDelta = {
  output: string;
  thought: string;
  timing?: GenerationStepDelta["timing"];
};

export type FailureKind =
  /** 被安全过滤拦截 */
  | "blocked"
  /** 模型或网络出错 */
  | "error"
  /** 玩家停止了生成 */
  | "stopped"
  /** 模型没配好（503），要去设置里改 */
  | "unavailable"
  /** 后端拒绝：版本过期或请求冲突 */
  | "rejected"
  /** 事件流断了，这一轮在后端找不到 */
  | "lost"
  /** 终止后没有取到最新状态，须先重新载入，不能直接再次提交。 */
  | "refresh";

export interface Failure {
  readonly kind: FailureKind;
  readonly message: string;
  readonly retryable: boolean;
  readonly code?: Extract<TurnEvent, { type: "error" }>["code"];
}

export type LiveBoost = Extract<TurnEvent, { type: "boost" }>;
export type LiveStage = Extract<TurnEvent, { type: "stage" }> & {
  readonly startedAt: number;
  readonly local?: true;
};

export interface CompletedStage {
  readonly label: string;
  readonly ms: number;
}

interface StoryState {
  readonly phase: "idle" | "submitting" | "streaming";
  readonly stopping: boolean;
  readonly saveId: string | null;
  readonly turnId: string | null;
  /** 正在生成的正文；记账在正文之后由后端另外抽 */
  readonly text: string;
  /** 正在生成的思维链（原生思考流或思考标签剥离所得） */
  readonly thought: string;
  readonly boost: LiveBoost | null;
  readonly stage: LiveStage | null;
  readonly stageTrace: readonly CompletedStage[];
  /** 分阶段请求与结果；失败和停止后保留，成功后交给已保存回合。 */
  readonly generationSteps: readonly GenerationStep[];
  readonly pending: Pending | null;
  readonly failure: Failure | null;
  /** 输入框：方式和文字；发送成功、这一轮写进存档后才清空 */
  readonly draft: TurnInput;
  setDraft(draft: Partial<TurnInput>): void;
  restoreDraft(saveId: string, draft: TurnInput): void;
  clearTransient(saveId: string): void;
  dismiss(): void;
  enter(saveId: string): void;
  reconnect(saveId: string, view: View, refresh: () => Promise<unknown>): void;
  submit(
    saveId: string,
    baseVersion: number,
    pending: Pending,
    refresh: () => Promise<unknown>,
  ): Promise<void>;
  stop(): Promise<void>;
}

let unsubscribe: (() => void) | null = null;

/** 这一轮的进度（第 2 条）：提交时开始，下面每条走到 idle 的路各结束一次；重复结束不会再发 */
let progress: ProgressHandle | null = null;

function finish(category: EndCategory, message?: string): void {
  progress?.end(category, message);
  progress = null;
}

const EMPTY_DRAFT: TurnInput = { text: "" };
const DRAFT_KEY_PREFIX = "cp.storyDraft:";

function mergeDraft(current: TurnInput, patch: Partial<TurnInput>): TurnInput {
  const merged = { ...current, ...patch };
  return {
    text: merged.text,
    ...(merged.mode !== undefined ? { mode: merged.mode } : {}),
    ...(merged.replyTo !== undefined ? { replyTo: merged.replyTo } : {}),
    ...(merged.sandevistan === true ? { sandevistan: true } : {}),
    ...(merged.travel !== undefined ? { travel: merged.travel } : {}),
  };
}

function loadSavedDraft(saveId: string): TurnInput {
  if (typeof localStorage === "undefined") return EMPTY_DRAFT;
  try {
    const raw = localStorage.getItem(`${DRAFT_KEY_PREFIX}${saveId}`);
    if (!raw) return EMPTY_DRAFT;
    const parsed = JSON.parse(raw) as Partial<TurnInput>;
    // 草稿允许空文本和未修剪的空白；结构化字段复用正式行动的校验。
    const fields = TurnInputSchema.shape;
    return mergeDraft(EMPTY_DRAFT, {
      text: typeof parsed.text === "string" ? parsed.text : "",
      mode: fields.mode.safeParse(parsed.mode).data,
      replyTo: fields.replyTo.safeParse(parsed.replyTo).data,
      sandevistan: parsed.sandevistan === true,
      travel: fields.travel.safeParse(parsed.travel).data,
    });
  } catch {
    return EMPTY_DRAFT;
  }
}

function persistDraft(saveId: string | null, draft: TurnInput): void {
  if (!saveId || typeof localStorage === "undefined") return;
  const key = `${DRAFT_KEY_PREFIX}${saveId}`;
  try {
    if (
      draft.text === "" &&
      !draft.travel &&
      !draft.mode &&
      draft.replyTo === undefined &&
      !draft.sandevistan
    ) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // 隐私模式或存储配额不足时静默忽略
  }
}

export const useStory = create<StoryState>()((set, get) => {
  let generation = 0;
  let pendingText = "";
  let pendingThought = "";
  const pendingStepText = new Map<string, PendingStepDelta>();
  let flushRaf = 0;

  const clearPendingStream = () => {
    pendingText = "";
    pendingThought = "";
    pendingStepText.clear();
    if (flushRaf !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(flushRaf);
    }
    flushRaf = 0;
  };

  const flushPendingStream = () => {
    if (flushRaf !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(flushRaf);
    }
    flushRaf = 0;
    if (pendingText === "" && pendingThought === "" && pendingStepText.size === 0) return;
    const addText = pendingText;
    const addThought = pendingThought;
    pendingText = "";
    pendingThought = "";
    const stepText = new Map(pendingStepText);
    pendingStepText.clear();
    set((s) => ({
      ...(addText !== "" ? { text: s.text + addText } : {}),
      ...(addThought !== "" ? { thought: s.thought + addThought } : {}),
      ...(stepText.size > 0
        ? {
            generationSteps: s.generationSteps.map((step) => {
              const delta = stepText.get(step.id);
              if (!delta) return step;
              return {
                ...step,
                ...delta.timing,
                ...(delta.output !== "" ? { output: (step.output ?? "") + delta.output } : {}),
                ...(delta.thought !== "" ? { thought: (step.thought ?? "") + delta.thought } : {}),
              };
            }),
          }
        : {}),
    }));
  };

  const finishSteps = (status: GenerationStep["status"], error?: string) => {
    flushPendingStream();
    if (!spoilersOn()) {
      pendingStepText.clear();
      set({ generationSteps: [] });
      return;
    }
    const finishedAt = Date.now();
    set((s) => ({
      generationSteps: s.generationSteps.map((step) =>
        step.status === "running"
          ? { ...step, status, finishedAt, ...(error ? { error } : {}) }
          : step,
      ),
    }));
  };

  const scheduleStreamFlush = () => {
    if (flushRaf !== 0) return;
    if (typeof requestAnimationFrame === "function") {
      flushRaf = requestAnimationFrame(flushPendingStream);
    } else {
      flushPendingStream();
    }
  };

  const completeSavedTurn = async (
    saveId: string,
    refresh: () => Promise<unknown>,
    current: () => boolean,
    submittedDraft: TurnInput | null,
  ): Promise<void> => {
    finishSteps("complete");
    let refreshed = false;
    try {
      await refresh();
      refreshed = true;
    } catch {
      // 入账已经成功；刷新失败时保留步骤，不能提供重新生成或再次入账的入口。
    }
    if (!current()) return;
    clearPendingStream();
    playSfx("turnDone");
    set((s) => {
      const nextDraft = s.draft === submittedDraft ? EMPTY_DRAFT : s.draft;
      if (nextDraft !== s.draft) persistDraft(saveId, nextDraft);
      return {
        phase: "idle",
        stopping: false,
        turnId: null,
        text: refreshed ? "" : s.text,
        thought: refreshed ? "" : s.thought,
        boost: null,
        stage: null,
        stageTrace: [],
        generationSteps: refreshed ? [] : s.generationSteps,
        pending: null,
        draft: nextDraft,
        failure: refreshed
          ? null
          : {
              kind: "refresh",
              message: "这一轮已保存，但刷新存档状态失败。请重新载入页面后继续，不要重复提交。",
              retryable: false,
            },
      };
    });
    finish("ok");
  };

  const follow = (
    saveId: string,
    turnId: string,
    refresh: () => Promise<unknown>,
    current: () => boolean,
    submittedDraft: TurnInput | null,
  ) => {
    clearPendingStream();
    unsubscribe?.();
    set({ phase: "streaming", turnId });
    // 已保存的过程可按需读取；未打开调试时不再为每个增量复制请求、响应和思考全文。
    // 在新断点可见前不开放「改写」和重试；否则可能拿旧状态误判没断点，或丢失替换目标。
    const fail = async (failure: Failure & { kind: "blocked" | "stopped" | "error" | "lost" }) => {
      const { kind, message } = failure;
      finishSteps(kind === "lost" ? "error" : kind, kind === "stopped" ? undefined : message);
      playSfx(kind === "stopped" ? "cancel" : "error");
      finish(kind, message);
      let refreshed = false;
      try {
        await refresh();
        refreshed = true;
      } catch {
        // 仍有旧查询数据，不能据此判定本轮是否有可用断点。
      }
      if (!current()) return;
      set({
        phase: "idle",
        stopping: false,
        turnId: null,
        boost: null,
        stage: null,
        stageTrace: [],
        failure: refreshed
          ? { ...failure, retryable: failure.retryable && get().pending !== null }
          : {
              kind: "refresh",
              message: `${message}。无法核对最新存档和断点，请重新载入后再操作。`,
              retryable: false,
            },
      });
    };
    unsubscribe = followTurn(saveId, turnId, {
      onEvent: (event) => {
        if (!current()) return;
        switch (event.type) {
          case "step": {
            if (!spoilersOn()) {
              pendingStepText.clear();
              set({ generationSteps: [] });
              return;
            }
            // 终态快照包含完整返回；先结清增量，再合并，避免重放最后一帧。
            flushPendingStream();
            set((s) => {
              const index = s.generationSteps.findIndex((step) => step.id === event.step.id);
              if (index === -1) return { generationSteps: [...s.generationSteps, event.step] };
              return {
                generationSteps: s.generationSteps.map((step, at) =>
                  at === index ? { ...step, ...event.step } : step,
                ),
              };
            });
            return;
          }
          case "stepDelta": {
            if (!spoilersOn()) {
              pendingStepText.clear();
              set({ generationSteps: [] });
              return;
            }
            const delta: PendingStepDelta = pendingStepText.get(event.id) ?? {
              output: "",
              thought: "",
            };
            delta[event.channel] += event.text;
            if (event.timing) delta.timing = { ...delta.timing, ...event.timing };
            pendingStepText.set(event.id, delta);
            scheduleStreamFlush();
            return;
          }
          case "started":
            set((s) =>
              s.stage?.local ? { stage: { ...s.stage, detail: "回合已建立，正在准备上下文" } } : s,
            );
            return;
          case "stage": {
            if (get().stopping) return;
            const now = Date.now();
            set((s) => {
              const prev = s.stage;
              const trace =
                prev && !prev.local
                  ? [...s.stageTrace, { label: prev.label, ms: Math.max(0, now - prev.startedAt) }]
                  : s.stageTrace;
              return { stage: { ...event, startedAt: now }, stageTrace: trace };
            });
            return;
          }
          case "rolled":
            return;
          case "boost":
            if (get().stopping) return;
            if (get().boost === null) playSfx("sandevistan");
            set({ boost: event });
            return;
          case "thought":
            if (get().stopping) return;
            pendingThought += event.text;
            scheduleStreamFlush();
            return;
          case "text":
            if (get().stopping) return;
            pendingText += event.text;
            scheduleStreamFlush();
            return;
          case "done": {
            void completeSavedTurn(saveId, refresh, current, submittedDraft);
            return;
          }
          case "blocked":
            void fail({ kind: "blocked", message: event.reason, retryable: true });
            return;
          case "stopped":
            void fail({
              kind: "stopped",
              message:
                get().pending?.regenerateFrom !== undefined
                  ? "已停止重发，原回合未被替换"
                  : "已停止生成，本轮未提交",
              retryable: true,
            });
            return;
          case "error":
            void fail({
              kind: "error",
              message: event.message,
              retryable: event.retryable,
              ...(event.code ? { code: event.code } : {}),
            });
            return;
        }
      },
      onLost: (reason) => {
        if (!current()) return;
        // 断流不等于未提交；只有实际存在的断点才能继续。
        void fail({ kind: "lost", message: reason, retryable: false });
      },
    });
  };

  const requestStop = async (
    saveId: string,
    turnId: string,
    activeGeneration: number,
  ): Promise<void> => {
    try {
      await api.stop(saveId, turnId);
    } catch (error) {
      if (generation !== activeGeneration || get().turnId !== turnId) return;
      // 回合刚好自然结束或已过期时，不再把 404/409 误报给玩家
      if (error instanceof ApiError && (error.status === 404 || error.status === 409)) return;
      set({
        stopping: false,
        failure: {
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          retryable: false,
        },
      });
    }
  };

  return {
    phase: "idle",
    stopping: false,
    saveId: null,
    turnId: null,
    text: "",
    thought: "",
    boost: null,
    stage: null,
    stageTrace: [],
    generationSteps: [],
    pending: null,
    failure: null,
    draft: EMPTY_DRAFT,
    setDraft: (draft) =>
      set((s) => {
        const next = mergeDraft(s.draft, draft);
        persistDraft(s.saveId, next);
        return { draft: next };
      }),
    restoreDraft: (saveId, draft) =>
      set((s) => {
        if (s.saveId !== saveId) return s;
        const next = mergeDraft(EMPTY_DRAFT, draft);
        persistDraft(saveId, next);
        return { draft: next };
      }),
    clearTransient: (saveId) =>
      set((s) => {
        if (s.saveId !== saveId || s.phase !== "idle") return s;
        return {
          text: "",
          thought: "",
          boost: null,
          stage: null,
          stageTrace: [],
          generationSteps: [],
          pending: null,
          failure: null,
        };
      }),
    dismiss: () => set({ failure: null }),
    enter: (saveId) => {
      if (get().saveId === saveId) return;
      generation += 1;
      clearPendingStream();
      unsubscribe?.();
      unsubscribe = null;
      // 结束的是前台订阅，不能代替玩家停止原存档的运行。
      finish("aborted");
      set({
        saveId,
        phase: "idle",
        stopping: false,
        turnId: null,
        text: "",
        thought: "",
        boost: null,
        stage: null,
        stageTrace: [],
        generationSteps: [],
        pending: null,
        failure: null,
        draft: loadSavedDraft(saveId),
      });
    },
    reconnect(saveId, view, refresh) {
      const { activeTurnId, checkpoint } = view;
      if (!activeTurnId || get().saveId !== saveId || get().phase !== "idle") return;
      const activeGeneration = ++generation;
      const current = () => generation === activeGeneration && get().saveId === saveId;
      const saved = checkpoint?.baseVersion === view.version ? checkpoint : undefined;
      const input = view.activeTurnInput ?? saved?.input;
      const regenerateFrom = view.activeRegenerateFrom ?? saved?.regenerateFrom;
      // 订阅会从头回放事件。既不提交新输入，也不把此时的输入框内容当作那一轮的草稿。
      get().clearTransient(saveId);
      set({ pending: input ? pendingFromCheckpoint({ input, regenerateFrom }) : null });
      progress = beginProgress("turn");
      follow(saveId, activeTurnId, refresh, current, null);
    },
    async submit(saveId, baseVersion, pending, refresh) {
      if (get().phase !== "idle" || get().saveId !== saveId) return;
      const activeGeneration = ++generation;
      const current = () => generation === activeGeneration && get().saveId === saveId;
      clearPendingStream();
      // 只清理本次实际发送且此后未编辑的草稿；选项、重连和下一步草稿都应保留。
      const draft = get().draft;
      const submittedDraft =
        pending.regenerateFrom === undefined &&
        pending.input.text === draft.text.trim() &&
        pending.input.mode === draft.mode &&
        pending.input.replyTo === draft.replyTo &&
        pending.input.travel?.to === draft.travel?.to &&
        pending.input.travel?.mode === draft.travel?.mode &&
        pending.input.travel?.vehicle === draft.travel?.vehicle &&
        Boolean(pending.input.sandevistan) === Boolean(draft.sandevistan)
          ? draft
          : null;
      set({
        phase: "submitting",
        stopping: false,
        pending,
        failure: null,
        text: "",
        thought: "",
        stage: {
          type: "stage",
          stage: "prepare",
          label: "提交行动",
          detail: "正在准备上下文",
          startedAt: Date.now(),
          local: true,
        },
        stageTrace: [],
        generationSteps: [],
        boost:
          pending.input.sandevistan === true
            ? { type: "boost", id: "pending", name: "斯安威斯坦" }
            : null,
      });
      // 上一次没收尾的（照理不会有）先算被顶掉，再开这一次
      finish("aborted");
      playSfx(pending.input.sandevistan === true ? "sandevistan" : "turnSubmit");
      progress = beginProgress("turn");
      const body = {
        requestId: newRequestId(),
        baseVersion,
        input: pending.input,
        ...(pending.regenerateFrom !== undefined ? { regenerateFrom: pending.regenerateFrom } : {}),
      };
      try {
        const result = await api.submit(saveId, body).catch((error: unknown) => {
          if (!(error instanceof ApiError) || error.status !== 409) throw error;
          const prompt = resumePrompt(error.body);
          if (!prompt) throw error;
          if (!current() || get().stopping || !window.confirm(prompt.message)) return null;
          if (!current() || get().stopping) return null;
          // 仅当玩家确认才原样回传，沿用本次 requestId；二次冲突交回现有拒绝流程。
          const approved: TurnRequest = { ...body, resumeConfirmation: prompt.confirmation };
          return api.submit(saveId, approved);
        });
        if (!current()) return;
        if (!result) {
          finish("stopped");
          set({ phase: "idle", stopping: false, pending: null, stage: null, boost: null });
          return;
        }
        if (result.kind === "started") {
          const shouldStop = get().stopping;
          follow(saveId, result.turnId, refresh, current, submittedDraft);
          if (shouldStop) await requestStop(saveId, result.turnId, activeGeneration);
          return;
        }
        await completeSavedTurn(saveId, refresh, current, submittedDraft);
      } catch (error) {
        if (!current()) return;
        if (
          error instanceof ApiError &&
          error.status === 409 &&
          typeof error.body.turnId === "string"
        ) {
          // 接管旧回合必须恢复它自己的输入和替换目标；当前草稿尚未提交。
          const original = TurnInputSchema.safeParse(error.body.input);
          const target = TurnRequestSchema.shape.regenerateFrom.safeParse(
            error.body.regenerateFrom,
          );
          if (!original.success || !target.success) {
            finish("rejected", "未能恢复上一轮的输入");
            set({
              phase: "idle",
              stopping: false,
              pending: null,
              boost: null,
              stage: null,
              stageTrace: [],
              failure: {
                kind: "rejected",
                message: "未能恢复上一轮的输入，请等待该轮结束后刷新。当前草稿已保留。",
                retryable: false,
              },
            });
            await refresh().catch(() => {});
            return;
          }
          // 本次提交未启动，排队的停止请求不应误杀另一个正在进行的回合。
          set({
            pending: pendingFromCheckpoint({ input: original.data, regenerateFrom: target.data }),
            boost: null,
            stopping: false,
            stage: null,
          });
          follow(saveId, error.body.turnId, refresh, current, null);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const kind: FailureKind =
          error instanceof ApiError && error.status === 503
            ? "unavailable"
            : error instanceof ApiError && error.status === 409
              ? "rejected"
              : "error";
        finish(kind, message);
        set({
          phase: "idle",
          stopping: false,
          stage: null,
          stageTrace: [],
          failure: { kind, message, retryable: kind === "error" },
        });
        if (kind === "rejected") await refresh().catch(() => {});
      }
    },
    async stop() {
      const { phase, saveId, turnId, stopping } = get();
      if (phase === "idle" || stopping || !saveId) return;
      flushPendingStream();
      set({ stopping: true });
      if (!turnId) return;
      await requestStop(saveId, turnId, generation);
    },
  };
});
