import { type ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";
import { playSfx } from "../audio";
import { Asset } from "./Asset";
import styles from "./dialog.module.css";
import { useLayer } from "./layers";
import { Panel } from "./Panel";
import { useDialogFocus } from "./useDialogFocus";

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
  const dialogRef = useDialogFocus();
  useEffect(() => {
    playSfx(tone === "danger" ? "warning" : "panelOpen");
  }, [tone]);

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
