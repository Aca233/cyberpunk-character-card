import { PLAYER_SPEAKER_ID } from "@cp/core";
import type { View } from "./view";

/**
 * 说话卡片的说话人索引。
 *
 * 与 `view.ts` 的 `Speaker` 分开：`Speaker` 服务行内标记的分流（点了开档案还是开地图），
 * 这里是卡片头像要的另一组信息——代词、肖像、是否已故。两者互不干扰。
 */

type Npc = View["npcs"][number];

export type SpeechActor =
  | {
      readonly kind: "player";
      readonly name: string;
    }
  | {
      readonly kind: "npc";
      readonly id: string;
      readonly name: string;
      readonly pronoun: string;
      readonly portraitId: string | null;
      readonly alive: boolean;
      /** 点击头像开人物档案 */
      readonly npc: string;
    }
  | {
      /** 没有人物卡的说话人：广播、扩音器、路人；头像走首字占位 */
      readonly kind: "unknown";
      readonly name: string;
    };

/**
 * 按标记里写的标识找说话人：先按人物 id，再按名字或外号（模型偶尔会写名字而不是 id）。
 * 找不到就当没有人物卡的说话人，头像显示称呼的首字。
 */
export function resolveActor(
  actors: SpeechActorIndex,
  speaker: string,
  playerName: string | null,
): SpeechActor {
  const key = speaker.trim();
  if (key === PLAYER_SPEAKER_ID) {
    return { kind: "player", name: playerName ?? "你" };
  }
  const npc = actors.byId.get(key) ?? actors.byName.get(key);
  if (npc) {
    return {
      kind: "npc",
      id: npc.id,
      name: npc.name,
      pronoun: npc.pronoun,
      portraitId: npc.portraitId,
      alive: npc.alive,
      npc: npc.id,
    };
  }
  return { kind: "unknown", name: key };
}

export interface SpeechActorIndex {
  readonly byId: ReadonlyMap<string, Npc>;
  readonly byName: ReadonlyMap<string, Npc>;
}

export function speechActorsOf(view: View): SpeechActorIndex {
  const byId = new Map<string, Npc>();
  const byName = new Map<string, Npc>();
  for (const npc of view.npcs) {
    byId.set(npc.id, npc);
    // 同名的只认第一个，与 speakersOf 的去重规则一致
    if (!byName.has(npc.name)) byName.set(npc.name, npc);
    if (npc.alias && !byName.has(npc.alias)) byName.set(npc.alias, npc);
  }
  return { byId, byName };
}
