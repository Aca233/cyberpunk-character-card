import { useEffect, useState } from "react";

/**
 * 软键盘遮挡高度（px）。
 *
 * 移动端弹出软键盘时，`visualViewport.height` 会缩小，但布局视口（100dvh）不变，
 * 底部常驻的输入栏、快捷栏、键位提示就会被键盘盖住。这里算出被遮挡的像素高度，
 * 交给底部容器撑出等量 padding，让输入栏浮到键盘上方。
 *
 * 只在视口高度明显收缩（> 120px）时认为键盘弹出，避免地址栏收放导致的抖动被误判。
 * 桌面端或浏览器不支持 visualViewport 时恒为 0。
 */
export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;

    const measure = () => {
      // 布局视口高 − 可视视口高，所得即键盘/工具栏遮挡的部分
      const covered = window.innerHeight - vv.height - vv.offsetTop;
      setInset(covered > 120 ? Math.round(covered) : 0);
    };

    measure();
    vv.addEventListener("resize", measure);
    vv.addEventListener("scroll", measure);
    return () => {
      vv.removeEventListener("resize", measure);
      vv.removeEventListener("scroll", measure);
    };
  }, []);

  return inset;
}
