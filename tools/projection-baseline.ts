/**
 * S1 投影拆分的验收：把 data/saves 下每个存档的玩家投影存成基准，改完再逐字比对。
 * 只读存档：不用 SaveStore（它读到半行会截断日志），自己读 meta、日志和快照，
 * 先在内存转换整包旧存档，再按当前 GameService.load 挑快照、重放与投影。
 *
 *   pnpm --filter @cp/tools exec tsx projection-baseline.ts          存基准
 *   pnpm --filter @cp/tools exec tsx projection-baseline.ts --check  和基准比对
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gameData } from "@cp/content";
import { pickSnapshot, projectState, replay } from "@cp/core";
import { readSaveBundle } from "./read-save";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SAVES = join(ROOT, "data", "saves");
const OUT = "/tmp/projection-baseline";
const check = process.argv.includes("--check");

function project(id: string): string {
  const dir = join(SAVES, id);
  const { records, snapshots } = readSaveBundle(dir);
  const snapshot = pickSnapshot(snapshots, records);
  if (!snapshot) throw new Error("存档缺少可重放的初始快照");
  const world = replay(snapshot, records);
  return `${JSON.stringify(projectState(world, records, gameData), null, 2)}\n`;
}

const ids = readdirSync(SAVES, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith("s-"))
  .map((e) => e.name)
  .sort();

mkdirSync(OUT, { recursive: true });
let failed = 0;
for (const id of ids) {
  const file = join(OUT, `${id}.json`);
  let text: string;
  try {
    text = project(id);
  } catch (error) {
    failed += 1;
    console.log(`✗ ${id} 投影出错：${error instanceof Error ? error.message : String(error)}`);
    continue;
  }
  if (!check) {
    writeFileSync(file, text);
    console.log(`存 ${id}（${text.length} 字符）`);
    continue;
  }
  if (!existsSync(file)) {
    failed += 1;
    console.log(`✗ ${id} 没有基准`);
    continue;
  }
  const before = readFileSync(file, "utf8");
  if (before === text) {
    console.log(`✓ ${id}`);
    continue;
  }
  failed += 1;
  writeFileSync(join(OUT, `${id}.after.json`), text);
  const a = before.split("\n");
  const b = text.split("\n");
  const at = a.findIndex((line, i) => line !== b[i]);
  console.log(`✗ ${id} 第 ${at + 1} 行起不同：\n  前 ${a[at] ?? "(无)"}\n  后 ${b[at] ?? "(无)"}`);
}
console.log(`${check ? "比对" : "存基准"}：${ids.length} 个存档，${failed} 个不通过`);
if (failed > 0) process.exitCode = 1;
