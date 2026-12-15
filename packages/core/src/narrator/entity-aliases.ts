export { foldEntityAlias } from "../shared/entity-ref";

/** 目录全名与末段常用简称；简称的歧义由调用方在完整目录中核对。 */
export function catalogNameAliases(name: string): readonly string[] {
  const parts = name.split(/[\s「」·・]/u).filter((part) => part.length >= 2);
  const tail = parts.length >= 2 ? parts.at(-1) : undefined;
  return tail && tail !== name ? [name, tail] : [name];
}
