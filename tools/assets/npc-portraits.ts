import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { npcRules } from "@cp/core";
import { z } from "zod";
import { PUBLIC } from "./manifest";

const ImageSchema = z.object({
  file: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
});
const PortraitSchema = ImageSchema.extend({
  thumbs: z.object({ sm: ImageSchema, lg: ImageSchema }),
});
const PoolSchema = z.object({
  version: z.literal(1),
  total: z.literal(50),
  portraits: z.array(
    PortraitSchema.extend({
      id: z.string(),
      assetId: z.string(),
      pronoun: z.string(),
      age: z.number().int(),
      look: z.string(),
    }),
  ),
});
const ManifestSchema = z.object({
  version: z.literal(1),
  portraits: z.record(z.string(), z.unknown()),
});

/** 生成协议、公开图片目录与发布清单必须指向同一批头像，防止只改其中一份。 */
export async function checkNpcPortraits(): Promise<string[]> {
  const problems: string[] = [];
  const directory = join(PUBLIC, "media", "portraits");
  let poolRaw: unknown;
  let manifestRaw: unknown;
  try {
    const [poolText, manifestText] = await Promise.all([
      readFile(join(directory, "pool.json"), "utf8"),
      readFile(join(directory, "manifest.json"), "utf8"),
    ]);
    poolRaw = JSON.parse(poolText);
    manifestRaw = JSON.parse(manifestText);
  } catch {
    return ["NPC 肖像池：pool.json 或 manifest.json 缺失或不是合法 JSON"];
  }
  const pool = PoolSchema.safeParse(poolRaw);
  const manifest = ManifestSchema.safeParse(manifestRaw);
  if (!pool.success || !manifest.success) {
    return ["NPC 肖像池：pool.json 或 manifest.json 的图片、尺寸或哈希字段格式不正确"];
  }
  const catalog = npcRules.NPC_PORTRAIT_POOL;
  const ids: ReadonlySet<string> = new Set(catalog.map(({ id }) => id));
  const poolIds = new Set(pool.data.portraits.map(({ id }) => id));
  if (
    catalog.length !== 50 ||
    ids.size !== 50 ||
    pool.data.portraits.length !== 50 ||
    poolIds.size !== 50 ||
    [...poolIds].some((id) => !ids.has(id)) ||
    [...ids].some((id) => !poolIds.has(id))
  ) {
    problems.push("NPC 肖像池：代码目录与 pool.json 必须包含完全一致的 50 个唯一图片 id");
  }
  for (const portrait of catalog) {
    const source = pool.data.portraits.find(({ id }) => id === portrait.id);
    const published = PortraitSchema.safeParse(manifest.data.portraits[portrait.id]);
    if (!source || !published.success) {
      problems.push(`NPC 肖像 ${portrait.id}：pool.json 或 manifest.json 缺少有效条目`);
      continue;
    }
    if (
      source.assetId !== `portrait.generated.${portrait.id}` ||
      source.pronoun !== portrait.pronoun ||
      source.age !== portrait.age ||
      source.look !== portrait.look
    ) {
      problems.push(`NPC 肖像 ${portrait.id}：图片 id、代词、年龄或外貌与代码目录不一致`);
    }
    for (const tier of ["original", "sm", "lg"] as const) {
      const original = tier === "original" ? source : source.thumbs[tier];
      const image = tier === "original" ? published.data : published.data.thumbs[tier];
      const expected = `${tier === "original" ? "" : `thumb/${tier}/`}${portrait.id}.webp`;
      if (
        image.file !== expected ||
        original.file !== expected ||
        image.width !== original.width ||
        image.height !== original.height ||
        image.sha256 !== original.sha256
      ) {
        problems.push(`NPC 肖像 ${portrait.id} ${tier}：发布清单与图片池的路径、尺寸或哈希不一致`);
      }
      try {
        const file = await stat(join(directory, expected));
        if (!file.isFile() || file.size === 0) throw new Error("empty");
      } catch {
        problems.push(`NPC 肖像 ${portrait.id} ${tier}：图片文件缺失或为空`);
      }
    }
  }
  return problems;
}
