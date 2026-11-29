import type { GenerationStep } from "@cp/core";
import { memo, useEffect, useState } from "react";
import styles from "./generation-steps.module.css";

const STATUS_LABELS: Readonly<Record<GenerationStep["status"], string>> = {
  running: "进行中",
  complete: "已完成",
  error: "失败",
  blocked: "被拦截",
  stopped: "已停止",
};

function StepDuration({ step }: { readonly step: GenerationStep }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (step.status !== "running") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [step.status]);
  const seconds = Math.max(0, (step.finishedAt ?? now) - step.startedAt) / 1000;
  return <span className={styles.duration}>{seconds.toFixed(1)} 秒</span>;
}

function TextField({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <section className={styles.field} aria-label={label}>
      <h4 className={styles.fieldLabel}>{label}</h4>
      <pre className={styles.text}>{text}</pre>
    </section>
  );
}

const StepItem = memo(function StepItem({ step }: { readonly step: GenerationStep }) {
  const [open, setOpen] = useState(false);
  const hasModelReturn = step.model !== undefined || step.output !== undefined;
  return (
    <details
      className={styles.step}
      open={open}
      data-status={step.status}
      onToggle={(event) => {
        if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
      }}
    >
      <summary className={styles.stepSummary}>
        <span className={styles.arrow} aria-hidden>
          ▸
        </span>
        <span className={styles.label}>{step.label}</span>
        <span className={styles.status}>{STATUS_LABELS[step.status]}</span>
        {step.model && (
          <code className={styles.model} title={step.model}>
            {step.model}
          </code>
        )}
        <StepDuration step={step} />
      </summary>
      {open && (
        <div className={styles.stepBody}>
          {step.input !== undefined && <TextField label="输入" text={step.input} />}
          {hasModelReturn && (
            <TextField
              label="模型返回"
              text={
                step.output || (step.status === "running" ? "等待模型返回内容…" : "未返回文本内容")
              }
            />
          )}
          {step.thought && <TextField label="思考" text={step.thought} />}
          {step.result !== undefined && <TextField label="处理结果" text={step.result} />}
          {step.error && <TextField label="错误" text={step.error} />}
          {step.finishReason && (
            <p className={styles.finishReason}>结束原因：{step.finishReason}</p>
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

/** 过程文本仅在展开后挂载，所有模型内容按纯文本展示。 */
export const GenerationSteps = memo(function GenerationSteps({
  steps,
}: {
  readonly steps: readonly GenerationStep[];
}) {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  const completed = steps.filter((step) => step.status === "complete").length;
  return (
    <details
      className={styles.panel}
      open={open}
      onToggle={(event) => {
        if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
      }}
    >
      <summary className={styles.summary}>
        <span className={styles.arrow} aria-hidden>
          ▸
        </span>
        <span>生成过程与结果</span>
        <span className={styles.count}>
          {completed}/{steps.length} 已完成
        </span>
        <span className={styles.hint}>含后台信息</span>
      </summary>
      {open && (
        <div className={styles.steps}>
          {steps.map((step) => (
            <StepItem key={step.id} step={step} />
          ))}
        </div>
      )}
    </details>
  );
});
