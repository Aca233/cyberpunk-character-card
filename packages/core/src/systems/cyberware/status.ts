import type { StatusContext, SystemStatus } from "../../kernel/system";
import type { ripperdocDebtsView, ripperdocView } from "./ripperdoc";
import type { sandevistanView } from "./sandevistan";
import { isItemEffective } from "./telemetry";
import type { bodyRigView, cyberwareView } from "./view";

/** 【当前状态】里义体的几组行：躯体工况简报（挂点制唯一事实投影）、义眼/护甲/主驱提示、当前地点的义体医生、欠医生的钱 */

type CyberwareView = ReturnType<typeof cyberwareView>;
type BodyRigView = ReturnType<typeof bodyRigView>;
type SandevistanView = ReturnType<typeof sandevistanView>;
type RipperdocView = ReturnType<typeof ripperdocView>;
type RipperdocDebtsView = ReturnType<typeof ripperdocDebtsView>;

function trimAbility(ability: string | null | undefined, maxChars = 80): string {
  const clean = (ability ?? "").trim().replace(/。$/, "");
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  const first = clean.split("。")[0]?.trim() ?? "";
  if (first && first.length <= maxChars) return first;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export const cyberwareStatus: readonly SystemStatus[] = [
  {
    order: 180,
    lines(ctx: StatusContext) {
      const installed = ctx.views.cyberware as CyberwareView;
      const rigView = ctx.views.bodyRig as BodyRigView | undefined;
      if (installed.length === 0 && (!rigView || Object.keys(rigView.rig.items).length === 0)) {
        return [];
      }
      const lines: string[] = [];
      if (rigView?.briefing) {
        lines.push(`【躯体工况简报】\n${rigView.briefing}`);
      }
      const effectiveEyeModelIds = rigView
        ? new Set(
            Object.values(rigView.rig.items)
              .filter(
                (item) =>
                  (item.nodeId === "left_eye" ||
                    item.nodeId === "right_eye" ||
                    item.mountId === "optic_socket") &&
                  isItemEffective(rigView.rig, item),
              )
              .map((item) => item.modelId),
          )
        : null;
      const eyes = installed.filter(
        (c) =>
          c.slot === "eyes" &&
          !c.broken &&
          (effectiveEyeModelIds === null || effectiveEyeModelIds.has(c.id)),
      );
      if (eyes.length > 0) {
        const eyeNotes = eyes.map(
          (e) => `${e.name}（${trimAbility(e.ability, 72) || "基础光学扫描"}）`,
        );
        lines.push(
          `义眼光学扫描就绪：${eyeNotes.join("、")}（纯光学扫描，快速破解须另装在线网络接入仓；扫描人物与环境按所装义眼型号真实生效）`,
        );
      }
      return lines;
    },
  },
  {
    order: 190,
    lines(ctx: StatusContext) {
      const s = ctx.views.sandevistan as SandevistanView;
      if (!s) return [];
      if (s.kind === "berserk") {
        return [
          `主动主驱（狂暴）：${s.name}；开启后阻断痛觉并爆发近战压制与硬扛抗击打，期间双手震颤无法精细举枪瞄准，药效结束伴随脱力反扑`,
        ];
      }
      return [
        `主动主驱（斯安威斯坦）：${s.name}；开启后在对手眼里近乎瞬移/定格，普通混混和常规枪手完全来不及举枪或转身，按真实距离与设备能力体现碾压级先手`,
      ];
    },
  },
  {
    order: 210,
    lines(ctx: StatusContext) {
      const doc = ctx.views.ripperdoc as RipperdocView;
      if (!doc) return [];
      return [
        `义体诊所：${doc.name}（doc=${doc.id}，${doc.note}）；按钮与正文共用医生、货架、报价、折抵和债务校验。玩家接受具体服务与旧件处置后才成交；黑市标签本身不等于存在故障或追踪器。`,
      ];
    },
  },
  {
    order: 230,
    lines(ctx: StatusContext) {
      const debts = ctx.views.ripperdocDebts as RipperdocDebtsView;
      if (debts.length === 0) return [];
      return [
        `欠义体医生的钱：${debts.map((d) => `${d.docName} ${d.amount} 欧元，${d.due} 前还`).join("、")}；按钮或正文 cyberware repay 共用还款结算，不另写 trade。催款要符合实际到期和医生知情。`,
      ];
    },
  },
];
