import { type ReactNode, useEffect, useRef } from "react";
import { usePeek } from "./peek";
import styles from "./story-hud.module.css";
import type { StoryPanels } from "./useStoryPanels";

const titles: Record<string, string> = {
  bio: "人物档案",
  weapon: "装备与物品",
  unread: "通讯终端",
  track: "追踪",
  scene: "当前地点",
};

/** 窄屏一次只挂载一个详情。在场人物卡自己占一层，外壳不重复注册。 */
export function StorySheet({ panels, children }: { panels: StoryPanels; children: ReactNode }) {
  const { expand, peek } = panels;
  usePeek(expand?.startsWith("person:") ? "scene" : (expand ?? ""), expand, peek.setExpand);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  const title = titles[expand ?? ""] ?? "在场目标";
  return (
    <section
      className={styles.sheet}
      data-panel={expand}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <button ref={back} type="button" onClick={panels.closePinned}>
          返回剧情
        </button>
      </header>
      {children}
    </section>
  );
}
