import { existsSync, realpathSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import * as ast from "typescript/unstable/ast";
import { API, type Project, SymbolFlags } from "typescript/unstable/sync";

const normalize = (file: string) => {
  const absolute = resolve(file);
  const path = existsSync(absolute) ? realpathSync(absolute) : absolute;
  const normalized = path.replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
};

function walk(node: ast.Node, visit: (node: ast.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function nameOf(node: ast.Node | undefined): string | undefined {
  if (node && (ast.isIdentifier(node) || ast.isStringLiteralLikeNode(node))) return node.text;
  if (node && ast.isComputedPropertyName(node)) return nameOf(node.expression);
  return undefined;
}

interface Dependency {
  readonly node: ast.Node;
  readonly target: ast.Node | undefined;
  readonly typeOnly: boolean;
}

function dependencies(source: ast.SourceFile): Dependency[] {
  const out: Dependency[] = [];
  walk(source, (node) => {
    if (ast.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause?.phaseModifier === ast.SyntaxKind.TypeKeyword ||
        (clause?.name === undefined &&
          bindings !== undefined &&
          ast.isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((entry) => entry.isTypeOnly));
      out.push({ node, target: node.moduleSpecifier, typeOnly });
    } else if (ast.isExportDeclaration(node) && node.moduleSpecifier) {
      out.push({ node, target: node.moduleSpecifier, typeOnly: node.isTypeOnly });
    } else if (ast.isImportTypeNode(node)) {
      const target = ast.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
      out.push({ node, target, typeOnly: true });
    } else if (ast.isImportEqualsDeclaration(node)) {
      const target = ast.isExternalModuleReference(node.moduleReference)
        ? node.moduleReference.expression
        : undefined;
      out.push({ node, target, typeOnly: node.isTypeOnly });
    } else if (
      ast.isCallExpression(node) &&
      (node.expression.kind === ast.SyntaxKind.ImportKeyword ||
        (ast.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      out.push({ node, target: node.arguments[0], typeOnly: false });
    }
  });
  return out;
}

/** Persistent architecture gate; overlays let offline checks exercise rejected code without writes. */
export function architectureBoundaryIssues(
  root: string,
  overlays: Readonly<Record<string, string>> = {},
): readonly string[] {
  const files = new Map(Object.entries(overlays).map(([file, text]) => [normalize(file), text]));
  const api = new API({
    cwd: root,
    ...(files.size > 0
      ? {
          fs: {
            readFile: (file: string) => files.get(normalize(file)),
            fileExists: (file: string) => (files.has(normalize(file)) ? true : undefined),
          },
        }
      : {}),
  });
  try {
    const snapshot = api.updateSnapshot({
      openProjects: [resolve(root, "packages/core/tsconfig.json")],
    });
    try {
      const project = snapshot.getProjects()[0];
      if (!project) return ["架构边界：无法加载 core TypeScript 项目"];
      return checkProject(root, project);
    } finally {
      snapshot.dispose();
    }
  } finally {
    api.close();
  }
}

function checkProject(root: string, project: Project): readonly string[] {
  const core = normalize(resolve(root, "packages/core/src"));
  const domain = `${core}/domains/`;
  const semantic = `${core}/narrator/semantic/`;
  // 仅共享纯数据的图片 ID 词表；模型协议仍不依赖领域 schema 或运行时注册表。
  const semanticCatalogs = new Set([`${core}/shared/item-art.ts`]);
  const sources = new Map<string, ast.SourceFile>();
  for (const file of project.program.getSourceFileNames()) {
    if (!normalize(file).startsWith(`${core}/`)) continue;
    const source = project.program.getSourceFile(file);
    if (source) sources.set(normalize(file), source);
  }
  const issues = new Set<string>();
  const report = (node: ast.Node, message: string) => {
    const source = node.getSourceFile();
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    issues.add(
      `架构边界 ${relative(root, source.fileName).replaceAll("\\", "/")}:${line + 1}：${message}`,
    );
  };
  const resolveTarget = (source: ast.SourceFile, target: ast.Node): string | undefined => {
    const symbol = project.checker.getSymbolAtLocation(target);
    const declaration = symbol?.declarations[0]?.resolve();
    if (declaration) return normalize(declaration.getSourceFile().fileName);
    const text = nameOf(target);
    if (!text?.startsWith(".")) return undefined;
    const path = resolve(dirname(source.fileName), text);
    return [path, `${path}.ts`, resolve(path, "index.ts")]
      .map(normalize)
      .find((candidate) => sources.has(candidate));
  };
  const contract = (file: string) =>
    /^systems\/[^/]+\/schema\.ts$/.test(file.slice(core.length + 1)) ||
    file.startsWith(`${core}/schemas/`) ||
    file.startsWith(`${core}/shared/`);
  const checked = new Set<string>();
  const checkImports = (source: ast.SourceFile, kind: "semantic" | "domain") => {
    const key = `${kind}:${normalize(source.fileName)}`;
    if (checked.has(key)) return;
    checked.add(key);
    for (const reference of source.referencedFiles) {
      report(source, `不得用三斜线引用绕过 ${kind} 模块边界：${reference.fileName}`);
    }
    for (const edge of dependencies(source)) {
      const specifier = nameOf(edge.target);
      if (!specifier || !edge.target) {
        report(edge.node, `${kind} 不允许不可静态解析的模块加载`);
        continue;
      }
      if (specifier === "zod" || (kind === "domain" && specifier === "immer")) continue;
      const target = resolveTarget(source, edge.target);
      const allowed =
        specifier.startsWith(".") &&
        target !== undefined &&
        (kind === "semantic"
          ? target.startsWith(semantic) || semanticCatalogs.has(target)
          : target.startsWith(domain) ||
            contract(target) ||
            (edge.typeOnly &&
              (target === `${core}/kernel/world.ts` || target === `${core}/kernel/query.ts`)));
      if (!allowed) {
        report(edge.node, `${kind} 禁止依赖 ${specifier}`);
        continue;
      }
      const next = target && sources.get(target);
      if (next && !(edge.typeOnly && target?.startsWith(`${core}/kernel/`))) {
        checkImports(next, kind);
      }
    }
  };
  for (const [file, source] of sources) {
    if (file.startsWith(semantic)) checkImports(source, "semantic");
    if (file.startsWith(domain)) checkImports(source, "domain");
  }

  const visited = new Set<ast.Node>();
  const symbolCache = new Set<number>();
  const roots: ast.Node[] = [];
  const propertyKey = (node: ast.Node | undefined): string | undefined => {
    if (!node) return undefined;
    if (ast.isStringLiteralLikeNode(node)) return node.text;
    if (ast.isParenthesizedExpression(node)) return propertyKey(node.expression);
    if (ast.isBinaryExpression(node) && node.operatorToken.kind === ast.SyntaxKind.PlusToken) {
      const a = propertyKey(node.left);
      const b = propertyKey(node.right);
      return a !== undefined && b !== undefined ? a + b : undefined;
    }
    if (ast.isIdentifier(node)) {
      const type = project.checker.getTypeAtLocation(node);
      if (type && "value" in type && typeof type.value === "string") return type.value;
    }
    return undefined;
  };
  const memberName = (node: ast.Node) =>
    ast.isComputedPropertyName(node) ? propertyKey(node.expression) : nameOf(node);
  const moduleBinding = (
    input: ast.Node,
    seen = new Set<ast.Node>(),
  ): ast.VariableDeclaration | undefined => {
    if (seen.has(input)) return undefined;
    seen.add(input);
    if (
      ast.isPropertyAccessExpression(input) ||
      ast.isElementAccessExpression(input) ||
      ast.isParenthesizedExpression(input) ||
      ast.isAsExpression(input) ||
      ast.isNonNullExpression(input)
    ) {
      return moduleBinding(input.expression, seen);
    }
    if (!ast.isIdentifier(input)) return undefined;
    let symbol = project.checker.getSymbolAtLocation(input);
    if (!symbol) return undefined;
    if (symbol.flags & SymbolFlags.Alias) symbol = project.checker.getAliasedSymbol(symbol);
    const declaration = symbol.valueDeclaration?.resolve();
    if (!declaration) return undefined;
    if (ast.isVariableDeclaration(declaration)) {
      if (
        ast.isVariableDeclarationList(declaration.parent) &&
        ast.isVariableStatement(declaration.parent.parent) &&
        ast.isSourceFile(declaration.parent.parent.parent)
      ) {
        return declaration;
      }
      if (declaration.initializer) return moduleBinding(declaration.initializer, seen);
    }
    if (ast.isBindingElement(declaration)) {
      const variable = declaration.parent.parent;
      if (ast.isVariableDeclaration(variable) && variable.initializer) {
        return moduleBinding(variable.initializer, seen);
      }
    }
    return undefined;
  };
  for (const [file, source] of sources) {
    if (!file.startsWith(domain)) continue;
    walk(source, (node) => {
      if (
        ((ast.isMethodDeclaration(node) || ast.isGetAccessorDeclaration(node)) &&
          node.body &&
          memberName(node.name) === "reduce") ||
        (ast.isPropertyAssignment(node) && memberName(node.name) === "reduce") ||
        (ast.isShorthandPropertyAssignment(node) && memberName(node.name) === "reduce")
      ) {
        roots.push(node);
      } else if (
        ast.isMethodDeclaration(node) &&
        node.body &&
        ast.isComputedPropertyName(node.name) &&
        memberName(node.name) === undefined
      ) {
        report(node, "领域方法名称必须静态确定，以便检查 reducer 闭包");
      }
    });
  }
  const follow = (node: ast.Node): void => {
    if (visited.has(node)) return;
    visited.add(node);
    const references: ast.Node[] = [];
    walk(node, (entry) => {
      if (
        ast.isIdentifier(entry) ||
        (ast.isStringLiteralLikeNode(entry) && ast.isElementAccessExpression(entry.parent))
      ) {
        references.push(entry);
      }
      if (
        (ast.isPropertyAccessExpression(entry) && entry.name.text === "slices") ||
        (ast.isElementAccessExpression(entry) &&
          propertyKey(entry.argumentExpression) === "slices") ||
        (ast.isBindingElement(entry) && nameOf(entry.propertyName ?? entry.name) === "slices") ||
        (ast.isStringLiteralLikeNode(entry) && entry.text === "slices")
      ) {
        report(entry, "领域 reducer 闭包不得读取世界 slices");
      }
      if (entry.kind === ast.SyntaxKind.ThisKeyword) {
        report(entry, "领域 reducer 必须通过显式参数读取输入，不得捕获 this");
      }
      let write: ast.Node | undefined;
      if (ast.isBinaryExpression(entry) && ast.isAssignmentOperator(entry.operatorToken.kind)) {
        write = entry.left;
      } else if (
        ast.isPostfixUnaryExpression(entry) ||
        (ast.isPrefixUnaryExpression(entry) &&
          [ast.SyntaxKind.PlusPlusToken, ast.SyntaxKind.MinusMinusToken].includes(entry.operator))
      ) {
        write = entry.operand;
      } else if (ast.isDeleteExpression(entry)) {
        write = entry.expression;
      } else if (ast.isCallExpression(entry) && ast.isPropertyAccessExpression(entry.expression)) {
        const method = entry.expression.name.text;
        if (
          [
            "set",
            "add",
            "delete",
            "clear",
            "push",
            "pop",
            "shift",
            "unshift",
            "splice",
            "sort",
            "reverse",
            "copyWithin",
            "fill",
          ].includes(method)
        ) {
          write = entry.expression.expression;
        } else if (
          (entry.expression.expression.getText() === "Object" && method === "assign") ||
          (entry.expression.expression.getText() === "Reflect" && method === "set")
        ) {
          write = entry.arguments[0];
        }
      }
      const captured = write && moduleBinding(write);
      // A WeakSet can memoize validated immutable identities without storing world facts.
      // Its validation/immutability invariant remains covered by the domain behavior checks.
      const identityCache =
        captured?.initializer &&
        ast.isNewExpression(captured.initializer) &&
        nameOf(captured.initializer.expression) === "WeakSet";
      if (captured && !identityCache) {
        report(entry, "领域 reducer 不得修改捕获的模块状态（包括 const 容器与局部别名）");
      }
      if (
        ast.isCallExpression(entry) &&
        (entry.expression.kind === ast.SyntaxKind.ImportKeyword ||
          (ast.isIdentifier(entry.expression) &&
            ["require", "eval", "Function"].includes(entry.expression.text)) ||
          (ast.isPropertyAccessExpression(entry.expression) &&
            entry.expression.expression.getText() === "Reflect" &&
            (entry.expression.name.text === "get"
              ? propertyKey(entry.arguments[1]) === "slices"
              : ["apply", "construct"].includes(entry.expression.name.text))))
      ) {
        report(entry, "领域 reducer 不允许动态加载、执行或反射读取");
      }
    });
    const symbols = project.checker.getSymbolAtLocation(references);
    for (let index = 0; index < references.length; index++) {
      const identifier = references[index];
      let symbol = symbols[index];
      if (!identifier || !symbol) continue;
      if (symbol.flags & SymbolFlags.Alias) symbol = project.checker.getAliasedSymbol(symbol);
      if (symbolCache.has(symbol.id)) continue;
      symbolCache.add(symbol.id);
      if (
        [
          "globalThis",
          "window",
          "document",
          "process",
          "fetch",
          "Date",
          "Function",
          "eval",
        ].includes(symbol.name) &&
        symbol.declarations.every((handle) => {
          const declaration = handle.resolve();
          return (
            !declaration || !normalize(declaration.getSourceFile().fileName).startsWith(`${core}/`)
          );
        })
      ) {
        report(identifier, `领域 reducer 不得读取外部全局能力 ${symbol.name}`);
      }
      for (const handle of symbol.declarations) {
        const declaration = handle.resolve();
        if (!declaration) continue;
        const file = normalize(declaration.getSourceFile().fileName);
        if (!file.startsWith(`${core}/`)) {
          if (symbol.name === "random") {
            report(identifier, `领域 reducer 不得读取外部全局能力 ${symbol.name}`);
          }
          continue;
        }
        if (["stateOf", "WorldState", "WorldReadModel", "Registry"].includes(symbol.name)) {
          report(identifier, `领域 reducer 闭包不得引用全局世界能力 ${symbol.name}`);
          continue;
        }
        if (ast.isSourceFile(declaration)) continue;
        if (
          ast.isVariableDeclaration(declaration) &&
          ast.isVariableDeclarationList(declaration.parent) &&
          ast.isVariableStatement(declaration.parent.parent) &&
          ast.isSourceFile(declaration.parent.parent.parent) &&
          !(declaration.parent.flags & ast.NodeFlags.Const)
        ) {
          report(identifier, `领域 reducer 不得捕获可变模块状态 ${symbol.name}`);
        }
        follow(declaration);
      }
    }
  };
  for (const reducer of roots) follow(reducer);
  const index = sources.get(`${domain}index.ts`);
  if (!index) issues.add("架构边界：缺少 domains/index.ts 领域入口，无法检查 reducer");
  if (![...sources.keys()].some((file) => file.startsWith(semantic))) {
    issues.add("架构边界：缺少 narrator/semantic 独立协议目录");
  }
  if (roots.length === 0 && index) report(index, "没有找到可检查的领域 reducer 实现");
  return [...issues];
}
