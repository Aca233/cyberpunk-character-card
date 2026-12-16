import { stateOf } from "../../domains";
import type { Threat, ViewContext } from "../../kernel/system";
import { deathKnown, NpcStateSchema } from "../npc";
import { openWarrants, pursuitLevelOf } from "./apply";
import { HeatStateSchema, PURSUIT_LABELS, WARRANT_SEVERITY_LABELS } from "./schema";

/** 警方交的威胁：当前街头布控一条、在逃露脸重罪档案一条、没了结的悬赏各一条 */
export function heatThreats({ world }: ViewContext): readonly Threat[] {
  const state = HeatStateSchema.parse(stateOf(world, "heat"));
  const result: Threat[] = [];
  const pursuit = pursuitLevelOf(state);
  const stars = Math.floor(state.stars);
  if (pursuit !== "none") {
    const last = state.recent.findLast((e) => e.delta > 0);
    const who = pursuit === "maxtac" ? "暴恐机动队" : pursuit === "netwatch" ? "网络监察" : "NCPD";
    const label = PURSUIT_LABELS[pursuit];
    result.push({
      id: "heat:ncpd",
      source: "heat",
      sourceLabel: who,
      who,
      level: Math.max(1, stars),
      reason: last ? `${label}，最近一件：${last.reason}` : label,
    });
  } else {
    const seriousWarrants = openWarrants(state).filter(
      (w) => w.identified && w.severity !== "misdemeanor",
    );
    if (seriousWarrants.length > 0) {
      const capital = seriousWarrants.some((w) => w.severity === "capital");
      const top = seriousWarrants[seriousWarrants.length - 1];
      result.push({
        id: "heat:warrant",
        source: "heat",
        sourceLabel: "在逃档案",
        who: "NCPD 通缉库",
        level: capital ? 4 : 3,
        reason: `在逃通缉档案（${WARRANT_SEVERITY_LABELS[top?.severity ?? "felony"]}｜已录入正脸）：${top?.reason ?? "重案在身"}；不遮面进入高安区、轻轨闸机或遭盘查将重新触发出警`,
      });
    }
  }
  const rawNpc = stateOf(world, "npc");
  const npcs = rawNpc ? NpcStateSchema.parse(rawNpc).npcs : {};
  for (const b of state.bounties) {
    if (b.resolvedAt !== null) continue;
    const hunterCard = b.hunter === null ? undefined : npcs[b.hunter];
    const visibleHunter =
      b.hunter !== null && hunterCard !== undefined && deathKnown(hunterCard) ? null : b.hunter;
    result.push({
      id: `heat:bounty:${b.id}`,
      source: "heat",
      sourceLabel: "悬赏",
      who: visibleHunter === null ? "悬赏" : "赏金猎人",
      level: visibleHunter === null ? 4 : 5,
      reason: `悬赏 ${b.reward} 欧元${b.reasons.length > 0 ? `：${b.reasons.join("；")}` : ""}${visibleHunter === null ? "" : "，赏金猎人已经找上来了"}`,
    });
  }
  return result;
}
