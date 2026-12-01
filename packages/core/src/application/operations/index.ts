import { operationLifecycle } from "../lifecycle";
import { arcsOperations } from "./arcs";
import { braindanceOperations } from "./braindance";
import { characterOperations } from "./character";
import { chronicleOperations } from "./chronicle";
import { cityOperations } from "./city";
import { combatOperations } from "./combat";
import { commerceOperations } from "./commerce";
import { cyberwareOperations } from "./cyberware";
import { economyOperations } from "./economy";
import { factionsOperations } from "./factions";
import { falloutOperations } from "./fallout";
import { hackingOperations } from "./hacking";
import { healthOperations } from "./health";
import { heatOperations } from "./heat";
import { humanityOperations } from "./humanity";
import { inventoryOperations } from "./inventory";
import { jobsOperations } from "./jobs";
import { logisticsOperations } from "./logistics";
import { memoryOperations } from "./memory";
import { ncpdOperations } from "./ncpd";
import { nemesisOperations } from "./nemesis";
import { notesOperations } from "./notes";
import { npcOperations } from "./npc";
import { phoneOperations } from "./phone";
import { psychosisOperations } from "./psychosis";
import { safehouseOperations } from "./safehouse";
import { shardsOperations } from "./shards";
import { sidegigsOperations } from "./sidegigs";
import { stealthOperations } from "./stealth";
import { tensionOperations } from "./tension";
import { threadsOperations } from "./threads";
import { traumaOperations } from "./trauma";
import { travelOperations } from "./travel";
import { worldOperations } from "./world";

/** Application command/query recipes; these are not persistent state owners. */
export const operationModules = [
  arcsOperations,
  braindanceOperations,
  characterOperations,
  chronicleOperations,
  cityOperations,
  combatOperations,
  commerceOperations,
  cyberwareOperations,
  economyOperations,
  factionsOperations,
  falloutOperations,
  hackingOperations,
  healthOperations,
  heatOperations,
  humanityOperations,
  inventoryOperations,
  jobsOperations,
  logisticsOperations,
  memoryOperations,
  ncpdOperations,
  nemesisOperations,
  notesOperations,
  npcOperations,
  phoneOperations,
  psychosisOperations,
  safehouseOperations,
  shardsOperations,
  sidegigsOperations,
  stealthOperations,
  tensionOperations,
  threadsOperations,
  traumaOperations,
  travelOperations,
  worldOperations,
].sort((a, b) => operationLifecycle.indexOf(a.id) - operationLifecycle.indexOf(b.id));
