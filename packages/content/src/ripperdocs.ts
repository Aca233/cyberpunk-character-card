import { cyberwareRules } from "@cp/core";
import { cyberware } from "./cyberware";
import { poiRipperdocs } from "./merchant-sites";

const bilateralIds = new Set(
  cyberware
    .filter((def) => {
      const arch = cyberwareRules.archetypeOf(cyberwareRules.resolveArchetypeId(def));
      if (!arch) return false;
      const n = arch.allowedNodes;
      return (
        (n.includes("left_eye") && n.includes("right_eye")) ||
        (n.includes("left_arm") && n.includes("right_arm")) ||
        (n.includes("left_leg") && n.includes("right_leg"))
      );
    })
    .map((c) => c.id),
);

function withBilateralStock<
  T extends {
    readonly shelf: readonly string[];
    readonly initialStock?: Record<string, number> | undefined;
  },
>(doc: T): T {
  const autoStock: Record<string, number> = {};
  for (const id of doc.shelf) {
    if (bilateralIds.has(id)) autoStock[id] = 2;
  }
  return {
    ...doc,
    initialStock: { ...autoStock, ...doc.initialStock },
  };
}

/**
 * 义体医生：维克多的货最全、价钱公道；歌舞伎市场查尔斯·巴克斯诊所便宜两成，但货来路不明。
 * 维克多肯赊账，查尔斯只收现钱；实际货物与服务条件以持续保存的诊所状态为准。
 */
export const ripperdocs = cyberwareRules.RipperdocListSchema.parse(
  [
    {
      id: "viktor",
      name: "维克多",
      keeperNpc: "viktor",
      location: "vik-clinic",
      note: "老派义体医生，手艺好、收价公道，不卖来路不明的货",
      shelf: cyberware.filter((c) => !c.iconic).map((c) => c.id),
      credit: 20000,
    },
    {
      id: "charles-bucks",
      name: "查尔斯·巴克斯",
      keeperNpc: "charles-bucks",
      location: "kabuki-market",
      note: "歌舞伎市场地下诊所义体医生，价低手快、不问来路，也不保修",
      priceFactor: 0.8,
      blackMarket: true,
      shelf: [
        "kiroshi-mk1",
        "kiroshi-mk2",
        "street-mod-optics",
        "militech-paraline",
        "biotech-sigma",
        "fuyutsuki-deck",
        "biodyne-deck",
        "raven-microcyber",
        "zetatech-sandevistan",
        "animals-berserk",
        "kerenzikov",
        "voice-modulator",
        "neural-translator",
        "audio-suite",
        "chemo-olfactory-filter",
        "jaw-stash-implant",
        "chroma-iris-overlay",
        "tactile-nerve-amp",
        "mr-studd",
        "midnight-lady",
        "synth-pheromone-glands",
        "chemskin-pigment",
        "light-tattoo-circuit",
        "subdermal-armor",
        "optical-camo",
        "smuggler-cavity",
        "toxin-cleanser",
        "smart-link",
        "tyger-claws-tattoo",
        "power-grip",
        "tool-hand-fingers",
        "hidden-personal-link",
        "concealed-razor-knuckles",
        "reinforced-tendons",
        "holster-calf-legs",
        "gorilla-arms",
        "electric-gorilla-arms",
        "mantis-blades",
        "thermal-mantis-blades",
        "monowire",
        "toxic-monowire",
        "tech-utility-arm",
        "thermal-arm-mod",
        "emp-arm-mod",
        "toxin-arm-mod",
        "shoulder-anchor-brace",
        "pelvic-skeleton-anchor",
        "subdermal-power-cell",
        "back-extra-arms-rig",
        "tailbone-mechanical-tail",
        "maelstrom-multi-optic",
        "industrial-fbc-chassis",
        "mr-studd-mk2",
        "midnight-lady-silk",
        "doll-sensory-tuner",
        "bd-pleasure-overlay",
        "threshold-remapper",
        "holo-tactile-link",
        "arousal-chroma-skin",
        "vocal-resonance-mod",
      ],
    },
    ...poiRipperdocs,
  ].map(withBilateralStock),
);
