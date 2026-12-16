import type { StatusContext, SystemStatus } from "../../kernel/system";
import type { moneyView } from "./view";

/** 【当前状态】里欧元与日常经济体面 */

type MoneyView = ReturnType<typeof moneyView>;

const moneyOf = (ctx: StatusContext) => ctx.views.money as MoneyView;

export const economyStatus: readonly SystemStatus[] = [
  {
    order: 50,
    lines(ctx) {
      const m = moneyOf(ctx);
      const assetTail = m.wealth.assets.length > 0 ? `；名下：${m.wealth.assets.join("、")}` : "";
      return [
        `欧元：${m.eddies.toLocaleString("en-US")}（${m.wealth.label}——${m.wealth.summary}${assetTail}）`,
      ];
    },
  },
];
