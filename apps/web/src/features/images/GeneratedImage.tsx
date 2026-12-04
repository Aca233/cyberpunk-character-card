import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, type StoredImage } from "../../api/client";
import { Button } from "../../ui/Button";
import { useLayer } from "../../ui/layers";
import { Panel } from "../../ui/Panel";
import styles from "./images.module.css";

export function useGeneratedImage(imageId: string | null | undefined) {
  const id = imageId?.trim() || "";
  return useQuery({
    queryKey: ["image", id],
    queryFn: () => api.getImage(id),
    enabled: id !== "",
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

export function downloadStoredImage(image: StoredImage, filenameBase = "cyberpunk-art"): void {
  const ext = image.mimeType.includes("jpeg")
    ? "jpg"
    : image.mimeType.includes("webp")
      ? "webp"
      : "png";
  const link = document.createElement("a");
  link.href = image.dataUrl;
  link.download = `${filenameBase.replace(/[\\/:*?"<>|]/g, "_") || "image"}.${ext}`;
  link.click();
}

export function GeneratedImage({
  imageId,
  alt,
  className,
  fallback = null,
  onLoaded,
}: {
  readonly imageId: string | null | undefined;
  readonly alt: string;
  readonly className?: string | undefined;
  readonly fallback?: ReactNode;
  readonly onLoaded?: ((image: StoredImage) => void) | undefined;
}) {
  const query = useGeneratedImage(imageId);
  if (!imageId || query.isError || (!query.isPending && !query.data)) {
    return <>{fallback}</>;
  }
  if (query.isPending) {
    return <span className={styles.imgPlaceholder}>…</span>;
  }
  return (
    <img
      src={query.data.dataUrl}
      alt={alt}
      className={className}
      onLoad={() => onLoaded?.(query.data)}
    />
  );
}

/** 把任意图片地址（data URL 或 http(s) 路径）存成本地文件 */
export function downloadImageUrl(url: string, filenameBase = "cyberpunk-art"): void {
  const ext = /^data:image\/(\w+)/.exec(url)?.[1] ?? "png";
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filenameBase.replace(/[\\/:*?"<>|]/g, "_") || "image"}.${ext === "jpeg" ? "jpg" : ext}`;
  link.click();
}

/**
 * 大图预览。两种来源都支持：
 * - imageId：玩家 AI 生图，从 IndexedDB 读，能显示生成提示词并下载
 * - src：默认写实立绘的地址，直接当 <img> 用，没有提示词
 * 任一都没给时不渲染。
 */
export function ImageLightbox({
  imageId,
  src,
  title,
  onReplace,
  replaceLabel = "重新生成 / 更换图片",
  onClose,
}: {
  readonly imageId?: string | null | undefined;
  readonly src?: string | null | undefined;
  readonly title: string;
  readonly onReplace?: (() => void) | undefined;
  readonly replaceLabel?: string | undefined;
  readonly onClose: () => void;
}) {
  const id = imageId?.trim() || "";
  const directSrc = src?.trim() || "";
  const open = id !== "" || directSrc !== "";
  useLayer(onClose, open);
  // 走 IndexedDB 的那条才需要查；给了 src 就别查
  const query = useGeneratedImage(id === "" ? null : id);
  if (!open) return null;

  const pending = id !== "" && query.isPending;
  const stored = id !== "" ? query.data : undefined;
  const imgSrc = stored?.dataUrl ?? directSrc;
  const promptText = stored?.revisedPrompt ?? stored?.prompt;

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        aria-label="关闭预览"
        className={styles.backdropDismiss}
        onClick={onClose}
      />
      <div className={styles.lightbox}>
        <Panel line="var(--cp-cyan)">
          <div className={styles.modalHead}>
            <h2 className={styles.modalTitle}>{title}</h2>
            <Button small keyId="key.esc" onClick={onClose}>
              关闭
            </Button>
          </div>
          <div className={styles.lightboxBody}>
            <div className={styles.lightboxImgWrap}>
              {pending ? (
                <span className={styles.previewStatus}>正在读取图片…</span>
              ) : imgSrc ? (
                <img src={imgSrc} alt={title} className={styles.lightboxImg} />
              ) : (
                <span className={styles.previewStatus}>找不到这张图片（可能已清除）</span>
              )}
            </div>
            {imgSrc && !pending && (
              <>
                {promptText ? (
                  <p className={styles.lightboxPrompt} title="生成提示词">
                    {promptText}
                  </p>
                ) : (
                  <p className={styles.lightboxPrompt} data-muted>
                    默认立绘，没有生成提示词。点「{replaceLabel}」可用 AI 另画一张。
                  </p>
                )}
                <div className={styles.actions}>
                  {onReplace && (
                    <Button
                      small
                      primary
                      onClick={() => {
                        onClose();
                        onReplace();
                      }}
                    >
                      {replaceLabel}
                    </Button>
                  )}
                  <Button
                    small
                    onClick={() =>
                      stored ? downloadStoredImage(stored, title) : downloadImageUrl(imgSrc, title)
                    }
                  >
                    下载图片
                  </Button>
                  <Button small onClick={onClose}>
                    关闭
                  </Button>
                </div>
              </>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
