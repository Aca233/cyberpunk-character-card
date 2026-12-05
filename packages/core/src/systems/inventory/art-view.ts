import type { ItemDef } from "./schema";

/** 各处物品检视共用的图片与同类图匹配信息。 */
export function itemArtView(def: ItemDef | undefined) {
  return {
    art: def?.art ?? null,
    customImage: def?.customImage ?? null,
    category: def?.category ?? null,
    modSlot: def?.modSlot ?? null,
    suppressant: Boolean(def?.suppressant),
    chipContentId: def?.chipContentId ?? null,
    chipStorage: Boolean(def?.chipStorage),
    chipDevice: def?.chipDevice ?? null,
    braindanceDevice: def?.braindanceDevice ?? null,
  };
}

export type ItemArtView = ReturnType<typeof itemArtView>;
