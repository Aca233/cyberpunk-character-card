import type { PublicProfile } from "../../api/client";

export const SAMPLING_KEYS = [
  "temperature",
  "topP",
  "topK",
  "frequencyPenalty",
  "presencePenalty",
  "seed",
] as const;

export type SamplingKey = (typeof SAMPLING_KEYS)[number];
export type SamplingInputs = Record<SamplingKey, string>;

interface SamplingField {
  readonly key: SamplingKey;
  readonly label: string;
  readonly range: string;
  readonly hint: string;
  readonly min: number;
  readonly max?: number;
  readonly exclusiveMax?: boolean;
  readonly integer?: boolean;
}

export function readSamplingInputs(
  profile?: Partial<Pick<PublicProfile, SamplingKey>>,
): SamplingInputs {
  return Object.fromEntries(
    SAMPLING_KEYS.map((key) => [key, profile?.[key]?.toString() ?? ""]),
  ) as SamplingInputs;
}

/** 这里只列出当前适配器实际发送的字段，不能把原生接口的参数误用在兼容接口上。 */
export function samplingFields(type: PublicProfile["type"]): readonly SamplingField[] {
  if (type === "sdwebui" || type === "comfyui" || type === "novelai") return [];
  const anthropic = type === "anthropic";
  const gemini = type === "gemini" || type === "vertex";
  const fields: SamplingField[] = [
    {
      key: "temperature",
      label: "温度 Temperature",
      range: anthropic ? "0–1" : "0–2",
      hint: "越高越发散，越低越集中。",
      min: 0,
      max: anthropic ? 1 : 2,
    },
    {
      key: "topP",
      label: "核采样 Top P",
      range: "0–1",
      hint: anthropic
        ? "与温度互斥；两项都填写时优先使用温度。"
        : "候选词的累计概率范围，通常与温度择一调整。",
      min: 0,
      max: 1,
    },
  ];
  if (anthropic) {
    fields.push({
      key: "topK",
      label: "候选数量 Top K",
      range: "正整数",
      hint: "只保留概率最高的 K 个候选词；需模型支持。",
      min: 1,
      integer: true,
    });
  } else {
    for (const [key, label, hint] of [
      ["frequencyPenalty", "频率惩罚 Frequency Penalty", "正值抑制频繁重复的词，负值鼓励重复。"],
      [
        "presencePenalty",
        "存在惩罚 Presence Penalty",
        "正值鼓励使用尚未出现的词，负值偏向已有用词。",
      ],
    ] as const) {
      fields.push({
        key,
        label,
        range: gemini ? "−2 ≤ 值 < 2" : "−2–2",
        hint,
        min: -2,
        max: 2,
        exclusiveMax: gemini,
      });
    }
    fields.push({
      key: "seed",
      label: "随机种子 Seed",
      range: "0–2147483647 的整数",
      hint: "用于尽量复现生成结果；固定种子也不保证正文完全相同。",
      min: 0,
      max: 2_147_483_647,
      integer: true,
    });
  }
  return fields;
}

export function parseSamplingInputs(
  inputs: SamplingInputs,
  type: PublicProfile["type"],
  previous?: PublicProfile,
): Partial<Record<SamplingKey, number | null>> {
  const patch: Partial<Record<SamplingKey, number | null>> = {};
  for (const field of samplingFields(type)) {
    const raw = inputs[field.key].trim();
    if (!raw) {
      if (previous?.[field.key] !== undefined) patch[field.key] = null;
      continue;
    }
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      (field.integer && !Number.isSafeInteger(value)) ||
      value < field.min ||
      (field.max !== undefined && (field.exclusiveMax ? value >= field.max : value > field.max))
    ) {
      throw new Error(`${field.label} 要填写${field.range}，或留空恢复默认。`);
    }
    patch[field.key] = value;
  }
  return patch;
}
