import { ITEM_ART_CATALOG } from "../../shared/item-art";
import { NPC_PORTRAIT_POOL } from "../../shared/npc-portraits";

/** 只给出与定稿描述相关的候选，完整的合法 ID 集仍由领域 schema 核验。 */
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
          .slice(0, 10);
    rows.push(
      [
        "【物品配图目录】新物品 art 按已确认外观选择，缺少合适图时填 notify.inventory。已有配图沿用。",
        ...matches.map(({ entry }) => `${entry.id} ${entry.label}`),
      ].join("\n"),
    );
  }
  if (people) {
    const matches = compact
      ? []
      : NPC_PORTRAIT_POOL.map((entry) => ({ entry, score: relevance(entry.look) }))
          .filter((row) => row.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5);
    rows.push(
      [
        "【NPC 可用肖像目录】新建成年真人可按已知相貌选择 portraitId。无匹配、非真人或明确未成年填 null，程序按已定身份处理。已有肖像沿用。",
        ...matches.map(({ entry }) => `${entry.id} ${entry.look}`),
      ].join("\n"),
    );
  }
  return rows;
}
