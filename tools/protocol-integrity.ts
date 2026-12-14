import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  emptyExtract,
  narrativeContract,
  readExtractShape,
} from "../packages/core/src/narrator/block";
import { responseJsonSchema } from "../packages/core/src/narrator/doc";
import { NarrativeChangeSetSchema } from "../packages/core/src/narrator/narrative-schema";
import { jsonSchema, objectOf } from "../packages/core/src/narrator/semantic/wire-codec";

/** 核对同一份正文变化在严格原生协议和稀疏 JSON 下的一致性。 */
export function protocolIntegrityIssues(): string[] {
  const issues = new Set<string>();
  const report = (message: string) => issues.add(`协议完整性：${message}`);
  const contract = narrativeContract;
  try {
    const empty = emptyExtract();
    const changes = empty.narrativeChanges;
    const cash = {
      target: { kind: "economy", id: "player" },
      delta: { eddies: -120 },
      id: "coffee",
    };
    const sample = {
      narrativeChanges: {
        ...changes,
        updates: [
          cash,
          { target: { kind: "npc", id: "new:host" }, set: { met: true } },
          { target: { kind: "equipment", id: "player" }, set: { heldWeapons: [] } },
        ],
        creates: [{ kind: "npc", localId: "host", value: { name: "店主" } }],
      },
    };
    for (const input of [empty, sample]) {
      for (const value of [input, contract.encode(input)]) {
        const decoded = readExtractShape(value);
        if (!decoded.ok || !isDeepStrictEqual(decoded.extract, input))
          report("空回合、局部引用或显式清空在编解码时丢失");
      }
    }
    for (const key of Object.keys(changes)) {
      const missing = { ...changes, [key]: undefined };
      if (readExtractShape({ narrativeChanges: missing }).ok) report(`缺失 ${key} 仍能提交`);
    }
    for (const update of [
      { ...cash, version: 1 },
      { ...cash, delta: { unknown: 1 } },
      { ...cash, set: { eddies: -1 } },
      { ...cash, target: { kind: "world", id: "world" } },
      { ...cash, delta: { eddies: 0.5 } },
    ]) {
      if (readExtractShape({ narrativeChanges: { ...changes, updates: [update] } }).ok)
        report(`接受非法字段 ${JSON.stringify(update)}`);
    }
    const kinds = new Set<string>();
    for (const option of NarrativeChangeSetSchema.shape.updates.element.options) {
      const { target, set } = option.shape;
      const kind = target.shape.kind.value;
      if (kinds.has(kind)) report(`重复目标 ${kind}`);
      kinds.add(kind);
      if (!("delta" in option.shape)) continue;
      const additive =
        option.shape.delta instanceof z.ZodOptional ? option.shape.delta.unwrap() : undefined;
      if (!(additive instanceof z.ZodObject)) {
        report(`${kind} 差量必须声明可加减的字段`);
        continue;
      }
      for (const key of Object.keys(additive.shape))
        if (!Object.hasOwn(set.unwrap().shape, key)) report(`${kind}.${key} 缺少对应最终值`);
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
    inspectWire(jsonSchema(contract.schema), "NarrativeExtract");
    inspectWire(
      responseJsonSchema("protocol-audit", contract.schema, { descriptions: false }).schema,
      "模型 NarrativeExtract",
    );
  } catch (error) {
    report(`无法构建或审计当前契约：${error instanceof Error ? error.message : String(error)}`);
  }
  return [...issues];
}
