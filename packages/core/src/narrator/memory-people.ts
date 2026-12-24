import { type Npc, npcNamesOf } from "../systems/npc";

/** 人物名只用于相关性；同名、同姓、同外号不能同时授予两人私聊引用权。 */
export function memoryPeople(npcs: readonly Npc[]) {
  const owners = new Map<string, string | null>();
  const ids = new Set(npcs.map((n) => n.id));
  for (const npc of npcs) {
    for (const name of npcNamesOf(npc)) {
      const previous = owners.get(name);
      owners.set(name, previous === undefined || previous === npc.id ? npc.id : null);
    }
  }
  return (text: string) => {
    const named = new Set<string>();
    const words = new Set(text.match(/[a-z0-9][a-z0-9_-]*/gi) ?? []);
    for (const word of words) if (ids.has(word)) named.add(word);
    let ambiguous = false;
    for (const [name, owner] of owners) {
      if (/^[a-z0-9_-]+$/i.test(name) ? !words.has(name) : !text.includes(name)) continue;
      if (owner === null) ambiguous = true;
      else named.add(owner);
    }
    return { named, ambiguous };
  };
}
