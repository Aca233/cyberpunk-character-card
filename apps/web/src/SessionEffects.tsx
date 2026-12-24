import { useEffect } from "react";
import { useRoutePreload } from "./assets/usePreload";
import { useStory } from "./features/story/store";

export default function SessionEffects() {
  const busy = useStory((s) => s.phase !== "idle");
  useRoutePreload(busy);
  // 回合在内存中继续运行，切到设置后刷新或关闭页面也需要提醒。
  useEffect(() => {
    if (!busy) return;
    const warnLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnLeave);
    return () => window.removeEventListener("beforeunload", warnLeave);
  }, [busy]);

  return null;
}
