/** 供叙事上下文和人物投影共享的最小在场信息。 */
export interface NpcPresence {
  readonly alive: boolean;
  readonly following?: boolean | undefined;
  readonly lastSeenAt: number | null;
  /** 叙事使用实际地点；界面使用玩家最后确认的地点。 */
  readonly location: string | null;
}

export interface ScenePresence {
  readonly location: string | null;
  readonly sceneStartedAt: number;
}

/** 同行者始终在场；其他人物必须在本场见过且地点与玩家所在处一致。 */
export function isNpcOnStage(npc: NpcPresence, scene: ScenePresence): boolean {
  if (!npc.alive) return false;
  if (npc.following) return true;
  if (npc.lastSeenAt === null || npc.lastSeenAt < scene.sceneStartedAt) return false;
  return npc.location === scene.location;
}
