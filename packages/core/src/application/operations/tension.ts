import { stateOf } from "../../domains";
import { defineOperationModule, type RuleModule } from "../../kernel/system";

import type { WorldState } from "../../kernel/world";

import { resolveSiteLocation, siteAt, siteKey } from "../../shared/site-state";
import { advanceTension, tensionFacts } from "../../systems/tension/apply";
import {
  type TensionCommand,
  TensionCommandSchema,
  TensionSiteSchema,
  type TensionState,
  TensionStateSchema,
} from "../../systems/tension/schema";
import { locationCatalog, type WorldClockState, WorldClockStateSchema } from "../../systems/world";

const TENSION_HINT = /(扫描|义眼|弱点|漏洞|散热|安保|增援|支援|警报|僵持|对峙|埋伏|潜入|交火|黑冰)/;

/** 暴露、增援与硬件事实独立于敌方搜索警戒，不从 stealth 档位推导。 */
export function tensionAt(state: TensionState, location: string | null) {
  return siteAt(state.sites, location, () => TensionSiteSchema.parse({}));
}

export function currentTension(world: WorldState) {
  const state = TensionStateSchema.parse(stateOf(world, "tension"));
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  return tensionAt(state, clock.location);
}

export const tensionRules: RuleModule<TensionState> = {
  id: "tension",
  title: "现场物理局势",
  commands: ["tension"],
  when: (state, input) =>
    Object.values(state.sites).some((site) => site.active) || TENSION_HINT.test(input.text),
  judge: `- 按当前位置的已知条件裁决。已瘫痪硬件不会因收场或离开自动修好。增援需要已发生的呼叫、警报或巡逻依据；冲突本身不自动生成警察。预计抵达时间不等于已抵达。`,
  narrate: `- 现场已损坏的设备、门禁、义体与尚未抵达的增援都是持续物理事实，不会因切场自动恢复；不同地点的损坏与增援各自独立，未抵达的增援不提前入场。`,
  text: `- tension 记录当前位置的真实变化。危局解除写 active:false，记录仍保留。新增援同时写 triggerBackupInMinutes 和 backupCause，交代实际呼叫、响应者及路线；取消写 cancelBackupReason，实际到达写 backupArrived:true。维修确已发生才写 repairChrome。不同地点的损坏和增援各自保存，不随玩家移动。`,
};

export const tensionOperations = defineOperationModule<TensionState, TensionCommand>({
  id: "tension",
  queries: ["world"],
  commands: { tension: TensionCommandSchema },
  apply(draft, command, ctx) {
    const clock = ctx.read<WorldClockState>("world");
    const resolved = resolveSiteLocation({
      requested: command.location,
      current: clock.location,
      actionStart: ctx.facts.actionStartLocation,
      sites: draft.sites,
      knownLocation: (location) => locationCatalog(ctx.data).has(location),
    });
    if (!resolved.known) {
      return { ok: false, reason: "现场变化必须指向已知地点，先登记新地点" };
    }
    const key = siteKey(resolved.location);
    const site = tensionAt(draft, resolved.location);
    if (command.triggerBackupInMinutes !== undefined && !command.backupCause) {
      return { ok: false, reason: "增援需要已发生的呼叫、警报或巡逻依据" };
    }
    if (
      command.cancelBackupReason &&
      (command.triggerBackupInMinutes !== undefined || command.backupArrived === true)
    ) {
      return { ok: false, reason: "取消与发出或到达增援不能写在同一条记录" };
    }
    if (command.backupArrived === true && site.backupCause === null && !command.backupCause) {
      return { ok: false, reason: "尚无增援来源，不能直接宣称抵达" };
    }
    const next = advanceTension(site, command);
    draft.sites[key] = { ...next, active: command.active ?? next.active };
    return { ok: true };
  },
  on: {
    "scene.end": (draft) => {
      for (const site of Object.values(draft.sites)) {
        if (site.backupArrived || site.backupEtaMinutes === 0) {
          site.backupEtaMinutes = null;
          site.backupCause = null;
          site.backupArrived = false;
          site.active = false;
        }
      }
    },
  },
  // 镜头切换不改变现场事实，远离玩家的现场也按游戏时间计时；超时已抵达且玩家长期离开的增援自动收尾，不再挂数周。
  tick(draft, span, ctx) {
    const minutes = span.to - span.from;
    const here = ctx.read<WorldClockState>("world").location;
    const hereKey = here ? siteKey(here) : null;
    for (const [key, site] of Object.entries(draft.sites)) {
      if (site.backupEtaMinutes !== null && !site.backupArrived) {
        const remaining = site.backupEtaMinutes - minutes;
        if (remaining <= -120 || (remaining <= 0 && key !== hereKey && minutes >= 120)) {
          site.backupEtaMinutes = null;
          site.backupCause = null;
          site.backupArrived = false;
          site.active = false;
        } else {
          site.backupEtaMinutes = Math.max(0, remaining);
        }
      } else if (site.backupArrived && key !== hereKey && minutes >= 120) {
        site.backupEtaMinutes = null;
        site.backupCause = null;
        site.backupArrived = false;
        site.active = false;
      }
    }
  },
  rules: [tensionRules],
  sections: [
    { order: 165, title: "现场局势", render: ({ world }) => tensionFacts(currentTension(world)) },
  ],
});
