import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, type SaveSummary } from "../../api/client";
import { playSfx, toggleMute, useAudioPrefs, useAudioState } from "../../audio";
import { formatDate } from "../../labels";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import { KeyBar, KeyHint } from "../../ui/KeyHint";
import { layerOpen } from "../../ui/layers";
import { MenuItem } from "../../ui/MenuItem";
import { ITEM_CELL_SLICE, Panel } from "../../ui/Panel";
import { useCardTilt } from "../../ui/useCardTilt";
import { EmptyState } from "../status/StatusParts";
import { SHELL_THEMES, themeById } from "../theme/catalog";
import { ShellBackdrop } from "../theme/ShellBackdrop";
import { useShellTheme } from "../theme/store";
import { downloadJson } from "./download";
import styles from "./menu.module.css";
import { recentSaves } from "./recent";

const loadNewSave = () => import("./NewSave");
const NewSave = lazy(loadNewSave);
const CharacterPanel = lazy(() => import("./CharacterPanel"));
const ImportSave = lazy(() => import("./ImportSave"));
const ChangelogPanel = lazy(() => import("./ChangelogPanel"));
const ThemeGrid = lazy(() => import("../theme/ThemeModal").then((m) => ({ default: m.ThemeGrid })));
const ThemeLyricsStage = lazy(() =>
  import("../theme/ThemeLyricsStage").then((m) => ({ default: m.ThemeLyricsStage })),
);

type Item = "continue" | "new" | "load" | "characters" | "workshop" | "theme" | "settings";

/** 右侧舞台的标题，跟着左边选中的菜单项走 */
const STAGE_TITLES: Partial<Record<Item, string>> = {
  continue: "继续",
  new: "新建存档",
  load: "读取存档",
  characters: "角色档案",
  workshop: "创意工坊",
  theme: "界面主题",
  settings: "设置",
};

const STAGE_CODES: Partial<Record<Item, string>> = {
  continue: "01 // RESUME",
  new: "02 // NEW_RUN",
  load: "03 // ARCHIVE",
  characters: "04 // CITIZEN_ID",
  workshop: "05 // WORKSHOP",
  theme: "06 // SHELL_THEME",
  settings: "07 // SYS_CONFIG",
};

const CELL_SLICE = [20, 30, 30, 20] as const;

/**
 * 主菜单：共享外壳背景层（支持默认夜之城或按需下载的动态主题）与原作 panel.frame 外框；
 * 居中双栏布局：左栏放大版 Logo + 导航菜单 + 终端状态，右栏上方当前选中舞台 + 下方更新日志终端
 */
export function MainMenu() {
  const navigate = useNavigate();
  const audioPrefs = useAudioPrefs();
  const audioState = useAudioState();
  const shellTheme = useShellTheme();
  const activeTheme = themeById(shellTheme.effectiveId);
  const saves = useQuery({ queryKey: ["saves"], queryFn: api.saves });
  const health = useQuery({ queryKey: ["health"], queryFn: api.health });
  const [focus, setFocus] = useState<Item>("continue");
  const [showLog, setShowLog] = useState(false);
  const queryClient = useQueryClient();
  const characters = useQuery({
    queryKey: ["characters"],
    queryFn: api.characters,
    staleTime: 60_000,
  });
  useEffect(() => {
    void queryClient.prefetchQuery({
      queryKey: ["scenarios"],
      queryFn: api.scenarios,
      staleTime: Number.POSITIVE_INFINITY,
    });
    const timer = window.setTimeout(() => {
      void loadNewSave();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [queryClient]);
  const profiles = useQuery({ queryKey: ["profiles"], queryFn: api.profiles, retry: false });

  const sorted = useMemo(() => recentSaves(saves.data ?? []), [saves.data]);
  const playable = sorted.filter((save) => !save.corrupt);
  const latest = playable[0];

  const [immersive, setImmersive] = useState(false);
  const [loadFilter, setLoadFilter] = useState("");
  // 悬停预览会卸载舞台内容，建档输入随主菜单而非当前舞台存活。
  const [newSaveDraft, setNewSaveDraft] = useState({
    selectedId: "",
    scenarioId: "",
    title: "",
    customStartLocation: "",
  });
  const layoutRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const itemRefs = useRef<Partial<Record<Item, HTMLButtonElement | null>>>({});

  // 主菜单双栏跟随鼠标做极轻的 3D 全息视角微偏（零重渲染，减动效或切后台自动停止）
  useEffect(() => {
    const el = layoutRef.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let targetRx = 0;
    let targetRy = 0;
    let curRx = 0;
    let curRy = 0;
    let raf = 0;

    const tick = () => {
      raf = 0;
      if (document.hidden) return;
      curRx += (targetRx - curRx) * 0.08;
      curRy += (targetRy - curRy) * 0.08;
      el.style.setProperty("--hud-rx", `${curRx.toFixed(3)}deg`);
      el.style.setProperty("--hud-ry", `${curRy.toFixed(3)}deg`);
      if (Math.abs(targetRx - curRx) > 0.015 || Math.abs(targetRy - curRy) > 0.015) {
        raf = requestAnimationFrame(tick);
      }
    };

    const schedule = () => {
      if (raf === 0 && !document.hidden) raf = requestAnimationFrame(tick);
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const nx = event.clientX / Math.max(1, window.innerWidth) - 0.5;
      const ny = event.clientY / Math.max(1, window.innerHeight) - 0.5;
      targetRy = nx * 2.4;
      targetRx = -ny * 1.8;
      schedule();
    };

    const onLeave = () => {
      targetRx = 0;
      targetRy = 0;
      schedule();
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      if (raf !== 0) cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      el.style.removeProperty("--hud-rx");
      el.style.removeProperty("--hud-ry");
    };
  }, []);

  const modelReady = health.data
    ? health.data.config === "ok" && health.data.models?.ready !== false
    : null;

  const primaryItems: {
    id: Item;
    label: string;
    hint?: string | undefined;
    hintTone?: "dim" | "cyan" | "warn" | undefined;
    disabled?: boolean;
    reason?: string;
  }[] = [
    {
      id: "continue",
      label: "继续",
      hint:
        latest?.title ?? (saves.isSuccess ? (sorted.length ? "请导入备份" : "无存档") : undefined),
      hintTone: latest ? "cyan" : "dim",
      disabled: !latest,
      reason: saves.isPending ? "正在读取存档" : sorted.length ? "没有可读取的存档" : "还没有存档",
    },
    {
      id: "new",
      label: "新建存档",
      hint: characters.data ? `${characters.data.length} 张卡` : undefined,
    },
    {
      id: "load",
      label: "读取存档",
      hint: saves.isSuccess ? `${sorted.length} 份` : undefined,
    },
    {
      id: "characters",
      label: "角色",
      hint: characters.data ? `${characters.data.length}` : undefined,
    },
  ];

  const utilityItems: {
    id: Item;
    label: string;
    hint?: string | undefined;
    hintTone?: "dim" | "cyan" | "warn" | undefined;
    disabled?: boolean;
    reason?: string;
  }[] = [
    {
      id: "workshop",
      label: "创意工坊",
      hint: "社区广场",
      hintTone: "cyan",
    },
    {
      id: "theme",
      label: "界面主题",
      hint: activeTheme.name,
      hintTone: "cyan",
    },
    {
      id: "settings",
      label: "设置",
      hint: modelReady === false ? "未配好" : modelReady ? "就绪" : undefined,
      hintTone: modelReady === false ? "warn" : modelReady ? "cyan" : "dim",
    },
  ];

  const allItems = [...primaryItems, ...utilityItems];

  useEffect(() => {
    const root = document.documentElement;
    if (immersive) root.dataset.menuImmersive = "true";
    else delete root.dataset.menuImmersive;
    return () => {
      delete root.dataset.menuImmersive;
    };
  }, [immersive]);

  const select = (id: Item) => {
    if (immersive) setImmersive(false);
    if (id === "continue" && latest) navigate(`/play/${latest.id}`);
    else if (id === "workshop") navigate("/workshop");
    else if (id === "settings") navigate("/settings");
    else {
      setFocus(id);
      if (window.matchMedia("(width < 900px)").matches)
        requestAnimationFrame(() => stageRef.current?.scrollIntoView({ block: "start" }));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || layerOpen()) return;
      const active = document.activeElement;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        if (e.key === "Escape" && stageRef.current?.contains(active)) {
          e.preventDefault();
          itemRefs.current[focus]?.focus();
        }
        return;
      }
      if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setImmersive((v) => !v);
        return;
      }
      if (e.key === "Escape" && stageRef.current?.contains(active)) {
        e.preventDefault();
        itemRefs.current[focus]?.focus();
        return;
      }
      const inStage = Boolean(active && stageRef.current?.contains(active));
      if (inStage) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const enabled = allItems.filter((i) => !i.disabled).map((i) => i.id);
      const at = enabled.indexOf(focus);
      if (at === -1) {
        e.preventDefault();
        const first = e.key === "ArrowDown" ? enabled[0] : enabled.at(-1);
        if (first) itemRefs.current[first]?.focus();
        return;
      }
      e.preventDefault();
      const next =
        e.key === "ArrowDown"
          ? (enabled[(at + 1) % enabled.length] ?? focus)
          : (enabled[(at - 1 + enabled.length) % enabled.length] ?? focus);
      setFocus(next);
      itemRefs.current[next]?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const normalizedFilter = loadFilter.trim().toLowerCase();
  const filteredSaves = useMemo(() => {
    if (!normalizedFilter) return sorted;
    return sorted.filter((save) => {
      const char = save.character;
      const text = [save.title, char?.name, char?.alias, char?.origin]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return text.includes(normalizedFilter);
    });
  }, [sorted, normalizedFilter]);

  const stageTitle = focus === "continue" && !latest ? "开始游戏" : (STAGE_TITLES[focus] ?? "");
  const stageCode = focus === "continue" && !latest ? "01 // WELCOME" : (STAGE_CODES[focus] ?? "");
  const stageCount =
    focus === "load" && saves.isSuccess
      ? normalizedFilter
        ? `${filteredSaves.length} / ${sorted.length} 个存档`
        : `${sorted.length} 个存档`
      : focus === "continue" && latest
        ? "最近一次冒险"
        : focus === "theme"
          ? `${SHELL_THEMES.length} 套可选`
          : "";
  const narratorName = profiles.data?.narrator;
  const statusTilt = useCardTilt<HTMLDivElement>({
    maxRotate: 5.5,
    shadowShift: 4.5,
  });

  return (
    <main className={styles.menu}>
      <ShellBackdrop variant="menu" />

      <div ref={layoutRef} className={styles.layout} data-immersive={immersive || undefined}>
        <aside className={styles.side}>
          <header className={styles.brand}>
            <div className={styles.brandLogoWrap}>
              <Asset
                id="splash.logo"
                height={124}
                alt="赛博朋克2091"
                className={styles.brandLogo}
              />
              <Asset
                id="splash.logo"
                height={124}
                className={`${styles.brandLogo} ${styles.brandGhostA}`}
              />
              <Asset
                id="splash.logo"
                height={124}
                className={`${styles.brandLogo} ${styles.brandGhostB}`}
              />
            </div>
            <div className={styles.brandMeta}>
              <span className={styles.brandTag}>{"NIGHT CITY // 2091"}</span>
              <span className={styles.brandSub}>交互式叙事终端</span>
            </div>
            <span
              className={styles.brandLine}
              style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
              aria-hidden
            />
          </header>

          <nav ref={navRef} className={styles.nav} aria-label="主菜单">
            {primaryItems.map((item) => (
              <MenuItem
                key={item.id}
                buttonRef={(el) => {
                  itemRefs.current[item.id] = el;
                }}
                label={item.label}
                hint={item.hint}
                hintTone={item.hintTone}
                selected={focus === item.id}
                disabled={item.disabled ?? false}
                reason={item.reason}
                onFocus={() => !item.disabled && setFocus(item.id)}
                onSelect={() => select(item.id)}
              />
            ))}
            <span
              className={styles.navDivider}
              style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
              aria-hidden
            />
            {utilityItems.map((item) => (
              <MenuItem
                key={item.id}
                buttonRef={(el) => {
                  itemRefs.current[item.id] = el;
                }}
                label={item.label}
                hint={item.hint}
                hintTone={item.hintTone}
                selected={focus === item.id}
                disabled={item.disabled ?? false}
                reason={item.reason}
                onFocus={() => !item.disabled && setFocus(item.id)}
                onSelect={() => select(item.id)}
              />
            ))}
          </nav>

          <div className={styles.statusCard} {...statusTilt}>
            <NineSlice
              id="notify.itemCellBg"
              slice={ITEM_CELL_SLICE}
              tint="var(--cp-menu-status-bg)"
              className={styles.statusSlice}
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
              tint={modelReady === false ? "var(--cp-yellow)" : "var(--cp-red-dim)"}
              className={styles.statusSlice}
            />
            <div className={styles.statusTop}>
              <span className={styles.statusHead}>终端状态</span>
              <span className={styles.statusMode}>浏览器本地</span>
            </div>
            <dl className={styles.status}>
              <dt>模型</dt>
              <dd data-tone={modelReady === false ? "warn" : modelReady ? "ok" : undefined}>
                {modelReady === null ? (
                  "检查中…"
                ) : modelReady ? (
                  <>就绪{narratorName ? ` · ${narratorName}` : ""}</>
                ) : (
                  <button
                    type="button"
                    className={styles.inlineLink}
                    onClick={() => navigate("/settings")}
                  >
                    未配好 · 去设置 →
                  </button>
                )}
              </dd>
              <dt>存档</dt>
              <dd className="num">
                {saves.isSuccess ? `${sorted.length} 个` : "—"}
                {characters.data ? ` · ${characters.data.length} 张角色卡` : ""}
              </dd>
              <dt>音频</dt>
              <dd data-tone={audioPrefs.muted ? "warn" : "ok"}>
                <button
                  type="button"
                  className={styles.inlineLink}
                  data-sfx="none"
                  title="点击切换静音（快捷键 Alt+M）"
                  onClick={() => {
                    const muted = toggleMute();
                    if (!muted) playSfx("toggleOn");
                  }}
                >
                  {audioPrefs.muted
                    ? "已静音 · 点击开启"
                    : audioState.originalReady
                      ? "原版音频 · 点击静音"
                      : "已开启 · 点击静音"}
                </button>
              </dd>
              <dt>主题</dt>
              <dd data-tone={activeTheme.media ? "ok" : undefined}>
                <button
                  type="button"
                  className={styles.inlineLink}
                  title="切到界面主题面板"
                  onClick={() => select("theme")}
                >
                  {activeTheme.name} · 切换
                </button>
              </dd>
            </dl>
          </div>
        </aside>

        <div className={styles.rightPane} data-log={showLog || undefined}>
          <section ref={stageRef} className={styles.stage} aria-label={stageTitle}>
            <header className={styles.stageHead}>
              <Asset
                id="menu.header"
                tint="var(--cp-red)"
                height={50}
                className={styles.stageHeadBg}
              />
              <Asset
                id="panel.glowLeft"
                height={26}
                tint="var(--cp-cyan)"
                className={styles.stageGlow}
              />
              <div className={styles.stageHeading}>
                {stageCode && <span className={styles.stageCode}>{stageCode}</span>}
                <h1 className={styles.stageTitle}>{stageTitle}</h1>
              </div>
              {stageCount && <span className={styles.stageCount}>{stageCount}</span>}
            </header>
            <span
              className={styles.stageLine}
              style={{ maskImage: cssUrl("tab.line"), WebkitMaskImage: cssUrl("tab.line") }}
              aria-hidden
            />
            <div className={styles.stageBody} key={focus}>
              {health.data &&
                (health.data.config !== "ok" || health.data.models?.ready === false) && (
                  <Panel line="var(--cp-yellow)" className={styles.warn}>
                    <div className={styles.warnRow}>
                      <span>
                        {health.data.models?.narrator.error ??
                          health.data.models?.aux.error ??
                          "模型还没配好，剧情暂时不能开始。"}
                      </span>
                      <Button onClick={() => navigate("/settings")}>去设置</Button>
                    </div>
                  </Panel>
                )}
              {health.isError && (
                <Panel line="var(--cp-danger)" className={styles.warn}>
                  {health.error.message}
                </Panel>
              )}

              {focus === "continue" && latest && (
                <div className={styles.continue}>
                  <SaveCard save={latest} featured onOpen={() => navigate(`/play/${latest.id}`)} />
                  {playable.length > 1 && (
                    <>
                      <div className={styles.groupRow}>
                        <h2 className={styles.groupHead}>其他近期存档</h2>
                        {sorted.length > 5 && (
                          <Button small onClick={() => select("load")}>
                            全部 {sorted.length} 份 →
                          </Button>
                        )}
                      </div>
                      <ul className={styles.saveGrid}>
                        {playable.slice(1, 5).map((save) => (
                          <li key={save.id}>
                            <SaveCard
                              save={save}
                              onOpen={() => navigate(`/play/${save.id}`)}
                              compact
                            />
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
              {focus === "continue" &&
                !latest &&
                (saves.isPending ? (
                  <p role="status">正在读取本机存档…</p>
                ) : saves.isError ? (
                  <div role="alert">
                    <p className={styles.error}>{saves.error.message}</p>
                    <Button onClick={() => void saves.refetch()}>重新读取</Button>
                  </div>
                ) : (
                  <Panel>
                    <div className={styles.form}>
                      <h2 className={styles.groupHead}>初到夜之城</h2>
                      <p className={styles.note}>选择角色和出发地点，或导入此前导出的存档。</p>
                      <div className={styles.saveTools}>
                        <Button primary onClick={() => select("new")}>
                          新建存档
                        </Button>
                        <Button onClick={() => select("load")}>读取存档</Button>
                      </div>
                    </div>
                  </Panel>
                ))}
              <Suspense fallback={<p role="status">正在载入{stageTitle}…</p>}>
                {(focus === "new" ||
                  focus === "load" ||
                  focus === "characters" ||
                  focus === "theme") && (
                  <>
                    {focus === "new" && (
                      <NewSave
                        draft={newSaveDraft}
                        onChange={setNewSaveDraft}
                        onCreated={(id) => navigate(`/play/${id}`)}
                        modelReady={modelReady}
                      />
                    )}

                    {focus === "load" && (
                      <div className={styles.load}>
                        {saves.isError && <p className={styles.error}>{saves.error.message}</p>}
                        <div className={styles.loadToolbar}>
                          {sorted.length > 0 && (
                            <FrameBox className={styles.loadSearch}>
                              <input
                                value={loadFilter}
                                onChange={(e) => setLoadFilter(e.target.value)}
                                placeholder="筛选存档名、角色或出身…"
                                aria-label="筛选存档"
                              />
                            </FrameBox>
                          )}
                          <ImportSave onImported={(id) => navigate(`/play/${id}`)} />
                        </div>
                        <p className={styles.note}>
                          存档只存在这个浏览器里，清除网站数据就没了，记得定期导出备份；导入的存档文件会建成新存档，文件内含剧透，请妥善保管。
                        </p>
                        {sorted.length === 0 ? (
                          <EmptyState
                            text="还没有存档"
                            action={<Button onClick={() => select("new")}>新建存档</Button>}
                          />
                        ) : filteredSaves.length === 0 ? (
                          <EmptyState
                            text={`没有匹配「${loadFilter}」的存档`}
                            action={<Button onClick={() => setLoadFilter("")}>清空筛选</Button>}
                          />
                        ) : (
                          <ul className={styles.saveList}>
                            {filteredSaves.map((save) => (
                              <li key={save.id}>
                                <SaveCard
                                  save={save}
                                  onOpen={() => navigate(`/play/${save.id}`)}
                                  compact
                                  footer={
                                    <>
                                      {save.corrupt ? (
                                        <span className={styles.error}>请导入此前的备份</span>
                                      ) : (
                                        <ExportSave save={save} />
                                      )}
                                      <span className={styles.saveFootSep} aria-hidden>
                                        ·
                                      </span>
                                      <DeleteSave save={save} />
                                    </>
                                  }
                                />
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                    {focus === "characters" && <CharacterPanel />}
                    {focus === "theme" && <ThemeGrid compact />}
                  </>
                )}
              </Suspense>
              {focus === "workshop" && (
                <Panel line="var(--cp-red-dim)">
                  <div className={styles.form}>
                    <p className={styles.note}>
                      在社区广场浏览、搜索并一键下载安装玩家上传的义体、武器、NPC、超梦与模块扩展包，也可以直接上传发布自己的创作。
                    </p>
                    <div className={styles.submit}>
                      <span className={styles.note}>支持在线上传下载与本地 JSON 管理</span>
                      <Button primary onClick={() => navigate("/workshop")}>
                        进入创意工坊
                      </Button>
                    </div>
                  </div>
                </Panel>
              )}

              {focus === "settings" && (
                <Panel line="var(--cp-red-dim)">
                  <div className={styles.form}>
                    <p className={styles.note}>
                      配置叙事模型、辅助模型与文生图连接，管理酒馆预设与叙事偏好，或在调试视图检查提示词上下文。
                    </p>
                    <div className={styles.submit}>
                      <span className={styles.note}>
                        {modelReady
                          ? `当前叙事模型：${narratorName || "已就绪"}`
                          : "尚未完成模型连接配置"}
                      </span>
                      <Button primary onClick={() => navigate("/settings")}>
                        打开设置
                      </Button>
                    </div>
                  </div>
                </Panel>
              )}
            </div>
          </section>

          {showLog ? (
            <Suspense fallback={<p role="status">正在载入更新日志…</p>}>
              <ChangelogPanel />
            </Suspense>
          ) : (
            <aside className={styles.logLink} aria-label="更新日志">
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
                tint="var(--cp-red-dim)"
                className={styles.changelogFg}
              />
              <div className={styles.logLinkHead}>
                <Asset
                  id="panel.glowLeft"
                  height={20}
                  tint="var(--cp-yellow)"
                  className={styles.changelogGlow}
                />
                <span className={styles.changelogCode}>{"PATCH // LOG"}</span>
                <span className={styles.logLinkTitle}>更新日志</span>
              </div>
              <Button small onClick={() => setShowLog(true)}>
                查看更新日志
              </Button>
            </aside>
          )}
        </div>
      </div>
      {activeTheme.bgm && (
        <Suspense fallback={null}>
          <ThemeLyricsStage
            immersive={immersive}
            onToggleImmersive={() => setImmersive((v) => !v)}
          />
        </Suspense>
      )}
      <div className={styles.keys}>
        <KeyBar>
          <KeyHint keyId="key.enter" label="进入 / 选择" />
          <KeyHint keyId="key.tab" label="切到右侧" />
          <KeyHint keyId="key.esc" label="回菜单栏" />
          <KeyHint
            keyText="H"
            label={immersive ? "还原面板" : "赏景"}
            active={immersive}
            title="收起或还原右侧舞台与日志面板，欣赏完整壁纸（快捷键 H）"
            onClick={() => setImmersive((v) => !v)}
          />
        </KeyBar>
      </div>
    </main>
  );
}

const SPOILER_WARNING =
  "备份包含人物的诉求、底线、秘密和委托的隐藏信息，打开就会看到剧透。若未完成回合的断点损坏，将单独导出正式存档，原断点保留在本机。确定导出吗？";

/** 完整导出：弹窗提示剧透，确认后下载 */
function ExportSave({ save }: { save: SaveSummary }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [checkpointOmitted, setCheckpointOmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      const backup = await api.exportSave(save.id);
      downloadJson(backup, `存档-${save.title}.json`);
      setCheckpointOmitted(backup.checkpointOmitted === "corrupt");
      setConfirmOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={styles.saveFootLink}
        title={`导出存档「${save.title}」`}
        onClick={() => setConfirmOpen(true)}
      >
        导出备份
      </button>
      {error && <span className={styles.error}>{error}</span>}
      {checkpointOmitted && (
        <Dialog
          title="已单独导出正式存档"
          onClose={() => setCheckpointOmitted(false)}
          actions={
            <Button primary onClick={() => setCheckpointOmitted(false)}>
              知道了
            </Button>
          }
        >
          <p>未完成回合的断点已损坏，原断点仍保留在本机。导入这份备份后，需要重新发送这一轮。</p>
        </Dialog>
      )}
      {confirmOpen && (
        <Dialog
          title={`导出「${save.title}」`}
          tone="warning"
          onClose={() => !busy && setConfirmOpen(false)}
          actions={
            <>
              <Button disabled={busy} onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button primary disabled={busy} onClick={() => void run()}>
                {busy ? "导出中……" : "确认导出"}
              </Button>
            </>
          }
        >
          <p>{SPOILER_WARNING}</p>
          {error && <p className={styles.error}>{error}</p>}
        </Dialog>
      )}
    </>
  );
}

/** 彻底删除存档：弹出危险确认框，确认后从浏览器存储移除 */
function DeleteSave({ save }: { save: SaveSummary }) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setError(null);
    setBusy(true);
    try {
      await api.deleteSave(save.id);
      queryClient.removeQueries({ queryKey: ["state", save.id] });
      await queryClient.invalidateQueries({ queryKey: ["saves"] });
      setConfirmOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={styles.saveFootLink}
        data-tone="danger"
        disabled={save.running || busy}
        title={save.running ? "这个存档正在生成回合，请先停止再删除" : `删除存档「${save.title}」`}
        onClick={() => {
          setError(null);
          setConfirmOpen(true);
        }}
      >
        删除存档
      </button>
      {confirmOpen && (
        <Dialog
          title={`删除存档「${save.title}」？`}
          tone="danger"
          onClose={() => !busy && setConfirmOpen(false)}
          actions={
            <>
              <Button disabled={busy} onClick={() => setConfirmOpen(false)}>
                取消
              </Button>
              <Button disabled={busy} onClick={() => void run()}>
                {busy ? "删除中……" : "确认删除"}
              </Button>
            </>
          }
        >
          <p>
            该存档的全部回合记录与进度会从本浏览器永久删除，无法恢复。
            {save.corrupt
              ? "损坏的存档无法完整导出，请确认已有可用备份。"
              : "如需保留请先点击「导出」备份。"}
          </p>
          {error && <p className={styles.error}>{error}</p>}
        </Dialog>
      )}
    </>
  );
}

/** 读档卡片只展示存档身份快照，不跟随角色库改名或删除。 */
function SaveCard({
  save,
  onOpen,
  compact,
  featured,
  footer,
}: {
  save: SaveSummary;
  onOpen: () => void;
  compact?: boolean;
  featured?: boolean;
  footer?: ReactNode;
}) {
  const character = save.character;
  const tilt = useCardTilt<HTMLDivElement>({
    maxRotate: featured ? 5.5 : 4.8,
    shadowShift: 4.5,
  });
  return (
    <div
      className={styles.saveCard}
      data-compact={compact || undefined}
      data-featured={featured || undefined}
      {...tilt}
    >
      <CellFrame
        surface={
          <NineSlice
            id="map.filterCellBg"
            slice={CELL_SLICE}
            tint="transparent"
            className={styles.cardGlare}
          />
        }
      />
      <button
        type="button"
        className={styles.saveCardMain}
        onClick={onOpen}
        disabled={save.corrupt}
      >
        <Asset
          id="menu.saveSlot"
          height={compact ? 24 : 40}
          tint="currentColor"
          className={styles.saveIcon}
        />
        <div className={styles.saveInfo}>
          {featured && <span className={styles.featuredTag}>最近存档</span>}
          <span className={styles.saveTitle}>{save.title}</span>
          <span className={styles.saveMeta}>
            {character && (
              <span className={styles.saveChar}>
                {character.name}
                {character.origin ? ` · ${character.origin}` : ""}
              </span>
            )}
            {!save.corrupt && (
              <span className={styles.saveDate}>
                建于 <span className="num">{formatDate(save.createdAt)}</span>
              </span>
            )}
            {save.running && <span className={styles.runningBadge}>正在生成</span>}
          </span>
        </div>
        {featured && <span className={styles.saveCta}>继续 →</span>}
      </button>
      {footer && <div className={styles.saveCardFoot}>{footer}</div>}
    </div>
  );
}
