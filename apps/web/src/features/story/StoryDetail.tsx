import { Component, type ReactNode, Suspense } from "react";
import { useLayer } from "../../ui/layers";
import styles from "./story-hud.module.css";

interface Props {
  children: ReactNode;
  overlay?: boolean;
  onClose: () => void;
}
function Fallback({ overlay, onClose, failed }: Omit<Props, "children"> & { failed?: boolean }) {
  useLayer(onClose, !!overlay);
  return (
    <div role="status" className={overlay ? styles.waiting : styles.inlineWait}>
      {failed ? "面板加载失败，请关闭后刷新页面再试。" : "正在打开…"}
      <button type="button" onClick={onClose}>
        {failed ? "关闭" : "取消"}
      </button>
    </div>
  );
}
/** 面板的代码加载或渲染失败不卸载正文、输入栏或会话订阅。 */
export class StoryDetail extends Component<Props, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    const { children, ...props } = this.props;
    if (this.state.failed) return <Fallback {...props} failed />;
    return <Suspense fallback={<Fallback {...props} />}>{children}</Suspense>;
  }
}
