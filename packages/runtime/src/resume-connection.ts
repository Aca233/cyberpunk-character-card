import {
  type PublicConnection,
  type ResumeConfirmation,
  type TurnCheckpoint,
  type TurnConnections,
  TurnConnectionsSchema,
} from "@cp/core";
import type { TextConnection } from "./providers/index";

/** 与 core 的本地重演分支一致；已完成抽取时，即使所有连接都被删除也允许提交。 */
export function localCheckpointReplay(cp?: TurnCheckpoint): boolean {
  return (
    cp?.stage === "extracted" ||
    (cp?.stage === "narrated" &&
      (cp.input.mode === "ooc" || cp.narrated?.narrative.startsWith("【场外回答】") === true))
  );
}

function describe({ profile }: TextConnection, actor: PublicConnection["actor"]) {
  return {
    actor,
    profileRef: profile.name,
    provider: profile.type,
    model: profile.model,
    contextWindow: profile.contextWindow,
    maxOutputTokens: profile.maxOutputTokens ?? null,
  };
}

/** 只从本轮实际连接取值，不使用客户端回传的快照。第三参使认领与后续补存保留已完成正文的原连接。 */
export function turnConnections(
  narrator: TextConnection | undefined,
  aux?: TextConnection,
  checkpoint?: TurnCheckpoint,
): TurnConnections | undefined {
  if (localCheckpointReplay(checkpoint)) return checkpoint?.connections;
  const story =
    checkpoint?.stage === "narrated"
      ? checkpoint.connections?.narrator
      : narrator && describe(narrator, "narrator");
  // resolveAuxiliary 在未指定辅助角色时原样返回 narrator；同名独立角色不等于共用。
  const helper = aux && describe(aux, aux === narrator ? "narrator" : "aux");
  if (!story && !helper) return undefined;
  return TurnConnectionsSchema.parse({
    ...(story ? { narrator: story } : {}),
    ...(helper ? { aux: helper } : {}),
  });
}

function same(a?: PublicConnection, b?: PublicConnection): boolean {
  if (!a || !b) return a === b;
  return (
    a.actor === b.actor &&
    a.profileRef === b.profileRef &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.contextWindow === b.contextWindow &&
    a.maxOutputTokens === b.maxOutputTokens
  );
}

function matches(a: TurnConnections | null, b: TurnConnections | null): boolean {
  return same(a?.narrator, b?.narrator) && same(a?.aux, b?.aux);
}

/** 在认领 CAS、hub.start 和任何外发之前调用。校验成功仅放行，更新快照须与认领同写。 */
export function checkResumeConnection(
  checkpoint: TurnCheckpoint | undefined,
  connections: TurnConnections | undefined,
  confirmation?: ResumeConfirmation,
): { status: 409 | 503; body: Record<string, unknown> } | undefined {
  if (!checkpoint) {
    if (!confirmation) return undefined;
    return {
      status: 409,
      body: { code: "checkpoint_missing", error: "原断点已不存在，未开始新回合。请刷新后再操作。" },
    };
  }
  if (checkpoint.stage === "extracted" || localCheckpointReplay(checkpoint)) return undefined;
  const needsStory = checkpoint.stage === "prepared";
  const needsAux = checkpoint.input.mode !== "ooc";
  const remaining = (snapshot?: TurnConnections): TurnConnections | null => {
    const narrator = needsStory && snapshot?.narrator;
    const aux = needsAux && snapshot?.aux;
    if (!narrator && !aux) return null;
    return { ...(narrator ? { narrator } : {}), ...(aux ? { aux } : {}) };
  };
  const previous = remaining(checkpoint.connections);
  const current = remaining(connections);
  if (!current || (needsStory && !current.narrator) || (needsAux && !current.aux)) {
    return {
      status: 503,
      body: {
        code: "checkpoint_connection_unavailable",
        error: "继续回合需要的模型连接不可用，请先检查设置。",
      },
    };
  }
  if (!confirmation && matches(previous, current)) return undefined;
  const { turnId, updatedAt, stage } = checkpoint;
  if (
    confirmation &&
    confirmation.turnId === turnId &&
    confirmation.updatedAt === updatedAt &&
    confirmation.stage === stage &&
    matches(confirmation.previous, previous) &&
    matches(confirmation.current, current)
  )
    return undefined;
  const expected: ResumeConfirmation = { turnId, updatedAt, stage, previous, current };
  return {
    status: 409,
    body: {
      code: "checkpoint_connection_changed",
      error: "断点连接已变化或原连接未知，继续前需要确认。尚未发送模型请求。",
      confirmation: expected,
    },
  };
}
