interface NpcPortraitBinding {
  readonly id: string;
  readonly portraitId: string | null;
}

let portraits: ReadonlyMap<string, string> = new Map();

/** 只同步人物卡已经保存的图片 id，让手机、商店、战斗等仅有 NPC id 的入口共用。 */
export function syncNpcPortraits(npcs: readonly NpcPortraitBinding[] | undefined): void {
  portraits = new Map(
    (npcs ?? []).flatMap((npc) => (npc.portraitId ? [[npc.id, npc.portraitId] as const] : [])),
  );
}

export function npcPortraitIdOf(id: string): string | undefined {
  return portraits.get(id);
}
