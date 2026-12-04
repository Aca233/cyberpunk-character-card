import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { PUBLIC } from "./manifest";

/**
 * pnpm thumbs：给 public/media/portraits 下的独立发布肖像生成列表用缩略图。
 *
 * 列表里几十张小头像如果都拉 864×1152 原图，浏览器要解码 112 张大图，显存和首屏都吃紧；
 * 这里按展示尺寸分两档，Portrait 组件按自身档位挑图，放大看（lightbox）时才用原图。
 *
 * 输出：public/media/portraits/thumb/{sm,lg}/{key}.webp，并在 manifest.json 每条里写 thumbs。
 * manifest 里原有的字段一律不动；thumbs 缺失或对不上时前端静默回落到原图，不报错。
 */

const PORTRAIT_DIR = join(PUBLIC, "media", "portraits");
const MANIFEST = join(PORTRAIT_DIR, "manifest.json");
const THUMB_DIR = join(PORTRAIT_DIR, "thumb");

/** 档位：sm 给 xs/sm/md 三档头像（最大 56×75），lg 给 lg/xl/hero 三档（最大 116×155） */
const TIERS = [
  { name: "sm", width: 192, height: 256 },
  { name: "lg", width: 384, height: 512 },
] as const;

type TierName = (typeof TIERS)[number]["name"];

interface ThumbEntry {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
}

interface ManifestPortrait {
  readonly name?: string;
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly sha256?: string;
  readonly variant?: string;
  readonly userSelectedAt?: string;
  readonly revision?: number;
  readonly thumbs?: Readonly<Partial<Record<TierName, ThumbEntry>>>;
}

interface PortraitManifest {
  readonly version: number;
  readonly style: string;
  readonly portraits: Record<string, ManifestPortrait>;
  readonly updatedAt?: string;
  readonly revision?: number;
  readonly userSelectionUpdatedAt?: string;
}

const JOBS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function main(): Promise<number> {
  let manifest: PortraitManifest;
  try {
    const raw: unknown = JSON.parse(await readFile(MANIFEST, "utf8"));
    if (!isRecord(raw) || !isRecord(raw.portraits)) {
      throw new Error("portraits 字段缺失");
    }
    manifest = raw as unknown as PortraitManifest;
  } catch (error) {
    console.error(`读不到 ${MANIFEST}：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const keys = Object.keys(manifest.portraits);
  if (keys.length === 0) {
    console.error("manifest.json 里没有肖像，跳过");
    return 1;
  }

  for (const tier of TIERS) await mkdir(join(THUMB_DIR, tier.name), { recursive: true });
  const written = new Set<string>();
  const problems: string[] = [];
  const next: Record<string, ManifestPortrait> = { ...manifest.portraits };
  let bytes = 0;

  let cursor = 0;
  const worker = async () => {
    while (cursor < keys.length) {
      const key = keys[cursor] as string;
      cursor += 1;
      const entry = manifest.portraits[key] as ManifestPortrait;
      const source = join(PORTRAIT_DIR, entry.file);
      try {
        await stat(source);
      } catch {
        problems.push(`${key}：缺少原图 ${entry.file}`);
        continue;
      }

      const thumbs: Partial<Record<TierName, ThumbEntry>> = {};
      for (const tier of TIERS) {
        // 相对路径写进 manifest，前端按 manifest.portraits[key].file 的同款规则拼 BASE
        const rel = `thumb/${tier.name}/${key}.webp`;
        const out = join(PORTRAIT_DIR, rel);
        written.add(resolve(out));
        try {
          const info = await sharp(source)
            .resize(tier.width, tier.height, { fit: "cover", position: "top" })
            .webp({ quality: 86, alphaQuality: 100, effort: 5 })
            .toFile(out);
          bytes += info.size;
          thumbs[tier.name] = {
            file: rel,
            width: info.width,
            height: info.height,
            sha256: sha256(await readFile(out)),
          };
        } catch (error) {
          problems.push(
            `${key} 的 ${tier.name} 档生成失败：${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      next[key] = { ...entry, thumbs };
    }
  };
  await Promise.all(Array.from({ length: JOBS }, worker));

  // 只删这次没写到的旧缩略图，原图不动
  let stale = 0;
  for (const entry of await readdir(THUMB_DIR, { recursive: true, withFileTypes: true })) {
    const path = resolve(entry.parentPath, entry.name);
    if (entry.isFile() && !written.has(path)) {
      await rm(path);
      stale += 1;
    }
  }

  const output: PortraitManifest = { ...manifest, portraits: next };
  await writeFile(MANIFEST, `${JSON.stringify(output, null, 2)}\n`);

  console.log(
    `生成 ${written.size} 张缩略图（${keys.length} 个肖像 × ${TIERS.length} 档），共 ${(
      bytes / 1024 / 1024
    ).toFixed(2)} MB`,
  );
  if (stale > 0) console.log(`删掉 ${stale} 个清单里已经没有的旧缩略图`);
  if (problems.length > 0) {
    console.error(`\n有问题 ${problems.length} 处：\n  ${problems.sort().join("\n  ")}`);
    return 1;
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
