import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { prepareSaveBundle, rawSaveRecords } from "../packages/runtime/src/save-migration";

/** 分析工具只在内存转换完整历史，不修改 data/saves 或替换原始快照。 */
export function readSaveBundle(dir: string) {
  const meta: unknown = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const records = rawSaveRecords(readFileSync(join(dir, "turns.jsonl"), "utf8"));
  const snapshotDir = join(dir, "snapshots");
  const snapshots = existsSync(snapshotDir)
    ? readdirSync(snapshotDir)
        .filter((file) => /^\d{8}\.json$/.test(file))
        .sort()
        .map((file): unknown => JSON.parse(readFileSync(join(snapshotDir, file), "utf8")))
    : [];
  const checkpointPath = join(dirname(dirname(dir)), "turn-checkpoints", `${basename(dir)}.json`);
  const checkpoint: unknown = existsSync(checkpointPath)
    ? JSON.parse(readFileSync(checkpointPath, "utf8"))
    : undefined;
  const bundle = prepareSaveBundle({
    meta,
    records,
    snapshots,
    ...(checkpoint !== undefined ? { checkpoint } : {}),
  });
  if (bundle.checkpoint && bundle.checkpoint.saveId !== basename(dir)) {
    throw new Error("未完成回合的断点属于其他存档，原始文件未改动");
  }
  return bundle;
}
