import { ITEM_ART_CATALOG } from "../../shared/item-art";
import { NPC_PORTRAIT_POOL } from "../../shared/npc-portraits";
import { FULL_COMPACT_PORTRAIT_CATALOG } from "./world-catalog";

/** 物品配图按定稿关键词召回（含上限 15），新建/补全 NPC 在非紧窗口下提供全量精简 50 张肖像避免漏选。 */
export function extractArtGuides(
  text: string,
  items: boolean,
  people: boolean,
  compact = false,
): string[] {
  const terms = new Set([...text.matchAll(/(?=([㐀-鿿]{2}))/gu)].map((m) => m[1] ?? ""));
  const relevance = (label: string) => {
    let score = 0;
    for (let index = 1; index < label.length; index++) {
      if (terms.has(label.slice(index - 1, index + 1))) score++;
    }
    return score;
  };
  const rows: string[] = [];
  if (items || people) {
    const matches = compact
      ? []
      : ITEM_ART_CATALOG.map((entry) => ({
          entry,
          score: relevance(entry.label) + 10 * Number(text.includes(entry.label)),
        }))
          .filter(({ entry, score }) => score > 0 && entry.id !== "notify.inventory")
          .sort((a, b) => b.score - a.score)
          .slice(0, 15);
    rows.push(
      [
        "【物品配图目录】仅新建独立特殊物品时按外观选 art，常规目录物品自动带官方专图；缺合适图填 notify.inventory。",
        ...matches.map(({ entry }) => `${entry.id} ${entry.label}`),
      ].join("\n"),
    );
  }
  if (people) {
    if (!compact) {
      rows.push(FULL_COMPACT_PORTRAIT_CATALOG);
    } else {
      const matches = NPC_PORTRAIT_POOL.map((entry) => ({ entry, score: relevance(entry.look) }))
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8);
      rows.push(
        [
          "【NPC 可用肖像目录】新建成年真人按已知相貌选 portraitId；无匹配、非真人或未成年填 null。",
          ...matches.map(({ entry }) => `${entry.id} ${entry.look}`),
        ].join("\n"),
      );
    }
  }
  return rows;
}
