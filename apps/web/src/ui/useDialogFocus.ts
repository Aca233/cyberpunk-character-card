import { useLayoutEffect, useRef } from "react";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogFocus() {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // 焦点管理：打开时把焦点移进弹窗（优先首个可见可聚焦元素，否则弹窗本体），
  // Tab/Shift+Tab 在弹窗内循环，关闭时归还到打开前的元素
  useLayoutEffect(() => {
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
      if (
        prev &&
        document.contains(prev) &&
        (node.contains(document.activeElement) || document.activeElement === document.body)
      )
        prev.focus({ preventScroll: true });
    };
  }, []);
  return dialogRef;
}
