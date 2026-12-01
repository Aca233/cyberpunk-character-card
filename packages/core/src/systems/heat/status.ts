import type { StatusContext, SystemStatus } from "../../kernel/system";
import type { heatView } from "./view";

/** 【当前状态】里警方现场布控、在逃通缉档案与悬赏（完全去星级化） */

type HeatView = ReturnType<typeof heatView>;

const heatOf = (ctx: StatusContext) => ctx.views.heat as HeatView;

export const heatStatus: readonly SystemStatus[] = [
  {
    order: 100,
    lines(ctx) {
      const h = heatOf(ctx);
      const lines: string[] = [];
      if (h.pursuit !== "none") {
        const modeNote =
          h.pursuit === "maxtac"
            ? "【暴恐机动队（MaxTac）武装清剿】：重装浮空车空降封锁街区、创伤小组停止出勤、轻轨停运且绝对不可贿赂"
            : h.pursuit === "netwatch"
              ? "【网络监察（NetWatch）跨网追缉】：公共终端与接入仓频段受监控嗅探，联网易遭远程反制与神经烧毁"
              : h.pursuit === "lockdown"
                ? "【重装特警封锁】：主干道设卡、轻轨与德拉曼停运、无法现场贿赂"
                : h.pursuit === "dispatch"
                  ? "【警车出动追捕】：周边街区巡逻密集、常去地点可能有便衣蹲守"
                  : "【街区巡警协查】：路口与高安区巡警会留意可疑人员并可能拦检";
        lines.push(
          `警方现场布控：${h.pursuitLabel}｜${modeNote}${h.lastSeen ? `（最近目击 ${h.lastSeen}）` : ""}${h.decayIn !== null ? `；继续隐匿约 ${Math.ceil(h.decayIn / 60)} 小时后街面布控降级` : ""}`,
        );
      }
      for (const w of h.warrants) {
        const idNote = w.identified
          ? "已录入正脸身份（不遮面过闸机/高安区易触发警报）"
          : "身份未明";
        const clearHint =
          w.severity === "misdemeanor"
            ? `可缴罚金 ${w.fine ?? 800} 欧元、走关系压案或避风头 7 天转冷案`
            : w.severity === "felony"
              ? "不随时间自动洗白，需高价关系压案或黑客入侵警务库删档"
              : "袭警/特大重罪：不可贿赂压案，仅可黑客删档或长期遮面潜逃";
        lines.push(
          `在逃通缉档案 ${w.id}（${w.severityLabel}｜${idNote}${w.district ? `｜${w.district}` : ""}）：${w.reason}（${w.since} 立案；${clearHint}）`,
        );
      }
      return lines;
    },
  },
  {
    order: 170,
    lines(ctx) {
      return heatOf(ctx).bounties.map(
        (b) =>
          `悬赏 ${b.id}：${b.reward} 欧元（${b.since} 起；案由：${b.reasons.join("；")}）${b.hunter ? `，赏金猎人 ${b.hunter} 在追你` : "，还没有赏金猎人：合适的时候让一个登场，先写 npc 建卡，再写 bounty hunter"}；不随时间消失，只能靠剧情了结（bounty resolve）`,
      );
    },
  },
];
