import { useEffect, useRef, useState } from "react";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { ITEM_CELL_SLICE } from "../../ui/Panel";
import { useCardTilt } from "../../ui/useCardTilt";
import { CHANGELOG_ENTRIES } from "./changelog";
import styles from "./menu.module.css";
/** 主菜单右侧：更新日志终端（原作斜切容器 + 顶部版本切换 + 可滚完整日志列表，无底部留白） */
export default function ChangelogPanel() {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const current = CHANGELOG_ENTRIES[selectedIndex] ?? CHANGELOG_ENTRIES[0];
  const tabsRef = useRef<HTMLDivElement>(null);
  // 版本标签横向可滚，右侧渐隐提示还有内容；滚到最右端后去掉渐隐，免得右边缘一直蒙灰
  const [tabsAtEnd, setTabsAtEnd] = useState(false);
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const sync = () => setTabsAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      ro.disconnect();
    };
  }, []);
  const tilt = useCardTilt<HTMLElement>({
    maxRotate: 2.2,
    shadowShift: 3,
  });
  if (!current) return null;

  return (
    <aside className={styles.changelog} aria-label="更新日志" {...tilt}>
      <NineSlice
        id="notify.itemCellBg"
        slice={ITEM_CELL_SLICE}
        tint="var(--cp-menu-changelog-bg)"
        className={styles.changelogBg}
      />
      <NineSlice
        id="notify.itemCellBg"
        slice={ITEM_CELL_SLICE}
        tint="transparent"
        className={styles.cardGlare}
      />
      <NineSlice
        id="notify.itemCellFg"
        slice={ITEM_CELL_SLICE}
        tint="var(--cp-red)"
        className={styles.changelogFg}
      />

      <div className={styles.changelogInner}>
        <header className={styles.changelogHead}>
          <div className={styles.changelogTitleGroup}>
            <Asset
              id="panel.glowLeft"
              height={22}
              tint="var(--cp-yellow)"
              className={styles.changelogGlow}
            />
            <span className={styles.changelogCode}>{"PATCH // LOG"}</span>
            <h2 className={styles.changelogTitle}>更新日志</h2>
          </div>
          <div
            ref={tabsRef}
            className={styles.changelogTabs}
            data-at-end={tabsAtEnd || undefined}
            role="tablist"
            aria-label="版本切换"
          >
            {CHANGELOG_ENTRIES.map((entry, idx) => (
              <button
                key={entry.version}
                type="button"
                role="tab"
                aria-selected={idx === selectedIndex}
                className={styles.changelogTab}
                data-active={idx === selectedIndex || undefined}
                onClick={() => setSelectedIndex(idx)}
              >
                <span className="num">{entry.version}</span>
                {entry.latest && <span className={styles.changelogTabNew}>NEW</span>}
              </button>
            ))}
          </div>
        </header>

        <span
          className={styles.changelogDivider}
          style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
          aria-hidden
        />

        <div className={styles.changelogContent} key={current.version}>
          <div className={styles.changelogSummary}>
            <div className={styles.changelogSummaryLeft}>
              <span className={styles.changelogVersionPill}>{current.version}</span>
              <h3 className={styles.changelogEntryTitle}>{current.title}</h3>
            </div>
            <time className={`${styles.changelogDate} num`}>{current.date}</time>
          </div>
          <ul className={styles.changelogItems}>
            {current.items.map((item) => (
              <li
                key={`${current.version}-${item.tag}-${item.text}`}
                className={styles.changelogItem}
              >
                <span className={styles.changelogTag} data-tag={item.tag}>
                  {item.tag}
                </span>
                <span className={styles.changelogText}>{item.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </aside>
  );
}
