import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";
import {
  type CommerceCommand,
  type CommerceState,
  CommerceStateSchema,
  ServiceCommandSchema,
} from "../../systems/commerce/schema";
import { applyService, serviceSessionText } from "../../systems/commerce/services";
import type { NpcState } from "../../systems/npc";
import { merchantAt, type WorldClockState } from "../../systems/world";

export const commerceOperations = defineOperationModule<CommerceState, CommerceCommand>({
  id: "commerce",
  queries: ["world", "npc"],
  commands: {
    "commerce.service": ServiceCommandSchema,
  },
  on: {
    "health.died": (draft) => {
      for (const session of Object.values(draft.sessions)) {
        if (session.status === "active" || session.status === "paused") {
          session.status = "exited";
          session.note = "玩家身亡，服务中断";
        }
      }
    },
    "combat.start": (draft) => {
      for (const session of Object.values(draft.sessions)) {
        if (session.status === "active" || session.status === "paused") {
          session.status = "exited";
          session.note = "现场爆发交火，服务被迫中止";
        }
      }
    },
    "world.arrived": (draft, ctx) => {
      const here = ctx.read<WorldClockState>("world").location;
      for (const session of Object.values(draft.sessions)) {
        if (session.status === "active" && here !== null && session.location !== here) {
          session.status = "paused";
          session.note = "已离开服务场所，会话暂挂";
        }
      }
    },
    "npc.died": (draft, ctx) => {
      const people = ctx.read<NpcState>("npc").npcs;
      for (const session of Object.values(draft.sessions)) {
        if (session.status !== "active" && session.status !== "paused") continue;
        const sellerDead = people[session.seller]?.alive === false;
        const subjectDead = session.subject !== null && people[session.subject]?.alive === false;
        if (sellerDead || subjectDead) {
          session.status = "exited";
          session.note = "服务方已身亡，会话终止";
        }
      }
    },
  },
  apply(draft, command, ctx) {
    return applyService(draft, command, ctx);
  },
  rules: [
    {
      id: "commerce",
      title: "在场服务会话",
      commands: ["commerce.service"],
      when: (state, input) =>
        Object.values(state.sessions).some((s) => ["active", "paused"].includes(s.status)) ||
        /性偶|玩偶|云顶|扭扭街|丽姿|服务/.test(input.text),
      narrate:
        "- 同一交易的货源与拒售原因沿用给定事实；询价、讨价还价不等于成交，不替玩家完成购买、赊账或出售旧义体。会所与街头服务按自然对话进行。",
      text: "- 仅在实际开展会所/街头成年服务时记录当前在场会话，时间由 world 正常推进。",
    },
  ],
  sections: [
    {
      order: 77,
      title: "在场服务会话",
      render: ({ world, input, data, referencedNpcs }) => {
        const state = CommerceStateSchema.parse(stateOf(world, "commerce") ?? {});
        const here = (stateOf(world, "world") as WorldClockState).location;
        const localSellers = new Set<string>();
        for (const rows of [data?.shops, data?.ripperdocs]) {
          if (!Array.isArray(rows)) continue;
          for (const row of rows) {
            if (merchantAt(data ?? {}, row.id, row.location, here) || input.text.includes(row.name))
              localSellers.add(row.id);
          }
        }
        const people = (stateOf(world, "npc") as NpcState).npcs;
        for (const person of Object.values(people)) {
          if (
            person.location === here ||
            input.text.includes(person.name) ||
            referencedNpcs?.has(person.id)
          )
            localSellers.add(person.id);
        }
        const lines = Object.values(state.sessions)
          .filter(
            (s) =>
              ["active", "paused"].includes(s.status) ||
              localSellers.has(s.seller) ||
              input.text.includes(s.id) ||
              (s.subject !== null && input.text.includes(s.subject)),
          )
          .sort((a, b) => b.startedAt - a.startedAt)
          .slice(0, 8)
          .map(serviceSessionText);
        return lines.length ? lines.join("\n") : undefined;
      },
    },
  ],
});
