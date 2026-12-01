import { operationModules } from "../application/operations";
import { applyDomainEvents, domainDefinitions, eventsForOperation, stateOf } from "../domains";
import { createRegistry } from "../kernel/system";

/** The fourteen persistent owners. Application recipes do not own separate state. */
export const systems = domainDefinitions;

export const registry = createRegistry(systems, operationModules, {
  read: stateOf,
  events: eventsForOperation,
  apply: applyDomainEvents,
});
