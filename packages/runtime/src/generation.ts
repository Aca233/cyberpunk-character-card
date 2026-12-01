import type { GenerationStep, GenerationStepDelta, TurnEvent } from "@cp/core";
import { HIDDEN, redact } from "./config";

/** 保留跨 chunk 的密钥前缀，避免先把半个密钥发给页面。 */
class SafeTextStream {
  private pending = "";

  constructor(private readonly secrets: readonly string[]) {}

  append(text: string): string {
    this.pending += text;
    let output = "";
    let at = 0;
    while (at < this.pending.length) {
      const remaining = this.pending.slice(at);
      // 较短的完整密钥也可能只是更长密钥的前缀；先等下一帧确认边界。
      if (
        this.secrets.some(
          (secret) => secret.length > remaining.length && secret.startsWith(remaining),
        )
      ) {
        break;
      }
      const match = this.secrets.find((secret) => this.pending.startsWith(secret, at));
      if (match) {
        output += HIDDEN;
        at += match.length;
      } else {
        output += this.pending[at];
        at += 1;
      }
    }
    this.pending = this.pending.slice(at);
    return output;
  }

  finish(): string {
    // pending 只会保留可能的密钥前缀；截断或停止也不能把这段尾帧原样补发。
    const tail = this.pending === "" ? "" : HIDDEN;
    this.pending = "";
    return tail;
  }
}

/** 仅保存可观察的生成记录；不改变生成或结算结果。 */
export class GenerationTrace {
  private readonly steps = new Map<string, GenerationStep>();
  private readonly streams = new Map<string, SafeTextStream>();
  private readonly secrets: readonly string[];

  constructor(
    secrets: readonly string[],
    private readonly emit: (event: TurnEvent) => void,
  ) {
    this.secrets = secrets
      .filter((secret) => secret.length >= 4)
      .sort((a, b) => b.length - a.length);
  }

  snapshot(step: GenerationStep): void {
    const safe = Object.fromEntries(
      Object.entries(step).map(([key, value]) => [
        key,
        typeof value === "string"
          ? key === "output" || key === "thought"
            ? this.safeOutput(value)
            : redact(value, this.secrets)
          : value,
      ]),
    ) as GenerationStep;
    this.steps.set(safe.id, safe);
    if (safe.status !== "running") {
      this.streams.delete(`${safe.id}:output`);
      this.streams.delete(`${safe.id}:thought`);
    }
    this.emit({ type: "step", step: safe });
  }

  private safeOutput(text: string): string {
    const stream = new SafeTextStream(this.secrets);
    return stream.append(text) + stream.finish();
  }

  delta(delta: GenerationStepDelta): void {
    const step = this.steps.get(delta.id);
    if (step?.status !== "running") return;
    let text = "";
    if (delta.text !== "") {
      const key = `${delta.id}:${delta.channel}`;
      let stream = this.streams.get(key);
      if (!stream) {
        stream = new SafeTextStream(this.secrets);
        this.streams.set(key, stream);
      }
      text = stream.append(delta.text);
    }
    if (!text && delta.timing === undefined) return;
    this.steps.set(delta.id, {
      ...step,
      ...delta.timing,
      ...(text !== "" ? { [delta.channel]: (step[delta.channel] ?? "") + text } : {}),
    });
    this.emit({ type: "stepDelta", ...delta, text });
  }

  finish(status: "error" | "blocked" | "stopped", error?: string): void {
    for (const original of this.steps.values()) {
      if (original.status !== "running") continue;
      let step = original;
      for (const channel of ["output", "thought"] as const) {
        const tail = this.streams.get(`${step.id}:${channel}`)?.finish();
        if (tail) step = { ...step, [channel]: (step[channel] ?? "") + tail };
      }
      this.snapshot({
        ...step,
        status,
        finishedAt: Date.now(),
        ...(error ? { error } : {}),
      });
    }
  }

  values(): GenerationStep[] {
    return [...this.steps.values()];
  }
}
