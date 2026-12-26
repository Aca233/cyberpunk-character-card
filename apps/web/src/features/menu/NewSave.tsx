import { loadouts } from "@cp/content";
import { RADAR_ANCHORS, type RadarAnchor } from "@cp/content/radar";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, type CharacterEntry } from "../../api/client";
import { Asset, NineSlice } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import { useLayer } from "../../ui/layers";
import { Panel } from "../../ui/Panel";
import { Portrait } from "../../ui/Portrait";
import { useCardTilt } from "../../ui/useCardTilt";
import {
  backfillLocalNpcCards,
  defaultStartLocationFor,
  embedBoardNpcDefs,
} from "../characters/creator";
import { characterPortraitOf } from "../story/art";
import styles from "./menu.module.css";

const DEFAULT_START = "megabuilding-h10";
const ANCHOR_BY_ID = new Map(RADAR_ANCHORS.map((a) => [a.id, a]));
const anchorLabel = (a: RadarAnchor) =>
  a.kind && a.kind !== a.name ? `${a.name} · ${a.kind}` : a.name;
const startAnchor = (id: string | undefined) =>
  id === undefined ? undefined : ANCHOR_BY_ID.get(id);
const StartMapPicker = lazy(() =>
  import("../characters/StartMapPicker").then((m) => ({ default: m.StartMapPicker })),
);

const CELL_SLICE = [20, 30, 30, 20] as const;

interface NewSaveDraft {
  readonly selectedId: string;
  readonly scenarioId: string;
  readonly title: string;
  readonly customStartLocation: string;
}

export default function NewSave({
  draft,
  onChange,
  onCreated,
  modelReady,
}: {
  draft: NewSaveDraft;
  onChange: (next: NewSaveDraft) => void;
  onCreated: (id: string) => void;
  modelReady: boolean | null;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const characters = useQuery({
    queryKey: ["characters"],
    queryFn: api.characters,
    staleTime: 60_000,
  });
  const scenariosQuery = useQuery({
    queryKey: ["scenarios"],
    queryFn: api.scenarios,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const { selectedId, scenarioId, title, customStartLocation } = draft;
  const setCustomStartLocation = (value: string) =>
    onChange({ ...draft, customStartLocation: value });
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const dossierTilt = useCardTilt<HTMLDivElement>({
    maxRotate: 5.2,
    shadowShift: 4.5,
  });
  const scenarioList = scenariosQuery.data ?? [];
  const activeScenario = scenarioList.find((s) => s.id === scenarioId) ?? scenarioList[0] ?? null;
  const activeScenarioId = activeScenario?.id ?? "sandbox-2077";
  const entries = characters.data ?? [];
  const selected = entries.find((entry) => entry.id === selectedId) ?? entries[0];
  const characterId = selected?.id ?? "";
  const isCustomScenario = activeScenario !== null && activeScenario.id !== "sandbox-2077";
  const defaultLocation = selected
    ? isCustomScenario && startAnchor(activeScenario.defaultLocation)
      ? activeScenario.defaultLocation
      : selected.card.board?.startLocation && startAnchor(selected.card.board.startLocation)
        ? selected.card.board.startLocation
        : defaultStartLocationFor(selected.card, { loadouts })
    : undefined;
  const startLocation = customStartLocation || defaultLocation;
  const startSpot = startAnchor(startLocation);
  const defaultSpot = startAnchor(defaultLocation);
  const create = useMutation({
    mutationFn: async () => {
      // 本地人物库里改写过装备的卡先补齐内嵌自建定义快照并写回，开新档才找得到这些 id
      const { npcOverrides: globalOverrides, customNpcs: globalCustomNpcs } =
        backfillLocalNpcCards();
      if (selected?.card.board) {
        const fixedBoard = embedBoardNpcDefs(selected.card.board);
        if (fixedBoard !== selected.card.board) {
          await api.updateCharacter(selected.id, { ...selected.card, board: fixedBoard });
          await client.invalidateQueries({ queryKey: ["characters"] });
        }
      }
      return api.createSave({
        title: title.trim(),
        characterId,
        opening: activeScenarioId,
        ...(startLocation ? { startLocation } : {}),
        ...(globalOverrides.length > 0 ? { npcOverrides: globalOverrides } : {}),
        ...(globalCustomNpcs.length > 0 ? { customNpcs: globalCustomNpcs } : {}),
      });
    },
    onSuccess: async (save) => {
      await client.invalidateQueries({ queryKey: ["saves"] });
      onCreated(save.id);
    },
  });
  const canCreate =
    title.trim() !== "" &&
    characterId !== "" &&
    characters.isSuccess &&
    !create.isPending &&
    modelReady !== false;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canCreate) create.mutate();
  };
  const reason = create.isPending
    ? "正在创建"
    : !title.trim()
      ? "先写存档名"
      : modelReady === false
        ? "先在设置里配好叙事模型，才能开始剧情"
        : "先选一个可用角色";
  return (
    <Panel>
      <form className={styles.form} onSubmit={submit}>
        <div className={styles.fields}>
          {scenarioList.length > 0 && (
            <div className={`${styles.field} ${styles.fieldSpan}`}>
              <span>开局剧本</span>
              <fieldset
                className={styles.scenarioGrid}
                aria-label="选择开局剧本"
                style={{ border: 0, margin: 0, padding: 0 }}
              >
                {scenarioList.map((scenario) => {
                  const active = scenario.id === activeScenarioId;
                  return (
                    <button
                      key={scenario.id}
                      type="button"
                      aria-pressed={active}
                      disabled={create.isPending}
                      className={styles.scenarioCard}
                      data-active={active || undefined}
                      onClick={() => {
                        onChange({ ...draft, scenarioId: scenario.id, customStartLocation: "" });
                      }}
                    >
                      <CellFrame />
                      <span className={styles.scenarioHead}>
                        <strong className={styles.scenarioTitle}>{scenario.title}</strong>
                        {scenario.era && <span className={styles.scenarioEra}>{scenario.era}</span>}
                      </span>
                      {scenario.tagline && (
                        <span className={styles.scenarioTagline}>{scenario.tagline}</span>
                      )}
                      {scenario.description && (
                        <span className={styles.scenarioDesc}>{scenario.description}</span>
                      )}
                      {scenario.tags.length > 0 && (
                        <span className={styles.scenarioTags}>
                          {scenario.tags.map((tag) => (
                            <span key={tag} className={styles.scenarioTag}>
                              {tag}
                            </span>
                          ))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </fieldset>
            </div>
          )}
          <label className={styles.field}>
            <span>存档名</span>
            <FrameBox>
              <input
                value={title}
                maxLength={80}
                disabled={create.isPending}
                onChange={(e) => onChange({ ...draft, title: e.target.value })}
                placeholder="例如：沃森的第一单"
              />
            </FrameBox>
          </label>
          <div className={styles.field}>
            <label htmlFor="new-save-character">扮演的角色</label>
            <div className={styles.fieldRow}>
              <CharacterSelect
                id="new-save-character"
                entries={entries}
                value={characterId}
                loading={characters.isPending}
                disabled={create.isPending || !characters.isSuccess || entries.length === 0}
                onChange={(id) => {
                  onChange({ ...draft, selectedId: id, customStartLocation: "" });
                }}
              />
              <Button disabled={create.isPending} onClick={() => navigate("/characters")}>
                管理角色
              </Button>
            </div>
          </div>
          {selected && (
            <div className={`${styles.field} ${styles.fieldSpan}`}>
              <span>开局地点（可选覆盖）</span>
              <div className={styles.fieldRow}>
                <div className={styles.startSpotBar}>
                  <CellFrame />
                  <span className={styles.startSpotName}>
                    {startSpot ? anchorLabel(startSpot) : "按出身分配"}
                  </span>
                  <span
                    className={styles.startSpotBadge}
                    data-custom={customStartLocation ? "" : undefined}
                  >
                    {customStartLocation ? "已自定义覆盖" : defaultSpot ? "角色默认" : "按出身分配"}
                  </span>
                </div>
                <Button disabled={create.isPending} onClick={() => setMapPickerOpen(true)}>
                  大地图选点
                </Button>
                {customStartLocation && (
                  <Button disabled={create.isPending} onClick={() => setCustomStartLocation("")}>
                    恢复默认
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
        {characters.isError && (
          <div role="alert" className={styles.fieldRow}>
            <p className={styles.error}>{characters.error.message}</p>
            <Button disabled={characters.isFetching} onClick={() => void characters.refetch()}>
              重新读取角色
            </Button>
          </div>
        )}
        {characters.isSuccess && entries.length === 0 && (
          <p className={styles.note}>还没有角色。</p>
        )}
        {selected && (
          <div className={styles.charDossier} {...dossierTilt}>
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
            <div className={styles.charDossierHead}>
              <strong>{selected.card.name}</strong>
              {selected.card.alias && (
                <span className={styles.charTag}>外号「{selected.card.alias}」</span>
              )}
              <span className={styles.charTag}>{selected.card.origin}</span>
              {startSpot && (
                <span className={styles.charSpot}>开局地点：{anchorLabel(startSpot)}</span>
              )}
            </div>
            {selected.card.personality && (
              <p className={styles.charBio}>{selected.card.personality}</p>
            )}
          </div>
        )}
        {selected &&
          activeScenarioId === "sandbox-2077" &&
          (selected.card.board?.acquaintances ?? []).some((a) => a.id.startsWith("er-")) && (
            <p className={styles.note}>
              提示：当前角色包含《边缘行者》剧本旧识，在 2077
              自由沙盘中这些旧识不会登场；如需互动请切换上方「赛博朋克：边缘行者」剧本。
            </p>
          )}
        {create.isError && (
          <p className={styles.error} role="alert">
            {create.error.message}
          </p>
        )}
        <div className={styles.submit}>
          <p className={styles.note}>开档时保存角色快照，以后修改角色卡不会改变这个存档。</p>
          {modelReady === false ? (
            <Button onClick={() => navigate("/settings")}>去设置模型</Button>
          ) : (
            <Button type="submit" primary disabled={!canCreate} reason={reason}>
              {create.isPending ? "创建中…" : "开始"}
            </Button>
          )}
        </div>
      </form>
      {selected && mapPickerOpen && (
        <StartLocationMapModal
          characterName={selected.card.name}
          value={startLocation ?? DEFAULT_START}
          defaultStart={defaultLocation ?? DEFAULT_START}
          automatic={!customStartLocation}
          onChange={(id) => {
            if (!id || id === defaultLocation) setCustomStartLocation("");
            else setCustomStartLocation(id);
          }}
          onClose={() => setMapPickerOpen(false)}
        />
      )}
    </Panel>
  );
}

/** 切法照地图浮层 map.panel* */
const MAP_PANEL_SLICE = [20, 20, 30, 30] as const;

/** 迷你角色头像：AI 生图 → 默认写实立绘 → 首字；尺寸档位由调用处传 */
function CharacterMiniAvatar({
  entry,
  size,
}: {
  readonly entry: CharacterEntry;
  readonly size: "xs" | "sm";
}) {
  return (
    <Portrait
      imageId={entry.card.portrait}
      assetId={characterPortraitOf(entry.card)}
      name={entry.card.name}
      size={size}
      line="var(--cp-red-dim)"
      tint="var(--cp-surface-deep)"
    />
  );
}

/** 2077 赛博风格角色下拉选择器：替代原生 OS 黑底 select 展开，自带立绘/塔罗缩略图、分组与快速筛选 */
function CharacterSelect({
  id,
  entries,
  value,
  loading,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly entries: readonly CharacterEntry[];
  readonly value: string;
  readonly loading: boolean;
  readonly disabled: boolean;
  readonly onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = entries.find((entry) => entry.id === value) ?? entries[0];

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <>
      <FrameBox className={styles.charSelectBox}>
        <button
          ref={triggerRef}
          id={id}
          type="button"
          className={styles.charSelectTrigger}
          data-open={open || undefined}
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => {
            if (disabled) return;
            setOpen((prev) => !prev);
          }}
        >
          {selected ? (
            <>
              <CharacterMiniAvatar entry={selected} size="xs" />
              <span className={styles.charSelectValue}>
                <span className={styles.charSelectValueName}>{selected.card.name}</span>
                <span className={styles.charSelectValueOrigin}>
                  · {selected.card.origin || selected.card.board?.origin?.label || "未知出身"}
                </span>
              </span>
            </>
          ) : (
            <span className={styles.charSelectPlaceholder}>
              {loading ? "正在读取角色…" : "暂无可选角色"}
            </span>
          )}
          <span className={styles.charSelectChevron} aria-hidden>
            <Asset id="menu.arrowFill" width={11} tint="currentColor" />
          </span>
        </button>
      </FrameBox>
      {open && (
        <CharacterSelectPopover
          anchorRef={triggerRef}
          entries={entries}
          value={value}
          onSelect={(nextId) => {
            onChange(nextId);
            setOpen(false);
            triggerRef.current?.focus();
          }}
          onClose={close}
        />
      )}
    </>
  );
}

function CharacterSelectPopover({
  anchorRef,
  entries,
  value,
  onSelect,
  onClose,
}: {
  readonly anchorRef: React.RefObject<HTMLButtonElement | null>;
  readonly entries: readonly CharacterEntry[];
  readonly value: string;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
}) {
  useLayer(onClose);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const updatePos = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(440, Math.max(rect.width, 320), vw - 32);
      const estHeight = Math.min(420, entries.length * 56 + 96);
      const spaceBelow = vh - rect.bottom - 14;
      const placeAbove = spaceBelow < Math.min(estHeight, 260) && rect.top > spaceBelow;
      const top = placeAbove
        ? Math.max(14, rect.top - Math.min(estHeight, rect.top - 18) - 6)
        : Math.min(rect.bottom + 6, vh - 160);
      const left = Math.min(Math.max(16, rect.left), vw - width - 16);
      setPos({ top, left, width });
    };
    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [anchorRef, entries.length]);

  useEffect(() => {
    if (entries.length > 5) searchRef.current?.focus();
  }, [entries.length]);

  const normalized = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!normalized) return entries;
    return entries.filter((entry) => {
      const hay = [
        entry.card.name,
        entry.card.alias,
        entry.card.origin,
        entry.card.board?.origin?.label,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(normalized);
    });
  }, [entries, normalized]);

  const customList = filtered.filter((e) => !e.sample);
  const sampleList = filtered.filter((e) => e.sample);

  const renderOption = (entry: CharacterEntry) => {
    const active = entry.id === value;
    const originText = entry.card.origin || entry.card.board?.origin?.label || "未知出身";
    return (
      <button
        key={entry.id}
        type="button"
        role="option"
        aria-selected={active}
        className={styles.charSelectOption}
        data-selected={active || undefined}
        onClick={() => {
          onSelect(entry.id);
        }}
      >
        <CharacterMiniAvatar entry={entry} size="sm" />
        <span className={styles.charSelectOptBody}>
          <span className={styles.charSelectOptTitle}>
            <span className={styles.charSelectOptName}>{entry.card.name}</span>
            {entry.card.alias && (
              <span className={styles.charSelectOptAlias}>「{entry.card.alias}」</span>
            )}
          </span>
          <span className={styles.charSelectOptOrigin}>{originText}</span>
        </span>
        {active && <span className={styles.charSelectOptTag}>当前</span>}
      </button>
    );
  };

  if (!pos) return null;

  return createPortal(
    <div className={styles.charSelectPortal}>
      <button
        type="button"
        className={styles.charSelectBackdrop}
        aria-label="关闭角色选择列表"
        onClick={onClose}
      />
      <div
        className={styles.charSelectMenu}
        role="listbox"
        aria-label="扮演的角色"
        style={{ top: pos.top, left: pos.left, width: pos.width }}
      >
        <NineSlice
          id="map.panelBg"
          tint="var(--cp-surface)"
          slice={MAP_PANEL_SLICE}
          className={styles.charSelectMenuBg}
        />
        <NineSlice
          id="map.panelFg"
          tint="var(--cp-cyan)"
          slice={MAP_PANEL_SLICE}
          className={styles.charSelectMenuFg}
        />
        <div className={styles.charSelectMenuInner}>
          {entries.length > 5 && (
            <div className={styles.charSelectSearchRow}>
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选角色名、外号或出身…"
                className={styles.charSelectSearch}
              />
              <span className={styles.charSelectSearchCount}>
                {filtered.length}/{entries.length}
              </span>
            </div>
          )}
          <div className={styles.charSelectList}>
            {filtered.length === 0 ? (
              <p className={styles.charSelectEmpty}>没有匹配的角色</p>
            ) : (
              <>
                {customList.length > 0 && (
                  <div className={styles.charSelectGroup}>
                    <div className={styles.charSelectGroupHead}>
                      我的角色（{customList.length}）
                    </div>
                    {customList.map(renderOption)}
                  </div>
                )}
                {sampleList.length > 0 && (
                  <div className={styles.charSelectGroup}>
                    <div className={styles.charSelectGroupHead}>
                      官方预设模板（{sampleList.length}）
                    </div>
                    {sampleList.map(renderOption)}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** 主菜单新建存档的全屏大地图开局选点浮层 */
function StartLocationMapModal({
  characterName,
  value,
  defaultStart,
  automatic,
  onChange,
  onClose,
}: {
  readonly characterName: string;
  readonly value: string;
  readonly defaultStart: string;
  readonly automatic: boolean;
  readonly onChange: (id: string) => void;
  readonly onClose: () => void;
}) {
  useLayer(onClose);
  const picked = startAnchor(value);
  const content = (
    <div className={styles.mapModalBackdrop}>
      <button
        type="button"
        className={styles.mapModalDismiss}
        aria-label="关闭大地图选点"
        onClick={onClose}
      />
      <section
        className={styles.mapModal}
        role="dialog"
        aria-modal="true"
        aria-label="夜之城大地图选开局地点"
      >
        <NineSlice id="map.panelBg" tint="var(--cp-surface)" slice={MAP_PANEL_SLICE} />
        <NineSlice id="map.panelFg" tint="var(--cp-red)" slice={MAP_PANEL_SLICE} />
        <div className={styles.mapModalInner}>
          <header className={styles.mapModalHead}>
            <div className={styles.mapModalHeading}>
              <span className={styles.mapModalCode}>{"NIGHT CITY // DROP POINT"}</span>
              <h2 className={styles.mapModalTitle}>为「{characterName}」选择开局地点</h2>
            </div>
            <div className={styles.mapModalActions}>
              <span className={styles.mapModalPicked}>
                当前选点：
                <strong>{picked ? anchorLabel(picked) : "按出身分配"}</strong>
                {automatic ? "（默认）" : "（已覆盖）"}
              </span>
              <Button primary small onClick={onClose}>
                确认此地点
              </Button>
              <Button small label="关闭大地图（Esc）" onClick={onClose}>
                关闭
              </Button>
            </div>
          </header>
          <div className={styles.mapModalBody}>
            <Suspense fallback={<p role="status">正在载入夜之城地图…</p>}>
              <StartMapPicker
                value={value}
                defaultStart={defaultStart}
                automatic={automatic}
                resetLabel="恢复默认"
                automaticLabel="当前默认"
                fillHeight
                onChange={onChange}
              />
            </Suspense>
          </div>
        </div>
      </section>
    </div>
  );
  return createPortal(content, document.body);
}
