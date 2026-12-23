import { gameData } from "@cp/content";
import {
  ExtractWireDocSchema,
  type LlmRequest,
  requestInputTokens,
  runNarratorTurn,
  seededRng,
} from "@cp/core";
import type { z } from "zod";
import type { EvalCase, Scenario } from "./case";
import { codeFindings, type Finding, replayFinding } from "./checks";
import { requestTask } from "./scripted";

/** 仅有定稿的记账夹具有可测语义；其他用例固定写一行无变化的正文，只测调用与重放。 */
const replies: Readonly<Record<string, z.infer<typeof ExtractWireDocSchema>>> = {
  "extract-miss-pay": {
    cash: { deltas: [{ delta: -10, evidence: ["你当场转给她十欧元，她确认到账"] }] },
  },
  "extract-miss-item": {
    items: {
      holdings: [
        {
          id: "maxdoc",
          quantityDelta: 1,
          evidence: ["酒保从吧台下面摸出一支 MaxDoc 急救注射器", "你把它揣进外套内袋。"],
        },
      ],
    },
  },
  "extract-miss-damage": {
    body: {
      newInjuries: [
        {
          localId: "nose",
          part: "face",
          tier: "graze",
          cause: "手肘砸伤鼻梁，流血",
          evidence: ["对方的手肘就砸了回来，正中你的脸。鼻梁一声闷响，血顺着嘴唇流下来"],
        },
      ],
    },
  },
};

/** 经真实管线的本地合成流。两次调用的基线不代替自由问答、自然语言或付费模型评测。 */
export async function offlineTurn(c: EvalCase, scenario: Scenario) {
  const calls: LlmRequest[] = [];
  const findings: Finding[] = [];
  const fixture = ExtractWireDocSchema.parse({
    choices: [],
    sceneMemory: { text: "已核对本轮经过。" },
    sceneEnd: false,
    ...replies[c.id],
  });
  const reply = JSON.stringify(fixture);
  const narrative = c.narrative ?? "你抬头看雨。";
  try {
    const result = await runNarratorTurn(
      {
        llm: {
          async *stream(request) {
            calls.push(request);
            const task = requestTask(request);
            if (task !== ["narrate", "extract"][calls.length - 1])
              throw new Error(`意外任务 ${task}`);
            if (task === "extract") {
              for (const schema of [
                request.responseFormat?.schema,
                request.responseFormat?.sparseSchema,
              ]) {
                const fields = schema?.properties;
                for (const key of Object.keys(fixture)) {
                  if (!fields || typeof fields !== "object" || !Object.hasOwn(fields, key))
                    throw new Error(`本次同步契约缺少固定回复字段 ${key}`);
                }
              }
            }
            yield { type: "text", text: task === "narrate" ? narrative : reply };
            yield { type: "done", finishReason: "stop" };
          },
        },
        rng: seededRng(1),
        deferOffscreen: true,
        contextWindow: 32_000,
        auxContextWindow: 32_000,
        data: gameData,
        opening: scenario.opening,
      },
      scenario.world,
      scenario.records,
      scenario.plan,
    );
    if (result.kind === "blocked") throw new Error(result.reason);
    const { turn } = result;
    if (
      turn.draft ||
      turn.unsettled !== undefined ||
      turn.ooc ||
      turn.text !== narrative ||
      turn.repairs > 0 ||
      turn.dropped.length > 0
    )
      throw new Error(turn.unsettled ?? "未正常完成固定剧情回合");
    if (c.narrative) findings.push(...codeFindings(c, turn, scenario.world));
    else findings.push(replayFinding(scenario.world, turn));
  } catch (error) {
    findings.push({
      name: "固定回复",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  const route = calls.map((call) => `${requestTask(call)}@${call.purpose}`).join(" → ");
  const normalRoute =
    calls.length === 2 &&
    calls[0]?.purpose === "narrator" &&
    requestTask(calls[0]) === "narrate" &&
    calls[1]?.purpose === "aux" &&
    requestTask(calls[1]) === "extract";
  if (!normalRoute)
    findings.push({ name: "前台调用", ok: false, detail: `实际 ${route || "未发送"}` });
  const sync = calls.find((call) => requestTask(call) === "extract");
  return { findings, route, normalRoute, tokens: sync ? requestInputTokens(sync) : undefined };
}
