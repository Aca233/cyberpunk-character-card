import type { AbortSignalLike, LlmClient, LlmMessage, LlmMessageImage } from "../kernel/ports";
import { PROSE_BLOCK_INFO } from "../schemas/character";
import { completeFinish, isLengthFinish } from "./completion";

export const APPEARANCE_LOOK_MAX = PROSE_BLOCK_INFO.look.max;
export const APPEARANCE_HINT_MAX = 200;

export interface DescribeAppearanceInput {
  readonly image: LlmMessageImage;
  readonly pronoun?: string | undefined;
  readonly hint?: string | undefined;
  readonly purpose?: "aux" | "narrator" | undefined;
}

export type DescribeAppearanceResult =
  | { readonly ok: true; readonly look: string }
  | { readonly ok: false; readonly error: string };

const SYSTEM_PROMPT = [
  "你是赛博朋克角色外貌档案录入员。观察单张人物参考图，用 60 到 " +
    `${APPEARANCE_LOOK_MAX}` +
    " 字的连贯简体中文，客观记录角色固定的物理外貌：大致视觉年龄、体态轮廓、脸型五官与神态、发型发色、瞳色或义眼、肤色、外露义体（接缝、镀层、接口、义肢）、伤疤、纹身、胡须或妆容。",
  "只写画面中实际可见的固定身体特征；忽略服装配饰、手持物件、光线构图与背景，也不推断出身性格或评价画风。直接输出纯中文段落，不加标题、列表或引号。",
].join("\n");

export function buildDescribeAppearanceMessages(
  input: DescribeAppearanceInput,
): readonly LlmMessage[] {
  const pronoun = input.pronoun?.trim();
  const hint = input.hint?.trim().slice(0, APPEARANCE_HINT_MAX);
  const lines = [
    "请仔细观察这张人物参考图，为角色卡生成一段客观、具体的中文物理外貌描写（不含衣着与背景）。",
    pronoun ? `角色人称代词：${pronoun}` : "",
    hint ? `玩家补充强调（结合画面一并体现）：${hint}` : "",
    `直接输出纯正文，不超过 ${APPEARANCE_LOOK_MAX} 字。`,
  ].filter(Boolean);

  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: lines.join("\n"),
      images: [input.image],
    },
  ];
}

function cleanLookText(raw: string): string {
  return raw
    .trim()
    .replace(/^```[a-zA-Z]*\s*/, "")
    .replace(/\s*```$/, "")
    .replace(/^["「『“]+|["」』”]+$/g, "")
    .replace(/^(?:外貌(?:描述|描写)?|体貌(?:描述|描写)?)[：:]\s*/, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * 调用支持视觉输入的模型，从单张参考图反推角色的物理外貌描写。
 * 遇到模型拦截、截断或空回复时直接返回失败原因，不静默兜底也不自动重试。
 */
export async function describeAppearanceFromImage(
  llm: LlmClient,
  input: DescribeAppearanceInput,
  signal?: AbortSignalLike,
): Promise<DescribeAppearanceResult> {
  let reply = "";
  let blockedReason: string | null = null;
  let finishReason: string | null = null;

  for await (const event of llm.stream(
    {
      purpose: input.purpose ?? "aux",
      messages: buildDescribeAppearanceMessages(input),
      temperature: 0.35,
      maxOutputTokens: 1024,
    },
    signal,
  )) {
    if (event.type === "text") reply += event.text;
    else if (event.type === "blocked") {
      blockedReason = event.reason;
      break;
    } else if (event.type === "done") {
      finishReason = event.finishReason;
    }
  }

  if (blockedReason !== null) {
    return { ok: false, error: `模型拦截了识图请求：${blockedReason}` };
  }
  if (finishReason === null) {
    return { ok: false, error: "识图回复未收到完整结束标记，请重试" };
  }
  if (isLengthFinish(finishReason)) {
    return {
      ok: false,
      error: "识图输出达到长度上限被截断，请检查模型的最大输出配置后重试",
    };
  }
  if (!completeFinish(finishReason)) {
    return { ok: false, error: `识图回复未正常结束（${finishReason || "未知原因"}），请重试` };
  }
  const cleaned = cleanLookText(reply);
  if (!cleaned) {
    return {
      ok: false,
      error: "模型没有返回有效的外貌描述，请确认所选模型支持图片识别（Vision）并重试",
    };
  }
  const look =
    cleaned.length > APPEARANCE_LOOK_MAX
      ? cleaned.slice(0, APPEARANCE_LOOK_MAX).replace(/[，、；：,;:]+$/, "")
      : cleaned;
  return { ok: true, look };
}
