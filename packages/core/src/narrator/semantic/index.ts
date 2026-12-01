import { BodySemantics } from "./body";
import { CharacterSemantics } from "./character";
import { CommerceSemantics } from "./commerce";
import { CyberwareSemantics } from "./cyberware";
import { InventorySemantics } from "./inventory";
import { JobsSemantics } from "./jobs";
import { LawSemantics } from "./law";
import { MemorySemantics } from "./memory";
import { NetspaceSemantics } from "./netspace";
import { PhoneSemantics } from "./phone";
import { SocietySemantics } from "./society";
import { TacticalSemantics } from "./tactical";
import { WorldSemantics } from "./world";
import { WorldSimulationSemantics } from "./world-simulation";

/** 独立于内核命令 schema 的稳定语义字段；未声明的新机制不能自动进入模型协议。 */
export const SEMANTIC_PAYLOADS = {
  ...BodySemantics,
  ...CharacterSemantics,
  ...WorldSemantics,
  ...SocietySemantics,
  ...CommerceSemantics,
  ...WorldSimulationSemantics,
  ...InventorySemantics,
  ...TacticalSemantics,
  ...JobsSemantics,
  ...CyberwareSemantics,
  ...LawSemantics,
  ...PhoneSemantics,
  ...NetspaceSemantics,
  ...MemorySemantics,
} as const;

export type SemanticAction = keyof typeof SEMANTIC_PAYLOADS;
