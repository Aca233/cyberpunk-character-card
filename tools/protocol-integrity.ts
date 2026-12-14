import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  emptyExtract,
  narrativeContract,
  parseModelJson,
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
    const flat = { ...changes, updates: cash, sceneMemory: "已付款" };
    const canonical = {
      narrativeChanges: { ...changes, updates: [cash] },
      sceneMemory: { text: flat.sceneMemory },
    };
    for (const value of [flat, { narrativeChanges: flat }]) {
      const decoded = readExtractShape(value);
      if (!decoded.ok || !isDeepStrictEqual(decoded.extract, canonical))
        report("列表层级或单条对象的格式整理改变了原始变化");
    }
    const normalizedMessage = readExtractShape({
      narrativeChanges: {
        ...changes,
        updates: {
          target: { kind: "message", id: 7 },
          set: { reply: "收到" },
          evidence: "已发送回复",
        },
      },
    });
    if (
      !normalizedMessage.ok ||
      normalizedMessage.extract.narrativeChanges.updates[0]?.target.id !== "7"
    )
      report("消息编号或单条 evidence 的无损归一化失败");
    const invalidAmount = readExtractShape({
      ...flat,
      updates: { ...cash, delta: { eddies: "未知" } },
      sceneEnd: null,
      summary: null,
    });
    if (
      invalidAmount.ok ||
      invalidAmount.issues?.length !== 1 ||
      invalidAmount.issues[0]?.path.join(".") !== "narrativeChanges.updates.0.delta.eddies"
    )
      report("金额错误未定位到具体字段，或误报了其他合法占位");
    const clear = readExtractShape({
      ...changes,
      updates: {
        target: { kind: "equipment", id: "player" },
        set: { heldWeapons: [], extra: null },
      },
    });
    if (clear.ok || clear.issues?.[0]?.code !== "unrecognized_keys")
      report("包含额外空占位时，显式清空操作被当成空对象丢失");
    const partial = parseModelJson(JSON.stringify(empty).slice(0, -1));
    if (partial.ok && readExtractShape(partial.value).ok)
      report("残缺外层对象中的变化集被误读为完整回复");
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
