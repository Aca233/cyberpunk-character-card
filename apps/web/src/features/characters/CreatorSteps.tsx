import {
  type Board,
  type BoardModule,
  type CharacterCard,
  cyberwareRules,
  economyRules,
  FLAW_MAX,
  inventoryRules,
  PAST_MAX,
  SKILL_MAX,
  type StartCyberware,
} from "@cp/core";
import { type ReactNode, useEffect, useState } from "react";
import type { BoardData } from "../../api/client";
import type { AssetId } from "../../assets";
import { Asset } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import { itemArtOf } from "../story/art";
import {
  CyberItemCell,
  type CyberSlot,
  defaultCategoryForRegion,
  regionForNode,
} from "../story/CyberDoll";
import { vehicleArtOf } from "../story/vehicle-art";
import { CustomCyberwareForm } from "./CustomCyberwareForm";
import { CustomEquipmentSetForm } from "./CustomEquipmentSetForm";
import { CustomItemForm } from "./CustomItemForm";
import { CustomModuleForm } from "./CustomModuleForm";
import styles from "./characters.module.css";
import {
  inherentCyberware,
  loadLocalCustomItems,
  ORIGIN_ECOSYSTEM_LABELS,
  type OriginEcosystem,
  originDefaultLoadout,
  originEcosystem,
  originPreview,
  PAST_THEME_LABELS,
  type PastTheme,
  pastTheme,
  pickedLoadouts,
  pruneKitForOrigin,
  removeLocalCustomCyberware,
  removeLocalCustomItem,
  removeLocalCustomModule,
  rollPasts,
  rollTraits,
  SKILL_DOMAIN_LABELS,
  type SkillDomain,
  saveLocalCustomItems,
  skillDomain,
} from "./creator";
import { startAnchor } from "./StartMapPicker";

/**
 * 创角步骤面板内的上下文选择器：出身、过往履历、核心特质、负面缺陷、开局行装、义体货架。
 * 无点数上限束缚，仅受槽位容量与义体神经负荷（人性值 × 耐受档位）约束。
 */

export interface PickerProps {
  readonly card: CharacterCard;
  readonly board: Board;
  readonly data: BoardData;
  /** origin：换了出身时名片上的出身文字跟着改 */
  readonly commit: (board: Board, origin?: string) => void;
  readonly change: (patch: Partial<CharacterCard>) => void;
}

type OriginPickerProps = Omit<PickerProps, "change"> & Partial<Pick<PickerProps, "change">>;
type PastPickerProps = Omit<PickerProps, "card" | "change"> &
  Partial<Pick<PickerProps, "card" | "change">>;
type TraitPickerProps = Omit<PickerProps, "card" | "change"> &
  Partial<Pick<PickerProps, "card" | "change">> & {
    readonly initialFilter?: SkillDomain;
  };
type FlawPickerProps = Omit<PickerProps, "card" | "change"> &
  Partial<Pick<PickerProps, "card" | "change">>;
type LoadoutPickerProps = Omit<PickerProps, "change"> & Partial<Pick<PickerProps, "change">>;
type CyberwareShelfProps = Omit<PickerProps, "change"> &
  Partial<Pick<PickerProps, "change">> & {
    readonly nodeId: string;
    readonly rig: cyberwareRules.BodyRig;
    readonly telemetry: ReturnType<typeof cyberwareRules.rigTelemetrySummary>;
    readonly models: ReadonlyMap<string, cyberwareRules.ModelLookup>;
    readonly onSelectNode?: (nodeId: string) => void;
    /** 可选总装入件数上限（用于 NPC 人物卡上限校验） */
    readonly maxCount?: number;
  };

const isWorkshopEntry = (packId?: string): boolean => Boolean(packId && packId !== "local");
const isEditableLocalModule = (m: BoardModule): boolean =>
  Boolean(m.custom && (!m.packId || m.packId === "local"));

type ModuleEditorState =
  | null
  | { readonly mode: "create" }
  | { readonly mode: "edit"; readonly module: BoardModule };

/** 本地自创模块卡：主体选择区与集成底栏（编辑 · 删除）统一包在同一 CellFrame 内 */
function EditableModuleCard({
  pressed,
  disabled,
  tone,
  title,
  editLabel,
  deleteLabel,
  onSelect,
  onEdit,
  onDelete,
  children,
}: {
  readonly pressed: boolean;
  readonly disabled?: boolean;
  readonly tone?: "flaw";
  readonly title?: string | undefined;
  readonly editLabel: string;
  readonly deleteLabel: string;
  readonly onSelect: () => void;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={styles.pickCard}
      data-on={pressed || undefined}
      data-tone={tone}
      data-disabled={disabled || undefined}
    >
      <CellFrame />
      <button
        type="button"
        className={styles.pickCardMain}
        aria-pressed={pressed}
        disabled={disabled}
        title={title}
        onClick={onSelect}
      >
        {children}
      </button>
      <div className={styles.pickCardFoot}>
        <button
          type="button"
          className={styles.pickCardAct}
          aria-label={editLabel}
          onClick={onEdit}
        >
          编辑
        </button>
        <span className={styles.pickCardSep} aria-hidden />
        <button
          type="button"
          className={`${styles.pickCardAct} ${styles.pickCardDanger}`}
          aria-label={deleteLabel}
          onClick={onDelete}
        >
          删除
        </button>
      </div>
    </div>
  );
}

/** 卡片上一行带小标题的说明（用于行装/载具等明细） */
export function Line({ k, children }: { readonly k: string; readonly children: ReactNode }) {
  return (
    <span className={styles.pickLine}>
      <b className={styles.pickKey}>{k}</b>
      <span>{children}</span>
    </span>
  );
}

// ———— 出身背景（单层直接选，带生态筛选、搜索与开局实机家底直显） ————

const ECOSYSTEM_ORDER: readonly OriginEcosystem[] = [
  "street",
  "corpo",
  "badlands",
  "net",
  "custom",
];

function matchesModuleQuery(m: BoardModule, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [m.label, m.ability, ...m.tags].join(" ").toLowerCase();
  return hay.includes(q);
}

export function OriginPicker({ card, board, data, commit }: OriginPickerProps) {
  const [ecoFilter, setEcoFilter] = useState<OriginEcosystem | "all">("all");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<ModuleEditorState>(null);
  const library = data.modules.filter((m) => m.slot === "origin");
  const extra =
    board.origin && !library.some((m) => m.id === board.origin?.id) ? [board.origin] : [];
  const origins = [...library, ...extra];
  const ecoOptions = ECOSYSTEM_ORDER.filter((eco) =>
    origins.some((m) => originEcosystem(m) === eco),
  );
  const filtered = origins.filter((m) => matchesModuleQuery(m, query));
  const groups = ECOSYSTEM_ORDER.filter((eco) => ecoFilter === "all" || eco === ecoFilter)
    .map((eco) => ({
      eco,
      list: filtered.filter((m) => originEcosystem(m) === eco),
    }))
    .filter((g) => g.list.length > 0);

  return (
    <div className={styles.pickerBody}>
      <div className={styles.slotTools}>
        <FrameBox className={styles.searchBox}>
          <input
            type="search"
            value={query}
            placeholder="搜索出身、标签或专长（如：公司、恶土、黑客、夜场、反情报…）"
            aria-label="搜索出身背景"
            onChange={(e) => setQuery(e.target.value)}
          />
        </FrameBox>
        {!editor && (
          <Button small onClick={() => setEditor({ mode: "create" })}>
            ＋ 自定义出身
          </Button>
        )}
      </div>
      <fieldset className={styles.shelfFilter} aria-label="出身生态分类">
        <Button small pressed={ecoFilter === "all"} onClick={() => setEcoFilter("all")}>
          全部 ({origins.length})
        </Button>
        {ecoOptions.map((eco) => {
          const count = origins.filter((m) => originEcosystem(m) === eco).length;
          return (
            <Button key={eco} small pressed={ecoFilter === eco} onClick={() => setEcoFilter(eco)}>
              {ORIGIN_ECOSYSTEM_LABELS[eco]} ({count})
            </Button>
          );
        })}
      </fieldset>
      {editor && (
        <CustomModuleForm
          key={editor.mode === "edit" ? editor.module.id : "new"}
          slot="origin"
          board={board}
          {...(editor.mode === "edit" ? { initial: editor.module } : {})}
          onCancel={() => setEditor(null)}
          onAccept={(m) => {
            if (editor.mode === "create" || board.origin?.id === m.id) {
              const nextCard = { ...card, origin: m.label };
              commit(pruneKitForOrigin(nextCard, { ...board, origin: m }, data), m.label);
            }
            setEditor(null);
          }}
        />
      )}
      {groups.length === 0 && <p className={styles.note}>没有匹配「{query}」的出身。</p>}
      {groups.map((g) => (
        <section key={g.eco} aria-label={ORIGIN_ECOSYSTEM_LABELS[g.eco]}>
          <h4 className={styles.subTitle}>
            {ORIGIN_ECOSYSTEM_LABELS[g.eco]}
            <span className={styles.stepNote}>{g.list.length} 项</span>
          </h4>
          <ul className={styles.originGrid}>
            {g.list.map((m) => {
              const active = board.origin?.id === m.id;
              const editable = isEditableLocalModule(m);
              const preview = originPreview(m, data);
              const locName = startAnchor(preview.locationId)?.name ?? "沃森 H10";
              const selectOrigin = () => {
                const nextCard = { ...card, origin: m.label };
                commit(pruneKitForOrigin(nextCard, { ...board, origin: m }, data), m.label);
              };
              const body = (
                <>
                  <span className={styles.pickHead}>
                    <strong className={styles.pickName}>{m.label}</strong>
                    <span className={styles.moduleBadges}>
                      {isWorkshopEntry(m.packId) && (
                        <span className={styles.moduleBadge} data-tone="workshop">
                          工坊
                        </span>
                      )}
                      {active && (
                        <span className={styles.moduleBadge} data-tone="active">
                          已选
                        </span>
                      )}
                    </span>
                  </span>
                  {m.ability && <span className={styles.pickDesc}>{m.ability}</span>}
                  <span className={styles.pickMetaRow}>
                    <span className={styles.metaChip} data-tone="eddies">
                      €{preview.eddies.toLocaleString("en-US")}
                    </span>
                    <span className={styles.metaChip}>{locName}</span>
                    {preview.extras.map((extraLabel) => (
                      <span key={extraLabel} className={styles.metaChip} data-tone="perk">
                        {extraLabel}
                      </span>
                    ))}
                  </span>
                </>
              );
              return (
                <li key={m.id} className={styles.pickItem}>
                  {editable ? (
                    <EditableModuleCard
                      pressed={active}
                      editLabel={`编辑本地自定义出身 ${m.label}`}
                      deleteLabel={`删除本地自定义出身 ${m.label}`}
                      onSelect={selectOrigin}
                      onEdit={() => setEditor({ mode: "edit", module: m })}
                      onDelete={() => {
                        removeLocalCustomModule(m.id);
                        if (editor?.mode === "edit" && editor.module.id === m.id) setEditor(null);
                        if (active) commit({ ...board, origin: null }, "");
                      }}
                    >
                      {body}
                    </EditableModuleCard>
                  ) : (
                    <button
                      type="button"
                      className={styles.pick}
                      aria-pressed={active}
                      onClick={selectOrigin}
                    >
                      <CellFrame />
                      {body}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ———— 过往履历（独立页签：入城前亲历的独立章节，4 大主题可筛选，与出身零重叠） ————

const PAST_THEMES: readonly PastTheme[] = ["all", "street", "corpo", "badlands", "net", "custom"];

function ModuleTags({ tags }: { readonly tags: readonly string[] }) {
  const visible = tags.filter((t) => t !== "禀赋").slice(0, 4);
  if (visible.length === 0) return null;
  return (
    <span className={styles.pickMetaRow}>
      {visible.map((tag) => (
        <span key={tag} className={styles.metaChip}>
          {tag}
        </span>
      ))}
    </span>
  );
}

export function PastPicker({ board, data, commit }: PastPickerProps) {
  const [theme, setTheme] = useState<PastTheme>("all");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<ModuleEditorState>(null);

  const onIds = new Set(board.pasts.map((m) => m.id));
  const library = data.modules.filter((m) => m.slot === "past");
  const own = board.pasts.filter((m) => !library.some((l) => l.id === m.id));
  const unique = [...library, ...own];
  const shown = unique.filter(
    (m) => (theme === "all" || pastTheme(m) === theme) && matchesModuleQuery(m, query),
  );
  const full = board.pasts.length >= PAST_MAX;

  const toggle = (m: BoardModule) => {
    commit(
      onIds.has(m.id)
        ? { ...board, pasts: board.pasts.filter((x) => x.id !== m.id) }
        : { ...board, pasts: [...board.pasts, m] },
    );
  };

  return (
    <div className={styles.pickerBody}>
      <div className={styles.slotTools}>
        <FrameBox className={styles.searchBox}>
          <input
            type="search"
            value={query}
            placeholder="搜索过往履历或标签（如：劫案、黑墙、飙车、太平洲…）"
            aria-label="搜索过往履历"
            onChange={(e) => setQuery(e.target.value)}
          />
        </FrameBox>
        <Button
          small
          disabled={full}
          reason={`过往履历最多选 ${PAST_MAX} 项`}
          onClick={() => commit(rollPasts(board, data.modules, Math.random, 2))}
        >
          ✦ 随机抽履历
        </Button>
        {!editor && (
          <Button
            small
            disabled={full}
            reason={`过往履历最多选 ${PAST_MAX} 项`}
            onClick={() => setEditor({ mode: "create" })}
          >
            ＋ 自创履历
          </Button>
        )}
      </div>
      <div className={styles.slotTools}>
        <fieldset className={styles.shelfFilter} aria-label="过往履历主题分类">
          {PAST_THEMES.map((t) => {
            const count =
              t === "all" ? unique.length : unique.filter((m) => pastTheme(m) === t).length;
            if (t === "custom" && count === 0) return null;
            return (
              <Button key={t} small pressed={theme === t} onClick={() => setTheme(t)}>
                {PAST_THEME_LABELS[t]} ({count})
              </Button>
            );
          })}
        </fieldset>
        <span className={styles.note}>
          已选 {board.pasts.length} / {PAST_MAX} 项
        </span>
      </div>
      {editor && (
        <CustomModuleForm
          key={editor.mode === "edit" ? editor.module.id : "new"}
          slot="past"
          board={board}
          {...(editor.mode === "edit" ? { initial: editor.module } : {})}
          onCancel={() => setEditor(null)}
          onAccept={(m) => {
            if (editor.mode === "create") {
              commit({ ...board, pasts: [...board.pasts, m] });
            } else if (onIds.has(m.id)) {
              commit({ ...board, pasts: board.pasts.map((x) => (x.id === m.id ? m : x)) });
            }
            setEditor(null);
          }}
        />
      )}
      {shown.length === 0 && <p className={styles.note}>没有匹配条件的过往履历。</p>}
      <ul className={styles.skillWall}>
        {shown.map((m) => {
          const pressed = onIds.has(m.id);
          const themeLabel = PAST_THEME_LABELS[pastTheme(m)];
          const editable = isEditableLocalModule(m);
          const body = (
            <>
              <span className={styles.pickHead}>
                <strong className={styles.pickName}>{m.label}</strong>
                <span className={styles.moduleBadges}>
                  {isWorkshopEntry(m.packId) && (
                    <span className={styles.moduleBadge} data-tone="workshop">
                      工坊
                    </span>
                  )}
                  <span className={styles.moduleBadge} data-tone={pressed ? "active" : undefined}>
                    {pressed ? "已选" : themeLabel}
                  </span>
                </span>
              </span>
              {m.ability && <span className={styles.pickDesc}>{m.ability}</span>}
              <ModuleTags tags={m.tags} />
            </>
          );
          return (
            <li key={m.id} className={styles.pickItem}>
              {editable ? (
                <EditableModuleCard
                  pressed={pressed}
                  disabled={!pressed && full}
                  title={!pressed && full ? `过往履历最多选 ${PAST_MAX} 项` : undefined}
                  editLabel={`编辑本地自定义履历 ${m.label}`}
                  deleteLabel={`删除本地自定义履历 ${m.label}`}
                  onSelect={() => toggle(m)}
                  onEdit={() => setEditor({ mode: "edit", module: m })}
                  onDelete={() => {
                    removeLocalCustomModule(m.id);
                    if (editor?.mode === "edit" && editor.module.id === m.id) setEditor(null);
                    if (pressed) {
                      commit({ ...board, pasts: board.pasts.filter((x) => x.id !== m.id) });
                    }
                  }}
                >
                  {body}
                </EditableModuleCard>
              ) : (
                <button
                  type="button"
                  className={styles.pick}
                  aria-pressed={pressed}
                  disabled={!pressed && full}
                  title={!pressed && full ? `过往履历最多选 ${PAST_MAX} 项` : undefined}
                  onClick={() => toggle(m)}
                >
                  <CellFrame />
                  {body}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ———— 核心特质（独立页签：按性格禀赋 / 战斗技法 / 潜入与技术 / 交涉与生存 细分筛选） ————

const SKILL_DOMAINS: readonly SkillDomain[] = [
  "all",
  "innate",
  "combat",
  "tech",
  "social",
  "custom",
];

export function TraitPicker({ board, data, commit, initialFilter = "all" }: TraitPickerProps) {
  const [filter, setFilter] = useState<SkillDomain>(initialFilter);
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<ModuleEditorState>(null);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  const onIds = new Set(board.skills.map((m) => m.id));
  const library = data.modules.filter((m) => m.slot === "skill");
  const own = board.skills.filter((m) => !library.some((l) => l.id === m.id));
  const unique = [...library, ...own];
  const shown = unique.filter(
    (m) => (filter === "all" || skillDomain(m) === filter) && matchesModuleQuery(m, query),
  );
  const full = board.skills.length >= SKILL_MAX;

  const toggle = (m: BoardModule) => {
    commit(
      onIds.has(m.id)
        ? { ...board, skills: board.skills.filter((x) => x.id !== m.id) }
        : { ...board, skills: [...board.skills, m] },
    );
  };

  return (
    <div className={styles.pickerBody}>
      <div className={styles.slotTools}>
        <FrameBox className={styles.searchBox}>
          <input
            type="search"
            value={query}
            placeholder="搜索特质、本事或标签（如：黑客、爆破、伪装、读心、狙击…）"
            aria-label="搜索核心特质"
            onChange={(e) => setQuery(e.target.value)}
          />
        </FrameBox>
        <Button
          small
          disabled={full}
          reason={`核心特质最多选 ${SKILL_MAX} 项`}
          onClick={() => commit(rollTraits(board, data.modules, Math.random, 3))}
        >
          ✦ 随机抽特质
        </Button>
        {!editor && (
          <Button
            small
            disabled={full}
            reason={`核心特质最多选 ${SKILL_MAX} 项`}
            onClick={() => setEditor({ mode: "create" })}
          >
            ＋ 自创特质
          </Button>
        )}
      </div>
      <div className={styles.slotTools}>
        <fieldset className={styles.shelfFilter} aria-label="核心特质领域分类">
          {SKILL_DOMAINS.map((f) => {
            const count =
              f === "all" ? unique.length : unique.filter((m) => skillDomain(m) === f).length;
            if (f === "custom" && count === 0) return null;
            return (
              <Button key={f} small pressed={filter === f} onClick={() => setFilter(f)}>
                {SKILL_DOMAIN_LABELS[f]} ({count})
              </Button>
            );
          })}
        </fieldset>
        <span className={styles.note}>
          已选 {board.skills.length} / {SKILL_MAX} 项
        </span>
      </div>
      {editor && (
        <CustomModuleForm
          key={editor.mode === "edit" ? editor.module.id : "new"}
          slot="skill"
          board={board}
          {...(editor.mode === "edit" ? { initial: editor.module } : {})}
          onCancel={() => setEditor(null)}
          onAccept={(m) => {
            if (editor.mode === "create") {
              commit({ ...board, skills: [...board.skills, m] });
            } else if (onIds.has(m.id)) {
              commit({ ...board, skills: board.skills.map((x) => (x.id === m.id ? m : x)) });
            }
            setEditor(null);
          }}
        />
      )}
      {shown.length === 0 && <p className={styles.note}>没有匹配条件的核心特质。</p>}
      <ul className={styles.skillWall}>
        {shown.map((m) => {
          const pressed = onIds.has(m.id);
          const catLabel = SKILL_DOMAIN_LABELS[skillDomain(m)];
          const editable = isEditableLocalModule(m);
          const body = (
            <>
              <span className={styles.pickHead}>
                <strong className={styles.pickName}>{m.label}</strong>
                <span className={styles.moduleBadges}>
                  {isWorkshopEntry(m.packId) && (
                    <span className={styles.moduleBadge} data-tone="workshop">
                      工坊
                    </span>
                  )}
                  <span className={styles.moduleBadge} data-tone={pressed ? "active" : undefined}>
                    {pressed ? "已选" : catLabel}
                  </span>
                </span>
              </span>
              {m.ability && <span className={styles.pickDesc}>{m.ability}</span>}
              <ModuleTags tags={m.tags} />
            </>
          );
          return (
            <li key={m.id} className={styles.pickItem}>
              {editable ? (
                <EditableModuleCard
                  pressed={pressed}
                  disabled={!pressed && full}
                  title={!pressed && full ? `核心特质最多选 ${SKILL_MAX} 项` : undefined}
                  editLabel={`编辑本地自定义特质 ${m.label}`}
                  deleteLabel={`删除本地自定义特质 ${m.label}`}
                  onSelect={() => toggle(m)}
                  onEdit={() => setEditor({ mode: "edit", module: m })}
                  onDelete={() => {
                    removeLocalCustomModule(m.id);
                    if (editor?.mode === "edit" && editor.module.id === m.id) setEditor(null);
                    if (pressed) {
                      commit({ ...board, skills: board.skills.filter((x) => x.id !== m.id) });
                    }
                  }}
                >
                  {body}
                </EditableModuleCard>
              ) : (
                <button
                  type="button"
                  className={styles.pick}
                  aria-pressed={pressed}
                  disabled={!pressed && full}
                  title={!pressed && full ? `核心特质最多选 ${SKILL_MAX} 项` : undefined}
                  onClick={() => toggle(m)}
                >
                  <CellFrame />
                  {body}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ———— 负面缺陷（独立页签：纯处境短板与压力，不扣属性点） ————

export function FlawPicker({ board, data, commit }: FlawPickerProps) {
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<ModuleEditorState>(null);
  const on = new Set(board.flaws.map((m) => m.id));
  const library = data.modules.filter((m) => m.slot === "flaw");
  const own = board.flaws.filter((m) => !library.some((l) => l.id === m.id));
  const full = board.flaws.length >= FLAW_MAX;
  const shown = [...library, ...own].filter((m) => matchesModuleQuery(m, query));

  return (
    <div className={styles.pickerBody}>
      <div className={styles.slotTools}>
        <FrameBox className={styles.searchBox}>
          <input
            type="search"
            value={query}
            placeholder="搜索负面缺陷（如：债务、通缉、伤病、黑名单…）"
            aria-label="搜索负面缺陷"
            onChange={(e) => setQuery(e.target.value)}
          />
        </FrameBox>
        {!editor && (
          <Button
            small
            disabled={full}
            reason={`负面缺陷最多选 ${FLAW_MAX} 项`}
            onClick={() => setEditor({ mode: "create" })}
          >
            ＋ 自创缺陷
          </Button>
        )}
      </div>
      <p className={styles.note}>
        已选 {board.flaws.length} / {FLAW_MAX} 项 · 纯可选的处境压力、暗伤与个人底线，不扣点数。
      </p>
      {editor && (
        <CustomModuleForm
          key={editor.mode === "edit" ? editor.module.id : "new"}
          slot="flaw"
          board={board}
          {...(editor.mode === "edit" ? { initial: editor.module } : {})}
          onCancel={() => setEditor(null)}
          onAccept={(m) => {
            if (editor.mode === "create") {
              commit({ ...board, flaws: [...board.flaws, m] });
            } else if (on.has(m.id)) {
              commit({ ...board, flaws: board.flaws.map((x) => (x.id === m.id ? m : x)) });
            }
            setEditor(null);
          }}
        />
      )}
      {shown.length === 0 && <p className={styles.note}>没有匹配的负面缺陷。</p>}
      <ul className={styles.skillWall}>
        {shown.map((m) => {
          const pressed = on.has(m.id);
          const editable = isEditableLocalModule(m);
          const toggleFlaw = () =>
            commit({
              ...board,
              flaws: pressed ? board.flaws.filter((x) => x.id !== m.id) : [...board.flaws, m],
            });
          const body = (
            <>
              <span className={styles.pickHead}>
                <strong className={styles.pickName}>{m.label}</strong>
                <span className={styles.moduleBadges}>
                  {isWorkshopEntry(m.packId) && (
                    <span className={styles.moduleBadge} data-tone="workshop">
                      工坊
                    </span>
                  )}
                  {pressed && (
                    <span className={styles.moduleBadge} data-tone="flaw">
                      已选
                    </span>
                  )}
                </span>
              </span>
              {m.ability && <span className={styles.pickDesc}>{m.ability}</span>}
              <ModuleTags tags={m.tags} />
            </>
          );
          return (
            <li key={m.id} className={styles.pickItem}>
              {editable ? (
                <EditableModuleCard
                  pressed={pressed}
                  disabled={!pressed && full}
                  tone="flaw"
                  editLabel={`编辑本地自定义缺陷 ${m.label}`}
                  deleteLabel={`删除本地自定义缺陷 ${m.label}`}
                  onSelect={toggleFlaw}
                  onEdit={() => setEditor({ mode: "edit", module: m })}
                  onDelete={() => {
                    removeLocalCustomModule(m.id);
                    if (editor?.mode === "edit" && editor.module.id === m.id) setEditor(null);
                    if (pressed) {
                      commit({ ...board, flaws: board.flaws.filter((x) => x.id !== m.id) });
                    }
                  }}
                >
                  {body}
                </EditableModuleCard>
              ) : (
                <button
                  type="button"
                  className={styles.pick}
                  data-tone="flaw"
                  aria-pressed={pressed}
                  disabled={!pressed && full}
                  onClick={toggleFlaw}
                >
                  <CellFrame />
                  {body}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ———— 开局行装：出身默认家底 + 资金档位 + 额外武器 + 专属载具 ————

const RARITY_LABELS: Readonly<Record<string, string>> = {
  common: "普通",
  uncommon: "罕见",
  rare: "稀有",
  epic: "史诗",
  legendary: "传说",
};
const CLASS_LABELS: Readonly<Record<string, string>> = {
  economy: "经济型",
  offroad: "越野",
  executive: "行政",
  sport: "跑车",
  hyper: "超跑",
  moto: "摩托",
};

type WeaponGroup =
  | "all"
  | "pistol"
  | "smg"
  | "rifle"
  | "shotgun"
  | "sniper"
  | "melee"
  | "iconic"
  | "custom";
const WEAPON_GROUPS: readonly {
  readonly id: WeaponGroup;
  readonly label: string;
  readonly cats?: readonly string[];
}[] = [
  { id: "all", label: "全部" },
  { id: "pistol", label: "手枪/左轮", cats: ["pistol", "revolver"] },
  { id: "smg", label: "冲锋枪", cats: ["smg"] },
  { id: "rifle", label: "步枪/机枪", cats: ["assaultRifle", "lmg"] },
  { id: "shotgun", label: "霰弹枪", cats: ["shotgun"] },
  { id: "sniper", label: "狙击/精准", cats: ["sniperRifle", "precisionRifle"] },
  { id: "melee", label: "近战", cats: ["blade", "blunt"] },
  { id: "iconic", label: "不朽" },
  { id: "custom", label: "自建与工坊" },
];

type ItemGroup =
  | "all"
  | "healing"
  | "grenade"
  | "clothing"
  | "mod"
  | "consumable"
  | "misc"
  | "custom";
const ITEM_GROUPS: readonly { readonly id: ItemGroup; readonly label: string }[] = [
  { id: "all", label: "全部" },
  { id: "healing", label: "治疗品" },
  { id: "grenade", label: "手雷" },
  { id: "clothing", label: "服装" },
  { id: "mod", label: "改装件" },
  { id: "consumable", label: "消耗品" },
  { id: "misc", label: "杂物" },
  { id: "custom", label: "自建与工坊" },
];

type VehicleGroup = "all" | "daily" | "sport" | "offroad" | "moto";
const VEHICLE_GROUPS: readonly {
  readonly id: VehicleGroup;
  readonly label: string;
  readonly classes?: readonly string[];
}[] = [
  { id: "all", label: "全部" },
  { id: "daily", label: "经济/行政", classes: ["economy", "executive"] },
  { id: "sport", label: "跑车/超跑", classes: ["sport", "hyper"] },
  { id: "offroad", label: "越野", classes: ["offroad"] },
  { id: "moto", label: "摩托", classes: ["moto"] },
];

type ItemEditorState =
  | null
  | { readonly mode: "create"; readonly kind: inventoryRules.ItemKind }
  | { readonly mode: "edit"; readonly item: inventoryRules.ItemDef };

export type LoadoutSection = "weapons" | "items" | "kit" | "all";

export function LoadoutPicker({
  card,
  board,
  data,
  commit,
  section = "all",
  onSwitchSection,
  maxTotalGear,
  singleItemCount = false,
}: LoadoutPickerProps & {
  readonly section?: LoadoutSection;
  readonly onSwitchSection?: (next: Exclude<LoadoutSection, "all">) => void;
  /** 可选随身装备总件数上限（武器 + 物品合计，用于 NPC 人物卡） */
  readonly maxTotalGear?: number;
  /** 是否每件随身物品固定为单选（数量恒为 1，隐藏 +/- 计数，用于 NPC 人物卡） */
  readonly singleItemCount?: boolean;
}) {
  const showWeapons = section === "all" || section === "weapons";
  const showItems = section === "all" || section === "items";
  const showKit = section === "all" || section === "kit";
  const [hoverWeaponId, setHoverWeaponId] = useState<string | null>(null);
  const [weaponGroup, setWeaponGroup] = useState<WeaponGroup>("all");
  const [weaponQuery, setWeaponQuery] = useState("");
  const [hoverItemId, setHoverItemId] = useState<string | null>(null);
  const [itemGroup, setItemGroup] = useState<ItemGroup>("all");
  const [itemQuery, setItemQuery] = useState("");
  const [itemEditor, setItemEditor] = useState<ItemEditorState>(null);
  const [setEditorOpen, setSetEditorOpen] = useState(false);
  const [vehicleGroup, setVehicleGroup] = useState<VehicleGroup>("all");
  const base = originDefaultLoadout(card, data);
  const kit = board.kit;
  const kitItems = kit.items ?? [];
  const kitCustomItems = kit.customItems ?? [];
  const ownedGear = new Set(pickedLoadouts(card, data).flatMap((l) => l.gear.map((g) => g.id)));

  const localCustomDefs = new Map<string, inventoryRules.ItemDef>();
  for (const def of loadLocalCustomItems()) localCustomDefs.set(def.id, def);
  for (const def of kitCustomItems) {
    if (!localCustomDefs.has(def.id)) localCustomDefs.set(def.id, def);
  }

  const syncKit = (patch: Partial<Board["kit"]>) => {
    const nextWeapons = patch.weapons ?? kit.weapons;
    const nextItems = patch.items ?? kitItems;
    const baseCustom = patch.customItems ?? kitCustomItems;
    const activeIds = new Set([...nextWeapons, ...nextItems.map((entry) => entry.id)]);
    const customMap = new Map<string, inventoryRules.ItemDef>();
    for (const def of baseCustom) {
      if (activeIds.has(def.id)) customMap.set(def.id, def);
    }
    for (const id of activeIds) {
      if (!customMap.has(id)) {
        const localDef = localCustomDefs.get(id);
        if (localDef) customMap.set(id, localDef);
      }
    }
    commit({
      ...board,
      kit: {
        ...kit,
        ...patch,
        weapons: nextWeapons,
        items: nextItems,
        customItems: [...customMap.values()],
      },
    });
  };
  const setKit = syncKit;

  const totalGearCount = kit.weapons.length + kitItems.length;
  const gearCapReached = maxTotalGear !== undefined && totalGearCount >= maxTotalGear;

  const toggleWeapon = (weaponId: string) => {
    const on = kit.weapons.includes(weaponId);
    if (!on && gearCapReached) return;
    syncKit({
      weapons: on ? kit.weapons.filter((x) => x !== weaponId) : [...kit.weapons, weaponId],
    });
  };

  const setItemCount = (itemId: string, nextCount: number) => {
    const maxPerItem = singleItemCount ? 1 : 20;
    const clamped = Math.max(0, Math.min(maxPerItem, Math.floor(nextCount)));
    if (clamped <= 0) {
      syncKit({ items: kitItems.filter((entry) => entry.id !== itemId) });
      return;
    }
    const exists = kitItems.some((entry) => entry.id === itemId);
    if (!exists && gearCapReached) return;
    syncKit({
      items: exists
        ? kitItems.map((entry) => (entry.id === itemId ? { ...entry, count: clamped } : entry))
        : [...kitItems, { id: itemId, count: clamped }],
    });
  };

  const handleCustomItemAccepted = (def: inventoryRules.ItemDef, equipToKit: boolean) => {
    const updatedCustom = [...kitCustomItems.filter((entry) => entry.id !== def.id), def];
    const alreadyEquipped =
      kit.weapons.includes(def.id) || kitItems.some((entry) => entry.id === def.id);
    if (equipToKit && (alreadyEquipped || !gearCapReached)) {
      if (def.kind === "weapon") {
        const nextWeapons = kit.weapons.includes(def.id) ? kit.weapons : [...kit.weapons, def.id];
        syncKit({
          weapons: nextWeapons,
          items: kitItems.filter((entry) => entry.id !== def.id),
          customItems: updatedCustom,
        });
      } else {
        const exists = kitItems.some((entry) => entry.id === def.id);
        syncKit({
          weapons: kit.weapons.filter((id) => id !== def.id),
          items: exists ? kitItems : [...kitItems, { id: def.id, count: 1 }],
          customItems: updatedCustom,
        });
      }
    } else if (alreadyEquipped) {
      // 仅更新已带在行装里的自建定义快照
      syncKit({ customItems: updatedCustom });
    }
    setItemEditor(null);
    const targetSection = def.kind === "weapon" ? "weapons" : "items";
    if (section !== "all" && section !== targetSection) {
      onSwitchSection?.(targetSection);
    }
  };

  const handleDeleteLocalItem = (id: string) => {
    removeLocalCustomItem(id);
    if (itemEditor?.mode === "edit" && itemEditor.item.id === id) setItemEditor(null);
    if (kit.weapons.includes(id) || kitItems.some((entry) => entry.id === id)) {
      syncKit({
        weapons: kit.weapons.filter((w) => w !== id),
        items: kitItems.filter((entry) => entry.id !== id),
        customItems: kitCustomItems.filter((entry) => entry.id !== id),
      });
    }
  };

  const handleCustomEquipmentSetAccepted = (
    setItems: readonly inventoryRules.ItemDef[],
    addToKit: boolean,
  ) => {
    saveLocalCustomItems(setItems);
    if (addToKit) {
      const existingIds = new Set(kitItems.map((entry) => entry.id));
      const nextItems = [
        ...kitItems,
        ...setItems
          .filter((item) => !existingIds.has(item.id))
          .map((item) => ({ id: item.id, count: 1 })),
      ];
      const setIds = new Set(setItems.map((item) => item.id));
      syncKit({
        items: nextItems,
        customItems: [...kitCustomItems.filter((item) => !setIds.has(item.id)), ...setItems],
      });
    }
    setSetEditorOpen(false);
  };

  const weapons = data.weapons ?? [];
  const activeWeaponCats = WEAPON_GROUPS.find((g) => g.id === weaponGroup)?.cats;
  const normalizedWeaponQuery = weaponQuery.trim().toLowerCase();
  const shownWeapons = weapons.filter((w) => {
    if (weaponGroup === "iconic" && !w.iconic) return false;
    if (weaponGroup === "custom" && !w.custom && !isWorkshopEntry(w.packId)) return false;
    if (activeWeaponCats && (w.category === undefined || !activeWeaponCats.includes(w.category))) {
      return false;
    }
    if (!normalizedWeaponQuery) return true;
    return `${w.name} ${w.ability}`.toLowerCase().includes(normalizedWeaponQuery);
  });

  const items = data.items ?? [];
  const normalizedItemQuery = itemQuery.trim().toLowerCase();
  const shownItems = items.filter((item) => {
    if (itemGroup === "custom") {
      if (!item.custom && !isWorkshopEntry(item.packId)) return false;
    } else if (itemGroup !== "all" && item.kind !== itemGroup) {
      return false;
    }
    if (!normalizedItemQuery) return true;
    return `${item.name} ${item.ability} ${item.clothingSetBonus?.name ?? ""}`
      .toLowerCase()
      .includes(normalizedItemQuery);
  });

  const vehicles = data.vehicles ?? [];
  const activeVehicleClasses = VEHICLE_GROUPS.find((g) => g.id === vehicleGroup)?.classes;
  const shownVehicles = activeVehicleClasses
    ? vehicles.filter((v) => activeVehicleClasses.includes(v.class))
    : vehicles;
  const previewWeapon =
    weapons.find((w) => w.id === hoverWeaponId) ??
    weapons.find((w) => kit.weapons.includes(w.id)) ??
    null;
  const previewCategory =
    previewWeapon?.category && previewWeapon.category in inventoryRules.WEAPON_CATEGORY_LABELS
      ? inventoryRules.WEAPON_CATEGORY_LABELS[
          previewWeapon.category as keyof typeof inventoryRules.WEAPON_CATEGORY_LABELS
        ]
      : undefined;
  const previewWeaponType =
    previewWeapon?.weaponType && previewWeapon.weaponType in inventoryRules.WEAPON_TYPE_LABELS
      ? inventoryRules.WEAPON_TYPE_LABELS[
          previewWeapon.weaponType as keyof typeof inventoryRules.WEAPON_TYPE_LABELS
        ]
      : undefined;

  const previewItem =
    items.find((i) => i.id === hoverItemId) ??
    items.find((i) => kitItems.some((entry) => entry.id === i.id)) ??
    null;
  const totalKitItemUnits = kitItems.reduce((sum, entry) => sum + entry.count, 0);
  const nameOf = (id: string) =>
    data.names?.[id] ??
    weapons.find((w) => w.id === id)?.name ??
    items.find((i) => i.id === id)?.name ??
    localCustomDefs.get(id)?.name ??
    id;

  return (
    <div className={styles.pickerBody}>
      {/* ———— 原地自建武器 / 物品表单 ———— */}
      {(showWeapons || showItems) && itemEditor && (
        <CustomItemForm
          key={itemEditor.mode === "edit" ? itemEditor.item.id : `new-${itemEditor.kind}`}
          initialKind={itemEditor.mode === "create" ? itemEditor.kind : itemEditor.item.kind}
          {...(itemEditor.mode === "edit" ? { initial: itemEditor.item } : {})}
          onCancel={() => setItemEditor(null)}
          onAccept={handleCustomItemAccepted}
        />
      )}
      {showItems && setEditorOpen && (
        <CustomEquipmentSetForm
          currentGearCount={totalGearCount}
          {...(maxTotalGear !== undefined ? { maxTotalGear } : {})}
          onCancel={() => setSetEditorOpen(false)}
          onAccept={handleCustomEquipmentSetAccepted}
        />
      )}

      {/* ———— 随身武器（无数量限制，含全稀有度、不朽与自建武器） ———— */}
      {showWeapons && (
        <>
          <div className={styles.slotTools}>
            <h4 className={styles.subTitle}>
              随身武器{" "}
              <small className={styles.stepNote}>
                {maxTotalGear !== undefined
                  ? `已选 ${kit.weapons.length} 把（装备总计 ${totalGearCount}/${maxTotalGear}）· 共 ${weapons.length} 款`
                  : `已选 ${kit.weapons.length} 把（无数量限制，前 3 把进快捷栏，其余入背包）· 共 ${weapons.length} 款`}
              </small>
            </h4>
            <div className={styles.slotActions}>
              {kit.weapons.length > 0 && (
                <Button small onClick={() => syncKit({ weapons: [] })}>
                  清空全部武器
                </Button>
              )}
              {!itemEditor && !setEditorOpen && (
                <Button small onClick={() => setItemEditor({ mode: "create", kind: "weapon" })}>
                  ＋ 自建武器
                </Button>
              )}
            </div>
          </div>
          {kit.weapons.length > 0 && (
            <section className={styles.itemSelectedBar} aria-label="已选随身武器清单">
              {kit.weapons.map((weaponId) => (
                <span key={weaponId} className={styles.itemSelectedChip}>
                  <strong>{nameOf(weaponId)}</strong>
                  <button
                    type="button"
                    className={styles.qtyBtn}
                    aria-label={`移除 ${nameOf(weaponId)}`}
                    onClick={() => toggleWeapon(weaponId)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </section>
          )}
          <div className={styles.slotTools}>
            <FrameBox className={styles.searchBox}>
              <input
                type="search"
                value={weaponQuery}
                placeholder="搜索任意武器（含不朽、传说、自建武器）…"
                aria-label="搜索随身武器"
                onChange={(e) => setWeaponQuery(e.target.value)}
              />
            </FrameBox>
          </div>
          <fieldset className={styles.shelfFilter} aria-label="按武器类别筛选">
            {WEAPON_GROUPS.map((g) => {
              const count =
                g.id === "iconic"
                  ? weapons.filter((w) => w.iconic).length
                  : g.id === "custom"
                    ? weapons.filter((w) => w.custom || isWorkshopEntry(w.packId)).length
                    : g.cats
                      ? weapons.filter(
                          (w) => w.category !== undefined && g.cats?.includes(w.category),
                        ).length
                      : weapons.length;
              return (
                <Button
                  key={g.id}
                  small
                  pressed={weaponGroup === g.id}
                  onClick={() => setWeaponGroup(g.id)}
                >
                  {g.label} ({count})
                </Button>
              );
            })}
          </fieldset>
          <div
            className={styles.weaponPreview}
            data-rarity={previewWeapon?.rarity}
            data-empty={previewWeapon ? undefined : ""}
            aria-live="polite"
          >
            <CellFrame />
            {previewWeapon ? (
              <>
                <span className={styles.previewArtBox}>
                  {itemArtOf(previewWeapon.id) ? (
                    <Asset
                      id={itemArtOf(previewWeapon.id) as AssetId}
                      className={styles.previewArtImg}
                    />
                  ) : (
                    <span className={styles.previewArtFallback}>
                      {previewCategory?.slice(0, 2) ?? "武装"}
                    </span>
                  )}
                </span>
                <div className={styles.previewBody}>
                  <div className={styles.weaponPreviewHead}>
                    <span className={styles.weaponPreviewMeta}>
                      <strong className={styles.previewTitle}>{previewWeapon.name}</strong>
                      {previewWeapon.iconic && (
                        <span className={styles.moduleBadge} data-tone="iconic">
                          不朽
                        </span>
                      )}
                      {(previewWeapon.custom || isWorkshopEntry(previewWeapon.packId)) && (
                        <span className={styles.moduleBadge} data-tone="workshop">
                          {previewWeapon.packId === "local" ? "自建" : "工坊"}
                        </span>
                      )}
                    </span>
                    {(ownedGear.has(previewWeapon.id) ||
                      kit.weapons.includes(previewWeapon.id)) && (
                      <span className={styles.moduleBadge} data-tone="active">
                        {ownedGear.has(previewWeapon.id) ? "出身自带" : "已选配"}
                      </span>
                    )}
                  </div>
                  <div className={styles.previewSpecs}>
                    <span className={styles.previewSpecChip}>
                      {RARITY_LABELS[previewWeapon.rarity] ?? previewWeapon.rarity}
                    </span>
                    {previewCategory && (
                      <span className={styles.previewSpecChip} data-tone="accent">
                        {previewCategory}
                        {previewWeaponType ? ` · ${previewWeaponType}` : ""}
                      </span>
                    )}
                    {previewWeapon.price !== undefined && previewWeapon.price > 0 && (
                      <span className={styles.previewSpecChip} data-tone="price">
                        {previewWeapon.price.toLocaleString("en-US")} €
                      </span>
                    )}
                  </div>
                  <p className={styles.weaponPreviewDesc}>
                    {previewWeapon.ability || "暂无详细特性说明。"}
                  </p>
                </div>
              </>
            ) : (
              <p className={styles.weaponPreviewDesc}>
                将光标移至任意武器卡片即可检视大图与属性，点击自由选配（不限把数、支持不朽与自建武器）。
              </p>
            )}
          </div>
          {shownWeapons.length === 0 ? (
            <p className={styles.note}>没有匹配当前搜索条件的武器。</p>
          ) : (
            <ul className={styles.weaponGrid}>
              {shownWeapons.map((w) => {
                const on = kit.weapons.includes(w.id);
                const owned = ownedGear.has(w.id);
                const isLocalCustom = w.packId === "local" && localCustomDefs.has(w.id);
                const isWorkshop = isWorkshopEntry(w.packId);
                const catLabel =
                  w.category && w.category in inventoryRules.WEAPON_CATEGORY_LABELS
                    ? inventoryRules.WEAPON_CATEGORY_LABELS[
                        w.category as keyof typeof inventoryRules.WEAPON_CATEGORY_LABELS
                      ]
                    : undefined;
                const typeLabel =
                  w.weaponType && w.weaponType in inventoryRules.WEAPON_TYPE_LABELS
                    ? inventoryRules.WEAPON_TYPE_LABELS[
                        w.weaponType as keyof typeof inventoryRules.WEAPON_TYPE_LABELS
                      ]
                    : undefined;
                return (
                  <li
                    key={w.id}
                    onMouseEnter={() => setHoverWeaponId(w.id)}
                    onFocus={() => setHoverWeaponId(w.id)}
                  >
                    <div
                      className={styles.gearCard}
                      data-rarity={w.rarity}
                      data-on={on || undefined}
                      data-disabled={(!on && owned) || undefined}
                      data-hovered={hoverWeaponId === w.id || undefined}
                    >
                      <CellFrame />
                      <button
                        type="button"
                        className={styles.gearCardMain}
                        aria-pressed={on}
                        disabled={!on && owned}
                        onClick={() => toggleWeapon(w.id)}
                      >
                        <span className={styles.gearArtBox}>
                          {itemArtOf(w.id) ? (
                            <Asset id={itemArtOf(w.id) as AssetId} className={styles.weaponImg} />
                          ) : (
                            <span className={styles.gearArtFallback}>
                              {catLabel?.slice(0, 2) ?? "武装"}
                            </span>
                          )}
                        </span>
                        <span className={styles.gearCardBody}>
                          <span className={styles.gearCardHead}>
                            <span className={styles.weaponName} data-rarity={w.rarity}>
                              {w.name}
                            </span>
                            <span
                              className={styles.gearStatusTag}
                              data-state={owned ? "owned" : on ? "on" : undefined}
                            >
                              {owned ? "自带" : on ? "已选" : "选用"}
                            </span>
                          </span>
                          <span className={styles.gearMetaRow}>
                            <span>{RARITY_LABELS[w.rarity] ?? w.rarity}</span>
                            {catLabel && (
                              <span>
                                · {catLabel}
                                {typeLabel ? `/${typeLabel}` : ""}
                              </span>
                            )}
                            {w.iconic && (
                              <span className={styles.moduleBadge} data-tone="iconic">
                                不朽
                              </span>
                            )}
                            {(isLocalCustom || isWorkshop) && (
                              <span className={styles.moduleBadge} data-tone="workshop">
                                {isLocalCustom ? "自建" : "工坊"}
                              </span>
                            )}
                            {w.price !== undefined && w.price > 0 && (
                              <span className={styles.gearPrice}>
                                {w.price.toLocaleString("en-US")} €
                              </span>
                            )}
                          </span>
                          <span className={styles.weaponAbility}>{w.ability || "自定义武器"}</span>
                        </span>
                      </button>
                      {isLocalCustom && (
                        <div className={styles.gearCardFoot}>
                          <span className={styles.gearFootGroup}>本地自建武器</span>
                          <span className={styles.gearFootGroup}>
                            <button
                              type="button"
                              className={styles.qtyBtn}
                              onClick={() => {
                                const def = localCustomDefs.get(w.id);
                                if (def) setItemEditor({ mode: "edit", item: def });
                              }}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className={styles.qtyBtn}
                              onClick={() => handleDeleteLocalItem(w.id)}
                            >
                              删除
                            </button>
                          </span>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {/* ———— 开局随身物品（治疗品、手雷、服装、改装件、消耗品、杂物与自建物品） ———— */}
      {showItems && (
        <>
          <div className={styles.slotTools}>
            <h4 className={styles.subTitle}>
              {singleItemCount ? "随身物品" : "开局随身物品"}{" "}
              <small className={styles.stepNote}>
                {maxTotalGear !== undefined
                  ? `已选 ${kitItems.length} 件（装备总计 ${totalGearCount}/${maxTotalGear}）· 目录 ${items.length} 款`
                  : `已选 ${kitItems.length} 种（共 ${totalKitItemUnits} 件）· 目录 ${items.length} 款`}
              </small>
            </h4>
            <div className={styles.slotActions}>
              {kitItems.length > 0 && (
                <Button small onClick={() => syncKit({ items: [] })}>
                  清空全部物品
                </Button>
              )}
              {!itemEditor && !setEditorOpen && (
                <Button small onClick={() => setItemEditor({ mode: "create", kind: "healing" })}>
                  ＋ 自建物品
                </Button>
              )}
              {!itemEditor && !setEditorOpen && (
                <Button small onClick={() => setSetEditorOpen(true)}>
                  ＋ 创建服装套装
                </Button>
              )}
            </div>
          </div>

          {kitItems.length > 0 && (
            <section className={styles.itemSelectedBar} aria-label="已选随身物品清单">
              {kitItems.map((entry) => (
                <span key={entry.id} className={styles.itemSelectedChip}>
                  <strong>{nameOf(entry.id)}</strong>
                  {singleItemCount ? (
                    <button
                      type="button"
                      className={styles.qtyBtn}
                      aria-label={`移除 ${nameOf(entry.id)}`}
                      onClick={() => setItemCount(entry.id, 0)}
                    >
                      ×
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={styles.qtyBtn}
                        aria-label={`减少 ${nameOf(entry.id)} 数量`}
                        onClick={() => setItemCount(entry.id, entry.count - 1)}
                      >
                        −
                      </button>
                      <span className="num">{entry.count}</span>
                      <button
                        type="button"
                        className={styles.qtyBtn}
                        disabled={entry.count >= 20}
                        aria-label={`增加 ${nameOf(entry.id)} 数量`}
                        onClick={() => setItemCount(entry.id, entry.count + 1)}
                      >
                        ＋
                      </button>
                    </>
                  )}
                </span>
              ))}
            </section>
          )}

          <div className={styles.slotTools}>
            <FrameBox className={styles.searchBox}>
              <input
                type="search"
                value={itemQuery}
                placeholder="搜索治疗针、压制剂、手雷、服装、改装件、超梦设备或杂物…"
                aria-label="搜索开局随身物品"
                onChange={(e) => setItemQuery(e.target.value)}
              />
            </FrameBox>
          </div>

          <fieldset className={styles.shelfFilter} aria-label="按物品类别筛选">
            {ITEM_GROUPS.map((g) => {
              const count =
                g.id === "all"
                  ? items.length
                  : g.id === "custom"
                    ? items.filter((i) => i.custom || isWorkshopEntry(i.packId)).length
                    : items.filter((i) => i.kind === g.id).length;
              return (
                <Button
                  key={g.id}
                  small
                  pressed={itemGroup === g.id}
                  onClick={() => setItemGroup(g.id)}
                >
                  {g.label} ({count})
                </Button>
              );
            })}
          </fieldset>

          <div
            className={styles.weaponPreview}
            data-rarity={previewItem?.rarity}
            data-empty={previewItem ? undefined : ""}
            aria-live="polite"
          >
            <CellFrame />
            {previewItem ? (
              <>
                <span className={styles.previewArtBox}>
                  {itemArtOf(previewItem.id) ? (
                    <Asset
                      id={itemArtOf(previewItem.id) as AssetId}
                      className={styles.previewArtImg}
                    />
                  ) : (
                    <span className={styles.previewArtFallback}>
                      {(
                        inventoryRules.ITEM_KIND_LABELS[
                          previewItem.kind as inventoryRules.ItemKind
                        ] ?? previewItem.kind
                      ).slice(0, 2)}
                    </span>
                  )}
                </span>
                <div className={styles.previewBody}>
                  <div className={styles.weaponPreviewHead}>
                    <span className={styles.weaponPreviewMeta}>
                      <strong className={styles.previewTitle}>{previewItem.name}</strong>
                      {previewItem.iconic && (
                        <span className={styles.moduleBadge} data-tone="iconic">
                          不朽
                        </span>
                      )}
                      {previewItem.suppressant && (
                        <span className={styles.moduleBadge} data-tone="active">
                          压制剂
                        </span>
                      )}
                      {(previewItem.custom || isWorkshopEntry(previewItem.packId)) && (
                        <span className={styles.moduleBadge} data-tone="workshop">
                          {previewItem.packId === "local" ? "自建" : "工坊"}
                        </span>
                      )}
                    </span>
                    {(() => {
                      const chosen = kitItems.find((entry) => entry.id === previewItem.id);
                      return chosen ? (
                        <span className={styles.moduleBadge} data-tone="active">
                          已选 ×{chosen.count}
                        </span>
                      ) : null;
                    })()}
                  </div>
                  <div className={styles.previewSpecs}>
                    <span className={styles.previewSpecChip}>
                      {RARITY_LABELS[previewItem.rarity] ?? previewItem.rarity}
                    </span>
                    <span className={styles.previewSpecChip} data-tone="accent">
                      {inventoryRules.ITEM_KIND_LABELS[
                        previewItem.kind as inventoryRules.ItemKind
                      ] ?? previewItem.kind}
                    </span>
                    {previewItem.charges ? (
                      <span className={styles.previewSpecChip}>{previewItem.charges} 次充能</span>
                    ) : null}
                    {previewItem.healPercent ? (
                      <span className={styles.previewSpecChip}>
                        回血 {previewItem.healPercent}%
                      </span>
                    ) : null}
                    {previewItem.clothingSetBonus && (
                      <span className={styles.previewSpecChip} data-tone="accent">
                        {previewItem.clothingSetBonus.name} ·{" "}
                        {previewItem.clothingSetBonus.bonuses
                          .map((bonus) => `${bonus.pieces}件`)
                          .join(" / ")}
                      </span>
                    )}
                    {previewItem.price !== undefined && previewItem.price > 0 && (
                      <span className={styles.previewSpecChip} data-tone="price">
                        {previewItem.price.toLocaleString("en-US")} €
                      </span>
                    )}
                  </div>
                  <p className={styles.weaponPreviewDesc}>
                    {previewItem.ability || "实用随身物品，点击加入开局背包。"}
                  </p>
                </div>
              </>
            ) : (
              <p className={styles.weaponPreviewDesc}>
                将光标移至任意物品卡片即可检视详情，点击加入开局背包（支持治疗品、手雷、服装、改装件、消耗品、杂物与自建物品）。
              </p>
            )}
          </div>

          {shownItems.length === 0 ? (
            <p className={styles.note}>没有匹配当前筛选条件的物品。</p>
          ) : (
            <ul className={styles.weaponGrid}>
              {shownItems.map((item) => {
                const chosen = kitItems.find((entry) => entry.id === item.id);
                const count = chosen?.count ?? 0;
                const isLocalCustom = item.packId === "local" && localCustomDefs.has(item.id);
                const isWorkshop = isWorkshopEntry(item.packId);
                const kindLabel =
                  inventoryRules.ITEM_KIND_LABELS[item.kind as inventoryRules.ItemKind] ??
                  item.kind;
                return (
                  <li
                    key={item.id}
                    onMouseEnter={() => setHoverItemId(item.id)}
                    onFocus={() => setHoverItemId(item.id)}
                  >
                    <div
                      className={styles.gearCard}
                      data-rarity={item.rarity}
                      data-on={count > 0 || undefined}
                      data-hovered={hoverItemId === item.id || undefined}
                    >
                      <CellFrame />
                      <button
                        type="button"
                        className={styles.gearCardMain}
                        aria-pressed={count > 0}
                        onClick={() => setItemCount(item.id, count > 0 ? 0 : 1)}
                      >
                        <span className={styles.gearArtBox}>
                          {itemArtOf(item.id) ? (
                            <Asset
                              id={itemArtOf(item.id) as AssetId}
                              className={styles.weaponImg}
                            />
                          ) : (
                            <span className={styles.gearArtFallback}>{kindLabel.slice(0, 2)}</span>
                          )}
                        </span>
                        <span className={styles.gearCardBody}>
                          <span className={styles.gearCardHead}>
                            <span className={styles.weaponName} data-rarity={item.rarity}>
                              {item.name}
                            </span>
                            <span
                              className={styles.gearStatusTag}
                              data-state={count > 0 ? "on" : undefined}
                            >
                              {count > 0 ? (singleItemCount ? "已选" : `×${count}`) : "携带"}
                            </span>
                          </span>
                          <span className={styles.gearMetaRow}>
                            <span>{RARITY_LABELS[item.rarity] ?? item.rarity}</span>
                            <span>· {kindLabel}</span>
                            {item.charges ? <span>· {item.charges}次</span> : null}
                            {item.suppressant && (
                              <span className={styles.moduleBadge} data-tone="active">
                                压制
                              </span>
                            )}
                            {item.clothingSetBonus && (
                              <span className={styles.moduleBadge} data-tone="active">
                                {item.clothingSetBonus.name}套装
                              </span>
                            )}
                            {(isLocalCustom || isWorkshop) && (
                              <span className={styles.moduleBadge} data-tone="workshop">
                                {isLocalCustom ? "自建" : "工坊"}
                              </span>
                            )}
                            {item.price !== undefined && item.price > 0 && (
                              <span className={styles.gearPrice}>
                                {item.price.toLocaleString("en-US")} €
                              </span>
                            )}
                          </span>
                          <span className={styles.weaponAbility}>{item.ability || kindLabel}</span>
                        </span>
                      </button>
                      {(count > 0 || isLocalCustom) && (
                        <div className={styles.gearCardFoot}>
                          <span className={styles.gearFootGroup}>
                            {count > 0 ? (
                              <>
                                <span>数量</span>
                                <button
                                  type="button"
                                  className={styles.qtyBtn}
                                  aria-label={`减少 ${item.name} 数量`}
                                  onClick={() => setItemCount(item.id, count - 1)}
                                >
                                  −
                                </button>
                                <span className={styles.gearFootCount}>{count}</span>
                                <button
                                  type="button"
                                  className={styles.qtyBtn}
                                  disabled={count >= 20}
                                  aria-label={`增加 ${item.name} 数量`}
                                  onClick={() => setItemCount(item.id, count + 1)}
                                >
                                  ＋
                                </button>
                              </>
                            ) : (
                              <span>本地自建物品</span>
                            )}
                          </span>
                          {isLocalCustom && (
                            <span className={styles.gearFootGroup}>
                              <button
                                type="button"
                                className={styles.qtyBtn}
                                onClick={() => {
                                  const def = localCustomDefs.get(item.id);
                                  if (def) setItemEditor({ mode: "edit", item: def });
                                }}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className={styles.qtyBtn}
                                onClick={() => handleDeleteLocalItem(item.id)}
                              >
                                删除
                              </button>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {showKit && vehicles.length > 0 && (
        <>
          <h4 className={styles.subTitle}>
            专属载具{" "}
            <small className={styles.stepNote}>
              共 {vehicles.length} 款 · 选定后将替换出身默认座驾
            </small>
          </h4>
          <fieldset className={styles.shelfFilter} aria-label="按载具类别筛选">
            {VEHICLE_GROUPS.map((g) => {
              const count = g.classes
                ? vehicles.filter((v) => g.classes?.includes(v.class)).length
                : vehicles.length;
              return (
                <Button
                  key={g.id}
                  small
                  pressed={vehicleGroup === g.id}
                  onClick={() => setVehicleGroup(g.id)}
                >
                  {g.label} ({count})
                </Button>
              );
            })}
          </fieldset>
          <ul className={styles.vehicleGrid}>
            {shownVehicles.map((v) => {
              const free = base.freeVehicleIds.includes(v.id);
              const replacedByCustom = free && kit.vehicle !== null && kit.vehicle !== v.id;
              const active = (free && kit.vehicle === null) || kit.vehicle === v.id;
              const art = vehicleArtOf(v.id);
              const badgeText = replacedByCustom
                ? "将被替换"
                : free
                  ? "出身自带"
                  : active
                    ? "已选专属"
                    : (CLASS_LABELS[v.class] ?? v.class);
              return (
                <li key={v.id}>
                  <button
                    type="button"
                    className={`${styles.pick} ${styles.vehiclePick}`}
                    aria-pressed={active}
                    disabled={free && kit.vehicle === null}
                    onClick={() =>
                      setKit({
                        vehicle: free ? null : kit.vehicle === v.id ? null : v.id,
                      })
                    }
                  >
                    <CellFrame />
                    <span className={styles.vehicleArt}>
                      {art ? (
                        <Asset id={art} alt={v.name} className={styles.vehicleImg} />
                      ) : (
                        <span className={styles.shelfMeta}>无图</span>
                      )}
                    </span>
                    <span className={styles.vehicleInfo}>
                      <span className={styles.pickHead}>
                        <strong className={styles.pickName}>{v.name}</strong>
                        <span
                          className={styles.moduleBadge}
                          data-tone={active ? "active" : undefined}
                        >
                          {badgeText}
                        </span>
                      </span>
                      <span>
                        {[`${v.maker} · ${v.seats} 座`, v.note].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

// ———— 义体真·挂点改装台（选中解剖节点 → 展开实时挂点槽位树与派生子挂点 → 筛选该挂点精确适配义体） ————

type CyberEditorState =
  | null
  | { readonly mode: "create" }
  | { readonly mode: "edit"; readonly item: StartCyberware };

type KindFilter = "all" | "custom";

const TWIN_NODES: Readonly<Record<string, readonly [string, string]>> = {
  left_eye: ["left_eye", "right_eye"],
  right_eye: ["left_eye", "right_eye"],
  left_arm: ["left_arm", "right_arm"],
  right_arm: ["left_arm", "right_arm"],
  left_leg: ["left_leg", "right_leg"],
  right_leg: ["left_leg", "right_leg"],
  extra_arm_l: ["extra_arm_l", "extra_arm_r"],
  extra_arm_r: ["extra_arm_l", "extra_arm_r"],
};

const MOUNT_KIND_LABELS: Readonly<Record<cyberwareRules.MountKind, string>> = {
  exclusive: "独占",
  layer: "表层",
  bay: "模块舱",
  aux: "附着位",
};

const AUX_DEFAULT_NODES = new Set(["torso", "face_sense", "pelvis"]);

type ArmoryRegionId =
  | "all"
  | "fbc"
  | "head_brain"
  | "spine"
  | "eyes"
  | "face_sense"
  | "torso"
  | "arms"
  | "pelvis"
  | "legs"
  | "aux";

type ConcreteArmoryRegionId = Exclude<ArmoryRegionId, "all">;

const ARMORY_REGIONS: readonly {
  readonly id: ConcreteArmoryRegionId;
  readonly short: string;
  readonly label: string;
  readonly jumpNodeId?: string;
}[] = [
  { id: "fbc", short: "FBC", label: "FBC 全身机架", jumpNodeId: "fbc" },
  { id: "head_brain", short: "大脑", label: "大脑与神经中枢", jumpNodeId: "head_brain" },
  { id: "spine", short: "脊柱", label: "脊柱与背部主驱", jumpNodeId: "spine" },
  { id: "eyes", short: "义眼", label: "双眼义眼与光学", jumpNodeId: "left_eye" },
  { id: "face_sense", short: "面容", label: "耳颌面容与听嗅", jumpNodeId: "face_sense" },
  { id: "torso", short: "躯干", label: "躯干脏器与护甲", jumpNodeId: "torso" },
  { id: "arms", short: "上肢", label: "上肢武器与手掌", jumpNodeId: "right_arm" },
  { id: "pelvis", short: "骨盆", label: "骨盆枢纽与尾椎", jumpNodeId: "pelvis" },
  { id: "legs", short: "下肢", label: "下肢主架与足底", jumpNodeId: "left_leg" },
  { id: "aux", short: "通用", label: "全身微创与通用改件" },
];

function armoryRegionForNodes(
  allowedNodes: readonly string[],
  isFbc: boolean,
): ConcreteArmoryRegionId {
  if (isFbc) return "fbc";
  if (allowedNodes.includes("*")) return "aux";
  const first = allowedNodes[0];
  switch (first) {
    case "head_brain":
      return "head_brain";
    case "spine":
    case "spine_back":
      return "spine";
    case "left_eye":
    case "right_eye":
      return "eyes";
    case "face_sense":
      return "face_sense";
    case "torso":
      return "torso";
    case "left_arm":
    case "right_arm":
    case "extra_arm_l":
    case "extra_arm_r":
      return "arms";
    case "pelvis":
    case "tail":
      return "pelvis";
    case "left_leg":
    case "right_leg":
      return "legs";
    default:
      return "aux";
  }
}

const SHORT_NODE_LABELS: Readonly<Record<string, string>> = {
  head_brain: "大脑",
  left_eye: "左眼",
  right_eye: "右眼",
  face_sense: "面容",
  spine: "脊柱",
  torso: "躯干",
  left_arm: "左臂",
  right_arm: "右臂",
  extra_arm_l: "左副臂",
  extra_arm_r: "右副臂",
  pelvis: "骨盆",
  tail: "机械尾",
  left_leg: "左腿",
  right_leg: "右腿",
};

function collectRigDescendants(
  rig: cyberwareRules.BodyRig,
  seedInstanceIds: Iterable<string>,
): Set<string> {
  const drop = new Set<string>(seedInstanceIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of Object.values(rig.nodes)) {
      if (node.spawnedByItemId && drop.has(node.spawnedByItemId)) {
        for (const inst of Object.values(rig.items)) {
          if (inst.nodeId === node.id && !drop.has(inst.instanceId)) {
            drop.add(inst.instanceId);
            grew = true;
          }
        }
      }
      for (const mount of Object.values(node.mounts)) {
        if (mount.spawnedByItemId && drop.has(mount.spawnedByItemId)) {
          for (const id of mount.installedItemIds) {
            if (!drop.has(id)) {
              drop.add(id);
              grew = true;
            }
          }
        }
      }
    }
  }
  return drop;
}

export function removeRigInstancesFromBoard(
  list: readonly StartCyberware[],
  seedInstanceIds: readonly string[],
  rig: cyberwareRules.BodyRig,
): StartCyberware[] {
  if (seedInstanceIds.length === 0) return [...list];
  const dropSet = collectRigDescendants(rig, seedInstanceIds);
  const droppedList = [...dropSet]
    .map((id) => rig.items[id])
    .filter((x): x is cyberwareRules.InstalledItem => Boolean(x));
  const out: StartCyberware[] = [];
  for (const entry of list) {
    if (entry.nodeId) {
      const hit = droppedList.some(
        (inst) =>
          inst.modelId === entry.id &&
          inst.nodeId === entry.nodeId &&
          (!entry.mountId || inst.mountId === entry.mountId),
      );
      if (!hit) out.push(entry);
      continue;
    }
    // 兼容旧版无 nodeId 的双侧/隐式条目：若仅拆除了其中一侧，则将保留侧转为精确挂点条目
    const allInsts = Object.values(rig.items).filter((inst) => inst.modelId === entry.id);
    if (allInsts.length === 0) {
      out.push(entry);
      continue;
    }
    const surviving = allInsts.filter((inst) => !dropSet.has(inst.instanceId));
    if (surviving.length === allInsts.length) {
      out.push(entry);
      continue;
    }
    for (const keep of surviving) {
      const side: cyberwareRules.ArmSide | undefined =
        keep.nodeId === "left_arm" ? "left" : keep.nodeId === "right_arm" ? "right" : undefined;
      out.push({
        ...entry,
        nodeId: keep.nodeId,
        mountId: keep.mountId,
        ...(side ? { armSide: side } : {}),
      });
    }
  }
  return out;
}

function armSideForNode(nodeId: string): cyberwareRules.ArmSide | undefined {
  if (nodeId === "left_arm") return "left";
  if (nodeId === "right_arm") return "right";
  return undefined;
}

export function CyberwareShelf({
  card,
  board,
  data,
  commit,
  nodeId,
  rig,
  telemetry,
  models,
  onSelectNode,
  maxCount,
}: CyberwareShelfProps) {
  type Offer = BoardData["cyberware"][number];
  const isAllView = nodeId === "all";
  const isFbcView = nodeId === "fbc";
  const activeNode =
    isAllView || isFbcView
      ? null
      : (rig.nodes[nodeId] ?? rig.nodes.head_brain ?? Object.values(rig.nodes)[0] ?? null);
  const effectiveNodeId = isAllView ? "all" : isFbcView ? "fbc" : (activeNode?.id ?? "head_brain");
  const defaultCategory: cyberwareRules.CyberwareCategoryId = isFbcView
    ? "chassis"
    : isAllView
      ? "torso"
      : defaultCategoryForRegion(regionForNode(effectiveNodeId));

  const [mountSel, setMountSel] = useState<{
    readonly nodeId: string;
    readonly mountId: string | "all";
  }>({ nodeId: effectiveNodeId, mountId: "all" });
  const [allRegionFilter, setAllRegionFilter] = useState<ArmoryRegionId>("all");
  const [shelfState, setShelfState] = useState<{
    readonly nodeId: string;
    readonly grade: cyberwareRules.CyberwareGrade | null;
    readonly kind: KindFilter;
    readonly query: string;
  }>({ nodeId: effectiveNodeId, grade: null, kind: "all", query: "" });
  const [editor, setEditor] = useState<{
    readonly nodeId: string;
    readonly state: CyberEditorState;
  }>({
    nodeId: effectiveNodeId,
    state: null,
  });
  const [customScope, setCustomScope] = useState<"section" | "all">("all");
  const [showSlotDetails, setShowSlotDetails] = useState(false);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [variantChoice, setVariantChoice] = useState<
    Readonly<Record<string, cyberwareRules.ElementVariantKey>>
  >({});

  const rawSelectedMountId = mountSel.nodeId === effectiveNodeId ? mountSel.mountId : "all";
  const selectedMountId =
    rawSelectedMountId !== "all" && activeNode && !activeNode.mounts[rawSelectedMountId]
      ? "all"
      : rawSelectedMountId;
  const grade = shelfState.nodeId === effectiveNodeId ? shelfState.grade : null;
  const kind = shelfState.nodeId === effectiveNodeId ? shelfState.kind : "all";
  const query = shelfState.nodeId === effectiveNodeId ? shelfState.query : "";
  const activeEditor = editor.nodeId === effectiveNodeId ? editor.state : null;

  const setSelectedMount = (nextMount: string | "all") =>
    setMountSel({ nodeId: effectiveNodeId, mountId: nextMount });
  const setGrade = (next: cyberwareRules.CyberwareGrade | null) =>
    setShelfState({ nodeId: effectiveNodeId, grade: next, kind, query });
  const setKind = (next: KindFilter) => {
    setEditorNotice(null);
    setShelfState({ nodeId: effectiveNodeId, grade, kind: next, query });
  };
  const setQuery = (next: string) =>
    setShelfState({ nodeId: effectiveNodeId, grade, kind, query: next });
  const setActiveEditor = (next: CyberEditorState) => {
    setEditorNotice(null);
    setEditor({ nodeId: effectiveNodeId, state: next });
  };
  const jumpToNodeMount = (targetNodeId: string, targetMountId: string | "all" = "all") => {
    setMountSel({ nodeId: targetNodeId, mountId: targetMountId });
    setEditorNotice(null);
    onSelectNode?.(targetNodeId);
  };

  const offerMap = new Map(data.cyberware.map((o) => [o.id, o]));
  const inherentActiveIds = new Set(
    inherentCyberware(card, data)
      .filter((i) => !i.replaced)
      .map((i) => i.id),
  );

  const defOfOffer = (o: Offer): cyberwareRules.CyberwareDef => ({
    id: o.id,
    name: o.name,
    slot: o.slot as cyberwareRules.CyberwareSlot,
    rarity: "common",
    iconic: Boolean(o.iconic),
    accelerator: Boolean(o.accelerator),
    armor: Boolean(o.armor),
    price: 0,
    ability: o.ability ?? "",
    humanityCost: o.humanityCost ?? 0,
    ...(o.category ? { category: o.category } : {}),
    ...(o.grade ? { grade: o.grade } : {}),
    ...(o.archetypeId ? { archetypeId: o.archetypeId } : {}),
    ...(o.mountId ? { mountId: o.mountId } : {}),
    ...(o.allowedNodes?.length ? { allowedNodes: [...o.allowedNodes] } : {}),
    ...(o.powerDraw !== undefined ? { powerDraw: o.powerDraw } : {}),
    ...(o.volumeCost !== undefined ? { volumeCost: o.volumeCost } : {}),
    ...(o.visibility ? { visibility: o.visibility } : {}),
    ...(o.activeDrive ? { activeDrive: o.activeDrive } : {}),
    ...(o.exclusiveGroup ? { exclusiveGroup: o.exclusiveGroup } : {}),
    ...(o.deckProfile ? { deckProfile: o.deckProfile } : {}),
    ...(o.defaultArmSide ? { defaultArmSide: o.defaultArmSide } : {}),
  });

  const archInfoOfOffer = (o: Offer) => {
    const def = defOfOffer(o);
    const archId = cyberwareRules.resolveArchetypeId(def);
    const arch = cyberwareRules.archetypeOf(archId);
    const mountId = cyberwareRules.resolveMountId(def);
    const allowedNodes = cyberwareRules.resolveAllowedNodes(def);
    return { def, archId, arch, mountId, allowedNodes };
  };

  const categoryOfOffer = (o: Offer): cyberwareRules.CyberwareCategoryId =>
    o.category ??
    cyberwareRules.cyberwareCategoryOf({
      id: o.id,
      name: o.name,
      slot: o.slot as CyberSlot,
      ...(o.exclusiveGroup ? { exclusiveGroup: o.exclusiveGroup } : {}),
      ...(o.armor ? { armor: true } : {}),
      ...(o.accelerator ? { accelerator: true } : {}),
      ...(o.deckProfile ? { deckProfile: o.deckProfile } : {}),
    });

  const gradeOfOffer = (o: Offer): cyberwareRules.CyberwareGrade =>
    o.grade ??
    (o.iconic || o.rarity === "legendary" || o.rarity === "epic"
      ? "military"
      : o.rarity === "rare" || o.rarity === "uncommon"
        ? "commercial"
        : "civilian");

  const isFbcOffer = (o: Offer): boolean => {
    const { arch } = archInfoOfOffer(o);
    return Boolean(arch?.fbcChassis) || categoryOfOffer(o) === "chassis";
  };

  // 为任意义体解析它当前应装入的解剖节点、挂点、所属图鉴分区以及（若为子挂点/派生部位）缺失父架提示
  const resolveOfferPlacement = (o: Offer, globalMode: boolean) => {
    const { def, archId, arch, mountId: offerMountId, allowedNodes } = archInfoOfOffer(o);
    const fbcOffer = isFbcOffer(o);
    const regionId = armoryRegionForNodes(allowedNodes, fbcOffer);
    if (fbcOffer) {
      return {
        fbcOffer: true,
        archId,
        arch,
        allowedNodes,
        regionId,
        targetNodeId: "torso",
        targetMountId: "chassis_frame",
        targetMount: null as cyberwareRules.MountPoint | null,
        nodeLabel: "全身底盘",
        mountLabel: "FBC 机架底盘",
        missingParentHint: null as string | null,
      };
    }

    let targetNodeId: string;
    if (
      !globalMode &&
      activeNode &&
      (allowedNodes.includes("*") || allowedNodes.includes(activeNode.id)) &&
      activeNode.mounts[offerMountId]
    ) {
      targetNodeId = activeNode.id;
    } else {
      const mountedInst = Object.values(rig.items).find((inst) => inst.modelId === o.id);
      if (mountedInst && rig.nodes[mountedInst.nodeId]) {
        targetNodeId = mountedInst.nodeId;
      } else {
        const defaults = cyberwareRules.resolveDefaultNodes(def, o.defaultArmSide);
        const candidates = allowedNodes.includes("*")
          ? ["torso", "face_sense", "pelvis", "head_brain"]
          : [...defaults, ...allowedNodes];
        const withMount = candidates.find((n) => Boolean(rig.nodes[n]?.mounts[offerMountId]));
        const withNode = candidates.find((n) => Boolean(rig.nodes[n]));
        targetNodeId = withMount ?? withNode ?? defaults[0] ?? allowedNodes[0] ?? "torso";
      }
    }

    const nodeObj = rig.nodes[targetNodeId];
    const targetMount = nodeObj?.mounts[offerMountId] ?? null;
    const catalogEntry = cyberwareRules.findMountCatalogEntry(targetNodeId, offerMountId);
    const nodeLabel = SHORT_NODE_LABELS[targetNodeId] ?? nodeObj?.label ?? targetNodeId;
    const mountLabel = targetMount?.label ?? catalogEntry?.mount.label ?? offerMountId;
    const missingParentHint = targetMount
      ? null
      : (catalogEntry?.mount.spawnedHint ??
        (targetNodeId === "tail"
          ? "需先在骨盆装机械平衡尾派生"
          : targetNodeId.startsWith("extra_arm")
            ? "需先在脊柱装背部副臂挂架派生"
            : "需先装对应父架派生此挂点"));

    return {
      fbcOffer: false,
      archId,
      arch,
      allowedNodes,
      regionId,
      targetNodeId,
      targetMountId: offerMountId,
      targetMount,
      nodeLabel,
      mountLabel,
      missingParentHint,
    };
  };

  // 按当前选中解剖节点与具体挂点（只允许已存在的真实挂点，子挂点必须由父件动态派生后才开放）筛选可装货架
  const offerFitsCurrentSlot = (o: Offer): boolean => {
    if (isAllView) return true;
    if (isFbcView) return isFbcOffer(o);
    if (!activeNode) return false;
    if (isFbcOffer(o)) return false;
    const { arch, mountId, allowedNodes } = archInfoOfOffer(o);
    if (!arch) return false;
    const isWildcard = allowedNodes.includes("*");
    const nodeAllowed = allowedNodes.includes(activeNode.id) || isWildcard;
    if (!nodeAllowed) return false;
    const targetMount = activeNode.mounts[mountId];
    if (!targetMount) return false;
    if (selectedMountId !== "all") {
      return mountId === selectedMountId;
    }
    // 全部挂点视图下，微创通用件仅在躯干/面容/骨盆默认展示，避免淹没四肢/义眼主架；点任意节点的「微创附着位」即可展开全部微创件
    if (isWildcard && !AUX_DEFAULT_NODES.has(activeNode.id)) {
      return false;
    }
    return true;
  };

  const normalizedQuery = query.trim().toLowerCase();
  const isGlobalSearch = normalizedQuery.length > 0;

  const options = data.cyberware.filter(offerFitsCurrentSlot);
  const allCustomOptions = data.cyberware.filter((o) => o.custom || isWorkshopEntry(o.packId));
  const sectionCustomCount = options.filter((o) => o.custom || isWorkshopEntry(o.packId)).length;

  // 全景图鉴模式下按元素变体折叠后统计各解剖分区真实卡片数量，确保筛选胶囊数字与下方分组严格一致
  const allViewBaseOptions = kind === "custom" ? allCustomOptions : data.cyberware;
  const allViewFoldedEntries = isAllView
    ? cyberwareRules.foldCyberwareVariants(allViewBaseOptions, {
        chosen: variantChoice,
        isPreferred: (offer) => Object.values(rig.items).some((inst) => inst.modelId === offer.id),
      })
    : [];
  const regionCounts = new Map<ConcreteArmoryRegionId, number>();
  if (isAllView) {
    for (const { active: o } of allViewFoldedEntries) {
      const { allowedNodes } = archInfoOfOffer(o);
      const rid = armoryRegionForNodes(allowedNodes, isFbcOffer(o));
      regionCounts.set(rid, (regionCounts.get(rid) ?? 0) + 1);
    }
  }

  const sourceOptions = isGlobalSearch
    ? kind === "custom"
      ? allCustomOptions
      : data.cyberware
    : isAllView
      ? allRegionFilter === "all"
        ? allViewBaseOptions
        : allViewBaseOptions.filter((o) => {
            const { allowedNodes } = archInfoOfOffer(o);
            return armoryRegionForNodes(allowedNodes, isFbcOffer(o)) === allRegionFilter;
          })
      : kind === "custom"
        ? customScope === "all"
          ? allCustomOptions
          : options.filter((o) => o.custom || isWorkshopEntry(o.packId))
        : options;

  const grades = cyberwareRules.CYBERWARE_GRADES.filter((g) =>
    sourceOptions.some((o) => gradeOfOffer(o) === g),
  );
  const filteredOffers = sourceOptions.filter((o) => {
    if (grade && gradeOfOffer(o) !== grade) return false;
    if (!normalizedQuery) return true;
    const placement = resolveOfferPlacement(o, true);
    const extraFbc = placement.fbcOffer ? "fbc 全身 全身义体 机架 底盘" : "";
    const hay = [
      o.name,
      o.slotLabel,
      o.ability,
      placement.nodeLabel,
      placement.mountLabel,
      extraFbc,
      o.deckProfile ?? "",
      ...(o.deckTraits ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(normalizedQuery);
  });

  const displayEntries = cyberwareRules.foldCyberwareVariants(filteredOffers, {
    disabled: normalizedQuery.length > 0,
    chosen: variantChoice,
    isPreferred: (offer) =>
      Object.values(rig.items).some(
        (inst) =>
          inst.modelId === offer.id &&
          (isFbcView || isAllView || isGlobalSearch ? true : inst.nodeId === effectiveNodeId),
      ),
  });

  const toStartEntry = (o: Offer, targetNodeId: string, targetMountId: string): StartCyberware => {
    const cat = categoryOfOffer(o);
    const group = cyberwareRules.cyberwareExclusiveGroup({
      id: o.id,
      name: o.name,
      slot: o.slot as CyberSlot,
      category: cat,
      ...(o.exclusiveGroup ? { exclusiveGroup: o.exclusiveGroup } : {}),
      ...(o.armor ? { armor: true } : {}),
      ...(o.accelerator ? { accelerator: true } : {}),
      ...(o.deckProfile ? { deckProfile: o.deckProfile } : {}),
    });
    const parsedRarity = economyRules.RaritySchema.safeParse(o.rarity);
    const side = group === "armMount" ? armSideForNode(targetNodeId) : undefined;
    return {
      id: o.id,
      name: o.name,
      humanityCost: cat === "lifestyle" ? 0 : o.humanityCost,
      slot: o.slot as CyberSlot,
      category: cat,
      nodeId: targetNodeId,
      mountId: targetMountId,
      ...(o.allowedNodes?.length ? { allowedNodes: [...o.allowedNodes] } : {}),
      ...(parsedRarity.success ? { rarity: parsedRarity.data } : {}),
      ...(o.archetypeId ? { archetypeId: o.archetypeId } : {}),
      ...(o.grade ? { grade: o.grade } : {}),
      ...(o.powerDraw !== undefined ? { powerDraw: o.powerDraw } : {}),
      ...(o.volumeCost !== undefined ? { volumeCost: o.volumeCost } : {}),
      ...(o.visibility ? { visibility: o.visibility } : {}),
      ...(o.activeDrive ? { activeDrive: o.activeDrive } : {}),
      ...(o.art ? { art: o.art } : {}),
      ...(o.customImage ? { customImage: o.customImage } : {}),
      ...(o.custom ? { custom: true } : {}),
      ...(o.packId ? { packId: o.packId } : {}),
      ...(o.worldSpawn !== undefined ? { worldSpawn: o.worldSpawn } : {}),
      ...(o.custom && o.ability ? { ability: o.ability } : {}),
      ...(o.custom && o.armor ? { armor: true } : {}),
      ...(o.custom && o.accelerator ? { accelerator: true } : {}),
      ...(o.custom && o.deckProfile ? { deckProfile: o.deckProfile } : {}),
      ...(group ? { exclusiveGroup: group } : {}),
      ...(side ? { armSide: side } : {}),
    };
  };

  const unmountInstance = (inst: cyberwareRules.InstalledItem) => {
    const dropSet = collectRigDescendants(rig, [inst.instanceId]);
    const extraChildren = [...dropSet].filter((id) => id !== inst.instanceId);
    const nextList = removeRigInstancesFromBoard(board.cyberware, [inst.instanceId], rig);
    commit({ ...board, cyberware: nextList });
    const instName = models.get(inst.modelId)?.name ?? inst.modelId;
    if (extraChildren.length > 0) {
      setEditorNotice(
        `已卸下「${instName}」，并同步卸除其派生挂点/部位上的 ${extraChildren.length} 件子组件`,
      );
    } else {
      setEditorNotice(null);
    }
  };

  const mountedFbcItem = Object.values(rig.items).find(
    (i) => i.nodeId === "torso" && i.mountId === "chassis_frame",
  );
  // 货架与自创表单共用同一份换装清单，确保预告与实际卸下的组件一致。
  const organicOnly = board.cyberware.filter((entry) => {
    const offer = offerMap.get(entry.id);
    const arch = entry.archetypeId
      ? cyberwareRules.archetypeOf(entry.archetypeId)
      : offer && archInfoOfOffer(offer).arch;
    return arch?.carrierScope === "organic_only";
  });
  const fbcWarning = organicOnly.length
    ? `装上机架将卸下 ${organicOnly.length} 件纯血肉限定组件：${organicOnly.map((c) => c.name).join("、")}`
    : null;
  const equipFbc = (chassis: StartCyberware) => {
    const kept = board.cyberware.filter((entry) => !organicOnly.includes(entry));
    const baseList = mountedFbcItem
      ? removeRigInstancesFromBoard(kept, [mountedFbcItem.instanceId], rig)
      : kept;
    const nextList = [...baseList, chassis];
    if (maxCount !== undefined && nextList.length > maxCount) {
      return `最多可装配 ${maxCount} 件义体，请先卸下其他义体再装入。`;
    }
    commit({ ...board, cyberware: nextList });
    return organicOnly.length
      ? `已换装「${chassis.name}」全身机架，已自动卸下 ${organicOnly.length} 件纯血肉限定组件`
      : `已换装「${chassis.name}」全身机架，基础供电与快拆挂点已同步升级`;
  };

  const equipOnNodes = (o: Offer, targetNodeIds: readonly string[]) => {
    if (isFbcOffer(o)) {
      if (mountedFbcItem?.modelId === o.id) unmountInstance(mountedFbcItem);
      else setEditorNotice(equipFbc(toStartEntry(o, "torso", "chassis_frame")));
      return;
    }
    const { archId, arch, mountId: offerMountId, allowedNodes } = archInfoOfOffer(o);
    if (!arch) return;

    // 单节点点击已装同款 → 卸下该节点实例
    if (targetNodeIds.length === 1) {
      const onlyNode = targetNodeIds[0];
      if (!onlyNode) return;
      const existingOnNode = Object.values(rig.items).find(
        (inst) => inst.modelId === o.id && inst.nodeId === onlyNode,
      );
      if (existingOnNode && !inherentActiveIds.has(o.id)) {
        unmountInstance(existingOnNode);
        return;
      }
      if (
        existingOnNode &&
        board.cyberware.some((c) => c.id === o.id && (!c.nodeId || c.nodeId === onlyNode))
      ) {
        unmountInstance(existingOnNode);
        return;
      }
    }

    const blockerIdsToRemove: string[] = [];
    const additions: StartCyberware[] = [];
    for (const targetNodeId of targetNodeIds) {
      const targetNode = rig.nodes[targetNodeId];
      if (!targetNode) continue;
      const mount = targetNode.mounts[offerMountId];
      if (!mount) {
        setEditorNotice(`「${targetNode.label}」暂无「${offerMountId}」挂点，须先装对应父架派生`);
        return;
      }
      // 跳过已装有同款的目标侧（双侧同装时只补另一侧）
      if (
        Object.values(rig.items).some(
          (inst) => inst.modelId === o.id && inst.nodeId === targetNodeId,
        )
      ) {
        continue;
      }
      const preview = cyberwareRules.previewInstallOnRig(
        rig,
        {
          modelId: o.id,
          archetypeId: archId,
          nodeId: targetNodeId,
          mountId: offerMountId,
          allowedNodes,
          volumeCost: o.volumeCost,
          powerDraw: o.powerDraw,
        },
        models,
      );
      if (preview.light === "red") {
        const replaceable =
          preview.blockers.length > 0 &&
          (mount.kind === "exclusive" ||
            mount.kind === "layer" ||
            Boolean(arch.replacesNodes?.length));
        if (!replaceable) {
          setEditorNotice(preview.reason);
          return;
        }
        for (const b of preview.blockers) {
          blockerIdsToRemove.push(b.instanceId);
        }
      }
      additions.push(toStartEntry(o, targetNodeId, offerMountId));
    }

    if (additions.length === 0) return;
    const baseList = removeRigInstancesFromBoard(board.cyberware, blockerIdsToRemove, rig);
    const nextList = [...baseList, ...additions];
    if (maxCount !== undefined && nextList.length > maxCount) {
      setEditorNotice(`最多可装配 ${maxCount} 件义体，请先卸下其他义体再装入。`);
      return;
    }
    commit({ ...board, cyberware: nextList });

    const targetLabels = additions.map((a) => rig.nodes[a.nodeId ?? ""]?.label ?? a.nodeId ?? "");
    if (arch.spawnsNodes?.length) {
      setEditorNotice(
        `已装入「${targetLabels.join(" / ")}」，动态派生新部位：${arch.spawnsNodes.map((n) => n.label).join("、")}（可在左侧挂点树选中改装）`,
      );
    } else if (arch.spawnsMounts?.length) {
      setEditorNotice(
        `已装入「${targetLabels.join(" / ")}」，动态派生子挂点：${arch.spawnsMounts.map((m) => m.label).join("、")}`,
      );
    } else if (blockerIdsToRemove.length > 0) {
      const replacedNames = blockerIdsToRemove
        .map((id) => {
          const item = rig.items[id];
          return item ? (models.get(item.modelId)?.name ?? item.modelId) : id;
        })
        .join("、");
      setEditorNotice(`已装入「${targetLabels.join(" / ")}」，并替换原有 ${replacedNames}`);
    } else {
      setEditorNotice(null);
    }
  };

  const toEditableStartChrome = (o: Offer): StartCyberware => {
    const parsedRarity = economyRules.RaritySchema.safeParse(o.rarity);
    return {
      id: o.id,
      name: o.name,
      slot: o.slot as CyberSlot,
      category: categoryOfOffer(o),
      rarity: parsedRarity.success ? parsedRarity.data : "rare",
      humanityCost: o.humanityCost,
      ability: o.ability,
      ...(o.archetypeId ? { archetypeId: o.archetypeId } : {}),
      ...(o.nodeId ? { nodeId: o.nodeId } : {}),
      ...(o.mountId ? { mountId: o.mountId } : {}),
      ...(o.allowedNodes?.length ? { allowedNodes: [...o.allowedNodes] } : {}),
      ...(o.grade ? { grade: o.grade } : {}),
      ...(o.powerDraw !== undefined ? { powerDraw: o.powerDraw } : {}),
      ...(o.volumeCost !== undefined ? { volumeCost: o.volumeCost } : {}),
      ...(o.visibility ? { visibility: o.visibility } : {}),
      ...(o.activeDrive ? { activeDrive: o.activeDrive } : {}),
      ...(o.art ? { art: o.art } : {}),
      ...(o.customImage ? { customImage: o.customImage } : {}),
      ...(o.armor ? { armor: true } : {}),
      ...(o.accelerator ? { accelerator: true } : {}),
      ...(o.deckProfile ? { deckProfile: o.deckProfile } : {}),
      ...(o.exclusiveGroup ? { exclusiveGroup: o.exclusiveGroup } : {}),
      ...(o.defaultArmSide ? { armSide: o.defaultArmSide, defaultArmSide: o.defaultArmSide } : {}),
      custom: true,
      packId: o.packId ?? "local",
      ...(o.worldSpawn !== undefined ? { worldSpawn: o.worldSpawn } : {}),
    };
  };

  const handleCustomSave = (saved: StartCyberware, options: { readonly equip: boolean }) => {
    const savedSlot = (saved.slot ?? "frontalCortex") as CyberSlot;
    const savedDef: cyberwareRules.CyberwareDef = {
      id: saved.id,
      name: saved.name,
      slot: savedSlot,
      rarity: saved.rarity ?? "rare",
      iconic: false,
      accelerator: Boolean(saved.accelerator),
      armor: Boolean(saved.armor),
      price: 0,
      ability: saved.ability ?? "",
      humanityCost: saved.humanityCost,
      ...(saved.category ? { category: saved.category } : {}),
      ...(saved.grade ? { grade: saved.grade } : {}),
      ...(saved.archetypeId ? { archetypeId: saved.archetypeId } : {}),
      ...(saved.mountId ? { mountId: saved.mountId } : {}),
      ...(saved.allowedNodes?.length ? { allowedNodes: saved.allowedNodes } : {}),
      ...(saved.powerDraw !== undefined ? { powerDraw: saved.powerDraw } : {}),
      ...(saved.volumeCost !== undefined ? { volumeCost: saved.volumeCost } : {}),
      ...(saved.visibility ? { visibility: saved.visibility } : {}),
      ...(saved.activeDrive ? { activeDrive: saved.activeDrive } : {}),
      ...(saved.exclusiveGroup ? { exclusiveGroup: saved.exclusiveGroup } : {}),
      ...(saved.deckProfile ? { deckProfile: saved.deckProfile } : {}),
    };
    const archId = cyberwareRules.resolveArchetypeId(savedDef);
    const arch = cyberwareRules.archetypeOf(archId);
    const allowedNodes = cyberwareRules.resolveAllowedNodes(savedDef);
    const targetMountId = arch?.fbcChassis
      ? "chassis_frame"
      : (saved.mountId ?? cyberwareRules.resolveMountId(savedDef));
    const targetNodeId = arch?.fbcChassis
      ? "torso"
      : saved.nodeId && rig.nodes[saved.nodeId] && allowedNodes.includes(saved.nodeId)
        ? saved.nodeId
        : !isFbcView &&
            activeNode &&
            (allowedNodes.includes("*") || allowedNodes.includes(activeNode.id)) &&
            activeNode.mounts[targetMountId]
          ? activeNode.id
          : (saved.nodeId ?? cyberwareRules.resolveDefaultNodes(savedDef)[0] ?? "torso");
    const mountedSaved: StartCyberware = {
      ...saved,
      archetypeId: archId,
      nodeId: targetNodeId,
      mountId: targetMountId,
      allowedNodes: [...allowedNodes],
    };

    const updatingMounted =
      activeEditor?.mode === "edit" && board.cyberware.some((c) => c.id === saved.id);
    let notice: string;
    if (!options.equip) {
      notice = `已将「${saved.name}」存入自创义体库`;
    } else if (arch?.fbcChassis) {
      notice = equipFbc(mountedSaved);
    } else if (updatingMounted) {
      // 表单的默认节点只用于新装。修改型号时不能把各实例移到默认侧。
      const { nodeId: _node, mountId: _mount, armSide: _side, ...definition } = saved;
      commit({
        ...board,
        cyberware: board.cyberware.map((c) => {
          if (c.id !== saved.id) return c;
          const side =
            c.nodeId && saved.exclusiveGroup === "armMount" ? armSideForNode(c.nodeId) : c.armSide;
          return {
            ...definition,
            ...(c.nodeId ? { nodeId: c.nodeId } : {}),
            mountId: c.mountId ?? targetMountId,
            ...(side ? { armSide: side } : {}),
          };
        }),
      });
      notice = `已更新自创义体「${saved.name}」`;
    } else {
      const targetNode = rig.nodes[targetNodeId];
      const targetMount = targetNode?.mounts[targetMountId];
      if (targetNode && targetMount) {
        const preview = cyberwareRules.previewInstallOnRig(
          rig,
          {
            modelId: saved.id,
            archetypeId: archId,
            nodeId: targetNodeId,
            mountId: targetMountId,
            allowedNodes,
            volumeCost: saved.volumeCost,
            powerDraw: saved.powerDraw,
          },
          models,
        );
        if (
          preview.canInstall ||
          (preview.blockers.length > 0 &&
            (targetMount.kind === "exclusive" || targetMount.kind === "layer"))
        ) {
          const baseList = removeRigInstancesFromBoard(
            board.cyberware,
            preview.blockers.map((b) => b.instanceId),
            rig,
          );
          commit({ ...board, cyberware: [...baseList, mountedSaved] });
          notice = `已保存并装入「${targetNode.label} · ${targetMount.label}」`;
        } else {
          notice = `已存入自创库，但当前挂点未能直接装入：${preview.reason}`;
        }
      } else {
        notice = `已存入自创库，请先装对应父架派生该挂点后再装配`;
      }
    }

    setActiveEditor(null);
    if (arch?.fbcChassis) {
      jumpToNodeMount("fbc", "all");
    } else if (!updatingMounted && rig.nodes[targetNodeId]) {
      jumpToNodeMount(
        targetNodeId,
        rig.nodes[targetNodeId]?.mounts[targetMountId] ? targetMountId : "all",
      );
    }
    setEditorNotice(notice);
  };

  if (activeEditor) {
    return (
      <div className={`${styles.pickerBody} ${styles.cyberShelfBody}`}>
        <div className={styles.cyberEditorScroll}>
          <CustomCyberwareForm
            rig={rig}
            fbcWarning={fbcWarning}
            key={
              activeEditor.mode === "edit"
                ? activeEditor.item.id
                : `new-${effectiveNodeId}-${selectedMountId}`
            }
            category={defaultCategory}
            initialNodeId={isAllView ? undefined : effectiveNodeId}
            initialMountId={selectedMountId !== "all" ? selectedMountId : undefined}
            {...(activeEditor.mode === "edit" ? { initial: activeEditor.item } : {})}
            onCancel={() => setActiveEditor(null)}
            onAccept={handleCustomSave}
          />
        </div>
      </div>
    );
  }

  // ———— 当前节点的实时挂点槽位树数据 ————
  const twinPair = activeNode ? TWIN_NODES[activeNode.id] : undefined;
  const twinNodeId =
    twinPair && activeNode ? (twinPair[0] === activeNode.id ? twinPair[1] : twinPair[0]) : null;
  const twinExists = Boolean(twinNodeId && rig.nodes[twinNodeId]);
  const nodeHazards = activeNode ? telemetry.hazards.filter((h) => h.nodeId === activeNode.id) : [];
  const allNodeMounts = activeNode ? Object.values(activeNode.mounts) : [];
  const baseMounts = allNodeMounts.filter((m) => !m.spawnedByItemId);
  const childMountsByParent = new Map<string, cyberwareRules.MountPoint[]>();
  for (const m of allNodeMounts) {
    if (!m.spawnedByItemId) continue;
    const list = childMountsByParent.get(m.spawnedByItemId) ?? [];
    list.push(m);
    childMountsByParent.set(m.spawnedByItemId, list);
  }
  const childNodesByParent = new Map<string, cyberwareRules.BodyNode[]>();
  for (const n of Object.values(rig.nodes)) {
    if (!n.spawnedByItemId) continue;
    const list = childNodesByParent.get(n.spawnedByItemId) ?? [];
    list.push(n);
    childNodesByParent.set(n.spawnedByItemId, list);
  }
  const selectedMountObj =
    activeNode && selectedMountId !== "all" ? activeNode.mounts[selectedMountId] : null;

  const isBoardOwnedInstance = (inst: cyberwareRules.InstalledItem): boolean =>
    board.cyberware.some((c) => c.id === inst.modelId && (!c.nodeId || c.nodeId === inst.nodeId));

  const renderMountSlot = (mount: cyberwareRules.MountPoint, isChild: boolean) => {
    const items = mount.installedItemIds
      .map((id) => rig.items[id])
      .filter((x): x is cyberwareRules.InstalledItem => Boolean(x));
    const usedVol = cyberwareRules.usedMountVolume(rig, mount);
    const isBay = mount.kind === "bay" || mount.kind === "aux";
    const fillPct = isBay
      ? Math.min(100, Math.round((usedVol / Math.max(0.1, mount.capacity)) * 100))
      : 0;
    const selected = selectedMountId === mount.id;
    const isFull =
      mount.kind === "exclusive" || mount.kind === "layer"
        ? items.length > 0
        : usedVol >= mount.capacity;
    return (
      <div
        key={mount.id}
        className={styles.mpSlotCard}
        data-selected={selected ? "true" : undefined}
        data-child={isChild ? "true" : undefined}
        data-filled={items.length > 0 ? "true" : undefined}
      >
        <button
          type="button"
          className={styles.mpSlotHead}
          aria-pressed={selected}
          onClick={() => setSelectedMount(selected ? "all" : mount.id)}
        >
          <span className={styles.mpSlotTitleWrap}>
            {isChild && <span className={styles.mpChildArrow}>↳</span>}
            <strong className={styles.mpSlotName}>{mount.label}</strong>
            <span className={styles.mpSlotKind}>
              {MOUNT_KIND_LABELS[mount.kind]} · {mount.operation === "modular" ? "快拆" : "手术"}
            </span>
          </span>
          <span className={styles.mpSlotCap}>
            {isBay ? (
              <>
                <span className={styles.mpVolTrack} aria-hidden>
                  <span
                    className={styles.mpVolFill}
                    data-full={isFull ? "true" : undefined}
                    style={{ width: `${fillPct}%` }}
                  />
                </span>
                <span className="num">
                  {usedVol}/{mount.capacity}
                </span>
              </>
            ) : (
              <span>{items.length > 0 ? "已占 1/1" : "空闲 0/1"}</span>
            )}
          </span>
        </button>

        {items.length > 0 ? (
          <div className={styles.mpMountedList}>
            {items.map((inst) => {
              const name =
                models.get(inst.modelId)?.name ??
                cyberwareRules.archetypeOf(inst.archetypeId)?.name ??
                inst.modelId;
              const removable = isBoardOwnedInstance(inst);
              const spawnedMounts = childMountsByParent.get(inst.instanceId) ?? [];
              const spawnedNodes = childNodesByParent.get(inst.instanceId) ?? [];
              return (
                <div key={inst.instanceId} className={styles.mpMountedBlock}>
                  <div className={styles.mpMountedRow}>
                    <span className={styles.mpMountedName}>{name}</span>
                    <span className={styles.mpMountedMeta}>
                      {inst.powerDraw > 0 ? `⚡${inst.powerDraw}` : "无源"}
                      {!inst.online && inst.powerDraw > 0 ? " · 休眠" : ""}
                      {!removable && inherentActiveIds.has(inst.modelId) ? " · 标配" : ""}
                    </span>
                    {removable && (
                      <button
                        type="button"
                        className={styles.equippedChipDel}
                        title={`从当前挂点卸下 ${name}`}
                        aria-label={`卸下 ${name}`}
                        onClick={() => unmountInstance(inst)}
                      >
                        ×
                      </button>
                    )}
                  </div>
                  {spawnedMounts.length > 0 && (
                    <div className={styles.mpChildGroup}>
                      {spawnedMounts.map((cm) => renderMountSlot(cm, true))}
                    </div>
                  )}
                  {spawnedNodes.length > 0 && (
                    <div className={styles.mpSpawnNodesRow}>
                      {spawnedNodes.map((sn) => (
                        <button
                          key={sn.id}
                          type="button"
                          className={styles.mpSpawnNodeBtn}
                          onClick={() => jumpToNodeMount(sn.id, "all")}
                        >
                          ↳ 派生新部位：{sn.label} →
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <button
            type="button"
            className={styles.mpSlotEmptyBtn}
            onClick={() => setSelectedMount(mount.id)}
          >
            {selected ? "当前已锁定此挂点 · 从下方选装适配义体" : "空挂点 · 点击仅看此挂点可装义体"}
          </button>
        )}
      </div>
    );
  };

  const allRigItems = Object.values(rig.items);
  const useGlobalPlacement = isAllView || isGlobalSearch;

  const renderOfferCard = ({ active: o, groupId, variants }: (typeof displayEntries)[number]) => {
    const placement = resolveOfferPlacement(o, useGlobalPlacement);
    const {
      fbcOffer,
      archId,
      arch,
      allowedNodes,
      targetNodeId,
      targetMountId,
      targetMount,
      nodeLabel,
      mountLabel,
      missingParentHint,
    } = placement;

    const mountedOnThisNode = Object.values(rig.items).some(
      (inst) =>
        inst.modelId === o.id &&
        (fbcOffer ? inst.mountId === "chassis_frame" : inst.nodeId === targetNodeId),
    );
    const preview =
      !fbcOffer && arch && targetMount
        ? cyberwareRules.previewInstallOnRig(
            rig,
            {
              modelId: o.id,
              archetypeId: archId,
              nodeId: targetNodeId,
              mountId: targetMountId,
              allowedNodes,
              volumeCost: o.volumeCost,
              powerDraw: o.powerDraw,
            },
            models,
          )
        : null;
    const replaceable =
      Boolean(preview && preview.light === "red" && preview.blockers.length > 0) &&
      Boolean(
        targetMount &&
          (targetMount.kind === "exclusive" ||
            targetMount.kind === "layer" ||
            arch?.replacesNodes?.length),
      );
    const missingParent = !mountedOnThisNode && !fbcOffer && Boolean(missingParentHint);
    const blocked =
      missingParent ||
      (!mountedOnThisNode &&
        !fbcOffer &&
        Boolean(preview && preview.light === "red" && !replaceable));
    const yellowWarn = mountedOnThisNode
      ? null
      : fbcOffer
        ? fbcWarning
        : preview?.light === "yellow"
          ? (preview.addedHazards[0]?.title ??
            (preview.willStartOffline ? "供电超限，装入后将待机休眠" : null))
          : null;
    const replaceName =
      replaceable && preview?.blockers[0]
        ? (models.get(preview.blockers[0].modelId)?.name ?? preview.blockers[0].modelId)
        : null;
    const cardTwinPair = TWIN_NODES[targetNodeId];
    const cardTwinNodeId = cardTwinPair
      ? cardTwinPair[0] === targetNodeId
        ? cardTwinPair[1]
        : cardTwinPair[0]
      : null;
    const canTwinEquip =
      !fbcOffer &&
      !blocked &&
      Boolean(cardTwinNodeId && rig.nodes[cardTwinNodeId] && arch) &&
      Boolean(
        cardTwinNodeId &&
          (allowedNodes.includes("*") || allowedNodes.includes(cardTwinNodeId)) &&
          rig.nodes[cardTwinNodeId]?.mounts[targetMountId],
      ) &&
      !Object.values(rig.items).some(
        (inst) => inst.modelId === o.id && inst.nodeId === cardTwinNodeId,
      );

    const powerDraw = o.powerDraw ?? arch?.defaultPower ?? 0;
    const gradeLabel =
      o.gradeLabel ??
      (o.grade ? cyberwareRules.CYBERWARE_GRADE_LABELS[o.grade] : null) ??
      (o.rarity ? RARITY_LABELS[o.rarity] : null);
    const editable = Boolean(o.custom && (!o.packId || o.packId === "local"));

    const actionLabel = mountedOnThisNode
      ? fbcOffer
        ? "已装机架"
        : "已装"
      : missingParent
        ? "需前置"
        : blocked
          ? preview?.blockers.length
            ? "已满"
            : "不可装"
          : replaceName
            ? "替换"
            : yellowWarn
              ? "⚠ 强装"
              : "装入";

    return (
      <li key={groupId ?? o.id}>
        <div
          className={styles.cyberCard}
          data-rarity={o.rarity}
          data-on={mountedOnThisNode || undefined}
          data-disabled={blocked || undefined}
        >
          <CellFrame />
          <button
            type="button"
            className={styles.cyberCardMain}
            aria-pressed={mountedOnThisNode}
            disabled={blocked}
            title={
              missingParentHint ??
              (blocked && preview
                ? preview.reason
                : replaceName
                  ? `装入将替换「${replaceName}」`
                  : (yellowWarn ?? o.ability))
            }
            onClick={() => equipOnNodes(o, [targetNodeId])}
          >
            <div className={styles.cyberTileTop}>
              <CyberItemCell
                id={o.id}
                name={o.name}
                slot={o.slot as CyberSlot}
                on={mountedOnThisNode}
                rarity={o.rarity}
                size={38}
              />
              <div className={styles.cyberTileBody}>
                <div className={styles.cyberTileHead}>
                  <span className={styles.cyberTileName} data-rarity={o.rarity}>
                    {o.name}
                  </span>
                  <span className={styles.moduleBadges}>
                    {o.iconic && (
                      <span className={styles.moduleBadge} data-tone="iconic">
                        不朽
                      </span>
                    )}
                    {isWorkshopEntry(o.packId) && (
                      <span className={styles.moduleBadge} data-tone="workshop">
                        工坊
                      </span>
                    )}
                    {editable && <span className={styles.moduleBadge}>自创</span>}
                    <span
                      className={styles.moduleBadge}
                      data-tone={mountedOnThisNode ? "active" : yellowWarn ? "warn" : undefined}
                    >
                      {actionLabel}
                    </span>
                  </span>
                </div>
                <div className={styles.cyberTileMeta}>
                  <span className={styles.mpTargetMountChip}>
                    {useGlobalPlacement
                      ? fbcOffer
                        ? "全身机架"
                        : `${nodeLabel} · ${mountLabel}`
                      : `${targetMount?.spawnedByItemId ? "↳ " : ""}${mountLabel}`}
                  </span>
                  {gradeLabel && (
                    <span className={styles.shelfRarity} data-rarity={o.rarity}>
                      {gradeLabel}
                    </span>
                  )}
                  {powerDraw > 0 && <span className={styles.shelfTileCost}>⚡{powerDraw}</span>}
                </div>
                {(arch?.spawnsMounts?.length ||
                  arch?.spawnsNodes?.length ||
                  arch?.providesAnchor ||
                  arch?.powerBonus) && (
                  <div className={styles.mpFeatureTags}>
                    {arch?.spawnsMounts?.length ? (
                      <span className={styles.mpFeatureTag} data-tone="cyan">
                        派生 {arch.spawnsMounts.map((m) => m.label).join("/")}
                      </span>
                    ) : null}
                    {arch?.spawnsNodes?.length ? (
                      <span className={styles.mpFeatureTag} data-tone="yellow">
                        派生：{arch.spawnsNodes.map((n) => n.label).join("、")}
                      </span>
                    ) : null}
                    {arch?.providesAnchor ? (
                      <span className={styles.mpFeatureTag} data-tone="ok">
                        承重锚点
                      </span>
                    ) : null}
                    {arch?.powerBonus ? (
                      <span className={styles.mpFeatureTag} data-tone="ok">
                        供电 +{arch.powerBonus}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
            <p className={styles.cyberTileAbility} title={o.ability}>
              {o.ability}
            </p>
            {missingParentHint && !mountedOnThisNode && (
              <p className={styles.mpCardHint}>↳ {missingParentHint}</p>
            )}
            {yellowWarn && <p className={styles.mpCardWarn}>⚠ {yellowWarn}</p>}
          </button>

          {groupId && variants && (
            <fieldset className={styles.variantBar} aria-label="元素变体切换">
              {variants.map((v) => {
                const vMounted = Object.values(rig.items).some(
                  (inst) =>
                    inst.modelId === v.item.id &&
                    (useGlobalPlacement ? true : inst.nodeId === effectiveNodeId),
                );
                return (
                  <button
                    key={v.key}
                    type="button"
                    className={styles.variantPill}
                    data-active={v.item.id === o.id || undefined}
                    data-mounted={vMounted || undefined}
                    onClick={() =>
                      setVariantChoice((prev) => ({
                        ...prev,
                        [groupId]: v.key,
                      }))
                    }
                  >
                    {cyberwareRules.ELEMENT_VARIANT_LABELS[v.key]}
                  </button>
                );
              })}
            </fieldset>
          )}

          {(canTwinEquip || editable) && (
            <div className={styles.pickCardFoot}>
              {canTwinEquip && cardTwinNodeId && (
                <button
                  type="button"
                  className={styles.pickCardAct}
                  onClick={() => equipOnNodes(o, [targetNodeId, cardTwinNodeId])}
                >
                  ⚡ 双侧同装（{rig.nodes[targetNodeId]?.label} + {rig.nodes[cardTwinNodeId]?.label}
                  ）
                </button>
              )}
              {canTwinEquip && editable && <span className={styles.pickCardSep} aria-hidden />}
              {editable && (
                <>
                  <button
                    type="button"
                    className={styles.pickCardAct}
                    aria-label={`编辑自创义体 ${o.name}`}
                    onClick={() =>
                      setActiveEditor({ mode: "edit", item: toEditableStartChrome(o) })
                    }
                  >
                    编辑
                  </button>
                  <span className={styles.pickCardSep} aria-hidden />
                  <button
                    type="button"
                    className={`${styles.pickCardAct} ${styles.pickCardDanger}`}
                    aria-label={`删除自创义体 ${o.name}`}
                    onClick={() => {
                      removeLocalCustomCyberware(o.id);
                      if (board.cyberware.some((c) => c.id === o.id)) {
                        commit({
                          ...board,
                          cyberware: board.cyberware.filter((c) => c.id !== o.id),
                        });
                      }
                    }}
                  >
                    删除
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </li>
    );
  };

  // 全景总览（未搜索且选“全部”分区时）按解剖分区归组，一眼看清全身所有可选义体
  const groupedArmorySections =
    isAllView && !isGlobalSearch && allRegionFilter === "all"
      ? ARMORY_REGIONS.map((region) => ({
          region,
          entries: displayEntries.filter(({ active: o }) => {
            const { allowedNodes } = archInfoOfOffer(o);
            return armoryRegionForNodes(allowedNodes, isFbcOffer(o)) === region.id;
          }),
        })).filter((g) => g.entries.length > 0)
      : null;

  return (
    <div className={`${styles.pickerBody} ${styles.cyberShelfBody}`}>
      {/* ———— 上半区：全景图鉴概览 / FBC 底盘 / 选中解剖节点的实时挂点槽位 ———— */}
      {isAllView ? (
        <section className={styles.mpNodePanel} aria-label="全部义体图鉴与分区筛选">
          <div className={styles.mpNodeHead}>
            <div className={styles.mpNodeTitleGroup}>
              <strong className={styles.mpNodeTitle}>全部义体图鉴</strong>
              <span className={styles.mpNodeMeta}>
                共 {allViewFoldedEntries.length} 款 · 已装 {allRigItems.length} 件
              </span>
              {mountedFbcItem && (
                <span className={styles.mpTissuePill} data-chrome="true">
                  {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
                </span>
              )}
            </div>
          </div>

          {mountedFbcItem && (
            <div className={styles.mpMountedRow}>
              <span className={styles.mpMountedName}>
                当前全身机架：{models.get(mountedFbcItem.modelId)?.name ?? mountedFbcItem.modelId}
              </span>
              <button
                type="button"
                className={styles.equippedClearZone}
                onClick={() => unmountInstance(mountedFbcItem)}
              >
                切回原生肉身
              </button>
            </div>
          )}

          <fieldset className={styles.mpCompactMountBar} aria-label="按身体分区快速筛选">
            <button
              type="button"
              className={styles.mpMountPill}
              aria-pressed={allRegionFilter === "all"}
              onClick={() => setAllRegionFilter("all")}
            >
              <span>全部</span>
              <span className={styles.mpMountPillCount}>{allViewFoldedEntries.length}</span>
            </button>
            {ARMORY_REGIONS.map((region) => {
              const count = regionCounts.get(region.id) ?? 0;
              if (count === 0) return null;
              const selected = allRegionFilter === region.id;
              return (
                <button
                  key={region.id}
                  type="button"
                  className={styles.mpMountPill}
                  aria-pressed={selected}
                  onClick={() => setAllRegionFilter(selected ? "all" : region.id)}
                >
                  <span>{region.short}</span>
                  <span className={styles.mpMountPillCount}>{count}</span>
                </button>
              );
            })}
          </fieldset>
        </section>
      ) : isFbcView ? (
        <section className={styles.mpNodePanel} aria-label="全身义体机架底盘">
          <div className={styles.mpNodeHead}>
            <div className={styles.mpNodeTitleGroup}>
              <strong className={styles.mpNodeTitle}>FBC 全身义体机架底盘</strong>
              <span
                className={styles.mpTissuePill}
                data-chrome={rig.chassisType !== "human" || undefined}
              >
                {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
              </span>
            </div>
            <div className={styles.mpHeadActions}>
              {onSelectNode && (
                <button
                  type="button"
                  className={styles.mpAllMountsBtn}
                  onClick={() => jumpToNodeMount("all", "all")}
                >
                  ← 全部义体
                </button>
              )}
            </div>
          </div>
          <span className={styles.mpNodeMeta}>
            换装后供电基线跃升至 12+，四肢与躯干升级为快拆接口（无法保留纯血肉限定组件）
          </span>
          {mountedFbcItem && (
            <div className={styles.mpMountedRow}>
              <span className={styles.mpMountedName}>
                当前机架：{models.get(mountedFbcItem.modelId)?.name ?? mountedFbcItem.modelId}
              </span>
              <button
                type="button"
                className={styles.equippedClearZone}
                onClick={() => unmountInstance(mountedFbcItem)}
              >
                切回原生肉身
              </button>
            </div>
          )}
        </section>
      ) : (
        activeNode &&
        (() => {
          const activeNodeItems = Object.values(rig.items).filter(
            (inst) => inst.nodeId === activeNode.id,
          );
          const spawnedNodesFromActive = activeNodeItems.flatMap(
            (inst) => childNodesByParent.get(inst.instanceId) ?? [],
          );
          return (
            <section className={styles.mpNodePanel} aria-label={`${activeNode.label}义体与挂点`}>
              <div className={styles.mpNodeHead}>
                <div className={styles.mpNodeTitleGroup}>
                  <strong className={styles.mpNodeTitle}>{activeNode.label}</strong>
                  <span className={styles.mpNodeMeta}>
                    {activeNodeItems.length > 0 ? `已装 ${activeNodeItems.length} 件` : "未装义体"}
                  </span>
                </div>

                <div className={styles.mpHeadActions}>
                  {onSelectNode && (
                    <button
                      type="button"
                      className={styles.mpAllMountsBtn}
                      onClick={() => jumpToNodeMount("all", "all")}
                    >
                      ← 全部义体
                    </button>
                  )}
                  {activeNode.id === "torso" && (
                    <button
                      type="button"
                      className={styles.mpFbcJumpBtn}
                      onClick={() => jumpToNodeMount("fbc", "all")}
                    >
                      {mountedFbcItem ? "切换 FBC →" : "装 FBC →"}
                    </button>
                  )}
                  {twinPair && twinExists && (
                    <fieldset className={styles.mpTwinSwitch} aria-label="左右对侧快速切换">
                      {twinPair.map((tid) => {
                        const tnode = rig.nodes[tid];
                        if (!tnode) return null;
                        return (
                          <button
                            key={tid}
                            type="button"
                            className={styles.mpTwinBtn}
                            aria-pressed={tid === activeNode.id}
                            onClick={() => jumpToNodeMount(tid, "all")}
                          >
                            {tnode.label}
                          </button>
                        );
                      })}
                    </fieldset>
                  )}
                  <button
                    type="button"
                    className={styles.mpAllMountsBtn}
                    aria-pressed={showSlotDetails}
                    onClick={() => setShowSlotDetails((v) => !v)}
                  >
                    {showSlotDetails ? "收起槽位 ▴" : "槽位详情 ▾"}
                  </button>
                </div>
              </div>

              {nodeHazards.length > 0 && (
                <div className={styles.mpHazardBar}>
                  <span className={styles.mpHazardText}>
                    ⚠ {nodeHazards.map((h) => h.title).join("；")}
                  </span>
                  <div className={styles.mpHeadActions}>
                    {nodeHazards
                      .flatMap((h) => cyberwareRules.resolveStructuralFixTargets(rig, h))
                      .filter(
                        (t, idx, arr) =>
                          arr.findIndex((x) => x.nodeId === t.nodeId && x.mountId === t.mountId) ===
                          idx,
                      )
                      .map((target) => (
                        <button
                          key={`${target.nodeId}:${target.mountId}`}
                          type="button"
                          className={styles.mpHazardJump}
                          onClick={() => jumpToNodeMount(target.nodeId, target.mountId)}
                        >
                          {target.label} →
                        </button>
                      ))}
                  </div>
                </div>
              )}

              {/* 已装义体精简条（只展示真正装上的件，不拿空框占半屏） */}
              {(activeNodeItems.length > 0 || spawnedNodesFromActive.length > 0) && (
                <div className={styles.mpMountedChips}>
                  {activeNodeItems.map((inst) => {
                    const name =
                      models.get(inst.modelId)?.name ??
                      cyberwareRules.archetypeOf(inst.archetypeId)?.name ??
                      inst.modelId;
                    const mountLabel = activeNode.mounts[inst.mountId]?.label;
                    const removable = isBoardOwnedInstance(inst);
                    return (
                      <span key={inst.instanceId} className={styles.mpMountedChip}>
                        <strong className={styles.mpMountedChipName}>{name}</strong>
                        {mountLabel && (
                          <span className={styles.mpMountedChipMount}>{mountLabel}</span>
                        )}
                        {inst.powerDraw > 0 && (
                          <span className={styles.mpMountedChipPow}>⚡{inst.powerDraw}</span>
                        )}
                        {removable && (
                          <button
                            type="button"
                            className={styles.equippedChipDel}
                            title={`卸下 ${name}`}
                            aria-label={`卸下 ${name}`}
                            onClick={() => unmountInstance(inst)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    );
                  })}
                  {spawnedNodesFromActive.map((sn) => (
                    <button
                      key={sn.id}
                      type="button"
                      className={styles.mpSpawnNodeBtn}
                      onClick={() => jumpToNodeMount(sn.id, "all")}
                    >
                      ↳ 派生部位：{sn.label} →
                    </button>
                  ))}
                </div>
              )}

              {/* 单行精简挂点筛选条（点击即按挂点过滤下方货架；需要查容积时再展开槽位详情） */}
              <fieldset className={styles.mpCompactMountBar} aria-label="按挂点筛选">
                <button
                  type="button"
                  className={styles.mpMountPill}
                  aria-pressed={selectedMountId === "all"}
                  onClick={() => setSelectedMount("all")}
                >
                  全部
                </button>
                {allNodeMounts.map((mount) => {
                  const selected = selectedMountId === mount.id;
                  const count = mount.installedItemIds.length;
                  return (
                    <button
                      key={mount.id}
                      type="button"
                      className={styles.mpMountPill}
                      data-child={mount.spawnedByItemId ? "true" : undefined}
                      data-filled={count > 0 ? "true" : undefined}
                      aria-pressed={selected}
                      onClick={() => setSelectedMount(selected ? "all" : mount.id)}
                    >
                      <span>
                        {mount.spawnedByItemId ? "↳ " : ""}
                        {mount.label}
                      </span>
                      {count > 0 && <span className={styles.mpMountPillCount}>{count}</span>}
                    </button>
                  );
                })}
              </fieldset>

              {showSlotDetails && (
                <div className={styles.mpSlotGrid}>
                  {baseMounts.map((mount) => renderMountSlot(mount, false))}
                </div>
              )}
            </section>
          );
        })()
      )}

      {/* ———— 下半区：全局检索 + 2 列视觉货架 ———— */}
      <div className={styles.slotTools}>
        <FrameBox className={styles.searchBox}>
          <input
            type="search"
            value={query}
            placeholder={
              isAllView
                ? "搜索全库义体（螳螂刀、斯安威斯坦、FBC、尾椎…）"
                : isFbcView
                  ? "全局搜索全库义体或 FBC 机架…"
                  : `全局搜索义体（留空仅看「${activeNode?.label ?? "当前部位"}」）…`
            }
            aria-label="搜索义体"
            onChange={(e) => setQuery(e.target.value)}
          />
        </FrameBox>
        <Button small onClick={() => setActiveEditor({ mode: "create" })}>
          ＋ 自创 / AI 生成义体
        </Button>
      </div>

      {editorNotice && <p className={styles.editorNotice}>{editorNotice}</p>}

      <div className={styles.shelfHead}>
        <fieldset className={styles.shelfFilter} aria-label="按来源筛选">
          <Button small pressed={kind === "all"} onClick={() => setKind("all")}>
            {isGlobalSearch
              ? `全库匹配 (${displayEntries.length})`
              : isAllView
                ? `全部货架 (${displayEntries.length})`
                : selectedMountObj
                  ? `${selectedMountObj.label} (${options.length})`
                  : `本部位 (${options.length})`}
          </Button>
          <Button small pressed={kind === "custom"} onClick={() => setKind("custom")}>
            自创/工坊 ({allCustomOptions.length})
          </Button>
        </fieldset>
        {!isAllView && !isGlobalSearch && kind === "custom" && allCustomOptions.length > 0 && (
          <fieldset className={styles.shelfFilter} aria-label="自创义体查看范围">
            <Button small pressed={customScope === "all"} onClick={() => setCustomScope("all")}>
              全部分区 ({allCustomOptions.length})
            </Button>
            <Button
              small
              pressed={customScope === "section"}
              onClick={() => setCustomScope("section")}
            >
              仅当前挂点 ({sectionCustomCount})
            </Button>
          </fieldset>
        )}
        {grades.length > 1 && (
          <fieldset className={styles.shelfFilter} aria-label="按工业规格筛选">
            <Button small pressed={grade === null} onClick={() => setGrade(null)}>
              全规格
            </Button>
            {grades.map((g) => (
              <Button key={g} small pressed={grade === g} onClick={() => setGrade(g)}>
                {cyberwareRules.CYBERWARE_GRADE_LABELS[g]}
              </Button>
            ))}
          </fieldset>
        )}
      </div>

      {displayEntries.length === 0 ? (
        <div className={styles.emptyShelfNote}>
          <p className={styles.note}>
            {isGlobalSearch
              ? `未在全库找到匹配「${query.trim()}」的义体，可尝试换关键词或点上方「＋ 自创 / AI 生成义体」。`
              : kind === "custom"
                ? customScope === "section" && allCustomOptions.length > 0
                  ? "当前挂点暂无自创义体，可切换查看「全部分区」或新建。"
                  : "还没有自创或工坊义体，点上方「＋ 自创 / AI 生成义体」即可创建。"
                : selectedMountObj
                  ? `「${activeNode?.label} · ${selectedMountObj.label}」暂无匹配的适配型号。`
                  : "当前解剖节点的现有挂点下没有匹配型号（部分改件须先装对应机械主架派生子挂点）。"}
          </p>
        </div>
      ) : groupedArmorySections ? (
        <div className={styles.cyberListScroll}>
          <div className={styles.armoryGroups}>
            {groupedArmorySections.map(({ region, entries }) => (
              <section key={region.id} className={styles.armoryGroup}>
                <div className={styles.armoryGroupHead}>
                  <div className={styles.armoryGroupTitleRow}>
                    <strong className={styles.armoryGroupTitle}>{region.label}</strong>
                    <span className={styles.armoryGroupCount}>{entries.length} 款</span>
                  </div>
                  {region.jumpNodeId && onSelectNode && (
                    <button
                      type="button"
                      className={styles.armoryGroupJump}
                      onClick={() => {
                        if (region.jumpNodeId) jumpToNodeMount(region.jumpNodeId, "all");
                      }}
                    >
                      聚焦该部位 →
                    </button>
                  )}
                </div>
                <ul className={styles.cyberGrid}>
                  {entries.map((entry) => renderOfferCard(entry))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      ) : (
        <div className={styles.cyberListScroll}>
          <ul className={styles.cyberGrid}>
            {displayEntries.map((entry) => renderOfferCard(entry))}
          </ul>
        </div>
      )}
    </div>
  );
}
