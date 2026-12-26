import { sampleCharacters } from "@cp/content";
import { type CharacterCard, type StoredCharacter, StoredCharacterSchema } from "@cp/core";
import type { DocStore } from "./ports";
import { randomHex } from "./random";

const CHARACTER_ID = /^c-[a-z0-9-]{1,40}$/;
const SAMPLE_PREFIX = "sample-";
const FOLDER = "characters";

export interface CharacterEntry extends StoredCharacter {
  /** 示例角色：内容包里手写的，不能改也不能删 */
  readonly sample: boolean;
}

function sampleEntries(): CharacterEntry[] {
  return sampleCharacters.map((card, i) => ({
    id: `${SAMPLE_PREFIX}${i + 1}`,
    updatedAt: "",
    card,
    sample: true,
  }));
}

/** characters/<id>.json：玩家自己建的角色卡；存在哪由 DocStore 决定（文件或 IndexedDB） */
export class CharacterCorruptError extends Error {
  constructor(id: string, reason: string) {
    super(`角色卡 ${id} 无法读取：${reason}`);
  }
}

export class CharacterStore {
  constructor(private readonly docs: DocStore) {}

  private path(id: string): string {
    if (!CHARACTER_ID.test(id)) throw new Error(`角色 id 不合法：${id}`);
    return `${FOLDER}/${id}.json`;
  }

  async list(): Promise<CharacterEntry[]> {
    const { characters, damaged } = await this.scan();
    if (damaged.length) throw new Error(damaged.map((d) => d.reason).join("；"));
    return characters;
  }

  async scan() {
    const damaged: { id: string; reason: string }[] = [];
    const names = await this.docs.list(FOLDER);
    const own: CharacterEntry[] = [];
    for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
      const id = name.slice(0, -5);
      try {
        if (!CHARACTER_ID.test(id)) throw new CharacterCorruptError(id, "文件名不合法");
        const entry = await this.get(id);
        if (entry) own.push(entry);
      } catch (error) {
        if (!(error instanceof CharacterCorruptError)) throw error;
        damaged.push({ id, reason: error.message });
      }
    }
    own.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { characters: [...own, ...sampleEntries()], damaged };
  }

  raw(id: string) {
    return CHARACTER_ID.test(id) ? this.docs.read(this.path(id)) : undefined;
  }

  /** 不存在返回 undefined；损坏不能被误认作已删除。 */
  async get(id: string): Promise<CharacterEntry | undefined> {
    if (id.startsWith(SAMPLE_PREFIX)) return sampleEntries().find((e) => e.id === id);
    if (!CHARACTER_ID.test(id)) return undefined;
    const text = await this.docs.read(this.path(id));
    if (text === undefined) return undefined;
    try {
      const parsed = StoredCharacterSchema.safeParse(JSON.parse(text));
      if (!parsed.success)
        throw new CharacterCorruptError(
          id,
          `格式无效（${parsed.error.issues[0]?.path.join(".") || "根节点"}）`,
        );
      if (parsed.data.id !== id) throw new CharacterCorruptError(id, "文件名与卡内 ID 不一致");
      return { ...parsed.data, sample: false };
    } catch (error) {
      if (error instanceof SyntaxError) throw new CharacterCorruptError(id, "不是有效的 JSON");
      throw error;
    }
  }

  async save(id: string | undefined, card: CharacterCard, now: Date): Promise<CharacterEntry> {
    const stored: StoredCharacter = {
      id: id ?? `c-${now.getTime().toString(36)}-${randomHex(3)}`,
      updatedAt: now.toISOString(),
      card,
    };
    await this.docs.write(this.path(stored.id), `${JSON.stringify(stored, null, 2)}\n`);
    return { ...stored, sample: false };
  }

  async remove(id: string): Promise<boolean> {
    if (!CHARACTER_ID.test(id)) return false;
    return this.docs.remove(this.path(id));
  }
}
