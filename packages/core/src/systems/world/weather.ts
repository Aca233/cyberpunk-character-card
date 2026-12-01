import { normalizeDistrictId } from "../../district-laws";
import { periodOf } from "./apply";

/**
 * 天气：不存状态，按时间（每 6 小时一段 + 45 分钟平滑过渡窗口）、季节和城区由代码算，同一段时间同一片地方天气不变。
 * 本作改编：原作有晴、雨、雾、酸雨（污染雨）和恶土沙尘暴，各天气的比例和季节分布是自定的，试玩后再调
 */
export type Weather = "clear" | "cloudy" | "rain" | "fog" | "acidRain" | "sandstorm";

/** 一段天气多长（分钟） */
export const WEATHER_BLOCK = 360;
/** 剧烈天气切换时的自然过渡窗口（分钟）：避免 05:59 沙尘暴 → 06:00 瞬间晴空 */
export const WEATHER_TRANSITION_MINUTES = 45;

const NOTES: Readonly<Record<Weather, string>> = {
  clear: "天气好，视野开阔，远处也看得清",
  cloudy: "阴天，烟雾和低云压着楼顶",
  rain: "路面湿滑、霓虹倒影，雨声盖住脚步，远处看不清",
  fog: "浓雾能见度低，远程瞄准与远距观察受阻，近距潜行更易借雾脱身",
  acidRain:
    "酸雨刺痛皮肤、腐蚀无遮蔽漆面与外露接口；露天步行/骑行减速，无防护久留会引发皮肤灼痛与呼吸不适",
  sandstorm:
    "沙尘暴十米外能见度近乎归零，风沙磨损引擎并干扰光学扫描与远程瞄准；地面出行大幅减速，露天呼吸需面罩或封闭载具",
};

type Season = "wet" | "dry" | "mild";
type Region = "city" | "coast" | "badlands";

/** 各季节、各片区的权重 */
const TABLES: Readonly<
  Record<Region, Readonly<Record<Season, readonly (readonly [Weather, number])[]>>>
> = {
  city: {
    wet: [
      ["clear", 3],
      ["cloudy", 3],
      ["rain", 4],
      ["fog", 1],
      ["acidRain", 1],
    ],
    dry: [
      ["clear", 7],
      ["cloudy", 2],
      ["fog", 1],
    ],
    mild: [
      ["clear", 5],
      ["cloudy", 3],
      ["rain", 2],
      ["fog", 1],
      ["acidRain", 1],
    ],
  },
  coast: {
    wet: [
      ["clear", 2],
      ["cloudy", 3],
      ["rain", 4],
      ["fog", 3],
      ["acidRain", 1],
    ],
    dry: [
      ["clear", 6],
      ["cloudy", 2],
      ["fog", 3],
    ],
    mild: [
      ["clear", 4],
      ["cloudy", 3],
      ["rain", 2],
      ["fog", 3],
      ["acidRain", 1],
    ],
  },
  badlands: {
    wet: [
      ["clear", 4],
      ["cloudy", 3],
      ["rain", 2],
      ["sandstorm", 1],
    ],
    dry: [
      ["clear", 6],
      ["cloudy", 1],
      ["sandstorm", 3],
    ],
    mild: [
      ["clear", 5],
      ["cloudy", 2],
      ["rain", 1],
      ["sandstorm", 2],
    ],
  },
};

const COAST_IDS: ReadonlySet<string> = new Set(["pacifica", "dogtown"]);
const BADLANDS_IDS: ReadonlySet<string> = new Set(["badlands"]);

function seasonOf(minutes: number): Season {
  const month = new Date(minutes * 60000).getUTCMonth() + 1;
  if (month >= 11 || month <= 3) return "wet";
  if (month >= 6 && month <= 9) return "dry";
  return "mild";
}

function regionOf(district: string | null): Region {
  if (district === null) return "city";
  const normalized = normalizeDistrictId(district);
  if (normalized && BADLANDS_IDS.has(normalized)) return "badlands";
  if (normalized && COAST_IDS.has(normalized)) return "coast";
  if (district.includes("恶土")) return "badlands";
  if (district.includes("太平洲") || district.includes("狗镇")) return "coast";
  return "city";
}

/** 0 到 1 之间、由整数定下的数 */
function unit(n: number): number {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

const REGION_SEED: Readonly<Record<Region, number>> = { city: 0, coast: 1, badlands: 2 };

function blockWeather(block: number, region: Region, season: Season): Weather {
  const table = TABLES[region][season];
  const total = table.reduce((sum, [, w]) => sum + w, 0);
  let roll = unit(block * 3 + REGION_SEED[region]) * total;
  for (const [kind, w] of table) {
    roll -= w;
    if (roll < 0) return kind;
  }
  return "clear";
}

/** 晴空与沙尘暴/酸雨/大雨直接跳变时，块首过渡窗口先经过阴云/微尘过渡 */
function needsTransition(prev: Weather, curr: Weather): boolean {
  if (prev === curr) return false;
  const severe = (w: Weather) => w === "sandstorm" || w === "acidRain" || w === "rain";
  return (prev === "clear" && severe(curr)) || (severe(prev) && curr === "clear");
}

export function weatherKind(minutes: number, district: string | null): Weather {
  const region = regionOf(district);
  const block = Math.floor(minutes / WEATHER_BLOCK);
  const curr = blockWeather(block, region, seasonOf(minutes));
  const offset = minutes - block * WEATHER_BLOCK;
  if (offset < WEATHER_TRANSITION_MINUTES && block > 0) {
    const prev = blockWeather(block - 1, region, seasonOf(minutes - WEATHER_BLOCK));
    if (needsTransition(prev, curr)) return "cloudy";
  }
  return curr;
}

export function weatherAt(minutes: number, district: string | null) {
  const region = regionOf(district);
  const block = Math.floor(minutes / WEATHER_BLOCK);
  const curr = blockWeather(block, region, seasonOf(minutes));
  const offset = minutes - block * WEATHER_BLOCK;
  const inTransition =
    offset < WEATHER_TRANSITION_MINUTES &&
    block > 0 &&
    needsTransition(blockWeather(block - 1, region, seasonOf(minutes - WEATHER_BLOCK)), curr);
  const kind: Weather = inTransition ? "cloudy" : curr;
  const period = periodOf(minutes);
  const night = period === "night" || period === "dusk";
  const label =
    kind === "clear"
      ? night
        ? "晴夜"
        : "晴天"
      : { cloudy: "阴天", rain: "下雨", fog: "起雾", acidRain: "酸雨", sandstorm: "沙尘暴" }[kind];
  return {
    kind,
    label,
    note: NOTES[kind],
    /** 这段天气到几点（游戏分钟） */
    until: inTransition
      ? block * WEATHER_BLOCK + WEATHER_TRANSITION_MINUTES
      : (block + 1) * WEATHER_BLOCK,
  };
}
