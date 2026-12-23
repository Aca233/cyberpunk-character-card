import { isDeepStrictEqual } from "node:util";
import {
  applyRecordPatches,
  type NarratorTurn,
  parseModelJson,
  readExtractShape,
  type WorldState,
} from "@cp/core";
import type { Change, EvalCase } from "./case";
import { appliedChanges, proposedChanges } from "./changes";

/** 代码检查：不用模型，能直接判对错的项 */

export interface Finding {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

const finding = (name: string, problems: readonly string[]): Finding =>
  problems.length === 0 ? { name, ok: true } : { name, ok: false, detail: problems.join("；") };

/** 只看模块选择，不需要调模型 */
export function moduleFindings(c: EvalCase, modules: readonly string[]): Finding[] {
  const { require, forbid } = c.expect.modules;
  if (require.length === 0 && forbid.length === 0) return [];
  return [
    finding("规则模块", [
      ...require.filter((m) => !modules.includes(m)).map((m) => `缺少 ${m}`),
      ...forbid.filter((m) => modules.includes(m)).map((m) => `不该带 ${m}`),
    ]),
  ];
}

export function replayFinding(before: WorldState, turn: NarratorTurn): Finding {
  try {
    const replayed = applyRecordPatches(before, JSON.parse(JSON.stringify(turn.patches)));
    return finding(
      "本轮补丁重放",
      isDeepStrictEqual(replayed, turn.world) ? [] : ["补丁经 JSON 往返后重放与最终世界不同"],
    );
  } catch (error) {
    return finding("本轮补丁重放", [error instanceof Error ? error.message : String(error)]);
  }
}

function changeFinding(
  name: string,
  match: EvalCase["expect"]["extract"],
  actual: ReadonlySet<Change>,
) {
  return finding(name, [
    ...match.require.filter((k) => !actual.has(k)).map((k) => `缺少 ${k}`),
    ...match.forbid.filter((k) => actual.has(k)).map((k) => `不应出现 ${k}`),
  ]);
}

export function codeFindings(c: EvalCase, turn: NarratorTurn, before: WorldState): Finding[] {
  const out: Finding[] = [];
  out.push(
    finding("正文完整", [
      ...(turn.text.trim() === "" ? ["正文为空"] : []),
      ...(turn.draft ? [turn.unsettled ?? "正文仅保存为草稿，尚未完整生成"] : []),
    ]),
  );
  const { ooc, extract, applied } = c.expect;
  out.push(
    finding("场外问答", [
      ...(turn.ooc !== ooc
        ? [ooc ? "应当识别为场外提问" : "剧情请求不应作为场外问答跳过同步"]
        : []),
      ...(turn.ooc &&
      (turn.commands.length || turn.patches.length || !isDeepStrictEqual(before, turn.world))
        ? ["场外问答不应推进世界"]
        : []),
    ]),
  );
  out.push(finding("结算完整", turn.unsettled === undefined ? [] : [turn.unsettled]));
  out.push(
    finding(
      "逐条格式",
      turn.dropped.filter((d) => d.stage === "format").map((d) => `${d.where}：${d.reason}`),
    ),
  );
  out.push(
    finding(
      "业务校验",
      turn.dropped.filter((d) => d.stage !== "format").map((d) => `${d.where}：${d.reason}`),
    ),
  );

  const sync = turn.generationSteps.filter((step) => step.stage === "extract");
  if (ooc) {
    out.push(finding("场外不抽取", sync.length ? ["发生了状态同步请求"] : []));
  } else {
    const first = parseModelJson(sync[0]?.output ?? "");
    const parsed = first.ok ? readExtractShape(first.value) : undefined;
    if (!parsed?.ok || sync[0]?.status !== "complete") {
      out.push(
        finding("首抽", [
          parsed?.ok ? "首份同步未成功完成" : (parsed?.error ?? "未收到首份同步 JSON"),
        ]),
      );
    } else {
      out.push(
        changeFinding("首抽", extract, proposedChanges(before, parsed.extract.narrativeChanges)),
      );
    }
    const repairs = turn.generationSteps.filter((step) => step.stage === "repair");
    const extra = [...sync.slice(1), ...repairs];
    if (extra.length) {
      out.push(
        finding(
          "补查或修复",
          extra
            .filter((step) => step.status !== "complete")
            .map((step) => step.error ?? `${step.label}未完成`),
        ),
      );
    }
  }
  if (applied.require.length || applied.forbid.length) {
    out.push(changeFinding("最终世界差量", applied, appliedChanges(before, turn.world)));
  }
  out.push(replayFinding(before, turn));
  out.push(...moduleFindings(c, turn.modules));

  const text = c.expect.text;
  if (text.require.length > 0 || text.forbid.length > 0) {
    out.push(
      finding("正文", [
        ...text.require
          .filter((p) => !new RegExp(p, "u").test(turn.text))
          .map((p) => `没有出现 /${p}/`),
        ...text.forbid.flatMap((p) => {
          const hit = new RegExp(p, "u").exec(turn.text);
          return hit ? [`出现了「${hit[0]}」`] : [];
        }),
      ]),
    );
  }
  if (c.expect.maxChars !== undefined) {
    const n = [...turn.text].length;
    out.push(finding("篇幅", n > c.expect.maxChars ? [`${n} 字，超过 ${c.expect.maxChars}`] : []));
  }
  return out;
}
