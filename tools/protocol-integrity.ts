import { isDeepStrictEqual } from "node:util";
import { registry } from "@cp/core";
import type { z } from "zod";
import { responseJsonSchema } from "../packages/core/src/narrator/doc";
import { SEMANTIC_PAYLOADS } from "../packages/core/src/narrator/semantic";
import {
  BACKUP_RECEIPT_FIELDS,
  commandRequiresReceipt,
  REQUIRED_RECEIPT_KINDS,
  REQUIRED_RECEIPT_POLICIES,
  requiredReceiptKind,
  SEMANTIC_COMMAND_BINDINGS,
  SEMANTIC_RULE_DOMAINS,
  type SemanticCommandBinding,
} from "../packages/core/src/narrator/semantic/bindings";
import {
  type JsonObject,
  jsonSchema,
  objectOf,
  wireCodec,
} from "../packages/core/src/narrator/semantic/wire-codec";
import { buildTurnDeltaContract } from "../packages/core/src/narrator/turn-delta";

const WITNESS_LIMIT = 64;

/** 只生成有界结构见证；不猜业务 refinement，不读取目录或世界。 */
function structuralWitnesses(
  source: JsonObject,
  forced: readonly string[] = [],
  depth = 0,
): unknown[] {
  if (depth > 12) throw new Error("见证结构超过 12 层");
  if (Object.hasOwn(source, "const")) return [source.const];
  if (Array.isArray(source.enum)) return source.enum.slice(0, WITNESS_LIMIT);
  const union = source.anyOf ?? source.oneOf;
  if (Array.isArray(union)) {
    const values: unknown[] = [];
    for (const branch of union) {
      const node = objectOf(branch);
      if (!node) throw new Error("联合分支缺少明确结构");
      for (const value of structuralWitnesses(node, forced, depth + 1)) {
        values.push(value);
        if (values.length === WITNESS_LIMIT) return values;
      }
    }
    return values;
  }
  const properties = objectOf(source.properties);
  if (source.type === "object" || properties) {
    let rows: JsonObject[] = [{}];
    const required = Array.isArray(source.required) ? source.required : [];
    for (const key of new Set([...required, ...forced])) {
      if (typeof key !== "string") throw new Error("必填字段身份不是文本");
      const child = objectOf(properties?.[key]);
      if (!child) return [];
      const values = structuralWitnesses(child, [], depth + 1);
      const next: JsonObject[] = [];
      for (const row of rows) {
        for (const value of values) {
          next.push({ ...row, [key]: value });
          if (next.length === WITNESS_LIMIT) break;
        }
        if (next.length === WITNESS_LIMIT) break;
      }
      rows = next;
    }
    return rows;
  }
  if (source.type === "string") {
    if (source.format !== undefined) throw new Error("必填字符串含未支持的 format");
    const length = Math.max(1, typeof source.minLength === "number" ? source.minLength : 0);
    if (length > 512) throw new Error("必填字符串见证超过 512 字符");
    const witness = "x".repeat(length);
    if (source.pattern !== undefined) {
      if (typeof source.pattern !== "string") throw new Error("必填字符串 pattern 不是文本");
      if (!new RegExp(source.pattern).test(witness))
        throw new Error("无法生成符合 pattern 的必填字符串见证");
    }
    return [witness];
  }
  if (source.type === "integer" || source.type === "number")
    return [Math.max(0, typeof source.minimum === "number" ? Math.ceil(source.minimum) : 0)];
  if (source.type === "boolean") return [false, true];
  if (source.type === "null") return [null];
  if (source.type === "array" && (source.minItems === undefined || source.minItems === 0))
    return [[]];
  throw new Error(`尚不支持的必填见证结构「${String(source.type)}」`);
}

function registrationOriginIssues(schema: z.ZodType, label: string): string[] {
  const issues: string[] = [];
  try {
    const candidates = structuralWitnesses(jsonSchema(schema), ["definition", "origin"]);
    const valid = candidates.find((candidate) => {
      const record = objectOf(candidate);
      return (
        record?.definition != null &&
        typeof record.origin === "string" &&
        record.origin.trim() !== "" &&
        schema.safeParse(candidate).success
      );
    });
    const witness = objectOf(valid);
    if (!witness) return [`${label}：在 ${WITNESS_LIMIT} 个候选上限内无法生成合法登记正向见证`];
    for (const [name, origin] of [
      ["缺失", undefined],
      ["空串", ""],
      ["空白", " \t "],
    ] as const) {
      const invalid = { ...witness };
      if (origin === undefined) delete invalid.origin;
      else invalid.origin = origin;
      const parsed = schema.safeParse(invalid);
      if (parsed.success) issues.push(`${label}：definition 存在时仍接受${name} origin`);
      else if (
        parsed.error.issues.length === 0 ||
        parsed.error.issues.some((issue) => issue.path.length !== 1 || issue.path[0] !== "origin")
      )
        issues.push(`${label}：${name} origin 未精确定位到 origin，无法可靠有限修复`);
    }
  } catch (error) {
    issues.push(
      `${label}：无法生成登记见证（${error instanceof Error ? error.message : String(error)}）`,
    );
  }
  return issues;
}

function reinforcementIssues(schema: z.ZodType, label: string): string[] {
  const issues: string[] = [];
  try {
    const source = jsonSchema(schema);
    const hasText = (value: unknown) => typeof value === "string" && value.trim() !== "";
    const witness = (
      forced: readonly string[],
      name: string,
      matches: (record: JsonObject) => boolean,
    ): JsonObject => {
      const valid = structuralWitnesses(source, forced).find((candidate) => {
        const record = objectOf(candidate);
        return record && matches(record) && schema.safeParse(candidate).success;
      });
      const record = objectOf(valid);
      if (!record) throw new Error(`在 ${WITNESS_LIMIT} 个候选上限内无法生成合法${name}正向见证`);
      return record;
    };
    const trigger = witness(
      ["triggerBackupInMinutes", "backupCause"],
      "触发增援",
      (record) => record.triggerBackupInMinutes != null && hasText(record.backupCause),
    );
    const cancel = witness(["cancelBackupReason"], "取消增援", (record) =>
      hasText(record.cancelBackupReason),
    );
    const arrived = witness(
      ["backupArrived"],
      "沿用既有来源到场",
      (record) =>
        record.backupArrived === true &&
        record.backupCause == null &&
        record.triggerBackupInMinutes == null &&
        record.cancelBackupReason == null,
    );
    witness([], "无增援字段", (record) =>
      BACKUP_RECEIPT_FIELDS.every((field) => record[field] == null),
    );
    const causeOnly = { ...trigger };
    delete causeOnly.triggerBackupInMinutes;
    for (const [name, candidate] of [
      ["仅更新来源", causeOnly],
      ["明确尚未到场", { ...arrived, backupArrived: false }],
      ["取消且尚未到场", { ...cancel, backupArrived: false }],
    ] as const)
      if (!schema.safeParse(candidate).success) issues.push(`${label}：不应拒绝${name}的合法边界`);

    const reject = (candidate: JsonObject, name: string, paths: readonly string[]) => {
      const parsed = schema.safeParse(candidate);
      if (parsed.success) issues.push(`${label}：仍接受${name}`);
      else if (
        parsed.error.issues.length === 0 ||
        parsed.error.issues.some(
          (issue) =>
            issue.path.length !== 1 ||
            typeof issue.path[0] !== "string" ||
            !paths.includes(issue.path[0]),
        )
      )
        issues.push(`${label}：${name}未精确定位到 ${paths.join("/")}，无法可靠有限修复`);
    };
    for (const [name, cause] of [
      ["缺失", undefined],
      ["空串", ""],
      ["空白", " \t "],
    ] as const) {
      const invalid = { ...trigger };
      if (cause === undefined) delete invalid.backupCause;
      else invalid.backupCause = cause;
      reject(invalid, `触发增援但${name} backupCause`, ["backupCause"]);
    }
    reject({ ...trigger, cancelBackupReason: cancel.cancelBackupReason }, "同时触发与取消增援", [
      "cancelBackupReason",
    ]);
    reject({ ...arrived, cancelBackupReason: cancel.cancelBackupReason }, "同时到场与取消增援", [
      "cancelBackupReason",
    ]);
  } catch (error) {
    issues.push(
      `${label}：无法生成增援见证（${error instanceof Error ? error.message : String(error)}）`,
    );
  }
  return issues;
}

function allowsNull(source: JsonObject): boolean {
  return (
    source.type === "null" ||
    (Array.isArray(source.type) && source.type.includes("null")) ||
    (Array.isArray(source.enum) && source.enum.includes(null)) ||
    [source.anyOf, source.oneOf].some(
      (union) => Array.isArray(union) && union.some((part) => allowsNull(part as JsonObject)),
    )
  );
}

function factWith(binding: SemanticCommandBinding, payload: unknown): JsonObject {
  const value = binding.multiple ? [payload] : payload;
  const change = binding.npc
    ? { npcs: [{ id: "protocol-audit", [binding.field]: value }] }
    : binding.type === "tie"
      ? { ties: value }
      : { [binding.domain]: { [binding.field]: value } };
  return {
    evidence: "协议结构审计",
    causedBy: [],
    dependsOnMainAction: false,
    afterPrevious: false,
    atomicWithPrevious: false,
    ...change,
  };
}

function payloadOf(fact: unknown, binding: SemanticCommandBinding): unknown {
  const record = objectOf(fact);
  const parent = binding.npc
    ? objectOf((record?.npcs as unknown[] | undefined)?.[0])
    : binding.type === "tie"
      ? record
      : objectOf(record?.[binding.domain]);
  const value = parent?.[binding.type === "tie" ? "ties" : binding.field];
  return binding.multiple && Array.isArray(value) ? value[0] : value;
}

/** 与内容/架构检查同级的协议契约审计；只读真实定义，不运行世界、模型或存档。 */
export function protocolIntegrityIssues(): string[] {
  const issues = new Set<string>();
  const report = (message: string) => issues.add(`协议完整性：${message}`);
  const exactSet = (label: string, actual: readonly string[], expected: readonly string[]) => {
    const seen = new Set<string>();
    for (const value of actual) {
      if (seen.has(value)) report(`${label}重复「${value}」`);
      seen.add(value);
    }
    const wanted = new Set(expected);
    for (const value of wanted) if (!seen.has(value)) report(`${label}遗漏「${value}」`);
    for (const value of seen) if (!wanted.has(value)) report(`${label}多出「${value}」`);
  };
  exactSet(
    "命令绑定",
    SEMANTIC_COMMAND_BINDINGS.map((binding) => binding.type),
    registry.commandTypes(),
  );
  exactSet(
    "语义动作绑定",
    SEMANTIC_COMMAND_BINDINGS.map((binding) => binding.action),
    Object.keys(SEMANTIC_PAYLOADS),
  );
  exactSet(
    "规则请求领域",
    SEMANTIC_RULE_DOMAINS,
    registry.rules.map((rule) => rule.id),
  );

  const receiptKinds = new Set<string>(REQUIRED_RECEIPT_KINDS);
  if (receiptKinds.size !== REQUIRED_RECEIPT_KINDS.length) report("关键回执策略枚举存在重复身份");
  exactSet("关键回执说明策略", Object.keys(REQUIRED_RECEIPT_POLICIES), REQUIRED_RECEIPT_KINDS);
  for (const [kind, raw] of Object.entries(REQUIRED_RECEIPT_POLICIES)) {
    const policy = objectOf(raw);
    if (
      !policy ||
      typeof policy.label !== "string" ||
      policy.label.trim() === "" ||
      typeof policy.fallback !== "string" ||
      policy.fallback.trim() === "" ||
      typeof policy.allowActionBlocked !== "boolean"
    )
      report(`关键回执「${kind}」缺少明确的说明、回退或阻断策略`);
  }
  exactSet("增援回执字段", BACKUP_RECEIPT_FIELDS, [
    "backupCause",
    "cancelBackupReason",
    "backupArrived",
    "triggerBackupInMinutes",
  ]);
  const receiptProbes: JsonObject[] = [
    {},
    { active: false, mode: "invalid", disableChrome: "invalid" },
    ...[undefined, null, {}, "invalid"].map((definition) => ({ definition })),
    ...BACKUP_RECEIPT_FIELDS.flatMap((field) =>
      [undefined, null, false, true, 0, 1, "", "invalid", {}].map((value) => ({ [field]: value })),
    ),
  ];
  for (const kind of receiptKinds) {
    if (!kind || kind.trim() !== kind) report(`关键回执策略身份无效「${kind}」`);
  }
  const bindingsByType = new Map(
    SEMANTIC_COMMAND_BINDINGS.map((binding) => [binding.type, binding]),
  );
  for (const type of registry.commandTypes()) {
    const binding = bindingsByType.get(type);
    const declared = binding?.requiredReceipt;
    const actual = requiredReceiptKind(type);
    if (declared !== undefined && !receiptKinds.has(declared))
      report(`命令「${type}」声明了不存在的关键回执策略「${declared}」`);
    if (actual !== declared) report(`命令「${type}」的关键回执查询与显式绑定不一致`);
    if (
      binding?.requiredReceiptWhen !== undefined &&
      binding.requiredReceiptWhen !== "definition" &&
      binding.requiredReceiptWhen !== "backup"
    )
      report(`命令「${type}」的回执触发条件无效`);
    for (const kind of REQUIRED_RECEIPT_KINDS) {
      for (const probe of receiptProbes) {
        const triggered =
          binding?.requiredReceiptWhen === "definition"
            ? probe.definition != null
            : binding?.requiredReceiptWhen === "backup"
              ? BACKUP_RECEIPT_FIELDS.some((field) => probe[field] != null)
              : true;
        const expected = declared === kind && triggered;
        if (commandRequiresReceipt({ type, ...probe }, kind) !== expected)
          report(`命令「${type}」的条件回执查询与显式绑定不一致`);
      }
    }
    if (binding?.requiredReceipt === "registration") {
      if (binding.requiredReceiptWhen !== "definition") {
        report(`命令「${type}」的登记回执缺少 definition 触发条件`);
        continue;
      }
      const command = registry.commandSchema(type);
      if (!command) report(`登记回执引用了不存在的命令「${type}」`);
      else for (const issue of registrationOriginIssues(command, `${type} 命令`)) report(issue);
      for (const issue of registrationOriginIssues(
        SEMANTIC_PAYLOADS[binding.action],
        binding.action,
      ))
        report(issue);
    }
    if (binding?.requiredReceipt === "reinforcement") {
      if (binding.requiredReceiptWhen !== "backup") {
        report(`命令「${type}」的增援回执缺少 backup 触发条件`);
        continue;
      }
      const command = registry.commandSchema(type);
      if (!command) report(`增援回执引用了不存在的命令「${type}」`);
      else for (const issue of reinforcementIssues(command, `${type} 命令`)) report(issue);
      for (const issue of reinforcementIssues(SEMANTIC_PAYLOADS[binding.action], binding.action))
        report(issue);
    }
  }
  if (requiredReceiptKind("") !== undefined) report("关键回执查询为无效命令返回了策略");

  const addresses = new Map<string, string>();
  const roots = new Map<string, string>();
  for (const binding of SEMANTIC_COMMAND_BINDINGS) {
    if (`${binding.domain}.${binding.field}` !== binding.action)
      report(`动作「${binding.action}」的领域/字段身份不一致`);
    const root = binding.npc ? "npcs" : binding.type === "tie" ? "ties" : binding.domain;
    const owner = binding.npc ? "人物容器" : binding.type === "tie" ? "关系字段" : binding.domain;
    if (roots.has(root) && roots.get(root) !== owner) report(`事实根字段「${root}」身份冲突`);
    roots.set(root, owner);
    const address = binding.npc
      ? `npcs[].${binding.field}`
      : binding.type === "tie"
        ? "ties"
        : `${binding.domain}.${binding.field}`;
    const previous = addresses.get(address);
    if (previous) report(`模型字段「${address}」同时绑定「${previous}」与「${binding.type}」`);
    addresses.set(address, binding.type);
    if (binding.npc && binding.field === "id")
      report(`人物动作「${binding.action}」覆盖人物身份字段`);
  }

  try {
    const contract = buildTurnDeltaContract();
    const empty = buildTurnDeltaContract([]);
    const baseItem = objectOf(jsonSchema(empty.factsSchema).items);
    const reserved = objectOf(baseItem?.properties) ?? {};
    for (const root of roots.keys()) {
      if (Object.hasOwn(reserved, root)) report(`语义领域覆盖事实基础字段「${root}」`);
    }

    const sparseShapes = new Set<string>();
    const inspectSource = (source: JsonObject, path: string) => {
      if (source.hideFromModelDoc === true) return;
      if (source.type === "array") {
        const codec = wireCodec(source);
        if (codec.schema.safeParse([]).success) {
          const normalized = codec.normalize([]);
          const decoded = codec.decode(normalized);
          if (!Array.isArray(decoded) || decoded.length !== 0)
            report(`${path}：合法空数组的清空语义被改变`);
        }
      }
      const properties = objectOf(source.properties);
      const required = new Set(Array.isArray(source.required) ? source.required : []);
      for (const [key, raw] of Object.entries(properties ?? {})) {
        const child = objectOf(raw);
        if (!child || child.hideFromModelDoc === true) continue;
        const needed = required.has(key);
        const signature = JSON.stringify([needed, child]);
        if (sparseShapes.has(signature)) continue;
        sparseShapes.add(signature);
        const wrapper = wireCodec({
          type: "object",
          additionalProperties: false,
          properties: { value: child },
          required: needed ? ["value"] : [],
        });
        const normalized = wrapper.normalize({});
        const nullable = allowsNull(child);
        const parsed = wrapper.schema.safeParse(normalized);
        if (!needed || nullable) {
          if (!parsed.success || objectOf(normalized)?.value !== null)
            report(`${path}.${key}：可省/可空字段未归一为合法 null`);
          else {
            const decoded = objectOf(wrapper.decode(parsed.data));
            if (nullable ? decoded?.value !== null : Object.hasOwn(decoded ?? {}, "value"))
              report(`${path}.${key}：省略与业务显式 null 的解码语义混淆`);
          }
        } else if (parsed.success) report(`${path}.${key}：缺失必填字段被归一成有效值`);
      }
      for (const [key, value] of Object.entries(source)) {
        if (Array.isArray(value)) {
          for (const [index, item] of value.entries()) {
            const child = objectOf(item);
            if (child) inspectSource(child, `${path}.${key}[${index}]`);
          }
        } else {
          const child = objectOf(value);
          if (child) inspectSource(child, `${path}.${key}`);
        }
      }
    };

    for (const binding of SEMANTIC_COMMAND_BINDINGS) {
      const semantic = SEMANTIC_PAYLOADS[binding.action];
      inspectSource(jsonSchema(semantic), binding.action);
      const zero = semantic.safeParse({});
      if (!zero.success) continue;
      const direct = factWith(binding, {});
      for (const [label, candidate] of [
        ["稀疏输入", direct],
        ["编码输入", contract.encodeFact(direct)],
      ] as const) {
        const normalized = contract.normalizeFact(candidate);
        const parsed = contract.factsSchema.safeParse([normalized]);
        if (!parsed.success) {
          report(`${binding.action}：合法零参数${label}未通过 wire 校验`);
          continue;
        }
        const field = contract.fields.find((field) => field.type === binding.type);
        const payload = payloadOf(parsed.data[0], binding);
        if (!field || payload === undefined || payload === null) {
          report(`${binding.action}：合法零参数${label}被抹去或改变业务语义`);
          continue;
        }
        const decoded = semantic.safeParse(binding.fromKernel(field.decode(payload)));
        if (!decoded.success || !isDeepStrictEqual(decoded.data, zero.data))
          report(`${binding.action}：合法零参数${label}被抹去或改变业务语义`);
      }
    }

    const inspectWire = (value: unknown, path: string) => {
      const node = objectOf(value);
      if (!node) return;
      const properties = objectOf(node.properties);
      if (node.type === "object" || properties) {
        if (node.additionalProperties !== false) report(`${path}：模型对象未封闭`);
        const required = new Set(Array.isArray(node.required) ? node.required : []);
        const keys = Object.keys(properties ?? {});
        if (required.size !== keys.length || keys.some((key) => !required.has(key)))
          report(`${path}：wire 对象未显式声明全部字段（可省字段应使用 null）`);
      }
      for (const [key, child] of Object.entries(node)) {
        if (Array.isArray(child)) {
          for (const [index, item] of child.entries())
            inspectWire(item, `${path}.${key}[${index}]`);
        } else inspectWire(child, `${path}.${key}`);
      }
    };
    inspectWire(jsonSchema(contract.schema), "TurnDelta");
    inspectWire(
      responseJsonSchema("protocol-audit", contract.schema, { descriptions: false }).schema,
      "模型 TurnDelta",
    );
  } catch (error) {
    report(`无法构建或审计当前契约：${error instanceof Error ? error.message : String(error)}`);
  }
  return [...issues];
}
