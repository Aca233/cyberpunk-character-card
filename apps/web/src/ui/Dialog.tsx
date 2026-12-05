import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { playSfx } from "../audio";
import { Asset } from "./Asset";
import styles from "./dialog.module.css";
import { useLayer } from "./layers";
import { Panel } from "./Panel";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  readonly title: string;
  readonly tone?: "warning" | "danger" | "info";
  /** 宽表单弹窗模式：拓宽容器并省去左侧警示图标，避免复杂表单被截断 */
  readonly wide?: boolean;
  readonly children: ReactNode;
  /** 底部按钮 */
  readonly actions: ReactNode;
  readonly onClose?: () => void;
}

/** 原作样式的提示框：居中、左侧警示图标、底部按钮；占面板栈顶，Esc 关闭（没有 onClose 时 Esc 不穿透到下层） */
export function Dialog({
  title,
  tone = "warning",
  wide = false,
  children,
  actions,
  onClose,
}: DialogProps) {
  useLayer(() => onClose?.());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    playSfx(tone === "danger" ? "warning" : "panelOpen");
  }, [tone]);

  // 焦点管理：打开时把焦点移进弹窗（优先首个可见可聚焦元素，否则弹窗本体），
  // Tab/Shift+Tab 在弹窗内循环，关闭时归还到打开前的元素
  useEffect(() => {
    const node = dialogRef.current;
    if (!node) return;
    const prev = document.activeElement as HTMLElement | null;
    const visible = () =>
      Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null,
      );
    const first = visible()[0];
    (first ?? node).focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = visible();
      if (items.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const head = items[0] as HTMLElement;
      const tail = items[items.length - 1] as HTMLElement;
      const active = document.activeElement;
      if (event.shiftKey && (active === head || active === node)) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && active === tail) {
        event.preventDefault();
        head.focus();
      }
    };
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("keydown", onKeyDown);
      // 仅当归还目标仍在文档里时才归还，避免抢走后继弹窗焦点
      if (prev && document.contains(prev)) prev.focus();
    };
  }, []);
  const color =
    tone === "danger"
      ? "var(--cp-danger)"
      : tone === "info"
        ? "var(--cp-cyan)"
        : "var(--cp-yellow)";
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: 点击半透明遮罩关闭弹窗，键盘 Esc 已由 useLayer 负责
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc 关闭已由 useLayer 注册
    <div
      className={styles.backdrop}
      // 点背景关闭等同于 Esc：只有提供了 onClose 的弹窗才允许，避免误关不可逆确认
      onClick={onClose ? (e) => e.target === e.currentTarget && onClose() : undefined}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={styles.dialog}
        data-wide={wide ? "" : undefined}
      >
        <Panel line={color} className={styles.panel}>
          <div className={styles.layout}>
            {!wide && (
              <Asset id="fluff.attentionFill" height={56} tint={color} className={styles.icon} />
            )}
            <div className={styles.content}>
              <h2 className={styles.title} style={{ color }}>
                {title}
              </h2>
              <div className={styles.text}>{children}</div>
              <div className={styles.actions}>{actions}</div>
            </div>
          </div>
        </Panel>
      </div>
    </div>,
    document.body,
  );
}
