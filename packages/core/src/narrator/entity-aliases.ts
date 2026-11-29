/** 实体别名只忽略 Unicode 标点、空格与大小写，不做子串或编辑距离猜测。 */
export function foldEntityAlias(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, "");
}

/** 目录全名与末段常用简称；简称的歧义由调用方在完整目录中核对。 */
export function catalogNameAliases(name: string): readonly string[] {
  const parts = name.split(/[\s「」·・]/u).filter((part) => part.length >= 2);
  const tail = parts.length >= 2 ? parts.at(-1) : undefined;
  return tail && tail !== name ? [name, tail] : [name];
}
