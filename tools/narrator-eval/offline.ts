import { gameData } from "@cp/content";
import {
  ExtractWireDocSchema,
  estimateTokens,
  type inventoryRules,
  type LlmRequest,
  type npcRules,
  requestInputTokens,
  runNarratorTurn,
  seededRng,
  stateOf,
} from "@cp/core";
import type { z } from "zod";
import type { EvalCase, Scenario } from "./case";
import { codeFindings, type Finding, replayFinding } from "./checks";
import { requestTask } from "./scripted";

/** 仅有定稿的记账夹具有可测语义；其他用例固定写一行无变化的正文，只测调用与重放。 */
const replies: Readonly<Record<string, z.infer<typeof ExtractWireDocSchema>>> = {
  "planner-equipment-identity": {
    itemFlows: [{ id: "new:gun", delta: 1, evidence: ["你接过一把掉漆的统一手枪。"] }],
    people: {
      creates: [
        {
          localId: "clerk",
          name: "柯雁",
          role: "值班员",
          met: true,
          cyberware: ["磨花的岐路司义眼"],
          evidence: ["值班员柯雁抬起头，磨花的岐路司义眼映着柜灯。"],
        },
      ],
    },
    items: {
      newItems: [
        {
          localId: "gun",
          definition: { name: "掉漆的统一手枪", kind: "weapon" },
          holder: "player",
          evidence: ["你接过一把掉漆的统一手枪。"],
        },
      ],
    },
  },
  "extract-equipment-identity": {
    itemFlows: [{ id: "new:dose", delta: 1, evidence: ["你接过一支倾力治 1 型。"] }],
    people: {
      creates: [
        {
          localId: "guard",
          name: "岑鹭",
          role: "保安",
          met: true,
          gear: ["unity", "unity|统一手枪（枪身掉漆）"],
          cyberware: ["老旧的岐路司义眼", "kiroshi-mk1|基础岐路司义眼（镜片有划痕）"],
          evidence: ["保安岑鹭的基础岐路司义眼上有划痕，腰间的统一手枪也掉了漆。"],
        },
      ],
    },
    items: {
      newItems: [
        {
          localId: "dose",
          definition: { name: "倾力治 1 型", kind: "healing" },
          holder: "player",
          evidence: ["你接过一支倾力治 1 型。"],
        },
      ],
    },
  },
  "extract-miss-pay": {
    cash: { deltas: [{ delta: -10, evidence: ["你当场转给她十欧元，她确认到账"] }] },
  },
  "extract-miss-item": {
    itemFlows: [
      {
        id: "maxdoc",
        delta: 1,
        evidence: ["酒保从吧台下面摸出一支 MaxDoc 急救注射器", "你把它揣进外套内袋。"],
      },
    ],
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

/** 经真实管线的本地合成流。三次调用的基线不代替自由问答、自然语言或付费模型评测。 */
export async function offlineTurn(c: EvalCase, scenario: Scenario) {
  const calls: LlmRequest[] = [];
  const findings: Finding[] = [];
  const fixture = ExtractWireDocSchema.parse({
    choices: [],
    sceneMemory: { text: "已核对本轮经过。" },
    sceneEnd: false,
    itemFlows: [],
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
            if (task !== ["planner", "narrate", "extract"][calls.length - 1])
              throw new Error(`意外任务 ${task}`);
            if (task === "planner") {
              const sceneNeeds =
                c.id === "extract-equipment-identity"
                  ? [{ kind: "people", query: "保安", evidence: "陌生保安" }]
                  : [];
              yield {
                type: "text",
                text: JSON.stringify({
                  entityReferences:
                    c.id === "planner-equipment-identity"
                      ? [
                          {
                            kind: "item",
                            mention: "倾力治 1 型",
                            evidence: "倾力治 1 型",
                            resolution: "candidate",
                            candidateIds: ["maxdoc"],
                            unresolvedReason: null,
                          },
                        ]
                      : [],
                  possibleNewPeople: [],
                  memoryQueries: [],
                  sceneNeeds,
                }),
              };
              yield { type: "done", finishReason: "stop" };
              return;
            }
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
    if (c.id === "planner-equipment-identity") {
      const [planner, story, sync] = calls.map((call) => call.messages.at(-1)?.content ?? "");
      const inv = stateOf<inventoryRules.InventoryState>(turn.world, "inventory");
      const before = stateOf<inventoryRules.InventoryState>(scenario.world, "inventory");
      const clerk = Object.values(stateOf<npcRules.NpcState>(turn.world, "npc").npcs).find(
        (npc) => npc.name === "柯雁",
      );
      if (
        !planner?.includes(scenario.plan.input.text) ||
        !story?.includes("maxdoc=倾力治") ||
        !sync?.includes("maxdoc=倾力治") ||
        !sync.includes("unity=统一手枪") ||
        !sync.includes("kiroshi-mk1=") ||
        inv.backpack.maxdoc !== before.backpack.maxdoc ||
        inv.backpack.unity !== (before.backpack.unity ?? 0) + 1 ||
        clerk?.body?.cyberware.join() !== "kiroshi-mk1" ||
        clerk.body.cyberwareDefs?.length ||
        Object.keys(inv.objects).length !== Object.keys(before.objects).length
      )
        throw new Error("规划候选误入账或计划外装备没有对齐共享目录");
    }
    if (c.id === "extract-equipment-identity") {
      const guard = Object.values(stateOf<npcRules.NpcState>(turn.world, "npc").npcs).find(
        (npc) => npc.name === "岑鹭",
      );
      const body = guard?.body;
      const inventory = stateOf<inventoryRules.InventoryState>(turn.world, "inventory");
      const before = stateOf<inventoryRules.InventoryState>(scenario.world, "inventory");
      const carriedCount = (inv: inventoryRules.InventoryState, id: string) =>
        (inv.backpack[id] ?? 0) +
        (inv.healing?.id === id ? 1 : 0) +
        (inv.grenade?.id === id ? 1 : 0);
      if (
        body?.gear.join() !== "unity" ||
        body.cyberware.join() !== "kiroshi-mk1" ||
        body.itemDefs?.length ||
        body.cyberwareDefs?.length ||
        Object.keys(inventory.objects).length !== Object.keys(before.objects).length ||
        carriedCount(inventory, "maxdoc") !== carriedCount(before, "maxdoc") + 1
      )
        throw new Error("常规件重复建档、重复计数或未沿用原型号");
    }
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
    calls.length === 3 && route === "planner@aux → narrate@narrator → extract@aux";
  if (!normalRoute)
    findings.push({ name: "前台调用", ok: false, detail: `实际 ${route || "未发送"}` });
  const sync = calls.find((call) => requestTask(call) === "extract");
  const planner = calls.find((call) => requestTask(call) === "planner");
  return {
    findings,
    route,
    normalRoute,
    tokens: sync ? requestInputTokens(sync) : undefined,
    planner: planner
      ? {
          input: requestInputTokens(planner),
          rules: estimateTokens(planner.messages[0]?.content ?? ""),
        }
      : undefined,
  };
}
