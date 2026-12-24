import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AssetId } from "../../assets";
import { cssUrl, NineSlice } from "../../ui/Asset";
import styles from "./corners.module.css";
import neural from "./neural.module.css";
import { type Expand, peekOnTop, type SetExpand } from "./peek";
import { ignoreStoryKey } from "./useStoryInput";
/** 九宫格切法照正式页面里同一张素材的用法 */
export const CELL_SLICE = [20, 30, 30, 20] as const; // MapPanel 筛选格 map.filterCell*
export const QH_CELL_SLICE = [18, 22, 22, 18] as const; // 原作 qh.cell* 切角读数格
export const TOOLTIP_SLICE = [10, 30, 70, 10] as const; // MapPanel 地图提示 map.tooltip*
export const PANEL_SLICE = [20, 20, 30, 30] as const; // MapPanel 侧板 map.panel*
export const SLOT_SLICE = [20, 38, 50, 38] as const; // 原 Hud 武器格 hud.slot*
/** 原作 map.shadowSmall 模糊方块（109×109）：四边各留 40 原图像素当软边，中间拉伸 */
const SHADOW_SLICE = 40;

/**
 * 立体感（用户定的，计划第十二节第 9 条）：框后面垫一层原作阴影素材，往右下错开，块像浮在画面上。
 * 不用 CSS 的 box-shadow 或滤镜，位置和错开量见 corners.module.css 的 .shadow
 */
export function BlockShadow() {
  return (
    <NineSlice
      id="map.shadowSmall"
      tint="rgb(0 0 0 / 46%)"
      slice={SHADOW_SLICE}
      className={styles.shadow}
    />
  );
}

/**
 * 贴合原作九宫格斜切轮廓的压铸暗面材质 + 随 3D 倾角流动的斜向掠射玻璃高光。
 * 直接用同款九宫格蒙版裁切，保证斜切角、缺口完全吻合不漏矩形死角；展开态自动隐去。
 */
export function CardGlare({
  maskId,
  slice,
  tone = "cyan",
}: {
  readonly maskId: AssetId;
  readonly slice: number | readonly [number, number, number, number];
  readonly tone?: "red" | "cyan" | "yellow";
}) {
  const toneClass =
    tone === "red" ? styles.glareRed : tone === "yellow" ? styles.glareYellow : styles.glareCyan;
  return (
    <NineSlice
      id={maskId}
      tint="transparent"
      slice={slice}
      className={`${styles.cardGlare} ${toneClass}`}
    />
  );
}

/**
 * 贴合原作九宫格斜切框线（*Fg）的赛博能量流光边框：
 * 用同款 *Fg 蒙版裁切双光束旋转锥形渐变 + 悬停电弧追踪热点，零矩形漏边、完整走过斜切角与缺口；
 * 展开抽屉后自动收敛为柔和呼吸流光，低血/敌对/紧急态自动提速增亮。
 */
export function CardBorderFx({
  maskId,
  slice,
  tone = "cyan",
  phase = 0,
  urgent = false,
}: {
  readonly maskId: AssetId;
  readonly slice: number | readonly [number, number, number, number];
  readonly tone?: "red" | "cyan" | "yellow" | "danger";
  /** 错开各角卡片的光束起始相位（秒，负值表示从周期中间起跑，避免全屏齐步转） */
  readonly phase?: number;
  readonly urgent?: boolean;
}) {
  const toneClass =
    tone === "danger"
      ? styles.borderFxDanger
      : tone === "red"
        ? styles.borderFxRed
        : tone === "yellow"
          ? styles.borderFxYellow
          : styles.borderFxCyan;
  const style =
    phase !== 0 ? ({ ["--border-delay" as string]: `${phase}s` } as CSSProperties) : undefined;
  return (
    <NineSlice
      id={maskId}
      tint="transparent"
      slice={slice}
      {...(style ? { style } : {})}
      className={`${styles.cardBorderFx} ${toneClass}${urgent ? ` ${styles.borderFxUrgent}` : ""}`}
    />
  );
}

/** 每一块都拿到同一份展开状态，同一时间只展开一处 */
export interface PeekState {
  readonly expand: Expand | null;
  readonly setExpand: SetExpand;
}

/** 钉住后块里的页签：原作 tab.bg，切法同神经界面 */
export function PinTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  /** id、名字、角标数、可选激活圆点（如当前有可达存放点） */
  readonly tabs: readonly (readonly [T, string, number] | readonly [T, string, number, boolean])[];
  readonly value: T;
  readonly onChange: (id: T) => void;
}) {
  // 只为当前可见页签注册 Q/E；按钮、计数和键盘循环使用同一份顺序。
  const nav = useRef<HTMLElement>(null);
  const cycle = useEffectEvent((event: KeyboardEvent) => {
    if (ignoreStoryKey(event) || !peekOnTop() || tabs.length < 2) return;
    const key = event.key.toLowerCase();
    if (key !== "q" && key !== "e") return;
    const i = Math.max(
      0,
      tabs.findIndex(([id]) => id === value),
    );
    const next = tabs[(i + (key === "e" ? 1 : -1) + tabs.length) % tabs.length];
    if (next) {
      event.preventDefault();
      onChange(next[0]);
    }
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => cycle(e);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  useLayoutEffect(() => {
    nav.current
      ?.querySelector(`[data-tab="${CSS.escape(value)}"]`)
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [value]);
  return (
    <nav ref={nav} className={neural.pinTabs}>
      {tabs.map(([id, name, badge, dot]) => (
        <button
          key={id}
          data-tab={id}
          type="button"
          className={neural.tab}
          aria-pressed={id === value}
          data-sfx={id === value ? "none" : "tab"}
          onClick={() => onChange(id)}
        >
          <NineSlice id="tab.bg" tint="currentColor" slice={14} className={neural.tabBg} />
          <span className={neural.inner}>
            {dot && <i className={neural.tabDot} aria-hidden />}
            {name}
            {badge > 0 && <b className={neural.badge}>{badge}</b>}
          </span>
        </button>
      ))}
    </nav>
  );
}

/**
 * 一侧的角块排成一列：一块长高时把同侧别的块推开，不盖住；
 * quiet（沉浸模式）下非展开角块柔和退隐，悬停或钉住时立刻恢复清晰
 */
export function CornerSide({
  side,
  quiet = false,
  children,
}: {
  readonly side: "left" | "right";
  readonly quiet?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className={styles.side} data-side={side} data-quiet={quiet || undefined}>
      {children}
    </div>
  );
}

/** 长出来的部分最低留这么高，列再矮也不压成一条缝 */
const ROOM_MIN = 160;

/**
 * 长出来的部分最多长到同侧这一列剩下的高度（第十二节第 10 条）：同侧别的块收成一行后空出多少就用多少，
 * 内容放得下就不出滚动条，放不下才在里面滚。量的是块里除了长出来那部分以外的高度，长高动画不影响结果
 */
function useRoomLeft(open: boolean) {
  const clip = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const el = clip.current;
    const block = el?.closest<HTMLElement>("[data-side] > *");
    const side = block?.parentElement;
    if (!el || !block || !side) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(side).rowGap) || 0;
      // 收起后 display: none 的不占位，也不算间距
      const others = [...side.children].filter((c) => c !== block && c.getClientRects().length > 0);
      const used = others.reduce((sum, c) => sum + c.getBoundingClientRect().height + gap, 0);
      // 在场人物展开时顶栏与常态摘要格均收起为 0，固定边距仅为展开框自身上下内边距（避免过渡首帧把尚未收完的摘要算进 fixed 导致 185ms 后跳高）
      const isPersonCard = Boolean(el.closest(`.${styles.person}`));
      const fixed = isPersonCard
        ? 24
        : block.getBoundingClientRect().height - el.getBoundingClientRect().height;
      const next = Math.max(ROOM_MIN, Math.floor(side.clientHeight - used - fixed));
      setRoom((prev) => (prev === next ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(side);
    ro.observe(block);
    for (const c of side.children) if (c !== block) ro.observe(c);
    const settle = window.setTimeout(measure, GROW_MS + 25);
    return () => {
      window.clearTimeout(settle);
      ro.disconnect();
    };
  }, [open]);
  return { clip, room };
}

/** 同 corners.module.css 里 .grow 收起的过渡时长（用户嫌拖拉，收短到 160） */
const GROW_MS = 160;

/**
 * 收起时晚一拍撤掉（计划第十二节第 9 条）：长出来那部分先收完，再把加宽的块、档案改回原宽，
 * 免得内容收到一半就被挤成窄条、整块跳一下。打开时立刻生效；减少动态效果时不等
 */
export function useLinger(on: boolean): boolean {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (!held && !on) return;
    if (on || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setHeld(on);
      return;
    }
    const t = window.setTimeout(() => setHeld(false), GROW_MS);
    return () => window.clearTimeout(t);
  }, [on, held]);
  return on || held;
}

/** 同 corners.module.css 里 .side > .block 宽度过渡的时长（用户嫌拖拉，收短到 160） */
const WIDTH_MS = 160;

/**
 * 块开着时切到宽度不同的页签（义体→人物、私信→新闻）：宽度过渡那 260ms 里返回 true，
 * CSS 据此先把长出来的内容淡出，宽度到位后再淡入，不让人看到内容一边缩一边重排（用户嫌过渡垃圾，计划第十二节第 11、12 条）。
 * 整块打开、收起不算；减少动态效果时不做
 */
export function useResizing(wideOn: boolean, open: boolean): boolean {
  const [resizing, setResizing] = useState(false);
  const prev = useRef(wideOn);
  useEffect(() => {
    const changed = prev.current !== wideOn;
    prev.current = wideOn;
    if (!changed || !open || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setResizing(true);
    const t = window.setTimeout(() => setResizing(false), WIDTH_MS);
    return () => window.clearTimeout(t);
  }, [wideOn, open]);
  return resizing;
}

/**
 * 块长出来的那部分（第十二节第 9 条）：就在块自己的框里，接在常态内容后面往下长（底部的块往上长），
 * 框跟着变高，不另弹一层。悬停和按键钉住看到的是同一份完整内容；高度有上限，超出就在里面滚，
 * 不会长成一整列侧栏
 */
export function Grow({
  open,
  title,
  hint,
  head,
  line,
  children,
}: {
  readonly open: boolean;
  readonly title?: ReactNode;
  /** 标题右边写这块对应的键 */
  readonly hint?: string;
  /** 自定义顶栏（如生物监测直接放页签+快捷键，避免多层叠标题） */
  readonly head?: ReactNode;
  readonly line: string;
  readonly children: ReactNode;
}) {
  const { clip, room } = useRoomLeft(open);
  // 未展开时不挂载子树：避免隐藏的物品栏截获快捷键、通讯页已读或档案请求。
  if (!open) return null;
  return (
    <div
      className={styles.grow}
      data-open={open || undefined}
      aria-hidden={!open}
      style={{ "--accent": line } as CSSProperties}
    >
      <div ref={clip} className={styles.growClip}>
        <div className={styles.growBody} style={room === null ? undefined : { maxHeight: room }}>
          <span
            className={styles.peekLine}
            style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
            aria-hidden
          />
          {head !== undefined ? (
            head
          ) : title !== undefined ? (
            <header className={styles.peekHead}>
              <span>{title}</span>
              {hint && <kbd>{hint}</kbd>}
            </header>
          ) : null}
          {children}
        </div>
      </div>
    </div>
  );
}

export function isNestedInteractive(
  target: EventTarget | null,
  currentTarget: EventTarget,
): boolean {
  return (
    target instanceof Element &&
    target.closest("button, input, textarea, select, a, [role='button'], details, summary") !==
      currentTarget
  );
}
