import type { GenerationStep } from "@cp/core";
import { memo, useEffect, useMemo, useState } from "react";
import { api } from "../../api/client";
import styles from "./generation-steps.module.css";

type DisplayStep = Omit<GenerationStep, "status"> & {
  readonly status: GenerationStep["status"] | "unfinished";
};

const STATUS_LABELS: Readonly<Record<DisplayStep["status"], string>> = {
  running: "进行中",
  complete: "已完成",
  error: "失败",
  blocked: "被拦截",
  stopped: "已停止",
  unfinished: "未记录终态",
};

const STAGE_CHIPS: Readonly<Record<GenerationStep["stage"], string>> = {
  prepare: "准备",
  narrate: "正文",
  extract: "抽取",
  repair: "修复",
  offscreen: "推演",
  summary: "摘要",
  commit: "落盘",
};

function formatTokens(n: number): string {
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1000).toFixed(2).replace(/\.?0+$/, "")}K`;
  return String(n);
}

function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function cacheRateOf(
  inputTokens: number | undefined,
  cachedTokens: number | undefined,
): number | undefined {
  if (
    inputTokens === undefined ||
    inputTokens <= 0 ||
    cachedTokens === undefined ||
    cachedTokens < 0
  )
    return undefined;
  return Math.min(100, Math.round((cachedTokens / inputTokens) * 100));
}

function useLiveNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function StepDuration({ step }: { readonly step: DisplayStep }) {
  const now = useLiveNow(step.status === "running");
  if (step.finishedAt === undefined && step.status !== "running") return null;
  const ms = Math.max(0, (step.finishedAt ?? now) - step.startedAt);
  return <span className={styles.duration}>{formatSeconds(ms)}</span>;
}

function CopyButton({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  const onCopy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  };
  return (
    <button
      type="button"
      className={styles.copyBtn}
      onClick={onCopy}
      title="复制此段文本"
      aria-label="复制此段文本"
    >
      {copied ? "已复制" : "复制"}
    </button>
  );
}

function TextField({
  label,
  text,
  tone,
  collapsible,
}: {
  readonly label: string;
  readonly text: string;
  readonly tone?: "default" | "error" | "thought" | "result";
  readonly collapsible?: boolean;
}) {
  const [expanded, setExpanded] = useState(!collapsible);
  const charMeta = `${text.length.toLocaleString()} 字`;
  if (collapsible) {
    return (
      <details
        className={styles.inputDrawer}
        open={expanded}
        onToggle={(event) => {
          if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
        }}
      >
        <summary className={styles.drawerSummary}>
          <span className={styles.arrow} aria-hidden>
            ▸
          </span>
          <span className={styles.drawerTitle}>{label}</span>
          <span className={styles.charMeta}>{charMeta}</span>
          {expanded && (
            // biome-ignore lint/a11y/noStaticElementInteractions: stop summary toggle when clicking copy button
            <span
              className={styles.drawerActions}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <CopyButton text={text} />
            </span>
          )}
        </summary>
        {expanded && (
          <pre className={styles.text} data-tone={tone}>
            {text}
          </pre>
        )}
      </details>
    );
  }
  return (
    <section className={styles.field} aria-label={label}>
      <div className={styles.fieldHead}>
        <h4 className={styles.fieldLabel}>{label}</h4>
        <div className={styles.fieldTools}>
          <span className={styles.charMeta}>{charMeta}</span>
          <CopyButton text={text} />
        </div>
      </div>
      <pre className={styles.text} data-tone={tone}>
        {text}
      </pre>
    </section>
  );
}

function StepTelemetry({ step }: { readonly step: DisplayStep }) {
  const now = useLiveNow(step.status === "running");
  const totalMs = Math.max(0, (step.finishedAt ?? now) - step.startedAt);
  const usage = step.usage;
  const est = step.estimatedInputTokens;
  const cacheRate = cacheRateOf(usage?.inputTokens, usage?.cachedInputTokens);
  const hasTokens = usage !== undefined || est !== undefined;
  const hasTiming =
    step.firstEventMs !== undefined ||
    step.firstContentMs !== undefined ||
    step.firstThoughtMs !== undefined ||
    step.firstTextMs !== undefined;
  if (!hasTokens && !hasTiming) return null;

  const deltaPct =
    usage && est && est > 0 ? Math.round(((usage.inputTokens - est) / est) * 100) : undefined;
  const thinkWindowMs =
    step.firstThoughtMs !== undefined &&
    step.firstTextMs !== undefined &&
    step.firstThoughtMs <= step.firstTextMs
      ? Math.max(0, step.firstTextMs - step.firstThoughtMs)
      : undefined;

  return (
    <div className={styles.metricsGrid}>
      {hasTokens && (
        <div className={styles.metricCard}>
          <span className={styles.metricTitle}>输入 Token（实报 vs 估算）</span>
          <div className={styles.metricValueRow}>
            <strong className={styles.metricMain}>
              {usage ? usage.inputTokens.toLocaleString() : `~${(est ?? 0).toLocaleString()}`}
            </strong>
            {usage && est !== undefined && (
              <span className={styles.metricSub}>
                估 {est.toLocaleString()}
                {deltaPct !== undefined ? ` (${deltaPct >= 0 ? `+${deltaPct}` : deltaPct}%)` : ""}
              </span>
            )}
            {!usage && est !== undefined && <span className={styles.metricSub}>本地估算</span>}
          </div>
        </div>
      )}

      {usage !== undefined && (
        <div className={styles.metricCard}>
          <span className={styles.metricTitle}>输出 Token</span>
          <div className={styles.metricValueRow}>
            <strong className={styles.metricMain}>{usage.outputTokens.toLocaleString()}</strong>
            {usage.cacheWriteTokens !== undefined && usage.cacheWriteTokens > 0 && (
              <span className={styles.metricSub}>
                缓存写入 {formatTokens(usage.cacheWriteTokens)}
              </span>
            )}
          </div>
        </div>
      )}

      {usage !== undefined && (
        <div
          className={styles.metricCard}
          data-accent={cacheRate !== undefined ? "cache" : undefined}
        >
          <span className={styles.metricTitle}>前缀缓存命中</span>
          <div className={styles.metricValueRow}>
            <strong className={styles.metricMain}>
              {cacheRate !== undefined
                ? `${cacheRate}%`
                : usage.cachedInputTokens !== undefined
                  ? "已报告"
                  : "未知"}
            </strong>
            <span className={styles.metricSub}>
              {usage.cachedInputTokens !== undefined
                ? `${usage.cachedInputTokens.toLocaleString()} / ${usage.inputTokens.toLocaleString()}`
                : "上游未报告"}
            </span>
          </div>
          <div className={styles.cacheTrack} aria-hidden>
            <div className={styles.cacheFill} style={{ width: `${cacheRate ?? 0}%` }} />
          </div>
        </div>
      )}

      {hasTiming && (
        <div className={styles.metricCard}>
          <span className={styles.metricTitle}>响应时延拆分</span>
          <div className={styles.timingRows}>
            {step.firstEventMs !== undefined && (
              <span>
                首事件 <b>{formatSeconds(step.firstEventMs)}</b>
              </span>
            )}
            {step.firstThoughtMs !== undefined && (
              <span>
                首思考 <b>{formatSeconds(step.firstThoughtMs)}</b>
              </span>
            )}
            {step.firstTextMs !== undefined && (
              <span>
                首字 <b>{formatSeconds(step.firstTextMs)}</b>
              </span>
            )}
            {thinkWindowMs !== undefined && (
              <span>
                思考窗 <b>{formatSeconds(thinkWindowMs)}</b>
              </span>
            )}
            {(step.finishedAt !== undefined || step.status === "running") && (
              <span>
                总计 <b>{formatSeconds(totalMs)}</b>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const StepItem = memo(function StepItem({ step }: { readonly step: DisplayStep }) {
  const [open, setOpen] = useState(false);
  const hasModelReturn = step.model !== undefined || step.output !== undefined;
  const cacheRate = cacheRateOf(step.usage?.inputTokens, step.usage?.cachedInputTokens);

  return (
    <details
      className={styles.step}
      open={open}
      data-status={step.status}
      data-stage={step.stage}
      onToggle={(event) => {
        if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
      }}
    >
      <summary className={styles.stepSummary}>
        <span className={styles.stepLead}>
          <span className={styles.arrow} aria-hidden>
            ▸
          </span>
          <span className={styles.stageChip} data-stage={step.stage}>
            {STAGE_CHIPS[step.stage]}
          </span>
          <span className={styles.label}>{step.label}</span>
          <span className={styles.statusPill} data-status={step.status}>
            {STATUS_LABELS[step.status]}
          </span>
        </span>
        <span className={styles.stepMeta}>
          {step.model && (
            <code className={styles.model} title={step.model}>
              {step.model}
            </code>
          )}
          {step.firstTextMs !== undefined && (
            <span className={styles.metaChip} title="从发起请求到首个非思考文本的耗时">
              首字 {formatSeconds(step.firstTextMs)}
            </span>
          )}
          {step.usage ? (
            <span
              className={styles.metaChip}
              title={
                step.estimatedInputTokens !== undefined
                  ? `实报输入 ${step.usage.inputTokens}（估算 ${step.estimatedInputTokens}） / 输出 ${step.usage.outputTokens}`
                  : `实报输入 ${step.usage.inputTokens} / 输出 ${step.usage.outputTokens}`
              }
            >
              {formatTokens(step.usage.inputTokens)}→{formatTokens(step.usage.outputTokens)}
            </span>
          ) : step.estimatedInputTokens !== undefined ? (
            <span className={styles.metaChip} title="本地估算输入 token">
              估 {formatTokens(step.estimatedInputTokens)}
            </span>
          ) : null}
          {step.usage?.cachedInputTokens !== undefined && cacheRate !== undefined && (
            <span
              className={styles.cachePill}
              title={`前缀缓存命中 ${step.usage?.cachedInputTokens?.toLocaleString() ?? 0} tokens`}
            >
              缓存 {cacheRate}%
            </span>
          )}
          <StepDuration step={step} />
        </span>
      </summary>
      {open && (
        <div className={styles.stepBody}>
          <StepTelemetry step={step} />
          {step.error && <TextField label="错误" text={step.error} tone="error" />}
          {step.result !== undefined && (
            <TextField label="处理结果" text={step.result} tone="result" />
          )}
          {hasModelReturn && (
            <TextField
              label="模型返回"
              text={
                step.output || (step.status === "running" ? "等待模型返回内容…" : "未返回文本内容")
              }
            />
          )}
          {step.thought && (
            <TextField
              label="思考过程"
              text={step.thought}
              tone="thought"
              collapsible={step.thought.length > 600}
            />
          )}
          {step.input !== undefined && (
            <TextField label="应用层请求（provider 适配前）" text={step.input} collapsible />
          )}
          {step.finishReason && (
            <p className={styles.finishReason}>
              结束原因：<code>{step.finishReason}</code>
            </p>
          )}
          {!hasModelReturn &&
            step.input === undefined &&
            step.result === undefined &&
            !step.thought &&
            !step.error && (
              <p className={styles.empty}>
                {step.status === "running" ? "正在处理，完成后显示结果。" : "此步骤没有额外输出。"}
              </p>
            )}
        </div>
      )}
    </details>
  );
});

type StepSource =
  | { readonly steps: readonly GenerationStep[] }
  | { readonly saveId: string; readonly seq: number | "checkpoint" };

const EMPTY_STEPS: readonly GenerationStep[] = [];

/** 实时过程来自订阅；存档详情只在展开时读取，收起即释放，不在查询缓存中常驻整份上下文。 */
export const GenerationSteps = memo(function GenerationSteps(source: StepSource) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<readonly DisplayStep[] | string | null>(null);
  const saveId = "saveId" in source ? source.saveId : undefined;
  const seq = "seq" in source ? source.seq : undefined;
  useEffect(() => {
    if (!open || saveId === undefined || seq === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    const request =
      seq === "checkpoint"
        ? api.checkpointGeneration(saveId, signal)
        : api.context(saveId, seq, signal);
    void request.then(
      ({ generationSteps }) => {
        if (signal.aborted) return;
        // 存盘时还在执行不等于此刻正在运行，不能把离线时长计入模型耗时。
        setSaved(
          generationSteps?.length
            ? generationSteps.map((step) =>
                step.status === "running" ? { ...step, status: "unfinished" as const } : step,
              )
            : "未找到保存的生成过程。",
        );
      },
      (error: unknown) => {
        if (!signal.aborted)
          setSaved(
            `读取失败：${error instanceof Error ? error.message : String(error)}。收起后可重新展开。`,
          );
      },
    );
    return () => controller.abort();
  }, [open, saveId, seq]);
  const steps =
    "steps" in source
      ? source.steps
      : typeof saved === "string"
        ? EMPTY_STEPS
        : (saved ?? EMPTY_STEPS);
  const running = steps.some((step) => step.status === "running");
  const now = useLiveNow(running);

  const summary = useMemo(() => {
    let completed = 0;
    let hasError = false;
    let hasStopped = false;
    let missingEnd = false;
    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = 0;
    let actualIn = 0;
    let actualOut = 0;
    let cachedIn = 0;
    let cacheReportedSteps = 0;
    let cacheUnknownSteps = 0;
    let estIn = 0;
    let hasActual = false;

    for (const step of steps) {
      if (step.status === "complete") completed += 1;
      else if (step.status === "error" || step.status === "blocked") hasError = true;
      else if (step.status === "stopped") hasStopped = true;
      if (step.startedAt < minStart) minStart = step.startedAt;
      if (step.finishedAt === undefined && step.status !== "running") missingEnd = true;
      const end = step.finishedAt ?? now;
      if (end > maxEnd) maxEnd = end;
      if (step.usage) {
        hasActual = true;
        actualIn += step.usage.inputTokens;
        actualOut += step.usage.outputTokens;
        if (step.usage.cachedInputTokens !== undefined) {
          cacheReportedSteps += 1;
          cachedIn += step.usage.cachedInputTokens;
        } else {
          cacheUnknownSteps += 1;
        }
      } else if (step.input !== undefined) {
        cacheUnknownSteps += 1;
      }
      if (step.estimatedInputTokens !== undefined) {
        estIn += step.estimatedInputTokens;
      }
    }
    const overallStatus: DisplayStep["status"] = running
      ? "running"
      : hasError
        ? "error"
        : hasStopped
          ? "stopped"
          : completed === steps.length
            ? "complete"
            : "unfinished";
    const totalMs =
      !missingEnd && Number.isFinite(minStart) ? Math.max(0, maxEnd - minStart) : undefined;
    const cacheRate =
      cacheUnknownSteps === 0 && cacheReportedSteps > 0
        ? cacheRateOf(actualIn, cachedIn)
        : undefined;
    return {
      completed,
      overallStatus,
      totalMs,
      actualIn,
      actualOut,
      estIn,
      hasActual,
      cachedIn,
      cacheReportedSteps,
      cacheUnknownSteps,
      cacheRate,
    };
  }, [steps, running, now]);

  if (steps.length === 0 && "steps" in source) return null;

  return (
    <details
      className={styles.panel}
      data-status={steps.length > 0 ? summary.overallStatus : undefined}
      open={open}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) setSaved(null);
      }}
    >
      <summary className={styles.summary}>
        <span className={styles.summaryLead}>
          <span className={styles.arrow} aria-hidden>
            ▸
          </span>
          {steps.length > 0 && (
            <span className={styles.led} data-status={summary.overallStatus} aria-hidden />
          )}
          <span className={styles.summaryTitle}>
            {seq === "checkpoint" ? "断点生成过程与遥测" : "生成过程与遥测"}
          </span>
          {steps.length > 0 && (
            <span className={styles.countPill}>
              {summary.completed}/{steps.length}
            </span>
          )}
        </span>
        {steps.length > 0 && (
          <span className={styles.summaryMeta}>
            {summary.hasActual ? (
              <span
                className={styles.summaryChip}
                title={
                  summary.estIn > 0
                    ? `累计实报输入 ${summary.actualIn.toLocaleString()}（估算 ${summary.estIn.toLocaleString()}） · 输出 ${summary.actualOut.toLocaleString()}`
                    : `累计实报输入 ${summary.actualIn.toLocaleString()} · 输出 ${summary.actualOut.toLocaleString()}`
                }
              >
                入 {formatTokens(summary.actualIn)} · 出 {formatTokens(summary.actualOut)}
              </span>
            ) : summary.estIn > 0 ? (
              <span className={styles.summaryChip} title="本轮累计估算输入 token">
                估入 {formatTokens(summary.estIn)}
              </span>
            ) : null}
            {(summary.cacheReportedSteps > 0 || summary.cacheUnknownSteps > 0) && (
              <span
                className={styles.cachePill}
                title={`缓存命中实报 ${summary.cachedIn.toLocaleString()} tokens；${summary.cacheUnknownSteps} 个请求未报告缓存用量`}
              >
                {summary.cacheUnknownSteps > 0
                  ? summary.cacheReportedSteps > 0
                    ? `缓存部分已报 ${formatTokens(summary.cachedIn)}`
                    : "缓存用量未知"
                  : summary.cacheRate === undefined
                    ? "缓存比例未知"
                    : `缓存 ${summary.cacheRate}%`}
              </span>
            )}
            {summary.totalMs !== undefined && (
              <span className={styles.totalTime}>{formatSeconds(summary.totalMs)}</span>
            )}
          </span>
        )}
      </summary>
      {open && (
        <div className={styles.steps}>
          {steps.length === 0 && (
            <p className={styles.empty} role="status">
              {typeof saved === "string" ? saved : "正在读取生成过程…"}
            </p>
          )}
          {steps.map((step) => (
            <StepItem key={step.id} step={step} />
          ))}
        </div>
      )}
    </details>
  );
});
